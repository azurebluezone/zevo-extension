// Unit tests for per-request phase resolution (auto mode, pinning, expiry).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILD_PHASE_TTL_MS,
  getAgentMode,
  getAgentPhase,
  resetAgentPhase,
  resolveRequestPhase,
  setAgentMode,
  setAgentPhase,
} from '../agentPhase';

describe('agentPhase — auto mode resolves per request', () => {
  test('defaults to auto: change prompt -> build, question -> plan', () => {
    resetAgentPhase();
    assert.equal(getAgentMode(), 'auto');
    assert.equal(getAgentPhase(), 'plan');
    assert.equal(resolveRequestPhase('fix the failing test'), 'build');
    assert.equal(resolveRequestPhase('what does this module do'), 'plan');
    resetAgentPhase();
  });

  test('autoEnabled=false keeps every request in plan', () => {
    resetAgentPhase();
    assert.equal(
      resolveRequestPhase('fix the failing test', { autoEnabled: false }),
      'plan'
    );
    assert.equal(resolveRequestPhase('explain the flow', { autoEnabled: false }), 'plan');
    resetAgentPhase();
  });

  test('a pinned plan wins over a build-shaped prompt', () => {
    resetAgentPhase();
    setAgentPhase('plan', 1_000);
    assert.equal(resolveRequestPhase('fix the failing test', { nowMs: 2_000 }), 'plan');
    resetAgentPhase();
  });

  test('a pinned build wins over a read-only prompt until it expires', () => {
    resetAgentPhase();
    setAgentPhase('build', 1_000);
    assert.equal(resolveRequestPhase('what does this do', { nowMs: 2_000 }), 'build');
    const expiredAt = 1_000 + BUILD_PHASE_TTL_MS + 1;
    // Expiry returns to auto, so a read-only prompt is plan again...
    assert.equal(getAgentMode(expiredAt), 'auto');
    assert.equal(resolveRequestPhase('what does this do', { nowMs: expiredAt }), 'plan');
    // ...and an action prompt can still enter build.
    assert.equal(resolveRequestPhase('fix the failing test', { nowMs: expiredAt }), 'build');
    resetAgentPhase();
  });

  test('setAgentMode auto restores per-request classification', () => {
    resetAgentPhase();
    setAgentPhase('plan', 1_000);
    assert.equal(resolveRequestPhase('fix the failing test', { nowMs: 2_000 }), 'plan');
    setAgentMode('auto');
    assert.equal(getAgentMode(), 'auto');
    assert.equal(resolveRequestPhase('fix the failing test'), 'build');
    resetAgentPhase();
  });
});
