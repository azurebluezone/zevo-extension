// Unit tests for the per-request phase persona and the extension-owned
// tool availability that makes a Zombie (build) turn able to act.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  phaseAgentFileName,
  phasePersonaInstruction,
  resolvePhasePersona,
  MAX_WORKSPACE_PERSONA_CHARS,
} from '../phasePersona';
import { builtinToolDefinitions } from '../builtinTools';
import { isToolAllowed } from '../toolPolicy';
import { buildSystemMessage } from '../../mission/contextBuilder';

describe('phasePersona — the model is told which phase it is in', () => {
  test('build names Zombie and the extension tools to call', () => {
    const text = phasePersonaInstruction('build');
    assert.match(text, /Active phase: Zombie/);
    assert.match(text, /zc_write_file/);
    assert.match(text, /zc_run_shell/);
    assert.match(text, /tool calls/);
  });

  test('plan names Vampire and the read-only limit', () => {
    const text = phasePersonaInstruction('plan');
    assert.match(text, /Active phase: Vampire/);
    assert.match(text, /read-only|read, search and grep/);
    assert.doesNotMatch(text, /zc_run_shell/);
  });

  test('phase file names map to the shipped agent definitions', () => {
    assert.equal(phaseAgentFileName('build'), 'zombie.md');
    assert.equal(phaseAgentFileName('plan'), 'vampire.md');
  });

  test('a workspace persona is appended and capped', () => {
    const resolved = resolvePhasePersona('build', {
      workspacePersona: '# My zombie rules\nmake small patches',
    });
    assert.match(resolved, /Active phase: Zombie/);
    assert.match(resolved, /Workspace agent definition \(zombie\.md\)/);
    assert.match(resolved, /make small patches/);

    const huge = 'x'.repeat(MAX_WORKSPACE_PERSONA_CHARS + 500);
    assert.equal(
      resolvePhasePersona('plan', { workspacePersona: huge }).length <
        phasePersonaInstruction('plan').length + MAX_WORKSPACE_PERSONA_CHARS + 100,
      true
    );
  });

  test('the phase block reaches the system message for both phases', () => {
    const build = buildSystemMessage(undefined, {
      persona: resolvePhasePersona('build'),
    });
    const plan = buildSystemMessage(undefined, {
      persona: resolvePhasePersona('plan'),
    });
    assert.match(String(build.content), /Active phase: Zombie/);
    assert.match(String(plan.content), /Active phase: Vampire/);
  });
});

describe('phasePersona — extension tools stay real in build', () => {
  test('TRUE_TOOL_CALL: build keeps zc write/patch/shell while plan withholds them', () => {
    const buildNames = builtinToolDefinitions('build').map((tool) => tool.function.name);
    for (const name of ['zc_write_file', 'zc_apply_patch', 'zc_run_shell']) {
      assert.ok(buildNames.includes(name), `${name} must be offered in build`);
      assert.equal(isToolAllowed('build', name), true, name);
      assert.equal(isToolAllowed('plan', name), false, name);
    }
    // Read tools are the only thing the plan phase may offer.
    const planNames = builtinToolDefinitions('plan').map((tool) => tool.function.name);
    assert.ok(planNames.includes('zc_read_files'));
    assert.equal(planNames.includes('zc_write_file'), false);
  });
});
