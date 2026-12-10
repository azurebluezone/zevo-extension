import * as vscode from 'vscode';
import { GatewayClient } from '../api/client';
import { OpenAIChatCompletionRequest, OpenAIMessage } from '../api/types';
import { selectCurrentTurnMessages } from '../chat/conversationWindow';
import { summarizeUserPromptForMemory } from '../chat/requestSummary';
import { buildChatRequest, OpenAIToolDefinition, ToolChoice } from '../api/requestBuilder';
import { GatewayConfig } from '../config/gatewayConfig';
import { buildSystemMessage } from '../mission/contextBuilder';
import { getAgentMode, getAgentPhase, resolveRequestPhase } from '../agent/agentPhase';
import { readWorkspacePhasePersona, resolvePhasePersona } from '../agent/phasePersona';
import { AgentPhase, isToolAllowed } from '../agent/toolPolicy';
import {
  builtinToolDefinitions,
  isBuiltinTool,
  summarizeBuiltinCall,
} from '../agent/builtinTools';
import { executeBuiltinTool } from '../agent/builtinExec';
import { PERSONA_CORE_VERSION, personaCoreHash } from '../agent/personaCore';
import { EvidenceGate, GatedStreamReporter } from '../mission/evidenceGate';
import { MissionContext } from '../mission/missionManager';
import { sanitizeMessages } from '../mission/promptSanitizer';
import { resolvePerModelOptions } from '../config/perModelOptions';
import { REQUEST_SAMPLER_KEYS } from '../discovery/types';
import {
  TOKEN_CONSTANTS,
  buildInputText,
  calculateMaxInputTokens,
  calculateSafeMaxOutputTokens,
  estimateMessageTokens,
  estimateTextTokens,
  truncateMessagesToFit,
} from '../chat/tokenBudget';
import { contentForLog, tryRepairJson } from '../chat/jsonRepair';
import {
  selectToolsForPhase,
  shouldDisableToolsForModel,
  tokenizeToolSelectionPrompt,
} from '../chat/toolSelection';
import { fillMissingRequiredProperties } from '../chat/toolSchema';
import {
  StreamChunk,
  StreamReporter,
  isEmptyStreamResult,
  streamResponse,
} from '../chat/responseStreamer';
import { friendlyModelName } from '../models/modelDisplay';
import { TokenUsage } from '../status/sessionStats';
import { ModelCatalog } from './modelCatalog';
import { convertAllMessages } from './vscodeParts';
import { handleChatError } from './notifications';

const DEFAULT_TEMPERATURE = 0.7;
const DEBUG_REQUEST_MAX_LOG_LENGTH = 2000;
const MAX_TOOL_ARGS_LOG_LENGTH = 1000;
const MAX_TOOL_DESCRIPTION_LOG_LENGTH = 100;

/**
 * Optimized tool selection tuning. The Copilot catalog can hand the provider
 * ~71 tools; several small/quantized servers return an EMPTY response when
 * they receive that many tool definitions on top of the Mission context
 * (~50K input tokens). We cut the list to the tools relevant to the user's
 * actual request — fewer tools, same capabilities, no empty replies.
 */
const MAX_TOOLS_PER_REQUEST = 12;
const MIN_TOOLS_PER_REQUEST = 4;

/**
 * How many internal tool rounds one chat request may run before the model
 * must answer. Each round is one backend call after the extension executed
 * the model's own tool calls (read/write/patch/grep/shell). Kept small so a
 * looping model cannot burn the context window.
 */
const MAX_INTERNAL_TOOL_ROUNDS = 6;

interface InternalToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

/**
 * Tools whose NAMES match these patterns are always kept regardless of
 * relevance — they cover the most common coding actions (edit, read, write,
 * run, search, workspace) so the model is never left without the basics.
 */
const CORE_TOOL_PATTERNS: RegExp[] = [
  /edit/i, /write/i, /read/i, /file/i, /terminal/i, /run/i,
  /search/i, /grep/i, /glob/i, /diagnostic/i, /workspace/i,
  /explain/i, /fix/i, /test/i, /review/i, /open/i, /select/i,
  /mission/i, /agent/i, /mcp/i, /memory/i, /ssot/i, /web/i,
  /browser/i, /directory/i, /list/i,
];

/**
 * Return the text of the LAST user message in the conversation — the part
 * that actually asks for something. Tool selection is scored against this
 * text, so the model only receives the tools it is likely to need.
 */
function extractUserPrompt(
  messages: readonly vscode.LanguageModelChatMessage[]
): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== vscode.LanguageModelChatMessageRole.User) {
      continue;
    }
    const parts = message.content;
    if (!Array.isArray(parts)) {
      return String((message as { content?: unknown }).content ?? '');
    }
    const text = parts
      .map((p) => {
        // Accept real instances and duck-typed text parts (a plain string
        // `value`). instanceof can fail when parts cross the RPC boundary;
        // without this the user prompt came back empty and tool selection
        // silently dropped every tool.
        if (p instanceof vscode.LanguageModelTextPart) {
          return (p as vscode.LanguageModelTextPart).value;
        }
        if (p && typeof p === 'object') {
          const value = (p as { value?: unknown }).value;
          if (typeof value === 'string') {
            return value;
          }
        }
        return '';
      })
      .join(' ')
      .trim();
    if (text) {
      return text;
    }
  }
  return '';
}

/** Return `value` when it's a finite number, else `undefined`. */
function pickNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** First line of a tool result, capped, for the chat status line. */
function firstLine(text: string): string {
  const line = text.split('\n')[0] ?? '';
  return line.length > 200 ? `${line.slice(0, 200)}...` : line;
}

/**
 * Forward the backend-discovered sampler params (see REQUEST_SAMPLER_KEYS —
 * excludes temperature, which is resolved explicitly, and context/seed) so
 * the server doesn't default an omitted value — notably `top_p`, which
 * Ollama's OpenAI endpoint otherwise fills with 1.0, overriding the
 * Modelfile.
 */
function discoveredSamplerOptions(
  discovered: Readonly<Record<string, number>> | undefined
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!discovered) { return out; }
  for (const key of REQUEST_SAMPLER_KEYS) {
    if (typeof discovered[key] === 'number') { out[key] = discovered[key]; }
  }
  return out;
}

/**
 * MIME type VS Code 1.120 watches for on `LanguageModelDataPart`s to extract
 * BYOK / language-model-provider token usage and feed it into the chat
 * context-window widget. See microsoft/vscode#315394.
 */
const USAGE_DATA_PART_MIME_TYPE = 'usage';

/**
 * Lifecycle event the status bar (and any other listener) consumes to render
 * live request state. Exactly one terminal event (`complete` or `error`)
 * follows every `start` event for the same request.
 */
export type RequestStateEvent =
  | { readonly kind: 'start'; readonly modelId: string; readonly modelName: string }
  | {
    readonly kind: 'complete';
    readonly modelId: string;
    readonly modelName: string;
    readonly usage?: TokenUsage;
  }
  | {
    readonly kind: 'error';
    readonly modelId: string;
    readonly modelName: string;
    readonly errorMessage: string;
  };

/**
 * Format a tool's description for the output channel: trim, truncate at
 * MAX_TOOL_DESCRIPTION_LOG_LENGTH characters, and only append `...` when an
 * actual truncation happened. Returns `'(none)'` when the tool didn't supply
 * a description at all.
 */
function formatToolDescription(description: string | undefined): string {
  if (!description) { return '(none)'; }
  if (description.length <= MAX_TOOL_DESCRIPTION_LOG_LENGTH) { return description; }
  return `${description.substring(0, MAX_TOOL_DESCRIPTION_LOG_LENGTH)}...`;
}

/**
 * Map a `LanguageModelChatToolMode` enum value to a human-readable label for
 * the output channel. The enum is numeric at runtime, so the raw `${toolMode}`
 * was rendering as `0` / `1` and looked like a stray index.
 */
function describeToolMode(toolMode: vscode.LanguageModelChatToolMode | undefined): string {
  if (toolMode === undefined) { return 'unset'; }
  if (toolMode === vscode.LanguageModelChatToolMode.Required) { return 'required'; }
  if (toolMode === vscode.LanguageModelChatToolMode.Auto) { return 'auto'; }
  return String(toolMode);
}

interface ChatRequestHandlerDeps {
  client: GatewayClient;
  catalog: ModelCatalog;
  getConfig: () => GatewayConfig;
  log: (message: string) => void;
  /** Fired on start / complete / error so the status bar renders live state. */
  onRequestState: (event: RequestStateEvent) => void;
  /** Capture a successful request in the session totals / status dialog. */
  onCompleted: (modelId: string, modelName: string, usage: TokenUsage | undefined) => void;
  /** Opens the extension's output channel (used by error prompts). */
  showOutput: () => void;
  /** Optional ZombieCoder context provider (local SSOT + prompt sanitizer). */
  getMissionContext?: () => MissionContext | undefined;
  /** Append a memory entry after successful chat request. */
  appendMemory?: (agent: string, summary: string) => void;
}

/**
 * Executes one chat request end-to-end: convert VS Code messages to the
 * OpenAI wire format, budget the context window, build and stream the
 * request, and transparently retry once when the server's context-overflow
 * error teaches us the model's real window (issue #55).
 *
 * Stateless between requests — all cross-request knowledge (learned context
 * sizes, cached model data) lives in the {@link ModelCatalog}.
 */
export class ChatRequestHandler {
  /** Last phase surfaced to the user, so the switch note is emitted once. */
  private lastReportedPhase?: AgentPhase;

  constructor(private readonly deps: ChatRequestHandlerDeps) { }

  /**
   * Phase 2 pipeline: strip the Microsoft/Copilot middleman system prompt
   * (dālāli) so the backend receives the user's actual conversation, then
   * prepend the ZombieCoder persona and extension-owned workspace context.
   *
   * `missionContext` is captured once per request by {@link handle} so the
   * .zombiecoder files are not re-read on every retry attempt.
   */
  private buildFinalMessages(
    rawMessages: OpenAIMessage[],
    missionContext: MissionContext | undefined,
    userPrompt: string,
    log: (message: string) => void,
    phasePersona?: string
  ): OpenAIMessage[] {
    const sanitized = sanitizeMessages(rawMessages, log);

    // Last-resort filter: drop any message that carries no usable content.
    // VS Code's Copilot Chat UI sometimes sends extra user messages with
    // empty/null content (hasContent=false in the log). The sanitizer may
    // not catch all of them (e.g. if the message arrives after conversion
    // with content: null which the sanitizer's hasContent check handles,
    // but content may also slip through as undefined or other falsy
    // values). This defensive pass guarantees no empty message reaches the
    // inference server, where it would confuse the model into returning an
    // empty response.
    const filtered = sanitized.filter((msg) => {
      // Preserve assistant messages with tool_calls even if content is null.
      // Dropping them orphanes subsequent role:tool messages, causing the
      // upstream error: "Messages with role 'tool' must be a response to a
      // preceding message with 'tool_calls'".
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        return true;
      }
      const content = msg.content;
      if (content === null || content === undefined) {
        log(`  [mission] Final filter: dropped null/undefined content (role=${msg.role})`);
        return false;
      }
      if (typeof content === 'string' && content.trim().length === 0) {
        log(`  [mission] Final filter: dropped empty string content (role=${msg.role})`);
        return false;
      }
      if (Array.isArray(content) && content.length === 0) {
        log(`  [mission] Final filter: dropped empty array content (role=${msg.role})`);
        return false;
      }
      return true;
    });

    if (filtered.length < sanitized.length) {
      log(`  [mission] Final filter removed ${sanitized.length - filtered.length} empty message(s)`);
    }

    // Phase 3 — Structural fix: ensure every role:tool message is preceded
    // by a role:assistant message with tool_calls.  Orphaned tool messages
    // cause the upstream error:
    //   "Messages with role 'tool' must be a response to a preceding message
    //    with 'tool_calls'"
    const validated: OpenAIMessage[] = [];
    let lastHadToolCalls = false;
    let orphanedTools = 0;
    for (const msg of filtered) {
      if (msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        lastHadToolCalls = true;
        validated.push(msg);
      } else if (msg.role === 'tool') {
        if (!lastHadToolCalls) {
          // Orphaned tool result — drop it to prevent upstream rejection.
          orphanedTools++;
          log(`  [mission] Dropped orphaned tool message (no preceding assistant with tool_calls)`);
          continue;
        }
        validated.push(msg);
        // Don't reset lastHadToolCalls — multiple tool results can follow
        // a single assistant message with multiple tool_calls.
      } else {
        // Non-tool message resets the context.
        if (msg.role === 'user' || msg.role === 'assistant') {
          lastHadToolCalls = false;
        }
        validated.push(msg);
      }
    }

    if (orphanedTools > 0) {
      log(`  [mission] Removed ${orphanedTools} orphaned tool message(s)`);
    }

    // The immutable persona core rides on every request, mission
    // context or not — buildSystemMessage always returns a message.
    // The active-phase block is appended so the model actually behaves
    // as Vampire or Zombie instead of reading one static persona.
    const systemMessage = buildSystemMessage(missionContext, {
      userPrompt,
      persona: phasePersona,
    });
    return [systemMessage, ...validated];
  }

  public async handle(
    model: vscode.LanguageModelChatInformation,
    messages: readonly vscode.LanguageModelChatMessage[],
    options: vscode.ProvideLanguageModelChatResponseOptions,
    progress: vscode.Progress<vscode.LanguageModelResponsePart>,
    token: vscode.CancellationToken
  ): Promise<void> {
    const { log, catalog } = this.deps;
    log(`Sending chat request to model: ${model.id}`);
    log(
      `Tool mode: ${describeToolMode(options.toolMode)}, Tools: ${options.tools?.length ?? 0}`
    );
    log(`Message count: ${messages.length}`);

    const modelName = friendlyModelName(model.id);
    this.deps.onRequestState({ kind: 'start', modelId: model.id, modelName });

    const config = this.deps.getConfig();
    // Capture the local project context once per request; the builder selects
    // only lines relevant to the latest user prompt.
    const missionContext = this.deps.getMissionContext?.();
    const userPrompt = extractUserPrompt(messages);
    // One phase per request: in auto mode the user's prompt decides
    // plan (read-only) vs build (write/shell); a phase pinned with the
    // 'Set Agent Phase' command wins. The same value gates the offered
    // catalog (buildToolsConfig) and every tool dispatch
    // (responseStreamer) for this request, so the two cannot disagree.
    const effectivePhase = resolveRequestPhase(userPrompt, {
      autoEnabled: config.autoAgentPhase,
    });
    // Workspace roots for the extension-owned tools. Only real file
    // folders are usable; an empty list makes builtin execution return a
    // clear error instead of touching an arbitrary directory.
    const workspaceRoots = (vscode.workspace.workspaceFolders ?? [])
      .filter((folder) => folder.uri.scheme === 'file')
      .map((folder) => folder.uri.fsPath);
    // The workspace copy of .zombiecoder/agent/<phase>.md is applied as
    // part of the phase persona, so those agent definitions are real
    // instead of inert files.
    const phasePersona = resolvePhasePersona(effectivePhase, {
      workspacePersona: readWorkspacePhasePersona(workspaceRoots, effectivePhase, log),
    });
    // Make the switch visible: one short note when the effective phase
    // changes, never on every turn.
    if (this.lastReportedPhase !== effectivePhase) {
      this.lastReportedPhase = effectivePhase;
      progress.report(
        new vscode.LanguageModelTextPart(
          effectivePhase === 'build'
            ? '\n[ZombieCoder] Zombie phase — build tools enabled.\n'
            : '\n[ZombieCoder] Vampire phase — read-only tools.\n'
        )
      );
    }
    // Once per request: which phase gates this request's tools, and
    // exactly which persona core the model received (version + hash).
    log(
      `[agent-phase] mode=${getAgentMode()} phase=${effectivePhase} ` +
      `auto=${config.autoAgentPhase} ` +
      `persona-core v${PERSONA_CORE_VERSION} sha256:${personaCoreHash()}`
    );
    const rawMessages = convertAllMessages(messages, config.enableImageInput, log);
    log(`Converted to ${rawMessages.length} raw OpenAI messages (before sanitizer)`);
    this.logMessageStructure(rawMessages, 'rawMessages', config.verboseLogging);
    const openAIMessages = this.buildFinalMessages(
      rawMessages,
      missionContext,
      userPrompt,
      log,
      phasePersona
    );
    const requestMessages = selectCurrentTurnMessages(openAIMessages);
    log(`Final: ${openAIMessages.length} OpenAI messages (after sanitizer + system msg)`);
    log(`Request history window: ${requestMessages.length}/${openAIMessages.length} messages (last 2 turns)`);
    this.logMessageStructure(openAIMessages, 'openAIMessages', config.verboseLogging);

    // The latest user request also determines which workspace context is sent.
    const configuredMaxOutput =
      model.maxOutputTokens || TOKEN_CONSTANTS.DEFAULT_OUTPUT_TOKENS;

    // Filter the tool catalog up-front so the token budget reflects what we
    // actually send on the wire. Otherwise the unfiltered Copilot tool catalog
    // (~93 tools, ~24K chars) would reserve context that gets thrown away by
    // buildToolsConfig() later — collapsing the user's prompt when tool
    // calling is disabled.
    //
    // Tool calling can be disabled for one transparent retry: many servers
    // fail to generate ANY output when handed 70+ tools, so when the model
    // returns an empty response we retry once without tools so the user still
    // gets an answer. `toolsEnabled` flips once, then stays off.
    let toolsEnabled = true;
    let retriedWithoutTools = false;

    // Withhold tools from models that don't support tool calling. A
    // backend-discovered toolsSupported capability wins when available;
    // the model-id substring heuristic (reasoning models like deepseek-r1)
    // is only the fallback when discovery said nothing, so a model that
    // reports "tools" in its Ollama capabilities keeps them even if its
    // id contains e.g. "r1".
    const discoveredToolsSupported = catalog.getDiscoveredToolsSupported(model.id);
    if (shouldDisableToolsForModel(model.id, discoveredToolsSupported)) {
      toolsEnabled = false;
      log(
        `Model ${model.id}: tools disabled ` +
        (discoveredToolsSupported === false
          ? '(backend reports no tool support)'
          : '(reasoning-style model id, no discovered capability)') +
        ', auto tool call detection enabled'
      );
    }

    // Once anything has been streamed to the chat view we can no longer
    // transparently re-issue the request without duplicating output, so track
    // whether the wrapped progress ever fired.
    let partsReported = false;
    const trackingProgress: vscode.Progress<vscode.LanguageModelResponsePart> = {
      report: (part) => {
        partsReported = true;
        progress.report(part);
      },
    };

    let capturedUsage: TokenUsage | undefined;

    // The whole budget → request → stream pipeline, resolved against the
    // model's current context size, so a corrected context can re-run it.
    const attempt = async (): Promise<void> => {
      const { tools: filteredTools, schemas: toolSchemas } = this.buildToolsConfig(
        config,
        options,
        toolsEnabled,
        userPrompt,
        effectivePhase
      );
      const toolsSerializedLength = filteredTools ? JSON.stringify(filteredTools).length : 0;
      const modelMaxContext = catalog.resolveModelMaxContext(model);
      const maxInputTokens = calculateMaxInputTokens({
        modelMaxContext,
        configuredMaxOutput,
        toolsSerializedLength,
      });

      const truncatedMessages = truncateMessagesToFit(requestMessages, maxInputTokens, log);
      if (truncatedMessages.length < requestMessages.length) {
        log(
          `WARNING: Truncated current turn from ${requestMessages.length} to ${truncatedMessages.length} messages to fit context limit`
        );
      }

      // Post-truncation structural repair: truncation can break the
      // assistant→tool pairing by keeping role:tool messages without their
      // preceding role:assistant(tool_calls).  Drop any orphaned tool results
      // to prevent: "Messages with role 'tool' must be a response to a
      // preceding message with 'tool_calls'".
      const finalMessages: OpenAIMessage[] = [];
      let truncHadToolCalls = false;
      let truncOrphans = 0;
      for (const msg of truncatedMessages) {
        if (msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
          truncHadToolCalls = true;
          finalMessages.push(msg);
        } else if (msg.role === 'tool') {
          if (!truncHadToolCalls) {
            truncOrphans++;
            continue;
          }
          finalMessages.push(msg);
        } else {
          if (msg.role === 'user' || msg.role === 'assistant') {
            truncHadToolCalls = false;
          }
          finalMessages.push(msg);
        }
      }
      if (truncOrphans > 0) {
        log(`  [mission] Removed ${truncOrphans} orphaned tool message(s) after truncation`);
      }

      const inputText = buildInputText(finalMessages);
      const toolsOverhead = Math.ceil(toolsSerializedLength / TOKEN_CONSTANTS.CHARS_PER_TOKEN);
      // Per-message estimate (Phase 5): script-aware, and image parts
      // charge the fixed allowance instead of their base64 length.
      // buildInputText above stays for the empty-response diagnostic.
      const estimatedInputTokens = finalMessages.reduce(
        (sum, msg) => sum + estimateMessageTokens(msg),
        0
      );
      const safeMaxOutputTokens = calculateSafeMaxOutputTokens({
        estimatedInputTokens,
        toolsOverhead,
        modelMaxContext,
        configuredMaxOutput,
      });

      log(
        `Token estimate: input=${estimatedInputTokens}, tools=${toolsOverhead}, model_context=${modelMaxContext}, chosen_max_tokens=${safeMaxOutputTokens}`
      );
      if (safeMaxOutputTokens <= TOKEN_CONSTANTS.MIN_OUTPUT_TOKENS) {
        log(
          `WARNING: max_tokens clamped to floor (${safeMaxOutputTokens}); input does not fit the context window even after truncation — responses will be cut off`
        );
      }

      const hasTools = filteredTools !== undefined && filteredTools.length > 0;

      // Sampler resolution, precedence high -> low:
      //   caller modelOptions > perModelOptions > extraModelOptions >
      //   backend-discovered params (e.g. Ollama Modelfile via /api/show) >
      //   agentTemperature / DEFAULT_TEMPERATURE fallback.
      // agentTemperature was previously applied unconditionally because
      // backend params were never discovered; it is now a genuine last-resort
      // fallback. Forwarding the discovered top_p also stops Ollama's OpenAI
      // endpoint defaulting an omitted top_p to 1.0.
      const perModel = resolvePerModelOptions(model.id, config.perModelOptions);
      const discovered = catalog.getDiscoveredParams(model.id);

      const configuredTemperature =
        pickNumber(options.modelOptions?.temperature) ??
        pickNumber(perModel.temperature) ??
        pickNumber(config.extraModelOptions?.temperature);
      const temperature =
        configuredTemperature ??
        pickNumber(discovered?.temperature) ??
        (hasTools ? config.agentTemperature : DEFAULT_TEMPERATURE);

      // Extension-owned tools are executed here, not by the host: a tool
      // call whose name is one of the builtins we offered is captured,
      // run with Node's fs/child_process, and its result is appended to
      // the conversation for the next round. Host tools still flow
      // through LanguageModelToolCallParts exactly as before.
      const offeredBuiltins = new Set(
        (filteredTools ?? [])
          .map((tool) => tool.function.name)
          .filter((name) => isBuiltinTool(name))
      );

      // When ZombieCoder context is active, wrap the stream reporter in
      // the evidence gate. This is log-only: text, thinking, and tool
      // calls all stream to the user immediately and unchanged; after
      // the stream ends the gate only logs whether the response carried
      // evidence markers. It never buffers, withholds, or replaces text.
      const innerReporter = this.createStreamReporter(trackingProgress, (usage) => {
        capturedUsage = usage;
      });
      const gate = missionContext ? new EvidenceGate() : undefined;
      const gatedReporter = gate
        ? new GatedStreamReporter(innerReporter, gate, log)
        : undefined;
      const baseReporter: StreamReporter = gatedReporter ?? innerReporter;

      // Conversation additions produced by executed builtin calls.
      const builtinMessages: OpenAIMessage[] = [];
      const executedCallKeys = new Set<string>();
      const toolAbort = new AbortController();
      const cancelListener = token.onCancellationRequested(() => toolAbort.abort());
      let hostCallReported = false;

      try {
        for (let round = 0; round <= MAX_INTERNAL_TOOL_ROUNDS; round++) {
          const conversation = builtinMessages.length > 0
            ? [...finalMessages, ...builtinMessages]
            : finalMessages;

          const requestOptions = buildChatRequest({
            model: model.id,
            messages: conversation,
            maxTokens: safeMaxOutputTokens,
            temperature,
            tools: filteredTools,
            toolChoice: hasTools ? this.mapToolChoice(options.toolMode) : undefined,
            parallelToolCalls: hasTools ? config.parallelToolCalling : undefined,
            extraOptions: {
              ...discoveredSamplerOptions(discovered),
              ...config.extraModelOptions,
              ...perModel,
              ...options.modelOptions,
            },
          });

          if (round === 0) {
            if (hasTools) {
              log(
                `Sending ${filteredTools.length} tools to model (parallel: ${config.parallelToolCalling})`
              );
            }
            this.logRequest(config, requestOptions);
          } else {
            log(
              `[builtin-tools] round ${round + 1}: replaying with ${builtinMessages.length} extra message(s)`
            );
          }

          const internalCalls: InternalToolCall[] = [];
          hostCallReported = false;
          // Capture builtin calls before they reach the host reporter; any
          // other tool call is a host tool and is reported unchanged.
          const captureReporter: StreamReporter = {
            reportText: (text) => baseReporter.reportText(text),
            reportThinking: (text) => baseReporter.reportThinking(text),
            reportThinkingDone: () => baseReporter.reportThinkingDone(),
            reportUsage: (usage) => baseReporter.reportUsage(usage),
            reportToolCall: (id, name, args) => {
              if (offeredBuiltins.has(name)) {
                internalCalls.push({ id, name, args });
                return;
              }
              hostCallReported = true;
              baseReporter.reportToolCall(id, name, args);
            },
          };

          const chunks = this.deps.client.streamChatCompletion(requestOptions, token);
          const stats = await streamResponse({
            chunks: chunks as AsyncIterable<StreamChunk>,
            reporter: captureReporter,
            isCancelled: () => token.isCancellationRequested,
            resolveToolCallArgs: (toolCall) => this.resolveToolCallArgs(toolCall, toolSchemas),
            textToolCallDetection: config.enableTextToolCallDetection,
            // Phase gate at dispatch: even a tool the model invents (not
            // in the offered catalog) is blocked in plan phase. The phase is
            // the same one resolved for this request above, so the catalog
            // and the dispatch gate can never disagree.
            agentPhase: effectivePhase,
            onToolDenied: (toolName, phase) =>
              log(`[agent-phase] Tool "${toolName}" blocked in ${phase} phase; not dispatched`),
          });

          log(
            `Completed round ${round + 1}: ${stats.totalContentLength} chars, ` +
            `${stats.totalTextParts} text parts, ${stats.totalToolCalls} tool calls`
          );

          if (internalCalls.length === 0) {
            if (round === 0 && isEmptyStreamResult(stats)) {
              const toolCount = filteredTools?.length ?? 0;
              if (toolCount > 0 && !retriedWithoutTools && !partsReported) {
                retriedWithoutTools = true;
                toolsEnabled = false;
                log(
                  'WARNING: Empty response with tool calling enabled — retrying once WITHOUT tools so the model can still answer.'
                );
                await attempt();
                return;
              }
              this.handleEmptyResponse(model, inputText, requestMessages.length, toolCount, trackingProgress);
            }
            break;
          }

          if (token.isCancellationRequested) {
            break;
          }

          // Record the assistant's tool calls, then the results, so the
          // next round sees a well-formed tool conversation.
          const callList = internalCalls.map((call, index) => ({
            id: call.id || `zc_${round}_${index}`,
            type: 'function',
            function: {
              name: call.name,
              arguments: JSON.stringify(call.args),
            },
          }));
          builtinMessages.push({ role: 'assistant', content: '', tool_calls: callList });

          for (const call of internalCalls) {
            const callKey = `${call.name}\u0000${JSON.stringify(call.args)}`;
            if (executedCallKeys.has(callKey)) {
              builtinMessages.push({
                role: 'tool',
                tool_call_id: call.id,
                content: 'Skipped: this exact call already ran in this request. Use the earlier result.',
              });
              continue;
            }
            executedCallKeys.add(callKey);

            baseReporter.reportText(
              `\n[ZombieCoder] ${call.name}: ${summarizeBuiltinCall(call.name, call.args)}\n`
            );
            const result = await executeBuiltinTool(call.name, call.args, {
              roots: workspaceRoots,
              signal: toolAbort.signal,
            });
            log(
              `[builtin-tools] ${call.name} -> ${result.ok ? 'ok' : 'error'} ` +
              `(${result.content.length} chars)`
            );
            baseReporter.reportText(
              result.ok ? '  ok\n' : `  ${firstLine(result.content)}\n`
            );
            builtinMessages.push({
              role: 'tool',
              tool_call_id: call.id,
              content: result.content,
            });
          }

          if (hostCallReported) {
            // The host will execute its own tool and send a follow-up
            // request, which re-plans from the returned result.
            log('[builtin-tools] host tool call reported; stopping the internal loop.');
            break;
          }

          if (round === MAX_INTERNAL_TOOL_ROUNDS) {
            baseReporter.reportText(
              '\n[ZombieCoder] internal tool round limit reached; answering with the results so far.\n'
            );
          }
        }
      } finally {
        cancelListener.dispose();
      }

      // Evidence checks are advisory and never delay or replace response text.
      gatedReporter?.flush();
    };

    try {
      try {
        await attempt();
      } catch (error) {
        // Context-overflow errors carry the server's real context size
        // (issue #55: llama-server router mode reports nothing up-front, so
        // the first request can overshoot). Learn it and, if nothing has been
        // streamed to the chat view yet, transparently retry once with the
        // corrected budget.
        if (
          !catalog.learnContextSizeFromError(model, error) ||
          partsReported ||
          token.isCancellationRequested
        ) {
          throw error;
        }
        log('Retrying chat request with corrected context size...');
        await attempt();
      }
      this.deps.onCompleted(model.id, modelName, capturedUsage);
      this.deps.onRequestState({
        kind: 'complete',
        modelId: model.id,
        modelName,
        usage: capturedUsage,
      });

      // Auto-append memory entry after successful chat request
      // This ensures memory.json is populated even when the model can't call tools
      if (this.deps.appendMemory) {
        const summary = summarizeUserPromptForMemory(userPrompt);
        if (summary) {
          this.deps.appendMemory(modelName, summary);
        }
      }
    } catch (error) {
      this.deps.onRequestState({
        kind: 'error',
        modelId: model.id,
        modelName,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      handleChatError(error, log, this.deps.showOutput);
    }
  }

  // ---------- tool config + stream adapters ----------

  private mapToolChoice(toolMode: vscode.LanguageModelChatToolMode | undefined): ToolChoice | undefined {
    switch (toolMode) {
      case vscode.LanguageModelChatToolMode.Required:
        return 'required';
      case vscode.LanguageModelChatToolMode.Auto:
        return 'auto';
      default:
        return undefined;
    }
  }

  /**
   * Optimized tool selection — cut the Copilot catalog (often ~71 tools, ~50K
   * input tokens with the Mission context) down to the tools actually relevant
   * to the user's request:
   *   1. deduplicate by name (MCP tools can collide with Copilot built-ins),
   *   2. score each tool by keyword overlap between the user prompt and the
   *      tool's name + description (name matches score higher; Bengali
   *      keywords map to English equivalents in tokenizeToolSelectionPrompt),
   *   3. score-first with reserved slots (Phase 5): the top half of the cap
   *      goes to the best-scoring tools core or not, then core
   *      editing/search/terminal tools fill the rest,
   *   4. cap at MAX_TOOLS_PER_REQUEST (still far below the raw catalog).
   *
   * Plan phase (Vampire) gets that capped list. Build phase (Zombie) skips
   * the cap and gets the whole deduplicated, phase-allowed catalog — all
   * tool access is the point of build. Sending every tool can make some
   * small/quantized servers return an EMPTY response, so the caller still
   * has the existing empty-response retry.
   */
  private selectTools(
    tools: readonly vscode.LanguageModelChatTool[],
    userPrompt: string,
    phase: AgentPhase
  ): vscode.LanguageModelChatTool[] {
    // 1) Deduplicate by name (keep the first occurrence).
    const seen = new Set<string>();
    const unique: vscode.LanguageModelChatTool[] = [];
    for (const tool of tools) {
      if (!tool.name || seen.has(tool.name)) { continue; }
      seen.add(tool.name);
      unique.push(tool);
    }
    if (unique.length <= MIN_TOOLS_PER_REQUEST) {
      return unique;
    }

    // 2) Significant tokens from the user's latest message (Unicode-aware,
    // so a Bengali prompt yields relevance tokens too).
    const tokens = tokenizeToolSelectionPrompt(userPrompt);

    // 3) Score-first with reserved slots, then core fill, capped in plan;
    // full catalog in build. (Both live in chat/toolSelection so they are
    // unit-testable.)
    const cap = Math.max(
      MIN_TOOLS_PER_REQUEST,
      Math.min(MAX_TOOLS_PER_REQUEST, unique.length)
    );
    return selectToolsForPhase(
      unique,
      tokens,
      (tool) => CORE_TOOL_PATTERNS.some((p) => p.test(tool.name)),
      cap,
      phase
    );
  }

  private buildToolsConfig(
    config: GatewayConfig,
    options: vscode.ProvideLanguageModelChatResponseOptions,
    toolsEnabledOverride = true,
    userPrompt = '',
    phase: AgentPhase = getAgentPhase()
  ): {
    tools: OpenAIToolDefinition[] | undefined;
    schemas: Map<string, Record<string, unknown> | undefined>;
  } {
    const schemas = new Map<string, Record<string, unknown> | undefined>();
    const hostTools = options.tools ?? [];
    // Extension-owned tools, offered next to the host catalog so a chat
    // mode that provides no write/terminal tool still lets build work.
    // The same phase allowlist applies (plan gets read/list/grep only).
    // Log why they are missing, so a real session can prove the cause
    // instead of guessing at an empty tool list.
    if (!this.builtinToolsAvailable(config)) {
      const reasons: string[] = [];
      if (!config.enableBuiltinTools) {
        reasons.push('enableBuiltinTools=false');
      }
      if (!vscode.workspace.isTrusted) {
        reasons.push('workspace not trusted');
      }
      if (!(vscode.workspace.workspaceFolders ?? []).some((folder) => folder.uri.scheme === 'file')) {
        reasons.push('no file workspace folder');
      }
      this.deps.log(
        `[builtin-tools] extension tools OFF: ${reasons.join('; ') || 'unavailable'}`
      );
    }
    const builtinTools = this.builtinToolsAvailable(config) ? builtinToolDefinitions(phase) : [];
    for (const definition of builtinTools) {
      schemas.set(
        definition.function.name,
        definition.function.parameters as Record<string, unknown> | undefined
      );
    }
    if (
      !toolsEnabledOverride ||
      !config.enableToolCalling ||
      (hostTools.length === 0 && builtinTools.length === 0)
    ) {
      return { tools: undefined, schemas };
    }

    // Phase allowlist, applied to the catalog before relevance
    // selection: in plan phase (Vampire) write/shell/unknown tools are
    // not even offered to the model, and in build phase (Zombie)
    // everything except the always-denied catastrophic set is offered.
    // This binds every tool VS Code hands this provider in options.tools —
    // Copilot built-ins and MCP tools alike — because this extension
    // controls both the tool definitions sent to the backend and the
    // LanguageModelToolCallParts reported back (gated again in
    // responseStreamer). Limit, stated plainly: tools invoked through
    // a different provider/model or another MCP client never pass
    // through here and cannot be bound by this extension.
    const phaseAllowed = hostTools.filter((tool) => isToolAllowed(phase, tool.name));
    if (phaseAllowed.length < hostTools.length) {
      this.deps.log(
        `[agent-phase] ${phase} phase: withheld ${hostTools.length - phaseAllowed.length} ` +
        `of ${hostTools.length} host tools from the model (allowlist)`
      );
    }
    if (phaseAllowed.length === 0 && builtinTools.length === 0) {
      return { tools: undefined, schemas };
    }

    // Optimized tool selection: relevance-scored, deduplicated, capped in
    // plan; the full allowlisted catalog in build (all tool access).
    const selected = this.selectTools(phaseAllowed, userPrompt, phase);
    if (selected.length < phaseAllowed.length) {
      this.deps.log(
        `Optimized tool selection: ${phaseAllowed.length} → ${selected.length} tools ` +
        `(dropped ${phaseAllowed.length - selected.length} irrelevant for request)`
      );
    }

    const tools: OpenAIToolDefinition[] = selected.map((tool) => {
      this.deps.log(`Tool: ${tool.name}`);
      // Descriptions and schema property names are catalog content; log
      // them verbatim only under verbose logging, counts by default.
      if (config.verboseLogging) {
        this.deps.log(`  Description: ${formatToolDescription(tool.description)}`);
      }

      const schema = tool.inputSchema as Record<string, unknown> | undefined;
      schemas.set(tool.name, schema);

      if (schema?.required && Array.isArray(schema.required)) {
        this.deps.log(
          config.verboseLogging
            ? `  Required properties: ${(schema.required as string[]).join(', ')}`
            : `  Required properties: ${schema.required.length}`
        );
      }

      return {
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      };
    });

    // Builtins are never relevance-capped: they are the fallback that makes
    // build work when the host catalog has nothing useful.
    for (const definition of builtinTools) {
      this.deps.log(`Tool: ${definition.function.name} (extension-provided)`);
      tools.push(definition);
    }

    return { tools, schemas };
  }

  /** Extension tools need a trusted workspace with a real folder. */
  private builtinToolsAvailable(config: GatewayConfig): boolean {
    if (!config.enableBuiltinTools || !vscode.workspace.isTrusted) {
      return false;
    }
    return (vscode.workspace.workspaceFolders ?? []).some(
      (folder) => folder.uri.scheme === 'file'
    );
  }

  /**
   * Parse and patch tool call arguments before reporting them upstream.
   * The schemas map is per-request so concurrent chat requests can't clobber
   * each other's tool definitions.
   */
  private resolveToolCallArgs(
    toolCall: { id: string; name: string; arguments: string },
    toolSchemas: Map<string, Record<string, unknown> | undefined>
  ): Record<string, unknown> {
    const { log } = this.deps;
    // Tool arguments can carry file contents or credentials: verbatim only
    // under verbose logging, lengths/counts by default.
    const verboseLogging = this.deps.getConfig().verboseLogging;
    log(`\n=== TOOL CALL RECEIVED ===`);
    log(`  ID: ${toolCall.id}`);
    log(`  Name: ${toolCall.name}`);
    log(
      `  Raw arguments: ${contentForLog(toolCall.arguments, verboseLogging, MAX_TOOL_ARGS_LOG_LENGTH)}`
    );

    let args = tryRepairJson(toolCall.arguments, log, verboseLogging) as Record<string, unknown> | null;

    if (args === null) {
      log(`  ERROR: Failed to parse tool call arguments`);
      log(`  Full arguments: ${contentForLog(toolCall.arguments, verboseLogging)}`);
      args = {};
    } else {
      const argKeys = Object.keys(args);
      log(
        verboseLogging
          ? `  Parsed argument keys: ${argKeys.length > 0 ? argKeys.join(', ') : '(none)'}`
          : `  Parsed arguments: ${argKeys.length} key(s)`
      );
    }

    const toolSchema = toolSchemas.get(toolCall.name);
    if (toolSchema) {
      args = fillMissingRequiredProperties(args, toolSchema, log);
    }

    log(`=== END TOOL CALL ===\n`);
    return args;
  }

  private createStreamReporter(
    progress: vscode.Progress<vscode.LanguageModelResponsePart>,
    onUsage?: (usage: TokenUsage) => void
  ): StreamReporter {
    // LanguageModelThinkingPart is not on every host build (Phase 5):
    // feature-detect the constructor instead of assuming it, and fall
    // back to a plain text part so reasoning is shown, not crashed on.
    const thinkingPartCtor = (vscode as { LanguageModelThinkingPart?: unknown })
      .LanguageModelThinkingPart;
    const hasThinkingPart = typeof thinkingPartCtor === 'function';
    return {
      reportText: (text) => progress.report(new vscode.LanguageModelTextPart(text)),
      reportThinking: (text) => progress.report(
        hasThinkingPart
          ? new vscode.LanguageModelThinkingPart(text)
          : new vscode.LanguageModelTextPart(text)
      ),
      reportThinkingDone: () => {
        if (hasThinkingPart) {
          progress.report(
            new vscode.LanguageModelThinkingPart('', '', { vscode_reasoning_done: true })
          );
        }
      },
      reportToolCall: (id, name, args) =>
        progress.report(new vscode.LanguageModelToolCallPart(id, name, args)),
      reportUsage: (usage) => {
        // VS Code 1.120 picks up token usage emitted as a LanguageModelDataPart
        // with the literal mime type `usage` (see microsoft/vscode#315394).
        // The shape mirrors OpenAI's `usage` object. Surfacing it here makes
        // the chat view's context-window widget render real numbers instead
        // of `0%` for gateway models (issue #24).
        this.deps.log(
          `Usage: prompt=${usage.prompt_tokens}, completion=${usage.completion_tokens}, total=${usage.total_tokens}`
        );
        onUsage?.({
          prompt: usage.prompt_tokens,
          completion: usage.completion_tokens,
          total: usage.total_tokens,
        });
        const payload = new TextEncoder().encode(JSON.stringify(usage));
        progress.report(new vscode.LanguageModelDataPart(payload, USAGE_DATA_PART_MIME_TYPE));
      },
    };
  }

  // ---------- logging / error helpers ----------

  private logMessageStructure(
    openAIMessages: readonly OpenAIMessage[],
    label: string = 'messages',
    verboseLogging = false
  ): void {
    this.deps.log(`  [${label}] (${openAIMessages.length} messages)`);
    for (let i = 0; i < openAIMessages.length; i++) {
      const msg = openAIMessages[i];
      const toolCallId = typeof msg.tool_call_id === 'string' ? msg.tool_call_id : 'none';
      let hasContent: boolean;
      let contentPreview: string;
      if (typeof msg.content === 'string') {
        hasContent = msg.content.length > 0;
        // Message text is previewed only under verbose logging; by default
        // the log carries the length, not the content.
        contentPreview = !hasContent
          ? '(empty)'
          : verboseLogging
            ? `"${msg.content.substring(0, 80)}${msg.content.length > 80 ? '…' : ''}"`
            : contentForLog(msg.content, false);
      } else if (Array.isArray(msg.content)) {
        hasContent = msg.content.length > 0;
        contentPreview = hasContent ? `[${msg.content.length} parts]` : '(empty array)';
      } else if (msg.content === null) {
        hasContent = false;
        contentPreview = '(null)';
      } else if (msg.content === undefined) {
        hasContent = false;
        contentPreview = '(undefined)';
      } else {
        hasContent = true;
        contentPreview = `(${typeof msg.content})`;
      }
      const hasToolCalls = Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0;
      this.deps.log(
        `    Message ${i + 1}: role=${msg.role}, hasContent=${hasContent}, content=${contentPreview}, hasToolCalls=${hasToolCalls}, toolCallId=${toolCallId}`
      );
    }
  }

  private logRequest(config: GatewayConfig, request: OpenAIChatCompletionRequest): void {
    if (!config.verboseLogging) {
      // By default log only the non-content envelope so user conversation
      // data (file contents, tool args, credentials pasted into chat) is
      // not captured in logs they may share for support.
      const toolCount = Array.isArray(request.tools) ? request.tools.length : 0;
      this.deps.log(
        `Request: model=${request.model}, messages=${request.messages.length}, tools=${toolCount}, max_tokens=${request.max_tokens}, temperature=${request.temperature}`
      );
      return;
    }
    const debugRequest = JSON.stringify(request, null, 2);
    this.deps.log(
      debugRequest.length > DEBUG_REQUEST_MAX_LOG_LENGTH
        ? `Request (truncated): ${debugRequest.substring(0, DEBUG_REQUEST_MAX_LOG_LENGTH)}...`
        : `Request: ${debugRequest}`
    );
  }

  private handleEmptyResponse(
    model: vscode.LanguageModelChatInformation,
    inputText: string,
    messageCount: number,
    toolCount: number,
    progress: vscode.Progress<vscode.LanguageModelResponsePart>
  ): void {
    const { log } = this.deps;
    const inputTokenCount = estimateTextTokens(inputText);
    const modelMaxContext = this.deps.catalog.resolveModelMaxContext(model);

    log(`WARNING: Model returned empty response with no tool calls.`);
    log(`  Input tokens estimated: ${inputTokenCount}`);
    log(`  Messages in conversation: ${messageCount}`);
    log(`  Tools provided: ${toolCount}`);

    const errorHint =
      toolCount > 0
        ? `The model returned an empty response. This typically indicates the model failed to generate valid output with tool calling enabled. Check the inference server logs for errors.`
        : `The model returned an empty response. Check the inference server logs for details.`;

    log(`  Issue: ${errorHint}`);

    const errorMessage =
      `I was unable to generate a response. ${errorHint}\n\n` +
      `Diagnostic info:\n- Model: ${model.id}\n- Tools provided: ${toolCount}\n` +
      `- Estimated input tokens: ${inputTokenCount}\n- Context limit: ${modelMaxContext}\n\n` +
      `Check the "ZombieCoder" output panel for detailed logs.`;

    progress.report(new vscode.LanguageModelTextPart(errorMessage));
  }
}
