import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MemoryManager } from '../memoryManager';

const tempDirs: string[] = [];

function makeTempProject(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mission-memory-'));
    tempDirs.push(root);
    return root;
}

after(() => {
    for (const root of tempDirs) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

describe('MemoryManager — active window and archive', () => {
    test('creates memory files when appending without prior initialization', () => {
        const root = makeTempProject();
        const manager = new MemoryManager(root, () => { });
        manager.appendSession({ sessionId: 'session-a', agent: 'tester', summary: 'first request' });

        assert.equal(manager.readMemory().length, 1);
        assert.equal(fs.existsSync(path.join(manager.getSessionsDir(), '..', 'memory.archive.json')), true);
        assert.equal(manager.readMemory()[0].summary, 'first request');
    });

    test('keeps five active entries, archives every entry, and tracks session metadata', () => {
        const root = makeTempProject();
        const manager = new MemoryManager(root, () => { });
        manager.ensureDirs();
        for (let index = 1; index <= 7; index++) {
            manager.appendSession({ sessionId: 'session-a', agent: 'tester', summary: `request ${index}` });
        }

        const active = manager.readMemory();
        const archivePath = path.join(root, '.zombiecoder', 'agents', 'memory.archive.json');
        const archive = fs.readFileSync(archivePath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
        const state = JSON.parse(fs.readFileSync(manager.getMemoryPath(), 'utf8'));
        assert.deepEqual(active.map((entry) => entry.summary), ['request 3', 'request 4', 'request 5', 'request 6', 'request 7']);
        assert.equal(archive.length, 7);
        assert.equal(state.current_session.id, 'session-a');
        assert.equal(state.current_session.message_count, 7);
        assert.equal(state.current_session.summary, 'request 7');
        assert.equal(state.session_index.total_sessions, 1);
        assert.equal(state.session_index.total_archived, 7);
    });

    test('increments the session index when the session id changes', () => {
        const manager = new MemoryManager(makeTempProject(), () => { });
        manager.appendSession({ sessionId: 'session-a', agent: 'tester', summary: 'first' });
        manager.appendSession({ sessionId: 'session-b', agent: 'tester', summary: 'second' });
        const state = JSON.parse(fs.readFileSync(manager.getMemoryPath(), 'utf8'));
        assert.equal(state.session_index.total_sessions, 2);
        assert.equal(state.current_session.id, 'session-b');
        assert.equal(state.current_session.message_count, 1);
    });
});
