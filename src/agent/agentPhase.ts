/**
 * agentPhase — module state for the current agent phase.
 *
 * Default mode is 'auto' (the user's request): a prompt that asks for a
 * change resolves to build (Zombie, write/shell allowed); a prompt that
 * only asks to explain, inspect or report resolves to plan (Vampire,
 * read-only). Classification is deterministic and lives in
 * agent/autoPhase.ts, so the offered tool catalog and the dispatch gate
 * are always resolved from the same prompt by the same rule.
 *
 * The 'ZombieCoder: Set Agent Phase' command can pin a phase:
 *   auto  — per-request classification (default)
 *   plan  — force Vampire until changed
 *   build — force Zombie for BUILD_PHASE_TTL_MS, then back to auto
 * Pinning is user-only state: the model cannot set it, and no setting or
 * workspace file can (the zombieCoder.autoAgentPhase setting can disable
 * auto classification, which falls back to the safe plan phase).
 *
 * Pure module: no vscode import. The optional log hook lets the
 * extension wire phase changes into its output channel.
 */

import { AgentPhase } from './toolPolicy';
import { classifyPromptPhase } from './autoPhase';

/** How long a pinned build phase stays armed before returning to auto. */
export const BUILD_PHASE_TTL_MS = 30 * 60 * 1000;

/** Phase selection mode: automatic per request, or pinned by the user. */
export type AgentMode = 'auto' | AgentPhase;

let mode: AgentMode = 'auto';
let buildEnteredAtMs: number | undefined;
let logHook: ((message: string) => void) | undefined;

/** Wire (or clear, with undefined) the phase-change log hook. */
export function setAgentPhaseLogHook(
  hook: ((message: string) => void) | undefined
): void {
  logHook = hook;
}

/**
 * Current mode. An expired pinned build drops back to 'auto'.
 * `nowMs` is injectable for tests; production callers omit it.
 */
export function getAgentMode(nowMs: number = Date.now()): AgentMode {
  if (
    mode === 'build' &&
    buildEnteredAtMs !== undefined &&
    nowMs - buildEnteredAtMs > BUILD_PHASE_TTL_MS
  ) {
    mode = 'auto';
    buildEnteredAtMs = undefined;
    logHook?.(
      '[agent-phase] pinned build expired (30 min); back to auto ' +
      '(prompt decides plan/build per request)'
    );
  }
  return mode;
}

/**
 * Baseline phase, for callers that have no prompt in hand.
 * 'auto' reports plan (the safe baseline); use resolveRequestPhase when
 * the user's message is available.
 */
export function getAgentPhase(nowMs: number = Date.now()): AgentPhase {
  return getAgentMode(nowMs) === 'build' ? 'build' : 'plan';
}

/**
 * Phase for one chat request.
 *
 * A pinned plan/build wins. In auto mode the user's prompt decides,
 * unless auto classification is disabled by the setting, which keeps the
 * safe read-only plan phase.
 *
 * `autoEnabled` comes from zombieCoder.autoAgentPhase (default true).
 */
export function resolveRequestPhase(
  prompt: string,
  options: { autoEnabled?: boolean; nowMs?: number } = {}
): AgentPhase {
  const currentMode = getAgentMode(options.nowMs);
  if (currentMode !== 'auto') {
    return currentMode;
  }
  if (options.autoEnabled === false) {
    return 'plan';
  }
  return classifyPromptPhase(prompt);
}

/**
 * Pin a phase explicitly. This is the ONLY way a phase is forced — call
 * it from user-facing commands, never from model output. Pinning build
 * (re)arms the expiry clock; pinning plan holds until changed.
 */
export function setAgentPhase(phase: AgentPhase, nowMs: number = Date.now()): void {
  mode = phase;
  buildEnteredAtMs = phase === 'build' ? nowMs : undefined;
  logHook?.(
    phase === 'build'
      ? '[agent-phase] pinned build (Zombie): write/shell tools allowed for 30 min'
      : '[agent-phase] pinned plan (Vampire): read/search/grep tools only'
  );
}

/**
 * Set the mode: 'auto' for per-request classification, or a pinned
 * phase. Same user-only contract as setAgentPhase.
 */
export function setAgentMode(next: AgentMode, nowMs: number = Date.now()): void {
  if (next === 'auto') {
    mode = 'auto';
    buildEnteredAtMs = undefined;
    logHook?.(
      '[agent-phase] auto mode: action requests enter build (Zombie), ' +
      'read-only questions stay plan (Vampire)'
    );
    return;
  }
  setAgentPhase(next, nowMs);
}

/** Reset to the default auto mode (activation, tests, deactivation). */
export function resetAgentPhase(): void {
  mode = 'auto';
  buildEnteredAtMs = undefined;
}
