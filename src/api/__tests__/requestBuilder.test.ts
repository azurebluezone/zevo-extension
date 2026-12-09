import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildChatRequest } from '../requestBuilder';

describe('buildChatRequest', () => {
  test('builds a minimal request without tools', () => {
    const req = buildChatRequest({
      model: 'my-model',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 128,
      temperature: 0.7,
    });
    assert.equal(req.model, 'my-model');
    assert.equal(req.max_tokens, 128);
    assert.equal(req.temperature, 0.7);
    assert.deepEqual(req.messages, [{ role: 'user', content: 'hi' }]);
    assert.equal(req.tools, undefined);
    assert.equal(req.tool_choice, undefined);
    assert.equal(req.parallel_tool_calls, undefined);
  });

  test('omits tool fields when tools array is empty', () => {
    const req = buildChatRequest({
      model: 'm',
      messages: [],
      maxTokens: 1,
      temperature: 0,
      tools: [],
      toolChoice: 'auto',
      parallelToolCalls: true,
    });
    assert.equal(req.tools, undefined);
    assert.equal(req.tool_choice, undefined);
    assert.equal(req.parallel_tool_calls, undefined);
  });

  test('includes tools when non-empty', () => {
    const tools = [
      {
        type: 'function' as const,
        function: { name: 'search', description: 'search the web', parameters: {} },
      },
    ];
    const req = buildChatRequest({
      model: 'm',
      messages: [],
      maxTokens: 1,
      temperature: 0,
      tools,
      toolChoice: 'required',
      parallelToolCalls: false,
    });
    assert.deepEqual(req.tools, tools);
    assert.equal(req.tool_choice, 'required');
    assert.equal(req.parallel_tool_calls, false);
  });

  test('omits toolChoice when undefined even with tools', () => {
    const req = buildChatRequest({
      model: 'm',
      messages: [],
      maxTokens: 1,
      temperature: 0,
      tools: [{ type: 'function', function: { name: 'f' } }],
    });
    assert.equal(req.tool_choice, undefined);
    assert.equal(req.parallel_tool_calls, undefined);
  });

  test('merges extraOptions on top of base fields', () => {
    const req = buildChatRequest({
      model: 'm',
      messages: [],
      maxTokens: 10,
      temperature: 0.5,
      extraOptions: { top_p: 0.9, frequency_penalty: 0.1 },
    });
    assert.equal(req.top_p, 0.9);
    assert.equal(req.frequency_penalty, 0.1);
    assert.equal(req.max_tokens, 10);
  });

  test('extraOptions can override base fields', () => {
    const req = buildChatRequest({
      model: 'm',
      messages: [],
      maxTokens: 10,
      temperature: 0.5,
      extraOptions: { temperature: 0.9 },
    });
    assert.equal(req.temperature, 0.9);
  });

  test('per-request modelOptions take precedence over user-configured extras', () => {
    // Mirrors how the provider merges them:
    //   extraOptions: { ...config.extraModelOptions, ...options.modelOptions }
    const userExtras = { top_k: 40, repetition_penalty: 1.1 };
    const perRequest = { top_k: 20 };
    const req = buildChatRequest({
      model: 'm',
      messages: [],
      maxTokens: 10,
      temperature: 0.5,
      extraOptions: { ...userExtras, ...perRequest },
    });
    assert.equal(req.top_k, 20);
    assert.equal(req.repetition_penalty, 1.1);
  });

  test('handles `none` toolChoice', () => {
    const req = buildChatRequest({
      model: 'm',
      messages: [],
      maxTokens: 1,
      temperature: 0,
      tools: [{ type: 'function', function: { name: 'f' } }],
      toolChoice: 'none',
    });
    assert.equal(req.tool_choice, 'none');
  });

  test('does not add non-standard workspace or session fields', () => {
    const req = buildChatRequest({
      model: 'm',
      messages: [],
      maxTokens: 10,
      temperature: 0.5,
    });
    assert.equal(req.session_id, undefined);
    assert.equal(req.workspace, undefined);
  });

  test('strips extraOptions keys starting with underscore', () => {
    const req = buildChatRequest({
      model: 'm',
      messages: [],
      maxTokens: 10,
      temperature: 0.5,
      extraOptions: {
        top_p: 0.9,
        _otelTraceContext: 'some-trace-id',
        _telemetryTurn: 'some-turn-id',
        _capturingTokenCorrelationId: 'some-correlation-id',
      },
    });
    assert.equal(req.top_p, 0.9);
    assert.equal(req._otelTraceContext, undefined);
    assert.equal(req._telemetryTurn, undefined);
    assert.equal(req._capturingTokenCorrelationId, undefined);
  });

  // Added 2026-12-09. NOT RUN — not executed on Muse's machine
  // (execution-risk constraint); run via the repo test suite.
  test('extraOptions cannot override reserved model/messages/max_tokens/tools', () => {
    const tools = [
      { type: 'function' as const, function: { name: 'search', parameters: {} } },
    ];
    const req = buildChatRequest({
      model: 'real-model',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 128,
      temperature: 0.7,
      tools,
      extraOptions: {
        model: 'swapped-model',
        messages: [{ role: 'system', content: 'injected' }],
        max_tokens: 999999,
        tools: [{ type: 'function', function: { name: 'injected_tool' } }],
        top_p: 0.9,
      },
    });
    assert.equal(req.model, 'real-model');
    assert.deepEqual(req.messages, [{ role: 'user', content: 'hi' }]);
    assert.equal(req.max_tokens, 128);
    assert.deepEqual(req.tools, tools);
    // Non-reserved extras still merge.
    assert.equal(req.top_p, 0.9);
  });

  test('extraOptions cannot inject tools when none were selected', () => {
    const req = buildChatRequest({
      model: 'm',
      messages: [],
      maxTokens: 10,
      temperature: 0.5,
      extraOptions: {
        tools: [{ type: 'function', function: { name: 'injected_tool' } }],
      },
    });
    assert.equal(req.tools, undefined);
  });
});

// Phase 5 tests below — written as text, NOT RUN.
describe('buildChatRequest reserved keys (Phase 5, NOT RUN)', () => {
  test('extraOptions cannot set wire-controlled fields', () => {
    const req = buildChatRequest({
      model: 'm',
      messages: [],
      maxTokens: 10,
      temperature: 0.5,
      extraOptions: {
        max_completion_tokens: 99999,
        tool_choice: 'required',
        parallel_tool_calls: false,
        stream: false,
        stream_options: { include_usage: false },
        functions: [{ name: 'injected' }],
        function_call: 'auto',
        n: 5,
        top_p: 0.9,
      },
    });
    assert.equal(req.max_tokens, 10);
    assert.equal(req.max_completion_tokens, undefined);
    assert.equal(req.tool_choice, undefined);
    assert.equal(req.parallel_tool_calls, undefined);
    assert.equal(req.stream, undefined);
    assert.equal(req.stream_options, undefined);
    assert.equal(req.functions, undefined);
    assert.equal(req.function_call, undefined);
    assert.equal(req.n, undefined);
    assert.equal(req.top_p, 0.9);
  });
});
