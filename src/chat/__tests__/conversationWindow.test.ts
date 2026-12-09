import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAIMessage } from '../../api/types';
import { selectCurrentTurnMessages } from '../conversationWindow';

describe('selectCurrentTurnMessages', () => {
  test('keeps only the latest user turn and following tool cycle', () => {
    const messages = [
      { role: 'user', content: 'Earlier request with a long history' },
      { role: 'assistant', content: 'Earlier answer' },
      { role: 'system', content: 'Current request context' },
      { role: 'user', content: 'Current request' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'c1' }] },
      { role: 'tool', content: 'tool result', tool_call_id: 'c1' },
    ] as unknown as OpenAIMessage[];

    assert.deepEqual(selectCurrentTurnMessages(messages), messages.slice(2));
  });

  test('keeps context systems while removing completed chat turns', () => {
    const messages = [
      { role: 'system', content: 'base context' },
      { role: 'user', content: 'old question' },
      { role: 'assistant', content: 'old answer' },
      { role: 'system', content: 'request-scoped context' },
      { role: 'user', content: 'new question' },
    ] as OpenAIMessage[];
    assert.deepEqual(selectCurrentTurnMessages(messages), [messages[0], ...messages.slice(3)]);
  });

  test('returns an empty list if there are no messages', () => {
    assert.deepEqual(selectCurrentTurnMessages([]), []);
  });

  test('keeps system-only and non-user content when no user message exists', () => {
    const messages = [{ role: 'system', content: 'system' }] as OpenAIMessage[];
    assert.deepEqual(selectCurrentTurnMessages(messages), messages);
  });
});
