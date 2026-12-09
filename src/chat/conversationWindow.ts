import { OpenAIMessage } from '../api/types';

/**
 * Conversation window selection.
 *
 * Behaviour (Phase 4 fix): keep the last `maxTurns` turns — a turn is a
 * user message plus everything generated from it (assistant replies, tool
 * calls and their paired tool results) up to the next user message. The
 * default is 2 turns total, i.e. the current turn AND the previous
 * user+assistant pair, so a follow-up like "make it better" still sees the
 * answer it refers to. Previously only the latest user turn was kept and
 * the previous assistant answer was dropped.
 *
 * Token bound: retained PRIOR turns must fit `maxHistoryTokens`
 * (default {@link DEFAULT_MAX_HISTORY_TOKENS}, rough char/4 estimate, fixed
 * allowance per non-text part such as an image). Prior turns are admitted
 * newest-first as a contiguous suffix; a prior turn that does not fit is
 * dropped whole (never split, so assistant/tool pairing stays intact) and
 * older turns are not admitted in its place. The current turn and system
 * messages are always kept even if they alone exceed the history budget —
 * the caller's downstream truncation (truncateMessagesToFit against the
 * model's real maxInputTokens in chatRequestHandler) enforces the total
 * request budget. The caller currently passes no budget, so the default
 * history cap is what bounds prior-turn size today; a future caller may
 * pass a slice of its model budget via the optional options parameter
 * (backward-compatible: the one-argument call is unchanged).
 *
 * System messages before the kept window are hoisted to the front, in
 * order, so request-scoped context survives even when its turn is dropped.
 * System messages inside the kept window stay in place.
 */

export interface ConversationWindowOptions {
    /** Total turns to keep, including the current turn. Default 2, minimum 1. */
    maxTurns?: number;
    /** Estimated-token budget for retained prior turns only. Default 8192. */
    maxHistoryTokens?: number;
}

export const DEFAULT_MAX_TURNS = 2;
export const DEFAULT_MAX_HISTORY_TOKENS = 8192;

const CHARS_PER_TOKEN = 4;
/** Rough fixed allowance for an image/other non-text part (its base64
 *  payload length is not a token count and must not evict the turn). */
const NON_TEXT_PART_TOKENS = 1024;
const MESSAGE_OVERHEAD_TOKENS = 4;

function estimateMessageTokens(message: OpenAIMessage): number {
    let tokens = MESSAGE_OVERHEAD_TOKENS;
    const content = message.content;
    if (typeof content === 'string') {
        tokens += Math.ceil(content.length / CHARS_PER_TOKEN);
    } else if (Array.isArray(content)) {
        for (const part of content) {
            if (typeof part === 'string') {
                tokens += Math.ceil(part.length / CHARS_PER_TOKEN);
            } else if (
                part && typeof part === 'object' &&
                typeof (part as { text?: unknown }).text === 'string'
            ) {
                tokens += Math.ceil(
                    ((part as { text: string }).text.length) / CHARS_PER_TOKEN
                );
            } else if (part) {
                tokens += NON_TEXT_PART_TOKENS;
            }
        }
    }
    if (message.tool_calls) {
        tokens += Math.ceil(JSON.stringify(message.tool_calls).length / CHARS_PER_TOKEN);
    }
    return tokens;
}

export function selectCurrentTurnMessages(
    messages: readonly OpenAIMessage[],
    options: ConversationWindowOptions = {}
): OpenAIMessage[] {
    const maxTurns = Math.max(1, Math.floor(options.maxTurns ?? DEFAULT_MAX_TURNS));
    const maxHistoryTokens = Math.max(
        0,
        options.maxHistoryTokens ?? DEFAULT_MAX_HISTORY_TOKENS
    );

    const userIndices: number[] = [];
    for (let index = 0; index < messages.length; index++) {
        if (messages[index].role === 'user') { userIndices.push(index); }
    }
    if (userIndices.length === 0) { return [...messages]; }

    const latestUserIndex = userIndices[userIndices.length - 1];
    // Candidate prior turns: the (maxTurns - 1) user turns before the latest.
    const candidateStarts = userIndices.slice(
        Math.max(0, userIndices.length - maxTurns),
        userIndices.length - 1
    );

    // Admit prior turns newest-first while they fit the history budget.
    let windowStart = latestUserIndex;
    let historyTokens = 0;
    for (let i = candidateStarts.length - 1; i >= 0; i--) {
        const turnStart = candidateStarts[i];
        const turnEnd = i + 1 < candidateStarts.length
            ? candidateStarts[i + 1]
            : latestUserIndex;
        let turnTokens = 0;
        for (let index = turnStart; index < turnEnd; index++) {
            // System messages are hoisted/kept regardless; do not charge
            // them against the history budget.
            if (messages[index].role !== 'system') {
                turnTokens += estimateMessageTokens(messages[index]);
            }
        }
        if (historyTokens + turnTokens > maxHistoryTokens) { break; }
        historyTokens += turnTokens;
        windowStart = turnStart;
    }

    const systemMessages = messages.slice(0, windowStart)
        .filter((message) => message.role === 'system');
    return [...systemMessages, ...messages.slice(windowStart)];
}
