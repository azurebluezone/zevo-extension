// Written 2026-12-09. NOT RUN on Muse machine (execution-risk constraint).
// Run on Sahon's machine: npm test
//
// Covers Phase 3 worker A: shipped agents/*.md copied to
// <workspace>/.zombiecoder/agent/ on first run, copy-if-absent only,
// user-edited files never overwritten, partial existence, and failures
// that log and continue instead of throwing into activation.

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AGENT_FILE_NAMES, ensureAgentFiles, planAgentFileCopies } from '../agentFiles';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

after(() => {
    for (const dir of tempDirs) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/** Fake extension install dir with shipped agents/vampire.md + zombie.md. */
function makeExtensionDir(): string {
    const extensionPath = makeTempDir('agent-files-ext-');
    const agentsDir = path.join(extensionPath, 'agents');
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.writeFileSync(path.join(agentsDir, 'vampire.md'), '# Vampire shipped\n');
    fs.writeFileSync(path.join(agentsDir, 'zombie.md'), '# Zombie shipped\n');
    return extensionPath;
}

function targetDir(workspaceRoot: string): string {
    return path.join(workspaceRoot, '.zombiecoder', 'agent');
}

describe('planAgentFileCopies — pure copy-if-absent decision', () => {
    test('copies everything when nothing exists yet', () => {
        assert.deepEqual(planAgentFileCopies([]), ['vampire.md', 'zombie.md']);
    });

    test('copies nothing when both files already exist', () => {
        assert.deepEqual(planAgentFileCopies(['vampire.md', 'zombie.md']), []);
    });

    test('partial existence copies only the missing file', () => {
        assert.deepEqual(planAgentFileCopies(['vampire.md']), ['zombie.md']);
        assert.deepEqual(planAgentFileCopies(['zombie.md']), ['vampire.md']);
    });

    test('unrelated files in the folder do not block the copy', () => {
        assert.deepEqual(
            planAgentFileCopies(['notes.md', 'syllabus.md']),
            ['vampire.md', 'zombie.md']
        );
    });
});

describe('ensureAgentFiles — first run copy', () => {
    test('copies both shipped files into .zombiecoder/agent with exact content', () => {
        const extensionPath = makeExtensionDir();
        const workspaceRoot = makeTempDir('agent-files-ws-');

        const result = ensureAgentFiles(extensionPath, workspaceRoot, () => { });

        assert.deepEqual(result.copied, [...AGENT_FILE_NAMES]);
        assert.deepEqual(result.skippedExisting, []);
        assert.deepEqual(result.failed, []);
        assert.equal(
            fs.readFileSync(path.join(targetDir(workspaceRoot), 'vampire.md'), 'utf8'),
            '# Vampire shipped\n'
        );
        assert.equal(
            fs.readFileSync(path.join(targetDir(workspaceRoot), 'zombie.md'), 'utf8'),
            '# Zombie shipped\n'
        );
        // No temp files left behind by the atomic-ish write.
        const leftovers = fs
            .readdirSync(targetDir(workspaceRoot))
            .filter((entry) => entry.endsWith('.tmp'));
        assert.deepEqual(leftovers, []);
    });

    test('second run copies nothing and reports both as existing', () => {
        const extensionPath = makeExtensionDir();
        const workspaceRoot = makeTempDir('agent-files-ws-');

        ensureAgentFiles(extensionPath, workspaceRoot, () => { });
        const second = ensureAgentFiles(extensionPath, workspaceRoot, () => { });

        assert.deepEqual(second.copied, []);
        assert.deepEqual(second.skippedExisting, [...AGENT_FILE_NAMES]);
        assert.deepEqual(second.failed, []);
    });
});

describe('ensureAgentFiles — user edits are never overwritten', () => {
    test('a user-edited vampire.md survives; only zombie.md is copied', () => {
        const extensionPath = makeExtensionDir();
        const workspaceRoot = makeTempDir('agent-files-ws-');
        fs.mkdirSync(targetDir(workspaceRoot), { recursive: true });
        const edited = '# Vampire — my own edited rules\n';
        fs.writeFileSync(path.join(targetDir(workspaceRoot), 'vampire.md'), edited);

        const result = ensureAgentFiles(extensionPath, workspaceRoot, () => { });

        assert.deepEqual(result.copied, ['zombie.md']);
        assert.deepEqual(result.skippedExisting, ['vampire.md']);
        assert.deepEqual(result.failed, []);
        assert.equal(
            fs.readFileSync(path.join(targetDir(workspaceRoot), 'vampire.md'), 'utf8'),
            edited
        );
    });

    test('both files user-edited: nothing copied, contents untouched', () => {
        const extensionPath = makeExtensionDir();
        const workspaceRoot = makeTempDir('agent-files-ws-');
        fs.mkdirSync(targetDir(workspaceRoot), { recursive: true });
        fs.writeFileSync(path.join(targetDir(workspaceRoot), 'vampire.md'), 'mine v\n');
        fs.writeFileSync(path.join(targetDir(workspaceRoot), 'zombie.md'), 'mine z\n');

        const result = ensureAgentFiles(extensionPath, workspaceRoot, () => { });

        assert.deepEqual(result.copied, []);
        assert.equal(
            fs.readFileSync(path.join(targetDir(workspaceRoot), 'vampire.md'), 'utf8'),
            'mine v\n'
        );
        assert.equal(
            fs.readFileSync(path.join(targetDir(workspaceRoot), 'zombie.md'), 'utf8'),
            'mine z\n'
        );
    });
});

describe('ensureAgentFiles — failures log and continue, never throw', () => {
    test('no workspace folder open is a no-op', () => {
        const extensionPath = makeExtensionDir();
        const logs: string[] = [];

        const result = ensureAgentFiles(extensionPath, undefined, (m) => logs.push(m));

        assert.deepEqual(result, { copied: [], skippedExisting: [], failed: [] });
        assert.equal(logs.length, 1);
    });

    test('missing shipped file fails that file only, the other still copies', () => {
        const extensionPath = makeTempDir('agent-files-ext-');
        const agentsDir = path.join(extensionPath, 'agents');
        fs.mkdirSync(agentsDir, { recursive: true });
        fs.writeFileSync(path.join(agentsDir, 'zombie.md'), '# Zombie shipped\n');
        const workspaceRoot = makeTempDir('agent-files-ws-');
        const logs: string[] = [];

        const result = ensureAgentFiles(extensionPath, workspaceRoot, (m) => logs.push(m));

        assert.deepEqual(result.copied, ['zombie.md']);
        assert.equal(result.failed.length, 1);
        assert.equal(result.failed[0].name, 'vampire.md');
        assert.equal(logs.some((line) => line.includes('vampire.md')), true);
        assert.equal(
            fs.existsSync(path.join(targetDir(workspaceRoot), 'vampire.md')),
            false
        );
    });

    test('unreadable destination aborts without overwriting anything', () => {
        const extensionPath = makeExtensionDir();
        const workspaceRoot = makeTempDir('agent-files-ws-');
        // A regular file where the agent directory should be: readdir and
        // mkdir both fail, and nothing may be written over it.
        fs.mkdirSync(path.join(workspaceRoot, '.zombiecoder'), { recursive: true });
        fs.writeFileSync(targetDir(workspaceRoot), 'not a directory\n');

        const result = ensureAgentFiles(extensionPath, workspaceRoot, () => { });

        assert.deepEqual(result.copied, []);
        assert.equal(result.failed.length, AGENT_FILE_NAMES.length);
        assert.equal(fs.readFileSync(targetDir(workspaceRoot), 'utf8'), 'not a directory\n');
    });
});
