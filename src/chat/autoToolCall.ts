/**
 * autoToolCall — Detect tool calls embedded in model text responses.
 *
 * When a model doesn't natively support the `tools` parameter, it may still
 * output tool calls as JSON in its text response. This module:
 *   1. Detects JSON tool call patterns in text
 *   2. Parses the tool name + arguments
 *   3. Returns structured tool call objects for execution
 *
 * Model text is untrusted input: anything the model echoes (including
 * prompt-injected content) in this shape would become a tool invocation.
 * Detection is therefore OFF by default — callers must opt in explicitly
 * via `{ enabled: true }`, and must only ever pass visible response text,
 * never reasoning/thinking content.
 *
 * Supported formats:
 *   - {"tool": "read_file", "args": {"filePath": "..."}}
 *   - {"name": "read_file", "arguments": {"filePath": "..."}}
 *   - {"function": "read_file", "parameters": {"filePath": "..."}}
 *   - ```json\n{"tool": "...", "args": {...}}\n```
 */

export interface DetectedToolCall {
    id: string;
    name: string;
    arguments: Record<string, unknown>;
}

/**
 * Patterns that indicate the model is trying to call a tool.
 * Each pattern captures: (1) tool name, (2) arguments JSON string.
 */
const TOOL_CALL_PATTERNS: RegExp[] = [
    // Pattern 1: {"tool": "name", "args": {...}}
    /\{[\s]*"tool"[\s]*:[\s]*"([^"]+)"[\s]*,[\s]*"args"[\s]*:[\s]*(\{[^}]*\})[\s]*\}/g,
    // Pattern 2: {"name": "name", "arguments": {...}}
    /\{[\s]*"name"[\s]*:[\s]*"([^"]+)"[\s]*,[\s]*"arguments"[\s]*:[\s]*(\{[^}]*\})[\s]*\}/g,
    // Pattern 3: {"function": "name", "parameters": {...}}
    /\{[\s]*"function"[\s]*:[\s]*"([^"]+)"[\s]*,[\s]*"parameters"[\s]*:[\s]*(\{[^}]*\})[\s]*\}/g,
    // Pattern 4: In code blocks ```json\n{...}\n```
    /```json\s*\n?\{[\s]*"(?:tool|name|function)"[\s]*:[\s]*"([^"]+)"[\s]*,[\s]*"(?:args|arguments|parameters)"[\s]*:[\s]*(\{[^}]*\})[\s]*\}\s*\n?```/g,
];

export interface TextToolCallOptions {
    /**
     * Explicit opt-in for text-embedded tool-call detection. Anything other
     * than `true` (including omitted) means detection is off and no tool
     * calls are returned, whatever the text contains.
     */
    enabled?: boolean;
}

/**
 * Detect tool calls embedded in the model's text response.
 * Returns an array of detected tool calls, or empty if none found.
 * Returns empty unless `options.enabled` is exactly `true`.
 */
export function detectToolCallsFromText(
    text: string,
    options?: TextToolCallOptions
): DetectedToolCall[] {
    if (options?.enabled !== true) {return [];}
    if (!text || text.length < 10) {return [];}

    const results: DetectedToolCall[] = [];
    const seen = new Set<string>();

    for (const pattern of TOOL_CALL_PATTERNS) {
        // Reset regex state
        pattern.lastIndex = 0;

        let match;
        while ((match = pattern.exec(text)) !== null) {
            const toolName = match[1];
            const argsJson = match[2];

            if (!toolName || !argsJson) {continue;}

            // Skip if we already detected this tool call
            const key = `${toolName}:${argsJson}`;
            if (seen.has(key)) {continue;}
            seen.add(key);

            try {
                const args = JSON.parse(argsJson) as Record<string, unknown>;

                // Generate a unique ID
                const id = `auto_${toolName}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

                results.push({
                    id,
                    name: toolName,
                    arguments: args,
                });
            } catch {
                // JSON parse failed — skip this match
                continue;
            }
        }
    }

    return results;
}

/**
 * Check if a text response looks like it contains tool calls.
 * Quick check without full parsing.
 * Returns false unless `options.enabled` is exactly `true`, so the
 * detection path stays fully off by default.
 */
export function looksLikeToolCall(text: string, options?: TextToolCallOptions): boolean {
    if (options?.enabled !== true) {return false;}
    if (!text || text.length < 20) {return false;}

    // Quick heuristic: look for tool-calling JSON patterns
    const indicators = [
        '"tool":',
        '"name":',
        '"function":',
        '"args":',
        '"arguments":',
        '"parameters":',
    ];

    let matches = 0;
    for (const indicator of indicators) {
        if (text.includes(indicator)) {
            matches++;
        }
    }

    // Need at least 2 indicators (e.g., "tool" + "args")
    if (matches < 2) {return false;}

    // Check if it starts with { or ```json
    const trimmed = text.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('```json')) {
        return false;
    }

    return true;
}

/**
 * Stable identity for a tool call: tool name plus arguments with object
 * keys sorted at every depth, so the same call written with a different
 * key order produces the same key. Used to dedupe a text-detected call
 * against a native tool call (and vice versa) within one response.
 */
export function toolCallDedupeKey(name: string, args: Record<string, unknown>): string {
    return `${name}:${stableStringify(args)}`;
}

function stableStringify(value: unknown): string {
    if (value === null || typeof value !== 'object') {
        return JSON.stringify(value) ?? 'undefined';
    }
    if (Array.isArray(value)) {
        return `[${value.map(stableStringify).join(',')}]`;
    }
    const entries = Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, entryValue]) => `${JSON.stringify(key)}:${stableStringify(entryValue)}`);
    return `{${entries.join(',')}}`;
}

/**
 * Format tool call results for re-injection into the conversation.
 * Returns a user message with the tool results.
 */
export function formatToolResults(toolCalls: DetectedToolCall[], results: unknown[]): string {
    const parts: string[] = [];

    for (let i = 0; i < toolCalls.length; i++) {
        const tc = toolCalls[i];
        const result = results[i];

        parts.push(
            `[Tool Result: ${tc.name}]\n` +
            `Arguments: ${JSON.stringify(tc.arguments)}\n` +
            `Result: ${typeof result === 'string' ? result : JSON.stringify(result, null, 2)}`
        );
    }

    return parts.join('\n\n');
}
