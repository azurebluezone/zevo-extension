// Written 2026-12-09. NOT executed on Muse machine (execution-risk constraint). Run on Sahon's machine.
//
// Covers Phase 1 Fix 4 (mission data loss): atomic writes, syllabus footprint
// merge preserving user content below the marker, and SSOT merge preserving
// user edits across regeneration (editor switch).

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MemoryManager, writeFileAtomicSync } from '../memoryManager';
import {
    FootprintScanner,
    FOOTPRINT_SECTION_MARKER,
    mergeFootprintSection,
} from '../footprintScanner';
import {
    SsotManager,
    SSOT_GENERATED_START,
    SSOT_GENERATED_END,
    mergeSsotContent,
} from '../ssotManager';

const tempDirs: string[] = [];

function makeTempProject(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

after(() => {
    for (const dir of tempDirs) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

function tempLeftovers(dir: string): string[] {
    return fs.readdirSync(dir).filter((entry) => entry.endsWith('.tmp'));
}

describe('writeFileAtomicSync — temp file + rename', () => {
    test('creates a new file with exact content and leaves no temp file', () => {
        const dir = makeTempProject('mission-atomic-');
        const target = path.join(dir, 'memory.json');
        writeFileAtomicSync(target, '{"a":1}\n');
        assert.equal(fs.readFileSync(target, 'utf8'), '{"a":1}\n');
        assert.deepEqual(tempLeftovers(dir), []);
    });

    test('overwrites an existing file and leaves no temp file', () => {
        const dir = makeTempProject('mission-atomic-');
        const target = path.join(dir, 'SSOT.md');
        fs.writeFileSync(target, 'old content that is longer than the new content');
        writeFileAtomicSync(target, 'new\n');
        assert.equal(fs.readFileSync(target, 'utf8'), 'new\n');
        assert.deepEqual(tempLeftovers(dir), []);
    });

    test('memory append leaves valid JSON and no temp files behind', () => {
        const root = makeTempProject('mission-atomic-memory-');
        const manager = new MemoryManager(root, () => { });
        manager.appendSession({ sessionId: 's1', agent: 'tester', summary: 'hello' });
        manager.appendSession({ sessionId: 's1', agent: 'tester', summary: 'again' });
        const state = JSON.parse(fs.readFileSync(manager.getMemoryPath(), 'utf8'));
        assert.equal(state.entries.length, 2);
        assert.deepEqual(tempLeftovers(path.dirname(manager.getMemoryPath())), []);
    });
});

describe('mergeFootprintSection — syllabus user content is never truncated', () => {
    const newSection = `${FOOTPRINT_SECTION_MARKER}\n\n| typescript | 3 | \`a.ts\` |\n\n---\n`;

    test('appends when no marker exists yet', () => {
        const merged = mergeFootprintSection('# Syllabus\n\n## Rules\n1. Be exact.\n', newSection);
        assert.equal(merged.action, 'appended');
        assert.equal(merged.content.includes('## Rules'), true);
        assert.equal(merged.content.includes(FOOTPRINT_SECTION_MARKER), true);
    });

    test('replaces only the generated section and preserves user content below it', () => {
        const existing =
            '# Syllabus\n\n' +
            `${FOOTPRINT_SECTION_MARKER}\n\n| python | 1 | \`old.py\` |\n\n---\n` +
            '\n## My Notes\nDo not delete this.\n- personal rule\n';
        const merged = mergeFootprintSection(existing, newSection);
        assert.equal(merged.action, 'replaced');
        assert.equal(merged.content.includes('old.py'), false);
        assert.equal(merged.content.includes('| typescript | 3 |'), true);
        assert.equal(
            merged.content.endsWith('## My Notes\nDo not delete this.\n- personal rule\n'),
            true
        );
    });

    test('preserves user content written directly under the terminator', () => {
        const existing =
            `${FOOTPRINT_SECTION_MARKER}\n\n| python | 1 | \`old.py\` |\n\n---\n` +
            'note with no blank line above it\n';
        const merged = mergeFootprintSection(existing, newSection);
        assert.equal(merged.action, 'replaced');
        assert.equal(merged.content.includes('note with no blank line above it\n'), true);
    });

    test('marker without generated terminator: old section kept, fresh one appended', () => {
        const existing =
            `${FOOTPRINT_SECTION_MARKER}\n\nuser rewrote this whole section by hand\n`;
        const merged = mergeFootprintSection(existing, newSection);
        assert.equal(merged.action, 'appended-preserved-existing');
        assert.equal(merged.content.includes('user rewrote this whole section by hand'), true);
        assert.equal(merged.content.includes('| typescript | 3 |'), true);
    });

    test('a mid-line mention of the marker is not treated as a section', () => {
        const existing = `I read about ${FOOTPRINT_SECTION_MARKER} in the docs.\n`;
        const merged = mergeFootprintSection(existing, newSection);
        assert.equal(merged.action, 'appended');
        assert.equal(merged.content.startsWith(existing.trimEnd()), true);
    });

    test('empty syllabus becomes just the section', () => {
        const merged = mergeFootprintSection('', newSection);
        assert.equal(merged.action, 'appended');
        assert.equal(merged.content, newSection);
    });

    test('updateSyllabus twice keeps user notes and a single footprint section', () => {
        const root = makeTempProject('mission-syllabus-');
        const agentsDir = path.join(root, '.zombiecoder', 'agents');
        fs.mkdirSync(agentsDir, { recursive: true });
        const syllabusPath = path.join(agentsDir, 'syllabus.md');
        fs.writeFileSync(
            syllabusPath,
            `# Syllabus\n\n${FOOTPRINT_SECTION_MARKER}\n\n| python | 1 | \`old.py\` |\n\n---\n\n## My Notes\nkeep me\n`
        );
        const scanner = new FootprintScanner(root, () => { });
        const footprint = {
            languages: ['typescript'],
            counts: { typescript: 3 },
            samples: { typescript: [path.join(root, 'a.ts')] },
        };
        scanner.updateSyllabus(footprint);
        scanner.updateSyllabus(footprint);
        const result = fs.readFileSync(syllabusPath, 'utf8');
        assert.equal(result.includes('## My Notes\nkeep me\n'), true);
        assert.equal(result.includes('old.py'), false);
        assert.equal(result.split(FOOTPRINT_SECTION_MARKER).length - 1, 1);
        assert.deepEqual(tempLeftovers(agentsDir), []);
    });
});

describe('mergeSsotContent — SSOT user edits survive regeneration', () => {
    const generated = '# app — Project Context (Auto-generated by ZombieCoder)\n\n## Project Identity\n- **Name:** app\n';

    test('creates marked generated section plus user-notes stub when no file exists', () => {
        const merged = mergeSsotContent(null, generated);
        assert.equal(merged.action, 'created');
        assert.equal(merged.content.includes(SSOT_GENERATED_START), true);
        assert.equal(merged.content.includes(SSOT_GENERATED_END), true);
        assert.equal(merged.content.includes('## User Notes'), true);
    });

    test('replaces only the marked region and preserves text outside it verbatim', () => {
        const existing =
            'my own heading\n\n' +
            `${SSOT_GENERATED_START}\n# old — stale generated\n${SSOT_GENERATED_END}\n` +
            '\n## User Notes\nremember the courier rule\n';
        const merged = mergeSsotContent(existing, generated);
        assert.equal(merged.action, 'replaced-generated');
        assert.equal(merged.content.includes('stale generated'), false);
        assert.equal(merged.content.includes('- **Name:** app'), true);
        assert.equal(merged.content.startsWith('my own heading\n\n'), true);
        assert.equal(
            merged.content.endsWith('\n## User Notes\nremember the courier rule\n'),
            true
        );
    });

    test('legacy auto-generated file: existing text kept, marked section appended once', () => {
        const legacy = generated + '\nuser edit inside the old unmarked file\n';
        const merged = mergeSsotContent(legacy, generated);
        assert.equal(merged.action, 'appended-generated');
        assert.equal(merged.content.startsWith(legacy.trimEnd()), true);
        assert.equal(merged.content.includes('user edit inside the old unmarked file'), true);
        // Second regeneration now replaces the marked region in place.
        const again = mergeSsotContent(merged.content, generated);
        assert.equal(again.action, 'replaced-generated');
        assert.equal(again.content.includes('user edit inside the old unmarked file'), true);
    });

    test('hand-written SSOT without generated signature is returned unchanged', () => {
        const mine = '# My own SSOT\n\nEverything here is mine.\n';
        const merged = mergeSsotContent(mine, generated);
        assert.equal(merged.action, 'skipped-user-file');
        assert.equal(merged.content, mine);
    });

    test('malformed markers are returned unchanged instead of guessed at', () => {
        const broken = `${SSOT_GENERATED_START}\nno end marker, user text below\n`;
        const merged = mergeSsotContent(broken, generated);
        assert.equal(merged.action, 'skipped-malformed-markers');
        assert.equal(merged.content, broken);
    });

    test('regenerate on editor switch refreshes generated facts, keeps user notes', () => {
        const root = makeTempProject('mission-ssot-merge-');
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'app-one' }));
        const ssot = new SsotManager(root, () => { });
        ssot.regenerate();

        const ssotPath = path.join(root, '.zombiecoder', 'SSOT.md');
        fs.appendFileSync(ssotPath, '\nremember: COD orders need variant selection\n');
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'app-two' }));

        const content = ssot.regenerate();
        assert.equal(content.includes('# app-two — Project Context'), true);
        assert.equal(content.includes('# app-one — Project Context'), false);
        assert.equal(content.includes('remember: COD orders need variant selection'), true);
        assert.equal(content, fs.readFileSync(ssotPath, 'utf8'));
        assert.deepEqual(tempLeftovers(path.join(root, '.zombiecoder')), []);
    });

    test('regenerate leaves a hand-written SSOT untouched and logs the skip', () => {
        const root = makeTempProject('mission-ssot-skip-');
        const dir = path.join(root, '.zombiecoder');
        fs.mkdirSync(dir, { recursive: true });
        const ssotPath = path.join(dir, 'SSOT.md');
        const mine = '# My own SSOT\n\nDo not overwrite.\n';
        fs.writeFileSync(ssotPath, mine);

        const logs: string[] = [];
        const ssot = new SsotManager(root, (message) => logs.push(message));
        const content = ssot.regenerate();
        assert.equal(content, mine);
        assert.equal(fs.readFileSync(ssotPath, 'utf8'), mine);
        assert.equal(logs.some((line) => line.includes('skipped')), true);
    });
});
