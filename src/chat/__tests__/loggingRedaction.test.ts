// Written 2026-12-09. NOT executed on Muse machine (execution-risk constraint). Run on Sahon's machine.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { contentForLog, tryRepairJson } from '../jsonRepair';

describe('contentForLog', () => {
  test('redacts content to its length when verbose logging is off', () => {
    assert.equal(contentForLog('secret prompt text', false), '[redacted, 18 chars]');
    assert.equal(contentForLog('', false), '[redacted, 0 chars]');
  });

  test('redacted form never contains the content', () => {
    const secret = 'my-api-key-12345';
    assert.ok(!contentForLog(secret, false).includes(secret));
    assert.ok(!contentForLog(secret, false, 4).includes(secret));
  });

  test('returns content verbatim when verbose logging is on', () => {
    assert.equal(contentForLog('hello world', true), 'hello world');
    assert.equal(contentForLog('', true), '');
  });

  test('truncates verbose content at maxLength with an ellipsis', () => {
    assert.equal(contentForLog('abcdefghij', true, 4), 'abcd...');
    assert.equal(contentForLog('abcd', true, 4), 'abcd');
    assert.equal(contentForLog('abc', true, 4), 'abc');
  });

  test('maxLength does not affect the redacted form', () => {
    assert.equal(contentForLog('abcdefghij', false, 4), '[redacted, 10 chars]');
  });
});

describe('tryRepairJson failure logging', () => {
  const unrepairable = 'this is not JSON at all !!!';

  test('logs lengths only by default, never the argument content', () => {
    const messages: string[] = [];
    const result = tryRepairJson(unrepairable, (m) => messages.push(m));
    assert.equal(result, null);
    assert.equal(messages.length, 2);
    assert.ok(messages[0].includes('JSON repair failed'));
    assert.ok(messages[0].includes(`[redacted, ${unrepairable.length} chars]`));
    assert.ok(messages[1].includes('Repaired attempt'));
    assert.ok(!messages.join('\n').includes('not JSON'));
  });

  test('logs lengths only when verbose logging is explicitly off', () => {
    const messages: string[] = [];
    tryRepairJson(unrepairable, (m) => messages.push(m), false);
    assert.ok(!messages.join('\n').includes(unrepairable));
  });

  test('logs the full original and repaired strings when verbose logging is on', () => {
    const messages: string[] = [];
    const result = tryRepairJson(unrepairable, (m) => messages.push(m), true);
    assert.equal(result, null);
    assert.ok(messages[0].includes(unrepairable));
    assert.ok(messages[1].includes('Repaired attempt'));
  });

  test('does not log on success regardless of verbose logging', () => {
    const messages: string[] = [];
    tryRepairJson('{"a":1}', (m) => messages.push(m), true);
    tryRepairJson('{"a":1', (m) => messages.push(m), true);
    assert.equal(messages.length, 0);
  });
});
