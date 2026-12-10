/**
 * toolPolicy — code-enforced tool allowlist per agent phase.
 *
 * The investigation/plan phase (Vampire) is read/grep only — no write,
 * no shell — enforced by this allowlist in code, not by asking the model
 * nicely in a prompt. The build phase (Zombie) allows the full tool
 * catalog. The phase is chosen per request from the user's prompt
 * (agent/autoPhase.ts) unless the user pins one with the 'Set Agent
 * Phase' command (agent/agentPhase.ts).
 *
 * Matching is by name tokens, case-insensitive: the tool name is split
 * on non-alphanumerics and camelCase humps, so `read_file`,
 * `copilot_readFile`, and `mcp__memory_search` tokenize to
 * [read, file], [copilot, read, file], [mcp, memory, search].
 *
 * Plan phase is deny-by-default:
 *   1. Any deny token (write/edit/shell/run/...) denies the tool, even
 *      if an allow token is also present (`read_and_write` is denied).
 *   2. Otherwise at least one allow token (read/search/grep/...) is
 *      required; unknown names with neither are denied. A new MCP tool
 *      therefore cannot run in plan phase until its name clearly reads
 *      as read-only — that friction is intentional.
 *
 * Build phase allows everything except a small always-denied set of
 * catastrophic operations (wipe/destroy/drop-table/force-push style
 * names). Those are never agent work in either phase; the user runs
 * them by hand if they are truly wanted. Ordinary delete/move/edit
 * tools ARE allowed in build — that is what build is for.
 *
 * Pure module: no vscode import, so it is unit-testable as text.
 */

export type AgentPhase = 'plan' | 'build';

export type DecisionSize = 'small' | 'medium' | 'big';

/**
 * Tokens that mark a tool as read-only investigation. Deliberately
 * narrow: `get`, `fetch`, `check`, and `query` are absent because
 * tools with those verbs routinely mutate or execute (db_query,
 * fetch-and-post, check-by-running). `open`/`show` are view-style.
 */
const PLAN_ALLOW_TOKENS: ReadonlySet<string> = new Set([
  'read', 'search', 'grep', 'list', 'view', 'inspect', 'glob', 'find',
  'open', 'show', 'describe', 'stat', 'exists', 'outline', 'definition',
  'references', 'hover', 'symbols', 'diagnostics', 'errors', 'head',
  'tail', 'cat', 'ls', 'dir',
]);

/**
 * Tokens that mark a tool as mutating or executing. Presence of any
 * one denies the tool in plan phase regardless of allow tokens.
 */
const PLAN_DENY_TOKENS: ReadonlySet<string> = new Set([
  'write', 'edit', 'create', 'delete', 'remove', 'move', 'rename',
  'shell', 'exec', 'execute', 'run', 'terminal', 'apply', 'patch',
  'insert', 'replace', 'update', 'set', 'save', 'mkdir', 'copy',
  'upload', 'send', 'post', 'kill', 'install', 'deploy', 'commit',
  'push', 'truncate', 'drop', 'wipe', 'destroy', 'purge', 'fix',
  'refactor', 'generate', 'format', 'merge', 'checkout', 'revert',
  'restore', 'undo',
]);

/**
 * Always-denied in BOTH phases, matched against the whole name
 * (separators normalized to `_`). Catastrophic/irreversible
 * operations only — keep this list small and obvious.
 */
const ALWAYS_DENIED_PATTERNS: readonly RegExp[] = [
  /(^|_)(wipe|destroy|purge|shred|mkfs)(_|$)/,
  /format_?disk/,
  /drop_?(table|database|db)/,
  /truncate_?table/,
  /rm_?rf/,
  /force_?push/,
  /reset_?hard/,
];

/** Split a tool name into lowercase word tokens. */
function tokenizeToolName(toolName: string): string[] {
  return toolName
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

function isAlwaysDenied(toolName: string): boolean {
  const normalized = toolName.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  return ALWAYS_DENIED_PATTERNS.some((pattern) => pattern.test(normalized));
}

/**
 * Is `toolName` allowed to dispatch in `phase`?
 *
 * Plan: deny-by-default read-only allowlist (see module header).
 * Build: everything except the always-denied catastrophic set.
 * An empty/blank name is denied in both phases.
 */
export function isToolAllowed(phase: AgentPhase, toolName: string): boolean {
  if (!toolName || !toolName.trim()) {
    return false;
  }
  if (isAlwaysDenied(toolName)) {
    return false;
  }
  if (phase === 'build') {
    return true;
  }
  const tokens = tokenizeToolName(toolName);
  if (tokens.some((token) => PLAN_DENY_TOKENS.has(token))) {
    return false;
  }
  return tokens.some((token) => PLAN_ALLOW_TOKENS.has(token));
}

/**
 * Classify how big a decision an operation is, for the persona core's
 * decision-size rules (small: do + report; medium: state plan first;
 * big: stop for explicit approval).
 *
 * Heuristic, in order:
 *   - destructive or irreversible           -> 'big'
 *   - shell execution, or > 3 files touched -> 'medium'
 *     (shell can do anything, so it is never 'small'; a wide file
 *     spread deserves a stated plan even when each edit is trivial)
 *   - anything else                         -> 'small'
 */
export function classifyDecision(op: {
  destructive?: boolean;
  irreversible?: boolean;
  shell?: boolean;
  filesTouched?: number;
}): DecisionSize {
  if (op.destructive === true || op.irreversible === true) {
    return 'big';
  }
  if (op.shell === true || (op.filesTouched ?? 0) > 3) {
    return 'medium';
  }
  return 'small';
}
