// Written 2026-12-09. NOT RUN — not executed on Muse's machine
// (execution-risk constraint). Run on Sahon's machine.
//
// Covers Phase 2 footprint bootstrap: the filled rule, names-only
// structure scan, footprint written when missing/unfilled, a filled
// footprint never overwritten, and missing logs stated as "not found"
// with log content never read.

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    buildFootprintSection,
    classifyStructure,
    collectTemplateLines,
    formatLogFindings,
    isFootprintFilled,
    mergeBootstrapFootprint,
    runFootprintBootstrap,
} from '../footprintBootstrap';
import { FOOTPRINT_SECTION_MARKER } from '../footprintScanner';
import { footprintTemplate } from '../stackTemplates';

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

function syllabusPath(root: string): string {
    return path.join(root, '.zombiecoder', 'agents', 'syllabus.md');
}

function writeSyllabus(root: string, content: string): void {
    fs.mkdirSync(path.dirname(syllabusPath(root)), { recursive: true });
    fs.writeFileSync(syllabusPath(root), content);
}

describe('isFootprintFilled — the filled rule', () => {
    test('no section is not filled', () => {
        assert.equal(isFootprintFilled('# Syllabus\n\n## Rules\n1. Be exact.\n'), false);
        assert.equal(isFootprintFilled(''), false);
    });

    test('a mid-line mention of the marker is not a section', () => {
        assert.equal(
            isFootprintFilled(`I read about ${FOOTPRINT_SECTION_MARKER} in the docs.\n`),
            false
        );
    });

    test('placeholder-only section is not filled', () => {
        const syllabus =
            `${FOOTPRINT_SECTION_MARKER}\n\n- Stack: {{stack}}\n- TODO: fill this in\n` +
            '- Current state: not recorded yet\n\n---\n';
        assert.equal(isFootprintFilled(syllabus), false);
    });

    test('an untouched stack footprint template is not filled', () => {
        const syllabus = `# Syllabus\n\n${footprintTemplate('laravel')}\n## Notes\nkeep\n`;
        assert.equal(isFootprintFilled(syllabus, collectTemplateLines()), false);
    });

    test('a scanner-only language table is not filled', () => {
        const syllabus =
            `${FOOTPRINT_SECTION_MARKER}\n\n` +
            'Auto-detected from the active workspace by the ZombieCoder extension:\n\n' +
            '| Language | File Count | Sample Files |\n' +
            '|----------|-----------|--------------|\n' +
            '| php | 12 | `index.php` |\n\n---\n';
        assert.equal(isFootprintFilled(syllabus), false);
    });

    test('hand-written footprint content is filled', () => {
        const syllabus =
            `${FOOTPRINT_SECTION_MARKER}\n\nThis shop runs Laravel on cPanel.\n\n---\n`;
        assert.equal(isFootprintFilled(syllabus), true);
    });

    test('a bootstrap-written section is filled', () => {
        const section = buildFootprintSection({
            projectName: 'shop',
            detection: { stack: 'laravel', evidence: ['composer.json', 'artisan'] },
            structure: classifyStructure(['app', 'composer.json'], new Set(['app'])),
            logFindings: [{ candidate: 'storage/logs/laravel.log', exists: false }],
        });
        assert.equal(isFootprintFilled(`# Syllabus\n\n${section}`), true);
    });
});

describe('classifyStructure — names only, deterministic', () => {
    test('groups dirs, markers, entry points and config by name', () => {
        const scan = classifyStructure(
            ['src', 'app', 'node_modules', '.zombiecoder', 'package.json', 'tsconfig.json', 'server.js'],
            new Set(['src', 'app', 'node_modules', '.zombiecoder'])
        );
        assert.deepEqual(scan.topLevelDirs, ['app', 'src']);
        assert.deepEqual(scan.markerFiles, ['package.json', 'tsconfig.json']);
        assert.deepEqual(scan.entryPoints, ['server.js']);
        assert.deepEqual(scan.configFiles, ['tsconfig.json']);
    });

    test('nested entry probes are reported when present', () => {
        const scan = classifyStructure(
            ['public', 'composer.json'],
            new Set(['public']),
            ['public/index.php']
        );
        assert.deepEqual(scan.entryPoints, ['public/index.php']);
        assert.equal(scan.present.has('public/index.php'), true);
    });

    test('empty root yields empty groups, nothing guessed', () => {
        const scan = classifyStructure([], new Set());
        assert.deepEqual(scan.topLevelDirs, []);
        assert.deepEqual(scan.markerFiles, []);
        assert.deepEqual(scan.entryPoints, []);
        assert.deepEqual(scan.configFiles, []);
    });
});

describe('formatLogFindings — existence only, never content', () => {
    test('missing log is stated not found', () => {
        const lines = formatLogFindings([
            { candidate: 'storage/logs/laravel.log', exists: false },
        ]);
        assert.deepEqual(lines, ['- `storage/logs/laravel.log` — not found']);
    });

    test('existing log reports size and last modified only', () => {
        const lines = formatLogFindings([
            {
                candidate: 'logs/app.log',
                exists: true,
                sizeBytes: 1234,
                modifiedIso: '2026-12-09T00:00:00.000Z',
            },
        ]);
        assert.equal(lines[0].includes('exists, 1234 bytes'), true);
        assert.equal(lines[0].includes('2026-12-09T00:00:00.000Z'), true);
    });

    test('no candidates is stated plainly', () => {
        const lines = formatLogFindings([]);
        assert.equal(lines[0].includes('No log candidates'), true);
    });
});

describe('mergeBootstrapFootprint — Phase 1 preservation rules', () => {
    const section = `${FOOTPRINT_SECTION_MARKER}\n\n- Project: shop\n- Stack: php\n\n---\n`;

    test('appends when no section exists, preserving existing text', () => {
        const merged = mergeBootstrapFootprint('# Syllabus\n\n## Rules\n1. Be exact.\n', section);
        assert.equal(merged.action, 'appended');
        assert.equal(merged.content.includes('## Rules'), true);
        assert.equal(merged.content.includes('- Stack: php'), true);
    });

    test('replaces an unfilled section and preserves user content below it', () => {
        const existing =
            '# Syllabus\n\n' +
            `${FOOTPRINT_SECTION_MARKER}\n\n- Stack: {{stack}}\n\n---\n` +
            '\n## My Notes\nDo not delete this.\n';
        const merged = mergeBootstrapFootprint(existing, section);
        assert.equal(merged.action, 'replaced-unfilled');
        assert.equal(merged.content.includes('{{stack}}'), false);
        assert.equal(merged.content.endsWith('## My Notes\nDo not delete this.\n'), true);
        assert.equal(merged.content.split(FOOTPRINT_SECTION_MARKER).length - 1, 1);
    });

    test('filled footprint is returned byte-identical', () => {
        const existing =
            `${FOOTPRINT_SECTION_MARKER}\n\nHand-written truth about this project.\n\n---\n`;
        const merged = mergeBootstrapFootprint(existing, section);
        assert.equal(merged.action, 'already-filled');
        assert.equal(merged.content, existing);
    });
});

describe('runFootprintBootstrap — check chain end to end', () => {
    test('writes footprint when mission folder and syllabus are missing (laravel)', () => {
        const root = makeTempProject('footprint-laravel-');
        fs.writeFileSync(path.join(root, 'composer.json'), '{"name":"shop"}');
        fs.writeFileSync(path.join(root, 'artisan'), '#!/usr/bin/env php');
        fs.mkdirSync(path.join(root, 'app'));

        const result = runFootprintBootstrap(root, () => { });
        assert.equal(result.action, 'written');
        assert.equal(result.stack, 'laravel');

        const syllabus = fs.readFileSync(syllabusPath(root), 'utf8');
        assert.equal(syllabus.includes(FOOTPRINT_SECTION_MARKER), true);
        assert.equal(syllabus.includes(`- Project: ${path.basename(root)}`), true);
        assert.equal(syllabus.includes('- Stack: laravel'), true);
        assert.equal(syllabus.includes('`composer.json`'), true);
        assert.equal(syllabus.includes('`app/`'), true);
        assert.equal(syllabus.includes('- `storage/logs/laravel.log` — not found'), true);
        assert.equal(syllabus.includes('Current state: not recorded yet'), true);
        // Atomic write: no temp files left behind.
        const leftovers = fs
            .readdirSync(path.dirname(syllabusPath(root)))
            .filter((entry) => entry.endsWith('.tmp'));
        assert.deepEqual(leftovers, []);
    });

    test('second run sees the filled footprint and changes nothing', () => {
        const root = makeTempProject('footprint-second-');
        fs.writeFileSync(path.join(root, 'package.json'), '{"name":"api"}');
        fs.writeFileSync(path.join(root, 'server.js'), 'console.log(1);');

        const first = runFootprintBootstrap(root, () => { });
        assert.equal(first.action, 'written');
        assert.equal(first.stack, 'node');
        const afterFirst = fs.readFileSync(syllabusPath(root), 'utf8');

        const second = runFootprintBootstrap(root, () => { });
        assert.equal(second.action, 'already-filled');
        assert.equal(fs.readFileSync(syllabusPath(root), 'utf8'), afterFirst);
    });

    test('never overwrites a hand-filled footprint', () => {
        const root = makeTempProject('footprint-handfilled-');
        fs.writeFileSync(path.join(root, 'composer.json'), '{"name":"shop"}');
        const mine =
            '# My Syllabus\n\n' +
            `${FOOTPRINT_SECTION_MARKER}\n\n` +
            'This project is a COD shop; variant selection is mandatory.\n\n---\n' +
            '\n## Notes\nkeep me\n';
        writeSyllabus(root, mine);

        const result = runFootprintBootstrap(root, () => { });
        assert.equal(result.action, 'already-filled');
        assert.equal(fs.readFileSync(syllabusPath(root), 'utf8'), mine);
    });

    test('replaces an untouched template footprint, preserving notes below', () => {
        const root = makeTempProject('footprint-template-');
        fs.writeFileSync(path.join(root, 'composer.json'), '{"name":"site"}');
        fs.writeFileSync(path.join(root, 'index.php'), '<?php echo 1;');
        writeSyllabus(
            root,
            `# Syllabus\n\n${footprintTemplate('php')}\n## My Notes\nkeep me\n`
        );

        const result = runFootprintBootstrap(root, () => { });
        assert.equal(result.action, 'written');
        assert.equal(result.stack, 'php');
        const syllabus = fs.readFileSync(syllabusPath(root), 'utf8');
        assert.equal(syllabus.includes('- Stack: php'), true);
        assert.equal(syllabus.includes('{{stack_evidence}}'), false);
        assert.equal(syllabus.includes('## My Notes\nkeep me\n'), true);
        assert.equal(syllabus.split(FOOTPRINT_SECTION_MARKER).length - 1, 1);
    });

    test('missing logs are stated not found for every candidate', () => {
        const root = makeTempProject('footprint-nolog-');
        fs.writeFileSync(path.join(root, 'package.json'), '{"name":"api"}');

        const result = runFootprintBootstrap(root, () => { });
        assert.equal(result.action, 'written');
        const syllabus = fs.readFileSync(syllabusPath(root), 'utf8');
        assert.equal(syllabus.includes('- `logs/app.log` — not found'), true);
        assert.equal(syllabus.includes('- `app.log` — not found'), true);
        assert.equal(syllabus.includes('- `error.log` — not found'), true);
    });

    test('existing log reports size/mtime and never its content', () => {
        const root = makeTempProject('footprint-log-');
        fs.writeFileSync(path.join(root, 'composer.json'), '{"name":"shop"}');
        fs.writeFileSync(path.join(root, 'artisan'), '#!/usr/bin/env php');
        const logDir = path.join(root, 'storage', 'logs');
        fs.mkdirSync(logDir, { recursive: true });
        const secret = 'LOG-CONTENT-MUST-NOT-APPEAR';
        fs.writeFileSync(path.join(logDir, 'laravel.log'), secret);

        const result = runFootprintBootstrap(root, () => { });
        assert.equal(result.action, 'written');
        const syllabus = fs.readFileSync(syllabusPath(root), 'utf8');
        assert.equal(
            syllabus.includes(
                `- \`storage/logs/laravel.log\` — exists, ${secret.length} bytes`
            ),
            true
        );
        assert.equal(syllabus.includes(secret), false);
    });

    test('names-only scan: package.json and source contents never leak', () => {
        const root = makeTempProject('footprint-names-');
        const marker = 'CONTENT-MUST-NOT-APPEAR';
        fs.writeFileSync(
            path.join(root, 'package.json'),
            JSON.stringify({ name: marker, dependencies: { next: '14.0.0' } })
        );
        fs.writeFileSync(path.join(root, 'index.js'), `// ${marker}`);

        const result = runFootprintBootstrap(root, () => { });
        assert.equal(result.action, 'written');
        // package.json text was used only for next-dependency detection.
        assert.equal(result.stack, 'next');
        const syllabus = fs.readFileSync(syllabusPath(root), 'utf8');
        assert.equal(syllabus.includes(marker), false);
        assert.equal(syllabus.includes('- Stack: next'), true);
    });

    test('unknown stack still writes an honest footprint', () => {
        const root = makeTempProject('footprint-unknown-');
        fs.writeFileSync(path.join(root, 'README.md'), '# hi');

        const result = runFootprintBootstrap(root, () => { });
        assert.equal(result.action, 'written');
        assert.equal(result.stack, 'unknown');
        const syllabus = fs.readFileSync(syllabusPath(root), 'utf8');
        assert.equal(syllabus.includes('- Stack: unknown'), true);
        assert.equal(syllabus.includes('no marker files found'), true);
        assert.equal(syllabus.includes('No log candidates'), true);
    });
});
