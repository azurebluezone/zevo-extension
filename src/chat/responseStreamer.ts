/**
 * Stream processor for OpenAI-compatible SSE chat completion chunks.
 *
 * Owns the ThinkingParser and the book-keeping around `reasoning_content`
 * fields, `<thinking>` tags, and force-closed thinking blocks. Reports
 * results through a {@link StreamReporter} interface rather than talking
 * to VS Code directly, so it can be exercised by unit tests with a fake
 * reporter.
 */

import { ThinkingParser, ThinkingChunk } from './thinking';
import { OpenAIUsage } from '../api/types';
import {
  DetectedToolCall,
  detectToolCallsFromText,
  looksLikeToolCall,
  toolCallDedupeKey,
} from './autoToolCall';
import { getAgentPhase } from '../agent/agentPhase';
import { AgentPhase, isToolAllowed } from '../agent/toolPolicy';

export interface StreamReporter {
  reportText(text: string): void;
  reportThinking(text: string): void;
  reportThinkingDone(): void;
  reportToolCall(id: string, name: string, args: Record<string, unknown>): void;
  /**
   * Report a usage frame from the inference server. Called at most once per
   * stream — the OpenAI convention is to emit a trailing chunk with totals
   * after the last delta. Wired to VS Code's chat context-window widget via
   * a `LanguageModelDataPart` (issue #24).
   */
  reportUsage(usage: OpenAIUsage): void;
}

export interface StreamChunk {
  content?: string;
  reasoning_content?: string;
  finished_tool_calls?: Array<{ id: string; name: string; arguments: string }>;
  usage?: OpenAIUsage;
  /** Terminal finish_reason ('length', 'content_filter', …), Phase 5. */
  finish_reason?: string;
  /** Model refusal text fragment, Phase 5. */
  refusal?: string;
}

export interface StreamStats {
  /** Number of content characters observed across all chunks. */
  totalContentLength: number;
  totalToolCalls: number;
  totalTextParts: number;
  hadThinking: boolean;
  thinkingForceClosed: boolean;
  /**
   * True once a usage frame has been dispatched to the reporter. Internal
   * book-keeping to dedupe re-emitted totals from chatty servers; optional
   * so callers constructing `StreamStats` for `isEmptyStreamResult` checks
   * don't need to pass it.
   */
  reportedUsage?: boolean;
  /**
   * True when tool calls were detected from the model's text response
   * (auto tool call detection). Indicates the model output JSON tool calls
   * in its text rather than using the native tools API.
   */
  autoToolCallsDetected?: boolean;
  /** Tool calls blocked by the phase allowlist and never dispatched. */
  deniedToolCalls?: number;
  /** A length/content_filter/refusal note was already shown this stream. */
  terminalNoteShown?: boolean;
}

export interface StreamResponseParams {
  chunks: AsyncIterable<StreamChunk>;
  reporter: StreamReporter;
  /** Called before reading each chunk; return true to stop early. */
  isCancelled: () => boolean;
  /**
   * Called with each finished tool call. The callback is responsible for
   * JSON-repairing the arguments and filling any missing required properties
   * from the tool's schema.
   */
  resolveToolCallArgs: (toolCall: { id: string; name: string; arguments: string }) => Record<string, unknown>;
  /**
   * Opt-in for detecting tool calls embedded in the model's visible text
   * (e.g. `{"tool": "read_file", "args": {...}}`) and dispatching them for
   * execution. Default false: model text is untrusted, so text-embedded
   * calls are never scanned for or executed unless the caller explicitly
   * enables this. Even when enabled, reasoning/thinking content is never
   * scanned, nothing is dispatched after cancellation, and a text call
   * that duplicates a native tool call in the same response is skipped.
   */
  textToolCallDetection?: boolean;
  /**
   * Agent phase for the tool allowlist gate. Defaults to the module
   * state in agent/agentPhase.ts, which defaults to 'plan' (Vampire,
   * read-only) — so a caller that forgets this still gets the safe
   * phase. Every tool call, native or text-detected, is checked with
   * isToolAllowed() before dispatch; a denied call is never reported
   * to the reporter (VS Code/Copilot never sees it, so it cannot run).
   */
  agentPhase?: AgentPhase;
  /** Called for each tool call the phase allowlist blocks. */
  onToolDenied?: (toolName: string, phase: AgentPhase) => void;
}

const FORCE_CLOSED_THINKING_FALLBACK =
  '*(The model ran out of output tokens while thinking and could not produce a response. ' +
  'Try increasing the context length or max output tokens in LM Studio, ' +
  'or disable thinking for this model.)*';

/**
 * Dispatch a single ThinkingParser piece to the reporter, updating stats.
 *
 * `allowForceClose` is true only when flushing the parser at end-of-stream —
 * an 'E' piece mid-stream is just a normal end-of-thinking marker, while an
 * 'E' piece at flush time indicates the stream truncated mid-think block.
 */
function reportParserPiece(
  piece: ThinkingChunk,
  reporter: StreamReporter,
  stats: StreamStats,
  allowForceClose: boolean,
  onVisibleText?: (text: string) => void
): void {
  if (piece.t === 'T') {
    stats.hadThinking = true;
    reporter.reportThinking(piece.c);
    return;
  }
  if (piece.t === 'E') {
    if (allowForceClose) {
      stats.thinkingForceClosed = true;
    }
    reporter.reportThinkingDone();
    return;
  }
  if (piece.c) {
    stats.totalTextParts++;
    reporter.reportText(piece.c);
    // Only visible text is offered to the text tool-call scanner;
    // thinking pieces above never reach it.
    onVisibleText?.(piece.c);
  }
}

/**
 * Dedupe bookkeeping for one response. `native` holds keys of native tool
 * calls already dispatched, `text` holds keys of text-detected calls
 * already dispatched. A call whose key is in the other set is a duplicate
 * of an already-executed call and must not fire again. Identical native
 * calls are not deduped against each other — the model may legitimately
 * repeat a native call.
 */
interface ToolCallDedupe {
  native: Set<string>;
  text: Set<string>;
}

/**
 * Process a single stream chunk, updating stats and dispatching events
 * through the reporter.
 * @returns updated inReasoningField flag.
 */
function processStreamChunk(
  chunk: StreamChunk,
  parser: ThinkingParser,
  reporter: StreamReporter,
  stats: StreamStats,
  inReasoningField: boolean,
  resolveToolCallArgs: StreamResponseParams['resolveToolCallArgs'],
  dedupe: ToolCallDedupe,
  isDispatchAllowed: (toolName: string) => boolean,
  onVisibleText?: (text: string) => void
): boolean {
  if (chunk.reasoning_content) {
    stats.hadThinking = true;
    inReasoningField = true;
    // Reasoning content is reported as thinking only; it is never passed
    // to the text tool-call scanner.
    reporter.reportThinking(chunk.reasoning_content);
  }

  if (chunk.content) {
    if (inReasoningField) {
      inReasoningField = false;
      reporter.reportThinkingDone();
    }
    stats.totalContentLength += chunk.content.length;
    for (const piece of parser.process(chunk.content)) {
      reportParserPiece(piece, reporter, stats, false, onVisibleText);
    }
  }

  if (chunk.finished_tool_calls?.length) {
    for (const toolCall of chunk.finished_tool_calls) {
      // Phase allowlist gate, before argument resolution or dispatch:
      // in plan phase a write/shell/unknown tool never reaches VS Code.
      if (!isDispatchAllowed(toolCall.name)) {
        continue;
      }
      const args = resolveToolCallArgs(toolCall);
      const key = toolCallDedupeKey(toolCall.name, args);
      if (dedupe.text.has(key)) {
        // The same call was already dispatched from the model's text;
        // executing the native copy too would run it twice.
        continue;
      }
      dedupe.native.add(key);
      stats.totalToolCalls++;
      reporter.reportToolCall(toolCall.id, toolCall.name, args);
    }
  }

  // Refusal / cutoff surfacing (Phase 5): never let length,
  // content_filter, or a refusal look like a clean completion. One
  // Bengali note per stream; refusal text itself is shown verbatim.
  if (chunk.refusal) {
    if (!stats.terminalNoteShown) {
      stats.terminalNoteShown = true;
      stats.totalTextParts++;
      reporter.reportText('\n[ZombieCoder] মডেল এই অনুরোধে সাড়া দিতে অস্বীকার করেছে (refusal): ');
    }
    stats.totalContentLength += chunk.refusal.length;
    stats.totalTextParts++;
    reporter.reportText(chunk.refusal);
  }
  if (
    (chunk.finish_reason === 'length' || chunk.finish_reason === 'content_filter') &&
    !stats.terminalNoteShown
  ) {
    stats.terminalNoteShown = true;
    stats.totalTextParts++;
    reporter.reportText(
      chunk.finish_reason === 'length'
        ? '\n[ZombieCoder] উত্তরটা টোকেন সীমায় কেটে গেছে (finish_reason=length) — পুরোটা আসেনি, চালিয়ে যেতে বলুন।\n'
        : '\n[ZombieCoder] সার্ভারের content filter উত্তরের বাকিটা আটকে দিয়েছে (finish_reason=content_filter)।\n'
    );
  }

  if (chunk.usage && !stats.reportedUsage) {
    // Latch on the first usage frame; some servers re-emit the same totals
    // across the trailing few chunks. Reporting twice would briefly double
    // VS Code's running context-window count before settling.
    stats.reportedUsage = true;
    reporter.reportUsage(chunk.usage);
  }

  return inReasoningField;
}

/**
 * Consume an async stream of chat completion chunks, dispatching pieces to
 * the reporter as they arrive. Returns aggregate stats that the caller can
 * use to decide whether the response was empty and needs an error fallback.
 *
 * Auto Tool Call Detection (opt-in, off by default): only when
 * `params.textToolCallDetection` is exactly `true` does this function scan
 * the model's visible text for JSON tool calls (e.g.,
 * `{"tool": "read_file", "args": {...}}`) and report them as tool calls,
 * for models that don't natively support the `tools` parameter. Reasoning
 * content (`reasoning_content` and `<think>`/`<thinking>` blocks) is never
 * scanned, nothing is dispatched after cancellation, and text calls that
 * duplicate a native tool call in the same response are skipped.
 */
export async function streamResponse(params: StreamResponseParams): Promise<StreamStats> {
  const { chunks, reporter, isCancelled, resolveToolCallArgs } = params;
  const textDetectionEnabled = params.textToolCallDetection === true;

  const stats: StreamStats = {
    totalContentLength: 0,
    totalToolCalls: 0,
    totalTextParts: 0,
    hadThinking: false,
    thinkingForceClosed: false,
    reportedUsage: false,
    autoToolCallsDetected: false,
    deniedToolCalls: 0,
  };

  const parser = new ThinkingParser();
  let inReasoningField = false;
  const dedupe: ToolCallDedupe = { native: new Set(), text: new Set() };

  // Phase allowlist gate for every dispatch path in this stream
  // (native finished_tool_calls and text-detected calls alike). A
  // denied tool is not dispatched, is reported via onToolDenied for
  // logging, and gets one user-visible note per tool name per stream
  // so the block is never silent.
  const phase: AgentPhase = params.agentPhase ?? getAgentPhase();
  const deniedNoted = new Set<string>();
  const isDispatchAllowed = (toolName: string): boolean => {
    if (isToolAllowed(phase, toolName)) {
      return true;
    }
    stats.deniedToolCalls = (stats.deniedToolCalls ?? 0) + 1;
    params.onToolDenied?.(toolName, phase);
    if (!deniedNoted.has(toolName)) {
      deniedNoted.add(toolName);
      stats.totalTextParts++;
      reporter.reportText(
        `\n[ZombieCoder] Tool "${toolName}" blocked in ${phase} phase ` +
        (phase === 'plan'
          ? '(Vampire, read-only). Ask for the change directly to enter build (Zombie), ' +
            "or pin a phase via 'ZombieCoder: Set Agent Phase'.\n"
          : '(always-denied operation; run it by hand if truly wanted).\n')
      );
    }
    return false;
  };

  // Visible-text buffer for auto tool call detection. Only populated when
  // detection is enabled, and only with visible text pieces — reasoning
  // content never enters it, so it can never be scanned for tool calls.
  let visibleTextBuffer = '';
  let autoToolCallsDispatched = false;
  const onVisibleText = textDetectionEnabled
    ? (text: string): void => { visibleTextBuffer += text; }
    : undefined;

  // Dispatch text-detected tool calls, applying the cancellation and
  // dedupe gates immediately before each dispatch.
  const dispatchDetectedToolCalls = (detected: DetectedToolCall[]): void => {
    for (const tc of detected) {
      if (isCancelled()) {
        return;
      }
      if (!isDispatchAllowed(tc.name)) {
        continue;
      }
      const args = resolveToolCallArgs({
        id: tc.id,
        name: tc.name,
        arguments: JSON.stringify(tc.arguments),
      });
      const key = toolCallDedupeKey(tc.name, args);
      if (dedupe.native.has(key) || dedupe.text.has(key)) {
        // Same name + arguments already executed in this response (as a
        // native call, or an earlier text-detected call). Skip the copy.
        continue;
      }
      if (isCancelled()) {
        return;
      }
      dedupe.text.add(key);
      autoToolCallsDispatched = true;
      stats.autoToolCallsDetected = true;
      stats.totalToolCalls++;
      reporter.reportToolCall(tc.id, tc.name, args);
    }
  };

  for await (const chunk of chunks) {
    if (isCancelled()) {
      break;
    }
    inReasoningField = processStreamChunk(
      chunk, parser, reporter, stats, inReasoningField, resolveToolCallArgs,
      dedupe, isDispatchAllowed, onVisibleText
    );

    // Mid-stream check for text-embedded tool calls (opt-in only).
    if (
      textDetectionEnabled &&
      !autoToolCallsDispatched &&
      visibleTextBuffer.length > 50 &&
      looksLikeToolCall(visibleTextBuffer, { enabled: true })
    ) {
      dispatchDetectedToolCalls(
        detectToolCallsFromText(visibleTextBuffer, { enabled: true })
      );
    }
  }

  // Flush any remaining buffered content. 'E' pieces here signal that the
  // stream ended mid-think block.
  for (const piece of parser.flush()) {
    reportParserPiece(piece, reporter, stats, true, onVisibleText);
  }

  // Final check for auto tool calls in the complete visible text. Skipped
  // entirely when detection is off or the request was cancelled — a
  // cancelled response must never dispatch tool calls on the way out.
  if (
    textDetectionEnabled &&
    !autoToolCallsDispatched &&
    visibleTextBuffer.length > 0 &&
    !isCancelled()
  ) {
    dispatchDetectedToolCalls(
      detectToolCallsFromText(visibleTextBuffer, { enabled: true })
    );
  }

  if (inReasoningField) {
    reporter.reportThinkingDone();
  }

  // If the model spent all its output budget inside a thinking block and
  // produced no visible text or tool calls, emit a fallback message so the
  // Copilot Chat UI has something to render.
  if (stats.thinkingForceClosed && stats.totalTextParts === 0 && stats.totalToolCalls === 0) {
    reporter.reportText(FORCE_CLOSED_THINKING_FALLBACK);
  }

  return stats;
}

/**
 * Determine whether a completed stream should be treated as empty (and thus
 * needs an error fallback message). A stream with thinking content but no
 * visible output is still "empty" from the user's perspective only if the
 * thinking block was force-closed.
 */
export function isEmptyStreamResult(stats: StreamStats): boolean {
  return (
    stats.totalContentLength === 0 &&
    stats.totalToolCalls === 0 &&
    !stats.hadThinking &&
    !stats.thinkingForceClosed
  );
}
