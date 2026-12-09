import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  TOKEN_CONSTANTS,
  buildInputText,
  calculateMaxInputTokens,
  calculateSafeMaxOutputTokens,
  estimateMessageTokens,
  estimateTextTokens,
  truncateMessagesToFit,
} from '../tokenBudget';

describe('estimateTextTokens', () => {
  test('returns 0 for empty string', () => {
    assert.equal(estimateTextTokens(''), 0);
  });

  test('returns ceil(length / 4)', () => {
    assert.equal(estimateTextTokens('a'), 1);
    assert.equal(estimateTextTokens('abcd'), 1);
    assert.equal(estimateTextTokens('abcde'), 2);
    assert.equal(estimateTextTokens('a'.repeat(400)), 100);
  });
});

describe('estimateMessageTokens', () => {
  test('handles string content', () => {
    assert.equal(estimateMessageTokens({ content: 'hello world' }), Math.ceil('hello world'.length / 4));
  });

  test('handles array content', () => {
    // Phase 5 (NOT RUN): text parts count their text, not the JSON
    // envelope around them. 'hi' = 2 ASCII chars -> ceil(2/4) = 1.
    const msg = { content: [{ type: 'text', text: 'hi' }] };
    assert.equal(estimateMessageTokens(msg), 1);
  });

  test('adds tool_calls contribution', () => {
    const msg = { content: 'x', tool_calls: [{ id: '1', name: 'foo' }] };
    const expected = Math.ceil(('x' + JSON.stringify(msg.tool_calls)).length / 4);
    assert.equal(estimateMessageTokens(msg), expected);
  });

  test('handles empty message', () => {
    assert.equal(estimateMessageTokens({}), 0);
  });

  test('handles null content', () => {
    assert.equal(estimateMessageTokens({ content: null }), 0);
  });
});

describe('buildInputText', () => {
  test('joins string content with newlines', () => {
    const messages = [{ content: 'a' }, { content: 'b' }];
    assert.equal(buildInputText(messages), 'a\nb');
  });

  test('serializes array content', () => {
    // Phase 5 (NOT RUN): text parts contribute their text; image parts
    // an '[image]' marker, never base64.
    const messages = [{ content: [{ type: 'text', text: 'x' }] }];
    assert.equal(buildInputText(messages), 'x');
  });

  test('appends tool_calls to message text', () => {
    const messages = [{ content: 'hi', tool_calls: [{ id: '1' }] }];
    assert.equal(
      buildInputText(messages),
      'hi' + JSON.stringify(messages[0].tool_calls)
    );
  });

  test('returns empty string for empty message list', () => {
    assert.equal(buildInputText([]), '');
  });
});

describe('truncateMessagesToFit', () => {
  test('returns [] for empty input', () => {
    assert.deepEqual(truncateMessagesToFit([], 100), []);
  });

  test('returns all messages when under budget', () => {
    const messages = [{ content: 'a' }, { content: 'b' }];
    assert.deepEqual(truncateMessagesToFit(messages, 1000), messages);
  });

  test('always keeps first message even when over budget', () => {
    const messages = [
      { content: 'SYSTEM PROMPT' },
      { content: 'a'.repeat(100) },
      { content: 'b'.repeat(100) },
    ];
    const result = truncateMessagesToFit(messages, 40);
    assert.equal(result[0].content, 'SYSTEM PROMPT');
  });

  test('prefers recent messages over middle ones when truncating', () => {
    const messages = [
      { content: 'first' },
      { content: 'middle-older' },
      { content: 'middle-newer' },
      { content: 'last' },
    ];
    // estimateMessageTokens('first')=2, 'middle-older'=3, 'middle-newer'=3, 'last'=1
    // Budget 4 tokens: first(2) + last(1) = 3 ≤ 4; +middle-newer would be 6 > 4. Keep first+last.
    const result = truncateMessagesToFit(messages, 4);
    assert.deepEqual(
      result.map((m) => m.content),
      ['first', 'last']
    );
  });

  test('logs truncation events when provided a logger', () => {
    const messages = [
      { content: 'a'.repeat(40) },
      { content: 'b'.repeat(40) },
      { content: 'c'.repeat(40) },
    ];
    const logs: string[] = [];
    truncateMessagesToFit(messages, 5, (m) => logs.push(m));
    assert.ok(logs.some((m) => m.includes('Context overflow')));
    assert.ok(logs.some((m) => m.includes('Truncated')));
  });

  test('does not log when truncation is unnecessary', () => {
    const logs: string[] = [];
    truncateMessagesToFit([{ content: 'short' }], 100, (m) => logs.push(m));
    assert.equal(logs.length, 0);
  });
});

describe('calculateSafeMaxOutputTokens', () => {
  test('returns configured max when inputs are tiny', () => {
    const result = calculateSafeMaxOutputTokens({
      estimatedInputTokens: 10,
      toolsOverhead: 0,
      modelMaxContext: 32768,
      configuredMaxOutput: 2048,
    });
    assert.equal(result, 2048);
  });

  test('caps at remaining context when input is large', () => {
    const result = calculateSafeMaxOutputTokens({
      estimatedInputTokens: 30000,
      toolsOverhead: 0,
      modelMaxContext: 32768,
      configuredMaxOutput: 8192,
    });
    // 30000 * 1.2 = 36000, which is already > 32768 - 256 = 32512
    // So the calculation will go negative, and we hit the MIN_OUTPUT_TOKENS floor
    assert.equal(result, TOKEN_CONSTANTS.MIN_OUTPUT_TOKENS);
  });

  test('never returns less than MIN_OUTPUT_TOKENS', () => {
    const result = calculateSafeMaxOutputTokens({
      estimatedInputTokens: 100000,
      toolsOverhead: 5000,
      modelMaxContext: 4096,
      configuredMaxOutput: 1024,
    });
    assert.equal(result, TOKEN_CONSTANTS.MIN_OUTPUT_TOKENS);
  });

  test('includes tools overhead in the budget', () => {
    const withoutTools = calculateSafeMaxOutputTokens({
      estimatedInputTokens: 10000,
      toolsOverhead: 0,
      modelMaxContext: 16000,
      configuredMaxOutput: 4000,
    });
    const withTools = calculateSafeMaxOutputTokens({
      estimatedInputTokens: 10000,
      toolsOverhead: 2000,
      modelMaxContext: 16000,
      configuredMaxOutput: 4000,
    });
    assert.ok(withTools < withoutTools);
  });
});

describe('calculateMaxInputTokens', () => {
  test('reserves half the context for output when half is less than configured max', () => {
    const result = calculateMaxInputTokens({
      modelMaxContext: 10000,
      configuredMaxOutput: 8000,
      toolsSerializedLength: 0,
    });
    // desiredOutput = min(8000, 5000) = 5000
    // Expected = floor((10000 - 5000 - 256) / 1.2) = 3953
    assert.equal(result, 3953);
  });

  test('reserves configured output when less than half context', () => {
    const result = calculateMaxInputTokens({
      modelMaxContext: 32768,
      configuredMaxOutput: 2048,
      toolsSerializedLength: 0,
    });
    // desiredOutput = 2048; expected = floor((32768 - 2048 - 256) / 1.2) = 25386
    assert.equal(result, 25386);
  });

  test('subtracts tools overhead', () => {
    const baseline = calculateMaxInputTokens({
      modelMaxContext: 32768,
      configuredMaxOutput: 2048,
      toolsSerializedLength: 0,
    });
    const withTools = calculateMaxInputTokens({
      modelMaxContext: 32768,
      configuredMaxOutput: 2048,
      toolsSerializedLength: 4000,
    });
    assert.ok(withTools < baseline);
  });

  test('never returns a negative ceiling', () => {
    const result = calculateMaxInputTokens({
      modelMaxContext: 4096,
      configuredMaxOutput: 2048,
      toolsSerializedLength: 100000,
    });
    assert.equal(result, 0);
  });

  test('input at the ceiling still leaves room for the desired output (issue #74)', () => {
    // Reproduces issue #74: 163840-token context, ~27K tokens of tools,
    // long conversation. Previously the truncation gate ignored the 1.2x
    // overhead ratio on message input, so ~117K input tokens passed
    // untruncated, then calculateSafeMaxOutputTokens inflated the same
    // tokens by 1.2x, overflowed the context, and clamped max_tokens to 64.
    const modelMaxContext = 163840;
    const configuredMaxOutput = 4096;
    const toolsSerializedLength = 27431 * TOKEN_CONSTANTS.CHARS_PER_TOKEN;

    const maxInput = calculateMaxInputTokens({
      modelMaxContext,
      configuredMaxOutput,
      toolsSerializedLength,
    });

    // Simulate a conversation truncated to exactly the input ceiling.
    const safeOutput = calculateSafeMaxOutputTokens({
      estimatedInputTokens: maxInput,
      toolsOverhead: Math.ceil(toolsSerializedLength / TOKEN_CONSTANTS.CHARS_PER_TOKEN),
      modelMaxContext,
      configuredMaxOutput,
    });

    assert.equal(safeOutput, configuredMaxOutput);
  });
});

// Phase 5 tests below — written as text, NOT RUN (no execution on
// Muse's machine); run via the repo test suite.
describe('script-aware estimation (Phase 5, NOT RUN)', () => {
  test('Bengali counts ~1.5 chars/token, not char/4', () => {
    // 'বাংলা' = 5 code points -> ceil(5 / 1.5) = 4 (char/4 would say 2)
    assert.equal(estimateTextTokens('বাংলা'), 4);
    assert.ok(estimateTextTokens('বাংলা ভাষা') > estimateTextTokens('bangla bhasa'));
  });

  test('CJK counts ~1 token/char and emoji ~2 each', () => {
    assert.equal(estimateTextTokens('你好世界'), 4);
    assert.equal(estimateTextTokens('😀😀'), 4);
  });

  test('ASCII behaviour is unchanged', () => {
    assert.equal(estimateTextTokens('a'.repeat(400)), 100);
  });

  test('image parts charge the fixed allowance, never the base64 length', () => {
    const msg = {
      role: 'user',
      content: [
        { type: 'text', text: 'look' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,' + 'A'.repeat(100000) } },
      ],
    };
    // 800 allowance + 1 for 'look'
    assert.equal(estimateMessageTokens(msg), 801);
    assert.ok(!buildInputText([msg]).includes('AAAA'));
    assert.ok(buildInputText([msg]).includes('[image]'));
  });
});

describe('truncateMessagesToFit latest-user protection (Phase 5, NOT RUN)', () => {
  test('never drops the latest user message; truncates it head+tail instead', () => {
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'assistant', content: 'a'.repeat(400) },
      { role: 'user', content: 'HEAD' + 'x'.repeat(400) + 'TAIL' },
    ];
    const result = truncateMessagesToFit(messages, 50);
    const last = result[result.length - 1];
    assert.equal(last.role, 'user');
    assert.ok(String(last.content).startsWith('HEAD'));
    assert.ok(String(last.content).endsWith('TAIL'));
    assert.ok(String(last.content).includes('[truncated]'));
    assert.ok(estimateMessageTokens(last) <= 49);
  });

  test('a lone oversized user message is truncated, not dropped', () => {
    const result = truncateMessagesToFit(
      [{ role: 'user', content: 'y'.repeat(1000) }],
      20
    );
    assert.equal(result.length, 1);
    assert.ok(String(result[0].content).includes('[truncated]'));
  });
});
