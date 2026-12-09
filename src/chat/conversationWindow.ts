import { OpenAIMessage } from '../api/types';

/**
 * Keep only the latest user turn and everything generated from it. This drops
 * completed prior chat turns while preserving the current assistant/tool-call
 * cycle, including its paired tool results.
 */
export function selectCurrentTurnMessages(messages: readonly OpenAIMessage[]): OpenAIMessage[] {
    let latestUserIndex = -1;
    for (let index = messages.length - 1; index >= 0; index--) {
        if (messages[index].role === 'user') {
            latestUserIndex = index;
            break;
        }
    }
    if (latestUserIndex < 0) { return [...messages]; }

    const systemMessages = messages.slice(0, latestUserIndex)
        .filter((message) => message.role === 'system');
    return [...systemMessages, ...messages.slice(latestUserIndex)];
}
