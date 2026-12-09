import { OpenAIMessage } from '../api/types';

type Logger = (message: string) => void;

// Static sets for O(1) direct lookup - Zero Object Re-creation
const INSTRUCTION_TAGS = new Set([
    'instructions', 'toolUseInstructions', 'notebookInstructions',
    'outputFormatting', 'memoryInstructions', 'skills', 'agents',
    'modeInstructions', 'context', 'reminderInstructions'
]);

/**
 * Tags that only the Copilot middleman wrapper emits. Generic tags such as
 * <context>, <skills> or <agents> also appear in legitimate user XML/code,
 * so they are stripped only once a message is identified as the wrapper;
 * they never identify it on their own.
 */
const COPILOT_SPECIFIC_TAGS = [
    'toolUseInstructions', 'notebookInstructions', 'modeInstructions',
    'memoryInstructions', 'reminderInstructions'
];

const BOILERPLATE_KEYWORDS = [
    'GitHub Copilot', 'Microsoft content polic', 'expert AI programming assistant',
    'Follow Microsoft', 'When asked for your name', 'violates copyrights',
    'highly sophisticated automated coding agent', 'notebookInstructions',
    'toolUseInstructions', 'modeInstructions'
];

/**
 * Distinct boilerplate phrases required before a message counts as the
 * Copilot wrapper. Two hits are NOT enough: a long legitimate user message
 * discussing Copilot easily contains two of these phrases and must not be
 * dropped (Phase 4 fix).
 */
const BOILERPLATE_MIN_HITS = 4;
const BOILERPLATE_MIN_LENGTH = 300;

/** Fast text extractor without intermediate array joining overhead */
export function getMessageText(message: OpenAIMessage): string {
    const content = message.content;
    if (typeof content === 'string') {return content;}
    if (!content) {return '';}

    if (Array.isArray(content)) {
        let text = '';
        for (let i = 0; i < content.length; i++) {
            const part = content[i];
            if (typeof part === 'string') {text += part;}
            else if (part && typeof part === 'object' &&
                typeof (part as { text?: unknown }).text === 'string') {
                text += (part as { text: string }).text;
            }
        }
        return text;
    }
    return '';
}

function countBoilerplateHits(text: string): number {
    const lower = text.toLowerCase();
    let hits = 0;
    for (let i = 0; i < BOILERPLATE_KEYWORDS.length; i++) {
        if (lower.includes(BOILERPLATE_KEYWORDS[i].toLowerCase())) {hits++;}
    }
    return hits;
}

/**
 * Strong Copilot-wrapper signature: long AND carrying at least
 * {@link BOILERPLATE_MIN_HITS} distinct boilerplate phrases. A long user
 * message mentioning e.g. "GitHub Copilot" and "expert AI programming
 * assistant" (2 hits) is not boilerplate.
 */
export function isCopilotBoilerplate(text: string): boolean {
    if (text.length < BOILERPLATE_MIN_LENGTH) {return false;}
    return countBoilerplateHits(text) >= BOILERPLATE_MIN_HITS;
}

function hasCopilotSpecificTag(text: string): boolean {
    for (const tag of COPILOT_SPECIFIC_TAGS) {
        if (text.includes(`<${tag}`)) {return true;}
    }
    return false;
}

/** Non-backtracking Fast Tag Stripper using Index Boundaries.
 *  Pure text utility: callers decide WHICH messages it may touch —
 *  sanitizeMessages applies it only to an identified Copilot wrapper,
 *  never to ordinary user/assistant content. */
export function stripInstructionBlocksFast(text: string): string {
    if (!text || text.indexOf('<') === -1) {return text;} // Fast-path: Skip parsing if no XML tags exist!

    let result = text;
    for (const tag of INSTRUCTION_TAGS) {
        const openTag = `<${tag}`;
        const closeTag = `</${tag}>`;

        let startIdx = result.indexOf(openTag);
        while (startIdx !== -1) {
            const endIdx = result.indexOf(closeTag, startIdx);
            if (endIdx !== -1) {
                // Cut the whole block <tag>...</tag>
                result = result.slice(0, startIdx) + result.slice(endIdx + closeTag.length);
            } else {
                // If closing tag is missing, cut till closing bracket '>' of the opening tag
                const tagCloseIdx = result.indexOf('>', startIdx);
                if (tagCloseIdx !== -1) {
                    result = result.slice(0, startIdx) + result.slice(tagCloseIdx + 1);
                } else {break;}
            }
            startIdx = result.indexOf(openTag);
        }
    }
    return result.trim();
}

type ContentPart = Record<string, unknown>;

/** A part carrying content other than text — e.g. the OpenAI multimodal
 *  { type: 'image_url', image_url: { url } } shape produced by
 *  messageConverter, or a legacy { type: 'image', data } part. Such parts
 *  must survive sanitizing and merging (Phase 4 fix). */
function isNonTextPart(part: unknown): boolean {
    if (!part || typeof part !== 'object') {return false;}
    const type = (part as { type?: unknown }).type;
    if (typeof type === 'string' && type !== 'text') {return true;}
    return typeof (part as { text?: unknown }).text !== 'string';
}

function hasNonTextParts(message: OpenAIMessage): boolean {
    return Array.isArray(message.content) &&
        message.content.some((part) => isNonTextPart(part));
}

/** Normalize message content to a parts array for merging, preserving
 *  non-text (image) parts exactly as they arrived. */
function toContentParts(message: OpenAIMessage): ContentPart[] {
    const content = message.content;
    if (typeof content === 'string') {
        return content ? [{ type: 'text', text: content }] : [];
    }
    if (!Array.isArray(content)) {return [];}
    const parts: ContentPart[] = [];
    for (const part of content) {
        if (typeof part === 'string') {
            if (part) {parts.push({ type: 'text', text: part });}
        } else if (part && typeof part === 'object') {
            parts.push(part as ContentPart);
        }
    }
    return parts;
}

/**
 * Rebuild a wrapper message after stripping: text parts are cleaned (and
 * dropped when they become empty), non-text parts such as images are
 * preserved untouched. Without non-text parts the cleaned plain string is
 * returned, matching the previous wire shape.
 */
function strippedWrapperMessage(
    msg: OpenAIMessage,
    cleanedText: string
): OpenAIMessage {
    if (!hasNonTextParts(msg)) {
        return { ...msg, content: cleanedText };
    }
    const parts: ContentPart[] = [];
    for (const part of toContentParts(msg)) {
        if (isNonTextPart(part)) {
            parts.push(part);
        } else {
            const cleaned = stripInstructionBlocksFast(
                typeof part.text === 'string' ? part.text : ''
            );
            if (cleaned) {parts.push({ ...part, text: cleaned });}
        }
    }
    return { ...msg, content: parts };
}

/**
 * Single-pass pipeline.
 *
 * Boilerplate handling is scoped to the Copilot system wrapper only
 * (Phase 4 fix): a message is a wrapper CANDIDATE only if it has the
 * system role, or it is the first conversational message (VS Code maps
 * every non-assistant role to 'user' — see provider/vscodeParts.mapRole —
 * so the middleman system prompt arrives as the first user message).
 * Even a candidate is dropped/stripped only on a strong wrapper signature
 * (see isCopilotBoilerplate / Copilot-specific instruction tags). Every
 * other message — in particular all later user content, however long and
 * whatever XML/code or Copilot keywords it contains — passes through
 * verbatim.
 */
export function sanitizeMessages(
    messages: readonly OpenAIMessage[],
    log?: Logger
): OpenAIMessage[] {
    const len = messages.length;
    if (len === 0) {return [];}

    const out: OpenAIMessage[] = [];
    const validToolIds = new Set<string>();
    let seenConversationMessage = false;

    for (let i = 0; i < len; i++) {
        const msg = messages[i];
        const text = getMessageText(msg);
        const isFirstConversationMessage =
            !seenConversationMessage && msg.role !== 'system';
        if (msg.role !== 'system') {seenConversationMessage = true;}
        const isWrapperCandidate =
            msg.role === 'system' || isFirstConversationMessage;

        let activeMsg: OpenAIMessage = msg;
        let cleanedText = text;

        if (isWrapperCandidate && text) {
            if (isCopilotBoilerplate(text)) {
                // Drop the wrapper text. Image/non-text parts riding on it
                // are user content, not boilerplate: keep those.
                if (!hasNonTextParts(msg)) {
                    log?.(` [uds-core] Dropped middleman boilerplate`);
                    continue;
                }
                activeMsg = {
                    ...msg,
                    content: toContentParts(msg).filter((part) => isNonTextPart(part)),
                };
                cleanedText = '';
                log?.(` [uds-core] Dropped middleman boilerplate text, kept image parts`);
            } else if (hasCopilotSpecificTag(text) || countBoilerplateHits(text) >= 3) {
                // Identified wrapper below the drop threshold: strip its
                // instruction blocks (incl. <context>/<skills>/<agents>),
                // keep any genuine remainder and all image parts.
                cleanedText = stripInstructionBlocksFast(text);
                if (cleanedText !== text) {
                    activeMsg = strippedWrapperMessage(msg, cleanedText);
                }
            }
        }

        // Empty-payload drop. An image-only message has no text but is
        // real content and must survive.
        const hasTools = Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0;
        if (!cleanedText && !hasTools && !hasNonTextParts(activeMsg) &&
            msg.role !== 'system') {
            continue;
        }

        // Track tool_calls IDs for orphan matching
        if (hasTools && msg.tool_calls) {
            const toolCalls = msg.tool_calls as Array<{ id?: string }>;
            for (let j = 0; j < toolCalls.length; j++) {
                const toolCall = toolCalls[j];
                if (toolCall && 'id' in toolCall && toolCall.id) {validToolIds.add(toolCall.id);}
            }
        }

        // Orphan Tool Validation (Instant Drop)
        if (activeMsg.role === 'tool') {
            const toolId = activeMsg.tool_call_id as string | undefined;
            if (!toolId || !validToolIds.has(toolId)) {
                log?.(` [uds-core] Dropped orphaned tool: ${toolId}`);
                continue;
            }
        }

        // Merge consecutive user messages. If either side carries array
        // content (images), merge as parts so images are kept; two plain
        // strings keep the previous string-merge wire shape.
        const lastIdx = out.length - 1;
        if (activeMsg.role === 'user' && lastIdx >= 0 && out[lastIdx].role === 'user') {
            const prev = out[lastIdx];
            if (Array.isArray(prev.content) || Array.isArray(activeMsg.content)) {
                out[lastIdx] = {
                    ...prev,
                    content: [...toContentParts(prev), ...toContentParts(activeMsg)],
                };
            } else {
                const prevText = getMessageText(prev);
                out[lastIdx] = {
                    ...prev,
                    content: prevText ? `${prevText}\n${cleanedText}` : cleanedText,
                };
            }
            log?.(` [uds-core] Inline merged user context`);
            continue;
        }

        out.push(activeMsg);
    }

    return out;
}
