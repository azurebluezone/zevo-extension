/**
 * Typed builder for OpenAI chat completion requests.
 *
 * Replaces the `Record<string, unknown>` + `as unknown as` cast pattern that
 * was previously in provider.ts — every field that ends up on the wire is
 * named and typed here, so the call site can't silently pass an extra field
 * that the server will ignore or reject.
 */

import { OpenAIChatCompletionRequest, OpenAIMessage, OpenAIToolDefinition } from './types';

export type { OpenAIToolDefinition } from './types';

export type ToolChoice = 'auto' | 'required' | 'none';

export interface ChatRequestOptions {
  model: string;
  messages: OpenAIMessage[];
  maxTokens: number;
  temperature: number;
  tools?: OpenAIToolDefinition[];
  toolChoice?: ToolChoice;
  parallelToolCalls?: boolean;
  /**
   * Free-form overrides merged in last (e.g. from VS Code modelOptions).
   * Reserved keys (`model`, `messages`, `max_tokens`, `tools`, and the
   * other typed/wire-controlled fields in RESERVED_EXTRA_OPTION_KEYS) and
   * `_`-prefixed keys are stripped: the typed fields above are the only
   * way to set them, so extra options can't swap the model/messages,
   * break the token budget, or inject tools past tool selection.
   */
  extraOptions?: Record<string, unknown>;
}

/** Wire fields extraOptions must never override; set via typed fields only. */
const RESERVED_EXTRA_OPTION_KEYS = new Set([
  'model', 'messages', 'max_tokens', 'tools',
  // Aliases / wire-controlled fields: max_completion_tokens would bypass
  // the token budget, stream/stream_options are set by the client, and
  // tool_choice/parallel_tool_calls/functions/function_call/n must come
  // from the typed fields (or not at all), never from free-form options.
  'max_completion_tokens', 'tool_choice', 'parallel_tool_calls',
  'stream', 'stream_options', 'functions', 'function_call', 'n',
]);

/**
 * Produce an OpenAIChatCompletionRequest ready to send to the inference server.
 * Tools-related fields are only included when `tools` is a non-empty array.
 */
export function buildChatRequest(options: ChatRequestOptions): OpenAIChatCompletionRequest {
  const request: OpenAIChatCompletionRequest = {
    model: options.model,
    messages: options.messages,
    max_tokens: options.maxTokens,
    temperature: options.temperature,
  };

  if (options.tools && options.tools.length > 0) {
    request.tools = options.tools;
    if (options.toolChoice !== undefined) {
      request.tool_choice = options.toolChoice;
    }
    if (options.parallelToolCalls !== undefined) {
      request.parallel_tool_calls = options.parallelToolCalls;
    }
  }

  if (options.extraOptions) {
    for (const [key, value] of Object.entries(options.extraOptions)) {
      if (!key.startsWith('_') && !RESERVED_EXTRA_OPTION_KEYS.has(key)) {
        request[key] = value;
      }
    }
  }

  return request;
}
