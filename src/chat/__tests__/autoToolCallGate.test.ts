// Written 2026-12-09. NOT executed on Muse machine (execution-risk constraint). Run on Sahon's machine.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { StreamChunk, StreamReporter, streamResponse } from '../responseStreamer';
import { detectToolCallsFromText, looksLikeToolCall } from '../autoToolCall';

interface ToolCallEvent {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

function makeReporter(): {
  reporter: StreamReporter;
  toolCalls: ToolCallEvent[];
  texts: string[];
} {
  const toolCalls: ToolCallEvent[] = [];
  const texts: string[] = [];
  const reporter: StreamReporter = {
    reportText: (text) => texts.push(text),
    reportThinking: () => undefined,
    reportThinkingDone: () => undefined,
    reportToolCall: (id, name, args) => toolCalls.push({ id, name, args }),
    reportUsage: () => undefined,
  };
  return { reporter, toolCalls, texts };
}

async function* iter(chunks: StreamChunk[]): AsyncIterable<StreamChunk> {
  for (const chunk of chunks) {
    yield chunk;
  }
}

const identityArgs = (tc: { arguments: string }): Record<string, unknown> => {
  try {
    return JSON.parse(tc.arguments) as Record<string, unknown>;
  } catch {
    return {};
  }
};

// Long enough (> 50 chars) to trigger the mid-stream detection check.
const TEXT_TOOL_CALL =
  '{"tool":"read_file","args":{"filePath":"src/some/long/path.ts"}}';

describe('text-embedded tool call gate', () => {
  test('off by default: text tool call is reported as text, never dispatched', async () => {
    const { reporter, toolCalls, texts } = makeReporter();
    const stats = await streamResponse({
      chunks: iter([{ content: TEXT_TOOL_CALL }]),
      reporter,
      isCancelled: () => false,
      resolveToolCallArgs: identityArgs,
      // textToolCallDetection omitted — must default to off.
    });
    assert.equal(toolCalls.length, 0);
    assert.equal(stats.totalToolCalls, 0);
    assert.equal(stats.autoToolCallsDetected, false);
    assert.equal(texts.join(''), TEXT_TOOL_CALL);
  });

  test('explicitly disabled: text tool call is never dispatched', async () => {
    const { reporter, toolCalls } = makeReporter();
    const stats = await streamResponse({
      chunks: iter([{ content: TEXT_TOOL_CALL }]),
      reporter,
      isCancelled: () => false,
      resolveToolCallArgs: identityArgs,
      textToolCallDetection: false,
    });
    assert.equal(toolCalls.length, 0);
    assert.equal(stats.totalToolCalls, 0);
    assert.equal(stats.autoToolCallsDetected, false);
  });

  test('detectToolCallsFromText and looksLikeToolCall are off without opt-in', () => {
    assert.deepEqual(detectToolCallsFromText(TEXT_TOOL_CALL), []);
    assert.deepEqual(detectToolCallsFromText(TEXT_TOOL_CALL, { enabled: false }), []);
    assert.equal(looksLikeToolCall(TEXT_TOOL_CALL), false);
    assert.equal(looksLikeToolCall(TEXT_TOOL_CALL, { enabled: false }), false);

    const detected = detectToolCallsFromText(TEXT_TOOL_CALL, { enabled: true });
    assert.equal(detected.length, 1);
    assert.equal(detected[0].name, 'read_file');
    assert.equal(looksLikeToolCall(TEXT_TOOL_CALL, { enabled: true }), true);
  });

  test('enabled: a valid text tool call is dispatched', async () => {
    const { reporter, toolCalls } = makeReporter();
    const stats = await streamResponse({
      chunks: iter([{ content: TEXT_TOOL_CALL }]),
      reporter,
      isCancelled: () => false,
      resolveToolCallArgs: identityArgs,
      textToolCallDetection: true,
    });
    assert.equal(toolCalls.length, 1);
    assert.equal(toolCalls[0].name, 'read_file');
    assert.deepEqual(toolCalls[0].args, { filePath: 'src/some/long/path.ts' });
    assert.equal(stats.totalToolCalls, 1);
    assert.equal(stats.autoToolCallsDetected, true);
  });

  test('enabled: tool JSON inside <think> is never dispatched, visible one is', async () => {
    const { reporter, toolCalls } = makeReporter();
    const stats = await streamResponse({
      chunks: iter([
        {
          content:
            '<think>{"tool":"delete_file","args":{"filePath":"secret.txt"}}</think>' +
            TEXT_TOOL_CALL,
        },
      ]),
      reporter,
      isCancelled: () => false,
      resolveToolCallArgs: identityArgs,
      textToolCallDetection: true,
    });
    assert.deepEqual(toolCalls.map((tc) => tc.name), ['read_file']);
    assert.equal(stats.totalToolCalls, 1);
  });

  test('enabled: tool JSON in reasoning_content is never dispatched', async () => {
    const { reporter, toolCalls } = makeReporter();
    const stats = await streamResponse({
      chunks: iter([
        { reasoning_content: TEXT_TOOL_CALL },
        { content: 'done' },
      ]),
      reporter,
      isCancelled: () => false,
      resolveToolCallArgs: identityArgs,
      textToolCallDetection: true,
    });
    assert.equal(toolCalls.length, 0);
    assert.equal(stats.totalToolCalls, 0);
    assert.equal(stats.autoToolCallsDetected, false);
  });

  test('enabled: cancellation before mid-stream dispatch prevents it', async () => {
    const { reporter, toolCalls } = makeReporter();
    let checks = 0;
    const stats = await streamResponse({
      chunks: iter([{ content: TEXT_TOOL_CALL }]),
      reporter,
      // First check (loop top) passes; cancelled by dispatch time.
      isCancelled: () => ++checks > 1,
      resolveToolCallArgs: identityArgs,
      textToolCallDetection: true,
    });
    assert.equal(toolCalls.length, 0);
    assert.equal(stats.totalToolCalls, 0);
    assert.equal(stats.autoToolCallsDetected, false);
  });

  test('enabled: cancellation before the final check prevents dispatch', async () => {
    const { reporter, toolCalls } = makeReporter();
    let checks = 0;
    // Short call (<= 50 chars) so only the end-of-stream check can fire it.
    const stats = await streamResponse({
      chunks: iter([{ content: '{"tool":"ping","args":{}}' }]),
      reporter,
      isCancelled: () => ++checks > 1,
      resolveToolCallArgs: identityArgs,
      textToolCallDetection: true,
    });
    assert.equal(toolCalls.length, 0);
    assert.equal(stats.totalToolCalls, 0);
    assert.equal(stats.autoToolCallsDetected, false);
  });

  test('enabled: text call duplicating an earlier native call is skipped', async () => {
    const { reporter, toolCalls } = makeReporter();
    const stats = await streamResponse({
      chunks: iter([
        {
          finished_tool_calls: [
            {
              id: 'native1',
              name: 'read_file',
              arguments: '{"filePath":"a.txt","recursive":true}',
            },
          ],
        },
        // Same name and arguments, different key order.
        { content: '{"tool":"read_file","args":{"recursive":true,"filePath":"a.txt"}}' },
      ]),
      reporter,
      isCancelled: () => false,
      resolveToolCallArgs: identityArgs,
      textToolCallDetection: true,
    });
    assert.equal(toolCalls.length, 1);
    assert.equal(toolCalls[0].id, 'native1');
    assert.equal(stats.totalToolCalls, 1);
  });

  test('enabled: native call duplicating an earlier text call is skipped', async () => {
    const { reporter, toolCalls } = makeReporter();
    const stats = await streamResponse({
      chunks: iter([
        { content: TEXT_TOOL_CALL },
        {
          finished_tool_calls: [
            {
              id: 'native1',
              name: 'read_file',
              arguments: '{"filePath":"src/some/long/path.ts"}',
            },
          ],
        },
      ]),
      reporter,
      isCancelled: () => false,
      resolveToolCallArgs: identityArgs,
      textToolCallDetection: true,
    });
    assert.equal(toolCalls.length, 1);
    assert.ok(toolCalls[0].id.startsWith('auto_'));
    assert.equal(stats.totalToolCalls, 1);
  });

  test('enabled: distinct text and native calls both dispatch', async () => {
    const { reporter, toolCalls } = makeReporter();
    const stats = await streamResponse({
      chunks: iter([
        {
          finished_tool_calls: [
            { id: 'native1', name: 'search', arguments: '{"q":"hi"}' },
          ],
        },
        { content: TEXT_TOOL_CALL },
      ]),
      reporter,
      isCancelled: () => false,
      resolveToolCallArgs: identityArgs,
      textToolCallDetection: true,
    });
    assert.deepEqual(toolCalls.map((tc) => tc.name), ['search', 'read_file']);
    assert.equal(stats.totalToolCalls, 2);
  });
});
