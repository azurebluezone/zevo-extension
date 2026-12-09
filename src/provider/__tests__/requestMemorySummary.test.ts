import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeUserPromptForMemory } from '../../chat/requestSummary';

describe('summarizeUserPromptForMemory', () => {
    test('stores only the userRequest block and strips editor environment context', () => {
        const prompt = `<context>current date, terminal dump, and machine details</context>\n<userRequest>Explain the local SSOT</userRequest>\n<environment_info>Absolute workspace path /home/user/private</environment_info>`;
        assert.equal(summarizeUserPromptForMemory(prompt), 'Explain the local SSOT');
    });

    test('removes serialized XML-like wrapper tags when no userRequest exists', () => {
        assert.equal(summarizeUserPromptForMemory('Question text <context>noise</context><selection>file content</selection>'), 'Question text');
    });

    test('bounds the stored request summary', () => {
        assert.equal(summarizeUserPromptForMemory('x'.repeat(240)).length, 203);
    });

    test('returns an empty summary for empty input', () => {
        assert.equal(summarizeUserPromptForMemory(''), '');
    });
});
