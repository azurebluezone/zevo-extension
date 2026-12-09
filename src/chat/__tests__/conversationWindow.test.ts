// NOT RUN — Phase 4 group B: plain-text edit only, no build/test executed.
// Changed expectations vs the old contract are noted per test below.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAIMessage } from '../../api/types';
import { selectCurrentTurnMessages } from '../conversationWindow';

describe('selectCurrentTurnMessages', () => {
  // CHANGED (was: kept only latest turn, expected messages.slice(2)):
  // the previous user+assistant pair is now kept, so both turns survive.
  test('keeps the previous turn and the latest user turn with its tool cycle', () => {
    const messages = [
      { role: 'user', content: 'Earlier request with a long history' },
      { role: 'assistant', content: 'Earlier answer' },
      { role: 'system', content: 'Current request context' },
      { role: 'user', content: 'Current request' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'c1' }] },
      { role: 'tool', content: 'tool result', tool_call_id: 'c1' },
    ] as unknown as OpenAIMessage[];

    assert.deepEqual(selectCurrentTurnMessages(messages), messages);
  });

  // CHANGED (was: expected [messages[0], ...messages.slice(3)], dropping
  // the completed turn): the completed turn is the previous turn and is
  // now retained; system messages stay in place inside the window.
  test('keeps context systems and the previous completed turn', () => {
    const messages = [
      { role: 'system', content: 'base context' },
      { role: 'user', content: 'old question' },
      { role: 'assistant', content: 'old answer' },
      { role: 'system', content: 'request-scoped context' },
      { role: 'user', content: 'new question' },
    ] as OpenAIMessage[];
    assert.deepEqual(selectCurrentTurnMessages(messages), messages);
  });

  // ADDED: "make it better" must still see the answer it refers to.
  test('follow-up keeps the previous assistant answer', () => {
    const messages = [
      { role: 'system', content: 'persona' },
      { role: 'user', content: 'Write a haiku about rain' },
      { role: 'assistant', content: 'Soft rain on tin roofs...' },
      { role: 'user', content: 'make it better' },
    ] as OpenAIMessage[];
    assert.deepEqual(selectCurrentTurnMessages(messages), messages);
  });

  // ADDED: turns older than the last two are dropped, but their system
  // messages are hoisted to the front.
  test('drops turns older than the last two, hoisting their system messages', () => {
    const messages = [
      { role: 'system', content: 'base context' },
      { role: 'user', content: 'first question' },
      { role: 'assistant', content: 'first answer' },
      { role: 'user', content: 'second question' },
      { role: 'assistant', content: 'second answer' },
      { role: 'user', content: 'third question' },
    ] as OpenAIMessage[];
    assert.deepEqual(selectCurrentTurnMessages(messages), [
      messages[0],
      ...messages.slice(3),
    ]);
  });

  // ADDED: a prior turn over the history token budget is dropped whole;
  // the current turn (with its tool cycle) is always kept.
  test('history token budget drops an oversized prior turn whole', () => {
    const messages = [
      { role: 'system', content: 'persona' },
      { role: 'user', content: 'x'.repeat(4000) },
      { role: 'assistant', content: 'y'.repeat(4000) },
      { role: 'user', content: 'make it better' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'c1' }] },
      { role: 'tool', content: 'tool result', tool_call_id: 'c1' },
    ] as unknown as OpenAIMessage[];
    assert.deepEqual(
      selectCurrentTurnMessages(messages, { maxHistoryTokens: 100 }),
      [messages[0], ...messages.slice(3)]
    );
    // Same history fits a generous budget and is retained.
    assert.deepEqual(
      selectCurrentTurnMessages(messages, { maxHistoryTokens: 100000 }),
      messages
    );
  });

  // ADDED: maxTurns is opt-in widening; default stays 2 turns total.
  test('maxTurns option widens the window', () => {
    const messages = [
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'q2' },
      { role: 'assistant', content: 'a2' },
      { role: 'user', content: 'q3' },
    ] as OpenAIMessage[];
    assert.deepEqual(
      selectCurrentTurnMessages(messages, { maxTurns: 3 }),
      messages
    );
    assert.deepEqual(selectCurrentTurnMessages(messages), messages.slice(2));
  });

  test('returns an empty list if there are no messages', () => {
    assert.deepEqual(selectCurrentTurnMessages([]), []);
  });

  test('keeps system-only and non-user content when no user message exists', () => {
    const messages = [{ role: 'system', content: 'system' }] as OpenAIMessage[];
    assert.deepEqual(selectCurrentTurnMessages(messages), messages);
  });
});
