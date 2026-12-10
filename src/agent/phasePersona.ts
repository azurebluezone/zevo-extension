/**
 * phasePersona — the per-request system instruction for the active phase.
 *
 * Resolving the phase only changes the tool allowlist; without telling
 * the model which phase it is in, the assistant keeps one persona and
 * the user sees no Vampire/Zombie switch at all. This module produces
 * the phase block that is merged into the system message, and reads the
 * workspace copy of `.zombiecoder/agent/vampire.md` / `zombie.md` when
 * the user has one, so those agent definitions are actually applied
 * instead of sitting inert in the folder.
 *
 * The pure functions are unit-testable without vscode. The reader takes
 * an explicit workspace-root list so it never guesses a directory.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentPhase } from './toolPolicy';

/** Cap the workspace persona so a huge file cannot crowd out the request. */
export const MAX_WORKSPACE_PERSONA_CHARS = 6000;

/** File name shipped/copied for each phase. */
export function phaseAgentFileName(phase: AgentPhase): 'vampire.md' | 'zombie.md' {
  return phase === 'build' ? 'zombie.md' : 'vampire.md';
}

/**
 * The fixed phase block. Kept short because it rides on every request,
 * and explicit about the tool policy so the model does not waste a turn
 * trying a tool the allowlist will deny.
 */
export function phasePersonaInstruction(phase: AgentPhase): string {
  if (phase === 'build') {
    return [
      'Active phase: Zombie (build). Write, patch and shell tools are enabled for this request.',
      'Prefer the extension-owned tools zc_read_files, zc_grep, zc_write_file, zc_apply_patch and zc_run_shell when the host offers no write or terminal tool. Call them as real tool calls, never describe the call in prose.',
      'Act on the request: make the change, run the verification, then report the command output and exit code as evidence.',
      'Do not restate this phase block to the user.',
    ].join('\n');
  }
  return [
    'Active phase: Vampire (plan). Only read, search and grep tools are enabled for this request.',
    'Do not attempt writes, patches or shell commands; investigate, quote file:line evidence, then report.',
    'If the request needs a change, say plainly that it needs Zombie (build); the next action request switches the phase automatically.',
    'Do not restate this phase block to the user.',
  ].join('\n');
}

/** Phase block plus an optional workspace agent definition, capped. */
export function resolvePhasePersona(
  phase: AgentPhase,
  options: { workspacePersona?: string } = {}
): string {
  const base = phasePersonaInstruction(phase);
  const workspace = options.workspacePersona?.trim();
  if (!workspace) {
    return base;
  }
  const name = phaseAgentFileName(phase);
  const clipped = workspace.slice(0, MAX_WORKSPACE_PERSONA_CHARS);
  return `${base}\n\nWorkspace agent definition (${name}):\n${clipped}`;
}

/**
 * Read `<root>/.zombiecoder/agent/<phase>.md` from the first workspace
 * root that has one. Returns undefined when no file exists or it is
 * unreadable; a read error is logged and never thrown into the request.
 */
export function readWorkspacePhasePersona(
  workspaceRoots: readonly string[],
  phase: AgentPhase,
  log?: (message: string) => void
): string | undefined {
  const fileName = phaseAgentFileName(phase);
  for (const root of workspaceRoots) {
    const candidate = join(root, '.zombiecoder', 'agent', fileName);
    try {
      if (!existsSync(candidate)) {
        continue;
      }
      const text = readFileSync(candidate, 'utf8').trim();
      if (!text) {
        continue;
      }
      log?.(`[agent-phase] injecting workspace ${fileName} (${text.length} chars)`);
      return text;
    } catch (error) {
      log?.(`[agent-phase] could not read ${fileName}: ${String(error)}`);
    }
  }
  return undefined;
}
