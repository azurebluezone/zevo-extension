/**
 * agentPhase — module state for the current agent phase.
 *
 * Default is 'plan' (Vampire: read/grep only). Every activation and
 * every new chat request therefore starts in plan unless the user has
 * explicitly entered build (Zombie) via the 'ZombieCoder: Set Agent
 * Phase' command — build is never entered by the model, by a setting,
 * or by workspace content.
 *
 * Explicit build entry persists across the tool-loop requests of one
 * build session (Copilot sends a follow-up request after each tool
 * result; resetting per request would make build unusable), but it
 * expires BUILD_PHASE_TTL_MS after entry unless re-entered. Expiry
 * falls back to plan — the safe direction — so a forgotten build
 * phase cannot stay armed indefinitely. Switching back to plan is
 * always immediate.
 *
 * Pure module: no vscode import. The optional log hook lets the
 * extension wire phase changes into its output channel.
 */

import { AgentPhase } from './toolPolicy';

/** How long an explicit build entry stays armed before expiring to plan. */
export const BUILD_PHASE_TTL_MS = 30 * 60 * 1000;

let currentPhase: AgentPhase = 'plan';
let buildEnteredAtMs: number | undefined;
let logHook: ((message: string) => void) | undefined;

/** Wire (or clear, with undefined) the phase-change log hook. */
export function setAgentPhaseLogHook(
  hook: ((message: string) => void) | undefined
): void {
  logHook = hook;
}

/**
 * Current phase. An expired build entry reports (and becomes) 'plan'.
 * `nowMs` is injectable for tests; production callers omit it.
 */
export function getAgentPhase(nowMs: number = Date.now()): AgentPhase {
  if (
    currentPhase === 'build' &&
    buildEnteredAtMs !== undefined &&
    nowMs - buildEnteredAtMs > BUILD_PHASE_TTL_MS
  ) {
    currentPhase = 'plan';
    buildEnteredAtMs = undefined;
    logHook?.(
      '[agent-phase] build phase expired (30 min since explicit entry); back to plan (Vampire, read-only)'
    );
  }
  return currentPhase;
}

/**
 * Enter a phase explicitly. Entering build (re)arms the expiry clock;
 * entering plan disarms immediately. This is the ONLY way build is
 * entered — call it from user-facing commands, never from model output.
 */
export function setAgentPhase(phase: AgentPhase, nowMs: number = Date.now()): void {
  currentPhase = phase;
  buildEnteredAtMs = phase === 'build' ? nowMs : undefined;
  logHook?.(
    phase === 'build'
      ? '[agent-phase] entered build (Zombie): write/shell tools allowed for 30 min'
      : '[agent-phase] entered plan (Vampire): read/search/grep tools only'
  );
}

/** Reset to the default plan phase (activation, tests, deactivation). */
export function resetAgentPhase(): void {
  currentPhase = 'plan';
  buildEnteredAtMs = undefined;
}
