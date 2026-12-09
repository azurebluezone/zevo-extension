// Written 2026-12-09. NOT executed on Muse machine (execution-risk constraint). Run on Sahon's machine.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  PERSONA_CORE,
  PERSONA_CORE_VERSION,
  personaCoreBlock,
  personaCoreHash,
} from '../personaCore';

describe('personaCore — immutable core, version, hash', () => {
  test('core is non-empty and carries the binding rules', () => {
    assert.ok(PERSONA_CORE.length > 500);
    assert.ok(PERSONA_CORE.includes('Integrity gate'));
    assert.ok(PERSONA_CORE.includes('Forbidden:'));
    assert.ok(PERSONA_CORE.includes('Capability test'));
    assert.ok(PERSONA_CORE.includes('such-was / such-I-did'));
    assert.ok(PERSONA_CORE.includes('Decision size'));
    assert.ok(PERSONA_CORE.includes('Vampire'));
    assert.ok(PERSONA_CORE.includes('Zombie'));
  });

  test('version is a semver-shaped string', () => {
    assert.match(PERSONA_CORE_VERSION, /^\d+\.\d+\.\d+$/);
  });

  test('hash is stable SHA-256 hex across calls', () => {
    const first = personaCoreHash();
    const second = personaCoreHash();
    assert.equal(first, second);
    assert.match(first, /^[0-9a-f]{64}$/);
  });

  test('block contains the core plus version and hash marker', () => {
    const block = personaCoreBlock();
    assert.ok(block.startsWith(PERSONA_CORE));
    assert.ok(block.includes(`[persona-core v${PERSONA_CORE_VERSION} sha256:${personaCoreHash()}]`));
  });
});
