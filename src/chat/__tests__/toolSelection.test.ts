// Written 2026-12-09. NOT RUN — not executed on Muse's machine
// (execution-risk constraint); run via the repo test suite.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  selectToolsByScore,
  selectToolsForPhase,
  shouldDisableToolsForModel,
  tokenizeToolSelectionPrompt,
} from '../toolSelection';

describe('tokenizeToolSelectionPrompt', () => {
  test('Bengali prompt yields relevance tokens with combining marks attached', () => {
    // আমাদের / করো are Bengali stopwords; the rest must survive whole —
    // the old [^a-z0-9_]+ split produced zero tokens for this prompt.
    const tokens = tokenizeToolSelectionPrompt('আমাদের ফাইলটা পড়ো এবং কোড ঠিক করো');
    // Phase 5 (NOT RUN): Bengali stems also add English equivalents
    // (ফাইল->file, পড়->read, ঠিক->fix) for catalog scoring.
    assert.deepEqual(
      [...tokens].sort(),
      ['এবং', 'কোড', 'ঠিক', 'পড়ো', 'ফাইলটা', 'file', 'fix', 'read'].sort()
    );
  });

  test('Bengali conjuncts do not fragment at the virama', () => {
    const tokens = tokenizeToolSelectionPrompt('স্ক্রিপ্ট চালাও');
    assert.deepEqual([...tokens].sort(), ['চালাও', 'স্ক্রিপ্ট', 'run'].sort());
  });

  test('mixed Bengali/English prompt keeps tokens from both scripts', () => {
    const tokens = tokenizeToolSelectionPrompt('search ফাইল database');
    assert.deepEqual([...tokens].sort(), ['database', 'file', 'search', 'ফাইল'].sort());
  });

  test('English behaviour is unchanged: stopwords, short words, underscores', () => {
    const tokens = tokenizeToolSelectionPrompt('Please read the config_file and fix it');
    assert.deepEqual([...tokens].sort(), ['config_file', 'fix', 'read']);
  });

  test('empty and punctuation-only prompts yield no tokens', () => {
    assert.equal(tokenizeToolSelectionPrompt('').size, 0);
    assert.equal(tokenizeToolSelectionPrompt('?!… ---').size, 0);
  });
});

describe('shouldDisableToolsForModel', () => {
  test('discovered toolsSupported=true wins over a reasoning-style id', () => {
    assert.equal(shouldDisableToolsForModel('deepseek-r1-distill', true), false);
    assert.equal(shouldDisableToolsForModel('some-reasoning-model', true), false);
  });

  test('discovered toolsSupported=false wins over a plain id', () => {
    assert.equal(shouldDisableToolsForModel('qwen3.5', false), true);
  });

  test('name substring is only the fallback when discovery said nothing', () => {
    assert.equal(shouldDisableToolsForModel('deepseek-r1', undefined), true);
    assert.equal(shouldDisableToolsForModel('DEEPSEEK-R1', undefined), true);
    assert.equal(shouldDisableToolsForModel('phi-reasoning', undefined), true);
    assert.equal(shouldDisableToolsForModel('model-nonthinking', undefined), true);
    assert.equal(shouldDisableToolsForModel('qwen3.5', undefined), false);
  });
});

// Phase 5 tests below — written as text, NOT RUN.
describe('Bengali keyword map + score-first selection (Phase 5, NOT RUN)', () => {
  test('খোঁজ/লেখ/মুছ map to search/write/delete tokens', () => {
    const tokens = tokenizeToolSelectionPrompt('ফাইল খোঁজো, লেখো, তারপর মুছো');
    assert.ok(tokens.has('search'));
    assert.ok(tokens.has('write'));
    assert.ok(tokens.has('delete'));
    assert.ok(tokens.has('file'));
  });

  test('top-scored non-core tools take reserved slots before core fill', () => {
    const tools = [
      { name: 'a_read', description: 'read things' },
      { name: 'b_file', description: 'file things' },
      { name: 'c_edit', description: 'edit things' },
      { name: 'zeta_database', description: 'database query runner' },
      { name: 'omega_query', description: 'query helper' },
    ];
    const isCore = (t: { name: string }): boolean => /^[abc]_/.test(t.name);
    const selected = selectToolsByScore(
      tools,
      new Set(['database', 'query']),
      isCore,
      4
    );
    assert.equal(selected.length, 4);
    // Reserved half (2) goes to the scored non-core tools even though
    // three core tools exist; core fills only the remaining slots.
    assert.deepEqual(
      selected.slice(0, 2).map((t) => t.name),
      ['zeta_database', 'omega_query']
    );
  });

  test('with no scored tools, core fill still applies', () => {
    const tools = [
      { name: 'x_other', description: 'misc' },
      { name: 'a_read', description: 'read things' },
    ];
    const selected = selectToolsByScore(
      tools,
      new Set(['unmatched']),
      (t) => t.name.startsWith('a_'),
      1
    );
    assert.deepEqual(selected.map((t) => t.name), ['a_read']);
  });
});

describe('selectToolsForPhase — build offers the full catalog', () => {
  const tools = Array.from({ length: 30 }, (_, i) => ({
    name: `tool_${i}`,
    description: 'workspace helper',
  }));
  const isCore = (t: { name: string }): boolean => t.name === 'tool_0';

  test('build returns every allowed tool, in catalog order, ignoring the cap', () => {
    const selected = selectToolsForPhase(tools, new Set(), isCore, 12, 'build');
    assert.equal(selected.length, tools.length);
    assert.deepEqual(
      selected.map((t) => t.name),
      tools.map((t) => t.name)
    );
  });

  test('plan still applies the relevance cap', () => {
    const selected = selectToolsForPhase(
      tools,
      new Set(['workspace']),
      isCore,
      12,
      'plan'
    );
    assert.equal(selected.length, 12);
  });
});
