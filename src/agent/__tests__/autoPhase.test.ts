// Unit tests for prompt-driven phase classification (auto Vampire/Zombie switch).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { classifyPromptPhase } from '../autoPhase';

describe('autoPhase — action requests enter build (Zombie)', () => {
  test('English build verbs resolve to build', () => {
    for (const prompt of [
      'Fix the failing test',
      'implement the parser for tool calls',
      'run npm test and report the exit code',
      'add a setting for the phase',
      'update the README section',
      'apply the patch to the handler',
      'create a new module for phase selection',
      'delete the stale cache file',
      'refactor the stream handler',
      'deploy the extension',
    ]) {
      assert.equal(classifyPromptPhase(prompt), 'build', prompt);
    }
  });

  test('Bengali build stems resolve to build', () => {
    for (const prompt of [
      'এই ফাইলটা ঠিক কর',
      'নতুন ফিচার বানাও',
      'কোড লিখে দে',
      'অটোমেটিক সুইচ এপ্লাই কর',
      'ডিপ্লয় কর',
      'টেস্ট চালাও',
      'পুরনো কোডটা মুছে ফেল',
    ]) {
      assert.equal(classifyPromptPhase(prompt), 'build', prompt);
    }
  });

  test('a build signal wins over a read signal in the same request', () => {
    assert.equal(classifyPromptPhase('check the test and fix it'), 'build');
    assert.equal(classifyPromptPhase('কোডটা দেখে ঠিক কর'), 'build');
  });
});

describe('autoPhase — explicit phase requests switch the phase', () => {
  test('explicit Zombie/build requests enter build with no build verb', () => {
    for (const prompt of [
      'switch to zombie mode',
      'zombie phase please',
      'go build mode',
      'জম্বি মোডে যাও',
      'জম্বিতে যাও',
      'বিল্ড ফেজে চলো',
      'আজ আমরা জম্বি মোডে কাজ করব',
    ]) {
      assert.equal(classifyPromptPhase(prompt), 'build', prompt);
    }
  });

  test('explicit Vampire/plan requests stay plan even with a build verb', () => {
    for (const prompt of [
      'switch to vampire mode',
      'plan phase, just review',
      'ভ্যাম্পায়ার মোডে যাও',
      'ভ্যাম্পায়ারে যাও',
      'fix it later; switch to vampire mode',
      'জম্বি থেকে ভ্যাম্পায়ারে যাও',
    ]) {
      assert.equal(classifyPromptPhase(prompt), 'plan', prompt);
    }
  });
});

describe('autoPhase — read-only questions stay plan (Vampire)', () => {
  test('explain / inspect / report prompts resolve to plan', () => {
    for (const prompt of [
      'explain how the provider chain works',
      'why does the request fail',
      'what is this module doing',
      'list the open issues',
      'review the stream handler',
      'find the function that resolves the phase',
      'কোডে কি লজিক ব্যবহার করা হয়েছে',
      'কেন রিকোয়েস্ট ফেল করছে',
      'ডকুমেন্টেশন পড়ে বলো',
      'চেক কর কোডটা ঠিক আছে কি না',
    ]) {
      assert.equal(classifyPromptPhase(prompt), 'plan', prompt);
    }
  });

  test('empty and blank prompts stay plan', () => {
    assert.equal(classifyPromptPhase(''), 'plan');
    assert.equal(classifyPromptPhase('   \n\t '), 'plan');
  });

  test('English verbs match whole words only (no false positives)', () => {
    // "address" must not fire the "add" signal; "testing" is not "test";
    // "latest" is not "test" either.
    assert.equal(classifyPromptPhase('address the comment in the docs'), 'plan');
    assert.equal(classifyPromptPhase('what does testing show'), 'plan');
    assert.equal(classifyPromptPhase('summarize the latest log lines'), 'plan');
  });

  test('classification is deterministic for the same prompt', () => {
    const prompt = 'fix the failing test and run it';
    assert.equal(classifyPromptPhase(prompt), classifyPromptPhase(prompt));
  });
});
