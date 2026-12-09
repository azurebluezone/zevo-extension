/**
 * Token accounting utilities.
 *
 * Token estimates are rough — there is no real tokenizer here, only a
 * script-aware character weighting (Phase 5): ASCII at ~4 chars/token,
 * Bengali/Indic at ~1.5 chars/token, CJK at ~1 token/char, emoji at
 * ~2 tokens each. The old flat char/4 badly UNDERCOUNTED Bengali (the
 * primary chat language here): a Bengali prompt estimated at a quarter
 * of its real size passed the truncation gate and then overflowed the
 * server context. Still an approximation — any single count may be off
 * by ~25% — but no longer biased by script.
 */

export const TOKEN_CONSTANTS = {
  DEFAULT_CONTEXT_TOKENS: 8192,
  DEFAULT_OUTPUT_TOKENS: 2048,
  FALLBACK_OUTPUT_TOKENS: 4096,
  MIN_OUTPUT_TOKENS: 64,
  CONTEXT_BUFFER_TOKENS: 256,
  ADJUST_TOKEN_BUFFER: 256,
  INPUT_OVERHEAD_RATIO: 1.2,
  CHARS_PER_TOKEN: 4,
} as const;

export type TokenLogger = (message: string) => void;

const NOOP_LOGGER: TokenLogger = () => {
  /* no-op */
};

/**
 * Minimal message shape needed for token estimation. Intentionally structural
 * so callers can pass OpenAI wire-format messages without a type cast.
 */
export interface TokenEstimableMessage {
  role?: string;
  content?: string | object | null;
  tool_calls?: unknown;
}

/**
 * Fixed token allowance per image part. Matches the overhead reserved in
 * provider/vscodeParts countMessageTokens. The base64 payload itself is
 * NEVER serialized for estimation — a single screenshot would otherwise
 * count as hundreds of thousands of "tokens" and truncate everything.
 */
export const IMAGE_TOKEN_ALLOWANCE = 800;

/** Un-ceiled script-aware weight of a text string, in tokens. */
function weightedTextTokens(text: string): number {
  let weight = 0;
  for (const char of text) {
    const cp = char.codePointAt(0) ?? 0;
    if (cp < 0x80) {
      weight += 1 / TOKEN_CONSTANTS.CHARS_PER_TOKEN; // ASCII ~4 chars/token
    } else if (cp === 0x200d || cp === 0xfe0f) {
      // ZWJ / variation selector: joins the previous glyph, no own token.
    } else if (cp >= 0x0900 && cp <= 0x0dff) {
      weight += 1 / 1.5; // Indic scripts incl. Bengali (0980–09FF) ~1.5 chars/token
    } else if (
      (cp >= 0x2e80 && cp <= 0x9fff) || // CJK radicals/ideographs
      (cp >= 0xf900 && cp <= 0xfaff) || // CJK compatibility ideographs
      (cp >= 0xac00 && cp <= 0xd7af) || // Hangul syllables
      (cp >= 0x3040 && cp <= 0x30ff) || // Hiragana/Katakana
      cp >= 0x20000 // CJK ext B+
    ) {
      weight += 1; // CJK ~1 token/char
    } else if (
      (cp >= 0x1f000 && cp <= 0x1faff) || // emoji planes
      (cp >= 0x2600 && cp <= 0x27bf) // misc symbols / dingbats
    ) {
      weight += 2; // emoji ~2 tokens each
    } else {
      weight += 0.5; // other scripts (Arabic, Cyrillic, Latin ext…) ~2 chars/token
    }
  }
  return weight;
}

/**
 * Estimate token count for a text string, script-aware (see file header).
 */
export function estimateTextTokens(text: string): number {
  return Math.ceil(weightedTextTokens(text));
}

/** True for an OpenAI-style image content part (any of the known shapes). */
function isImagePart(part: Record<string, unknown>): boolean {
  return (
    part.type === 'image_url' ||
    part.type === 'image' ||
    part.type === 'input_image' ||
    'image_url' in part
  );
}

/**
 * Un-ceiled token weight of message content. Text parts count their text;
 * image parts count the fixed allowance and their base64 is never touched;
 * unknown parts are serialized with long string values (base64-shaped)
 * replaced, so an unrecognized payload can't explode the estimate either.
 */
function weightedContentTokens(content: TokenEstimableMessage['content']): number {
  if (typeof content === 'string') {
    return weightedTextTokens(content);
  }
  if (!content) {
    return 0;
  }
  if (Array.isArray(content)) {
    let weight = 0;
    for (const part of content as unknown[]) {
      if (part && typeof part === 'object') {
        const record = part as Record<string, unknown>;
        if (isImagePart(record)) {
          weight += IMAGE_TOKEN_ALLOWANCE;
        } else if (typeof record.text === 'string') {
          weight += weightedTextTokens(record.text);
        } else {
          weight += weightedTextTokens(safeStringify(record));
        }
      } else if (typeof part === 'string') {
        weight += weightedTextTokens(part);
      }
    }
    return weight;
  }
  return weightedTextTokens(safeStringify(content));
}

/**
 * JSON.stringify with base64-shaped payloads elided: long strings under
 * data/image_url/url keys. Other long strings (tool-call arguments, file
 * contents) are real input and keep counting.
 */
function safeStringify(value: unknown): string {
  return JSON.stringify(value, (key, val: unknown) =>
    typeof val === 'string' && val.length > 512 &&
    (key === 'data' || key === 'image_url' || key === 'url')
      ? `[${val.length} chars elided]`
      : val
  ) ?? '';
}

/**
 * Estimate tokens for an OpenAI-format message, including tool_calls if present.
 */
export function estimateMessageTokens(message: TokenEstimableMessage): number {
  let weight = weightedContentTokens(message.content);
  if (message.tool_calls) {
    weight += weightedTextTokens(safeStringify(message.tool_calls));
  }
  return Math.ceil(weight);
}

/** Text of one content value for {@link buildInputText}; images become a marker. */
function contentToText(content: TokenEstimableMessage['content']): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!content) {
    return '';
  }
  if (Array.isArray(content)) {
    return (content as unknown[])
      .map((part) => {
        if (part && typeof part === 'object') {
          const record = part as Record<string, unknown>;
          if (isImagePart(record)) { return '[image]'; }
          if (typeof record.text === 'string') { return record.text; }
          return safeStringify(record);
        }
        return typeof part === 'string' ? part : '';
      })
      .join('\n');
  }
  return safeStringify(content);
}

/**
 * Concatenate all message text into a single string, mirroring what we'd send
 * on the wire. Image parts contribute only an `[image]` marker — never
 * base64 — so this is safe to log/measure; for token accounting prefer
 * {@link estimateMessageTokens}, which charges the image allowance.
 */
export function buildInputText(messages: readonly TokenEstimableMessage[]): string {
  return messages
    .map((m) => {
      let text = contentToText(m.content);
      if (m.tool_calls) {
        text += safeStringify(m.tool_calls);
      }
      return text;
    })
    .join('\n');
}

const TRUNCATED_MARKER = '\n[truncated]\n';

/**
 * Head+tail truncate a text to fit `budgetTokens` (estimated), keeping
 * the start (the ask) and the end (often the actual question/error)
 * with a `[truncated]` marker between. Returns the marker alone when
 * the budget cannot hold anything more.
 */
function truncateTextToFit(text: string, budgetTokens: number): string {
  if (estimateTextTokens(text) <= budgetTokens) {
    return text;
  }
  const markerTokens = estimateTextTokens(TRUNCATED_MARKER);
  if (budgetTokens <= markerTokens) {
    return TRUNCATED_MARKER.trim();
  }
  // Scale the kept character count by the text's own tokens/char ratio
  // (script-aware), then shrink until the estimate actually fits.
  const totalTokens = estimateTextTokens(text);
  let keepChars = Math.max(
    0,
    Math.floor((text.length * (budgetTokens - markerTokens)) / Math.max(1, totalTokens))
  );
  const build = (keep: number): string => {
    const headChars = Math.ceil(keep * 0.6);
    const tailChars = keep - headChars;
    return text.slice(0, headChars) + TRUNCATED_MARKER +
      (tailChars > 0 ? text.slice(text.length - tailChars) : '');
  };
  let truncated = build(keepChars);
  while (keepChars > 0 && estimateTextTokens(truncated) > budgetTokens) {
    keepChars = Math.floor(keepChars * 0.9);
    truncated = build(keepChars);
  }
  return truncated;
}

/**
 * Copy of `message` with its content truncated to fit `budgetTokens`.
 * String content is head+tail truncated; array content keeps image
 * parts (fixed allowance) and truncates text parts into what remains.
 */
function truncateMessageToFit<T extends TokenEstimableMessage>(
  message: T,
  budgetTokens: number
): T {
  if (typeof message.content === 'string') {
    return { ...message, content: truncateTextToFit(message.content, budgetTokens) };
  }
  if (Array.isArray(message.content)) {
    const parts = message.content as unknown[];
    const imageCount = parts.filter(
      (p) => p && typeof p === 'object' && isImagePart(p as Record<string, unknown>)
    ).length;
    let remaining = budgetTokens - imageCount * IMAGE_TOKEN_ALLOWANCE;
    const newParts = parts.map((part) => {
      if (part && typeof part === 'object') {
        const record = part as Record<string, unknown>;
        if (isImagePart(record)) { return part; }
        if (typeof record.text === 'string') {
          const text = truncateTextToFit(record.text, Math.max(0, remaining));
          remaining -= estimateTextTokens(text);
          return { ...record, text };
        }
      }
      return part;
    });
    return { ...message, content: newParts };
  }
  return message;
}

/**
 * Truncate messages to fit within `maxTokens`.
 *
 * Strategy: always keep the first message (typically the system prompt),
 * NEVER drop the latest user message (Phase 5 — the old backwards fill
 * could drop it when it alone exceeded the remaining budget, sending a
 * request with no actual ask), and fill the space between with as many
 * trailing messages as fit, working backwards. If the latest user
 * message alone is too big for what remains after the first message,
 * its content is head+tail truncated with a `[truncated]` marker
 * instead of being dropped.
 */
export function truncateMessagesToFit<T extends TokenEstimableMessage>(
  messages: readonly T[],
  maxTokens: number,
  log: TokenLogger = NOOP_LOGGER
): T[] {
  if (messages.length === 0) {
    return [];
  }

  let totalTokens = 0;
  const messageTokens: number[] = [];
  for (const msg of messages) {
    const tokens = estimateMessageTokens(msg);
    messageTokens.push(tokens);
    totalTokens += tokens;
  }

  if (totalTokens <= maxTokens) {
    return [...messages];
  }

  log(`Context overflow: ${totalTokens} tokens > ${maxTokens} limit. Truncating...`);

  // Latest user message is protected. Role-less callers (unit tests,
  // plain arrays) protect the last message; role-ful input with no user
  // message protects nothing extra.
  let protectedIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') { protectedIndex = i; break; }
  }
  if (protectedIndex === -1 && messages.every((m) => m.role === undefined)) {
    protectedIndex = messages.length - 1;
  }

  // Kept messages with their original index, sorted back into order at
  // the end (the protected message may sit anywhere, including index 0).
  const kept: Array<{ index: number; message: T }> = [];
  let usedTokens = 0;

  if (protectedIndex !== 0) {
    kept.push({ index: 0, message: messages[0] });
    usedTokens = messageTokens[0];
  }

  if (protectedIndex >= 0) {
    const budgetForProtected = maxTokens - usedTokens;
    let protectedMessage = messages[protectedIndex];
    if (messageTokens[protectedIndex] > budgetForProtected) {
      protectedMessage = truncateMessageToFit(
        messages[protectedIndex],
        Math.max(0, budgetForProtected)
      );
      log(
        `Latest user message truncated to fit: ~${messageTokens[protectedIndex]} -> ` +
        `~${estimateMessageTokens(protectedMessage)} tokens (head+tail, [truncated] marker)`
      );
    }
    kept.push({ index: protectedIndex, message: protectedMessage });
    usedTokens += estimateMessageTokens(protectedMessage);
  }

  for (let i = messages.length - 1; i > 0; i--) {
    if (i === protectedIndex) { continue; }
    const msgTokens = messageTokens[i];
    if (usedTokens + msgTokens <= maxTokens) {
      kept.push({ index: i, message: messages[i] });
      usedTokens += msgTokens;
    } else {
      break;
    }
  }

  const result = kept.sort((a, b) => a.index - b.index).map((entry) => entry.message);
  log(`Truncated: kept ${result.length}/${messages.length} messages, ~${usedTokens} tokens`);
  return result;
}

export interface SafeOutputTokensParams {
  estimatedInputTokens: number;
  toolsOverhead: number;
  modelMaxContext: number;
  configuredMaxOutput: number;
}

/**
 * Given an input-token estimate, decide how many output tokens we can safely
 * request without tripping context-length errors. Adds INPUT_OVERHEAD_RATIO
 * slack to account for tokenizer drift and a fixed CONTEXT_BUFFER_TOKENS.
 */
export function calculateSafeMaxOutputTokens(params: SafeOutputTokensParams): number {
  const totalEstimatedTokens = params.estimatedInputTokens + params.toolsOverhead;
  const conservativeInputEstimate = Math.ceil(
    totalEstimatedTokens * TOKEN_CONSTANTS.INPUT_OVERHEAD_RATIO
  );

  const safeMaxOutputTokens = Math.min(
    params.configuredMaxOutput,
    Math.floor(params.modelMaxContext - conservativeInputEstimate - TOKEN_CONSTANTS.CONTEXT_BUFFER_TOKENS)
  );

  return Math.max(TOKEN_CONSTANTS.MIN_OUTPUT_TOKENS, safeMaxOutputTokens);
}

export interface MaxInputTokensParams {
  modelMaxContext: number;
  configuredMaxOutput: number;
  toolsSerializedLength: number;
}

/**
 * Compute the ceiling on input tokens for a request so there's still room
 * for output + tools in the context window.
 *
 * Must stay the exact inverse of {@link calculateSafeMaxOutputTokens}: that
 * function inflates (input + tools) by INPUT_OVERHEAD_RATIO, so the ceiling
 * here divides the available budget by the same ratio before subtracting the
 * raw tools estimate. If the two drift apart, a conversation can pass the
 * truncation gate yet leave "no room" for output, collapsing max_tokens to
 * MIN_OUTPUT_TOKENS (issue #74).
 */
export function calculateMaxInputTokens(params: MaxInputTokensParams): number {
  const desiredOutputTokens = Math.min(
    params.configuredMaxOutput,
    Math.floor(params.modelMaxContext / 2)
  );
  const toolsRawEstimate = Math.ceil(
    params.toolsSerializedLength / TOKEN_CONSTANTS.CHARS_PER_TOKEN
  );
  const inputBudget =
    params.modelMaxContext - desiredOutputTokens - TOKEN_CONSTANTS.CONTEXT_BUFFER_TOKENS;
  return Math.max(
    0,
    Math.floor(inputBudget / TOKEN_CONSTANTS.INPUT_OVERHEAD_RATIO) - toolsRawEstimate
  );
}
