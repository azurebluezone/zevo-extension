/**
 * Pure helpers for per-request tool selection and tool-support detection.
 *
 * Kept free of `vscode` imports so they stay unit-testable under
 * `node --test`; the chat request handler supplies the prompt, the tool
 * catalog, and the backend-discovered capability.
 */

/** Common words that carry no tool-selection signal (English + Bengali). */
const TOOL_SELECTION_STOPWORDS = new Set([
  'a', 'an', 'the', 'of', 'to', 'in', 'on', 'for', 'with', 'and', 'or', 'but',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'i', 'you', 'we', 'they',
  'he', 'she', 'it', 'this', 'that', 'these', 'those', 'my', 'your', 'our',
  'their', 'me', 'us', 'him', 'her', 'them', 'can', 'could', 'will', 'would',
  'should', 'shall', 'may', 'might', 'must', 'do', 'does', 'did', 'have',
  'has', 'had', 'please', 'help', 'need', 'want', 'get', 'make', 'let',
  'show', 'tell', 'find', 'check', 'see', 'use', 'using', 'used', 'via', 'by',
  'am', 'not', 'no', 'yes', 'ok', 'okay', 'thanks', 'thank', 'hi', 'hello',
  'আমাদের', 'এখানে', 'এটা', 'ওটা', 'যেটা', 'কেন', 'কিভাবে', 'কীভাবে', 'করো', 'দেখো', 'দেখ', 'হচ্ছে',
]);

/**
 * Significant relevance tokens from the user's latest message.
 *
 * Unicode-aware: a token starts with a letter/number/underscore and may
 * continue with letters, numbers, underscores, and combining marks
 * (`\p{M}`), so Bengali words keep their vowel signs and virama attached
 * instead of fragmenting — or, as with the old `[^a-z0-9_]+` split,
 * disappearing entirely and leaving a Bengali prompt with zero tokens.
 * ZWNJ/ZWJ are allowed inside a token for the same reason. Tokens shorter
 * than 3 UTF-16 code units and stopwords are dropped.
 */
/**
 * Small Bengali→English keyword map (Phase 5). Tool names/descriptions in
 * the catalog are English, so a Bengali prompt scored zero against them
 * even after tokenization was fixed. When a Bengali token contains one of
 * these stems (ফাইলটা ⊃ ফাইল, পড়ো ⊃ পড়), the English equivalent is
 * added as an extra relevance token. This only affects which tools are
 * OFFERED; the plan-phase allowlist gate is unchanged — মুছ→delete can
 * surface a delete tool in the catalog, but plan phase still refuses it.
 */
const BENGALI_TOOL_KEYWORDS: ReadonlyArray<readonly [string, string]> = [
  ['ফাইল', 'file'],
  ['খোঁজ', 'search'],
  ['চালাও', 'run'],
  ['ঠিক', 'fix'],
  ['পড়', 'read'],
  ['লেখ', 'write'],
  ['মুছ', 'delete'],
];

export function tokenizeToolSelectionPrompt(userPrompt: string): Set<string> {
  const tokens = new Set<string>();
  const words = userPrompt
    .normalize('NFC')
    .toLowerCase()
    .match(/[\p{L}\p{N}_][\p{L}\p{N}\p{M}_\u200C\u200D]*/gu) ?? [];
  for (const word of words) {
    if (word.length < 3 || TOOL_SELECTION_STOPWORDS.has(word)) { continue; }
    tokens.add(word);
    for (const [stem, english] of BENGALI_TOOL_KEYWORDS) {
      if (word.includes(stem)) { tokens.add(english); }
    }
  }
  return tokens;
}

/** Minimal tool shape the selection ranking needs. */
export interface SelectableTool {
  name: string;
  description?: string;
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Relevance score: name match = +2, description match = +1, per token. */
export function scoreToolForTokens(tool: SelectableTool, tokens: ReadonlySet<string>): number {
  const name = tool.name.toLowerCase();
  const description = (tool.description ?? '').toLowerCase();
  let score = 0;
  for (const token of tokens) {
    const tokenRe = new RegExp(`\\b${escapeRegExp(token)}\\b`);
    if (tokenRe.test(name)) {
      score += 2;
    } else if (description.includes(token)) {
      score += 1;
    }
  }
  return score;
}

/**
 * Score-first selection with reserved slots (Phase 5).
 *
 * The old order was core-first: every core-pattern tool outranked every
 * scored tool, so with ~26 core patterns and a cap of 12 the relevance
 * score never decided anything and a specifically-requested non-core
 * tool was crowded out. Now:
 *   1. the top ceil(cap/2) tools by score (score > 0) are reserved,
 *      core or not;
 *   2. core tools fill the remaining slots, best score first;
 *   3. any slots still open fill by score, then name.
 * Ties break by score, then core, then name — deterministic either way.
 */
export function selectToolsByScore<T extends SelectableTool>(
  tools: readonly T[],
  tokens: ReadonlySet<string>,
  isCore: (tool: T) => boolean,
  cap: number
): T[] {
  if (cap <= 0) { return []; }
  const scored = tools.map((tool) => ({
    tool,
    score: scoreToolForTokens(tool, tokens),
    core: isCore(tool),
  }));
  type Entry = (typeof scored)[number];
  const byRank = (a: Entry, b: Entry): number =>
    b.score - a.score ||
    Number(b.core) - Number(a.core) ||
    a.tool.name.localeCompare(b.tool.name);
  const ranked = [...scored].sort(byRank);

  const selected: T[] = [];
  const taken = new Set<T>();
  const take = (entry: Entry): void => {
    if (selected.length < cap && !taken.has(entry.tool)) {
      taken.add(entry.tool);
      selected.push(entry.tool);
    }
  };

  // 1) Reserved slots for the best-scoring tools, regardless of core.
  const reserved = Math.ceil(cap / 2);
  for (const entry of ranked) {
    if (selected.length >= reserved || entry.score <= 0) { break; }
    take(entry);
  }
  // 2) Core tools fill up to the cap.
  for (const entry of ranked) {
    if (selected.length >= cap) { break; }
    if (entry.core) { take(entry); }
  }
  // 3) Anything left, best score first.
  for (const entry of ranked) {
    if (selected.length >= cap) { break; }
    take(entry);
  }
  return selected;
}

/**
 * Phase-aware tool selection.
 *
 * Build (Zombie) gets the whole phase-allowed catalog, in catalog order:
 * the user asked for all tool access, so relevance pruning must not hide
 * a tool the model needs. Plan (Vampire) keeps the score-first, capped
 * selection — a read-only request only needs the read/search tools, and
 * a smaller catalog keeps small local models responsive.
 */
export function selectToolsForPhase<T extends SelectableTool>(
  tools: readonly T[],
  tokens: ReadonlySet<string>,
  isCore: (tool: T) => boolean,
  cap: number,
  phase: 'plan' | 'build'
): T[] {
  if (phase === 'build') {
    return [...tools];
  }
  return selectToolsByScore(tools, tokens, isCore, cap);
}

/**
 * Whether tools must be withheld from this model for the request.
 *
 * A backend-discovered `toolsSupported` capability (e.g. Ollama
 * `/api/show`) is ground truth and wins in both directions: `true` keeps
 * tools even when the model id looks like a reasoning model, `false`
 * withholds them even when it doesn't. Only when discovery said nothing
 * (`undefined` — non-Ollama backend, older server, or no fetch yet) does
 * the model-id substring heuristic apply: reasoning-style ids (`r1`,
 * `reasoning`, `nonthinking`) are assumed to lack tool support.
 */
export function shouldDisableToolsForModel(
  modelId: string,
  toolsSupported: boolean | undefined
): boolean {
  if (toolsSupported !== undefined) {
    return !toolsSupported;
  }
  const modelIdLower = modelId.toLowerCase();
  return modelIdLower.includes('r1') ||
    modelIdLower.includes('reasoning') ||
    modelIdLower.includes('nonthinking');
}
