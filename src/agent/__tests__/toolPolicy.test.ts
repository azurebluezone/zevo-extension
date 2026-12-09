// Written 2026-12-09. NOT executed on Muse machine (execution-risk constraint). Run on Sahon's machine.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { classifyDecision, isToolAllowed } from '../toolPolicy';
import {
  BUILD_PHASE_TTL_MS,
  getAgentPhase,
  resetAgentPhase,
  setAgentPhase,
} from '../agentPhase';

describe('toolPolicy — plan phase (Vampire) is read-only, deny-by-default', () => {
  test('allows read/search/grep/list/view/inspect-style names', () => {
    for (const name of [
      'read_file', 'copilot_readFile', 'grep_search', 'search_codebase',
      'list_dir', 'view_image', 'inspect_workspace', 'mcp__memory_search',
      'get_errors', 'glob_files',
    ]) {
      assert.equal(isToolAllowed('plan', name), true, name);
    }
  });

  test('denies write/edit/create/delete/move tools', () => {
    for (const name of [
      'write_file', 'edit_file', 'copilot_editFile', 'create_file',
      'delete_file', 'move_file', 'apply_patch', 'insert_text',
      'replace_string_in_file', 'fix_errors',
    ]) {
      assert.equal(isToolAllowed('plan', name), false, name);
    }
  });

  test('denies shell/exec/run/terminal tools', () => {
    for (const name of [
      'run_in_terminal', 'shell_exec', 'execute_command', 'runTests',
      'terminal_send_text',
    ]) {
      assert.equal(isToolAllowed('plan', name), false, name);
    }
  });

  test('denies unknown names and empty names (deny-by-default)', () => {
    for (const name of ['configured_tool', 'db_query', 'ocr_image', 'frobnicate', '', '  ']) {
      assert.equal(isToolAllowed('plan', name), false, name);
    }
  });

  test('a deny token beats an allow token in the same name', () => {
    assert.equal(isToolAllowed('plan', 'read_and_write_file'), false);
    assert.equal(isToolAllowed('plan', 'search_then_delete'), false);
  });

  test('matching is case-insensitive', () => {
    assert.equal(isToolAllowed('plan', 'READ_FILE'), true);
    assert.equal(isToolAllowed('plan', 'Write_File'), false);
  });
});

describe('toolPolicy — build phase (Zombie)', () => {
  test('allows write/shell/unknown tools', () => {
    for (const name of [
      'write_file', 'edit_file', 'run_in_terminal', 'delete_file',
      'configured_tool', 'db_query',
    ]) {
      assert.equal(isToolAllowed('build', name), true, name);
    }
  });

  test('always-denied catastrophic set stays denied in build', () => {
    for (const name of [
      'wipe_disk', 'destroy_workspace', 'drop_table', 'drop_database',
      'truncate_table', 'force_push', 'reset_hard', 'format_disk',
    ]) {
      assert.equal(isToolAllowed('build', name), false, name);
      assert.equal(isToolAllowed('plan', name), false, name);
    }
  });
});

describe('classifyDecision — decision-size matrix', () => {
  test('destructive or irreversible is big', () => {
    assert.equal(classifyDecision({ destructive: true }), 'big');
    assert.equal(classifyDecision({ irreversible: true }), 'big');
    assert.equal(
      classifyDecision({ destructive: true, shell: true, filesTouched: 1 }),
      'big'
    );
  });

  test('shell or more than three files is medium', () => {
    assert.equal(classifyDecision({ shell: true }), 'medium');
    assert.equal(classifyDecision({ filesTouched: 4 }), 'medium');
    assert.equal(classifyDecision({ shell: true, filesTouched: 1 }), 'medium');
  });

  test('small reversible work is small', () => {
    assert.equal(classifyDecision({}), 'small');
    assert.equal(classifyDecision({ filesTouched: 1 }), 'small');
    assert.equal(classifyDecision({ filesTouched: 3 }), 'small');
    assert.equal(
      classifyDecision({ destructive: false, shell: false, filesTouched: 2 }),
      'small'
    );
  });
});

describe('agentPhase — default plan, explicit build, expiry', () => {
  test('defaults to plan; build only when explicitly entered', () => {
    resetAgentPhase();
    assert.equal(getAgentPhase(), 'plan');
    setAgentPhase('build', 1_000);
    assert.equal(getAgentPhase(2_000), 'build');
    setAgentPhase('plan', 3_000);
    assert.equal(getAgentPhase(4_000), 'plan');
  });

  test('build expires back to plan after the TTL', () => {
    resetAgentPhase();
    setAgentPhase('build', 10_000);
    assert.equal(getAgentPhase(10_000 + BUILD_PHASE_TTL_MS), 'build');
    assert.equal(getAgentPhase(10_000 + BUILD_PHASE_TTL_MS + 1), 'plan');
    resetAgentPhase();
  });
});
