import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildMissionSystemMessage, buildSystemMessage } from '../contextBuilder';
import { MissionContext } from '../missionManager';

function makeContext(overrides?: Partial<MissionContext>): MissionContext {
    return {
        workspaceRoot: '/tmp/ws',
        ssot: '# SSOT\nproject: demo\nroute: /api/users\nunrelated: billing migration',
        syllabus: '# Syllabus\nrules here\nroute task: inspect /api/users',
        memorySummary: '- project demo request summary\n- unrelated billing work',
        mcpTools: '**Configured server MCP:**\n- `read_file` — Read a file\n- `deploy_prod` — Deploy production',
        ...overrides,
    };
}

describe('contextBuilder — targeted ZombieCoder workspace context', () => {
    test('identifies ZombieCoder without asserting a backend identity', () => {
        const message = buildMissionSystemMessage(makeContext());
        assert.ok(message.includes('ZombieCoder Dev Agent'));
        assert.ok(message.includes('Mission Barisal কেবল configured inference backend'));
        assert.ok(!message.includes('Mission Barisal agent'));
    });

    test('sends only context lines relevant to the current prompt', () => {
        const message = buildMissionSystemMessage(makeContext(), { userPrompt: 'Find route /api/users' });
        assert.ok(message.includes('/api/users'));
        assert.ok(message.includes('route task: inspect'));
        assert.ok(!message.includes('billing migration'));
        assert.ok(!message.includes('unrelated billing work'));
        assert.ok(!message.includes('deploy_prod'));
    });

    test('redacts absolute workspace paths in selected context', () => {
        const message = buildMissionSystemMessage(makeContext({
            workspaceRoot: '/private/home/alice/project-x',
            ssot: 'Project root: /private/home/alice/project-x',
        }), { userPrompt: 'project root' });
        assert.ok(message.includes('Workspace: project-x'));
        assert.ok(message.includes('Project root: project-x'));
        assert.ok(!message.includes('/private/home/alice'));
    });

    test('omits complete sections when nothing matches instead of sending the whole file', () => {
        const message = buildMissionSystemMessage(makeContext(), { userPrompt: 'unmatched zebra quokka' });
        assert.ok(!message.includes('## Relevant SSOT'));
        assert.ok(!message.includes('## Relevant syllabus'));
        assert.ok(!message.includes('## Relevant recent memory'));
        assert.ok(!message.includes('## Relevant available tools'));
        assert.ok(!message.includes('unrelated'));
    });

    test('does not include workspace files when the prompt is empty or only stopwords', () => {
        for (const userPrompt of ['', 'আমাদের এখানে এটা কী']) {
            const message = buildMissionSystemMessage(makeContext(), { userPrompt });
            assert.ok(!message.includes('## Relevant SSOT'));
            assert.ok(!message.includes('project: demo'));
        }
    });

    test('enforces an overall cap across all local context sections', () => {
        const repeated = Array.from({ length: 30 }, (_, index) => `common ${index} ${'y'.repeat(180)}`).join('\n');
        const message = buildMissionSystemMessage(makeContext({
            ssot: repeated,
            syllabus: repeated,
            memorySummary: repeated,
            mcpTools: repeated,
        }), { userPrompt: 'common' });
        // Cap raised 2026-12-09 (Phase 3): the fixed persona core
        // (~1.6k chars with marker) is overhead outside the local
        // context budget this test guards.
        assert.ok(message.length < 4_300);
    });

    test('limits the number and total size of selected source lines', () => {
        const ssot = Array.from({ length: 80 }, (_, index) => `route /api/users ${index} ${'x'.repeat(150)}`).join('\n');
        const message = buildMissionSystemMessage(makeContext({ ssot }), { userPrompt: 'route /api/users' });
        assert.ok(message.length < 4_000);
        assert.ok((message.match(/route \/api\/users/g) ?? []).length <= 8);
    });

    // Contract changed 2026-12-09 (Phase 3): the immutable persona
    // core rides on every request, so there is always a system
    // message, mission context or not.
    test('buildSystemMessage always carries the persona core, even without a mission context', () => {
        const msg = buildSystemMessage(undefined);
        assert.equal(msg.role, 'system');
        assert.ok(String(msg.content).includes('[persona-core v'));
        assert.ok(String(msg.content).includes('Integrity gate'));
    });

    test('persona core leads the mission system message and survives a custom persona', () => {
        const message = buildMissionSystemMessage(makeContext(), { persona: 'Custom persona' });
        assert.ok(message.indexOf('Integrity gate') < message.indexOf('Custom persona'));
        assert.ok(message.includes('[persona-core v'));
    });

    test('buildSystemMessage wraps a system role and uses a custom persona', () => {
        const msg = buildSystemMessage(makeContext(), { persona: 'Custom persona', userPrompt: 'demo' });
        assert.ok(msg);
        assert.equal(msg?.role, 'system');
        assert.ok(String(msg?.content).includes('Custom persona'));
        assert.ok(String(msg?.content).includes('project: demo'));
    });
});

// Phase 5 tests below — written as text, NOT RUN (no execution on
// Muse's machine); run via the repo test suite.
describe('contextBuilder — Bengali relevance (Phase 5, NOT RUN)', () => {
    test('Bengali prompt matches Bengali workspace lines whole, not fragments', () => {
        const message = buildMissionSystemMessage(makeContext({
            ssot: 'ডাটাবেস সংযোগ ঠিক আছে\nস্ক্রিপ্ট চালানোর নিয়ম আলাদা\nunrelated billing line',
            syllabus: '',
            memorySummary: '',
            mcpTools: '',
        }), { userPrompt: 'ডাটাবেস সংযোগ কেন ব্যর্থ হচ্ছে' });
        assert.ok(message.includes('ডাটাবেস সংযোগ ঠিক আছে'));
        assert.ok(!message.includes('unrelated billing'));
    });

    test('NFC: decomposed prompt matches composed workspace line', () => {
        const message = buildMissionSystemMessage(makeContext({
            ssot: 'পড়ার নিয়ম এখানে লেখা\nunrelated billing line',
            syllabus: '',
            memorySummary: '',
            mcpTools: '',
        }), { userPrompt: '\u09AA\u09A1\u09BC\u09BE\u09B0' }); // decomposed পড়ার
        assert.ok(message.includes('পড়ার নিয়ম'));
    });

    test('Bengali stopword-only prompt selects nothing', () => {
        const message = buildMissionSystemMessage(makeContext(), {
            userPrompt: 'আমি তুমি আর কিন্তু যদি তাহলে',
        });
        assert.ok(!message.includes('## Relevant SSOT'));
    });
});
