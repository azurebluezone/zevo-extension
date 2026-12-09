/**
 * Extract a concise user-intent summary from VS Code's serialized prompt.
 * Environment, context, and reminder wrappers are not conversation memory.
 */
export function summarizeUserPromptForMemory(prompt: string): string {
    const requestBlock = prompt.match(/<userRequest>\s*([\s\S]*?)\s*<\/userRequest>/i);
    const summary = requestBlock
        ? requestBlock[1]
        : prompt
            .replace(/<(environment_info|context|reminderInstructions|selection)>[\s\S]*?<\/\1>/gi, ' ')
            .replace(/<\/?[\w-]+>/g, ' ');
    const normalized = summary.replace(/\s+/g, ' ').trim();
    return normalized.substring(0, 200) + (normalized.length > 200 ? '...' : '');
}
