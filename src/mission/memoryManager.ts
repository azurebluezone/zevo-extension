/**
 * MemoryManager — client-side `.zombiecoder/agents/memory.json` store.
 *
 * Stores recent conversation summaries locally so project context remains
 * available regardless of which OpenAI-compatible inference backend is used.
 * The active memory is bounded to a handful of entries, with a local archive.
 */

import * as fs from 'fs';
import * as path from 'path';

export interface SessionMemoryEntry {
    sessionId: string;
    timestamp: string;
    agent: string;
    summary: string;
}

/**
 * Active memory window. Only the most recent MAX_MEMORY_ENTRIES are kept in
 * `memory.json` (kept small + cheap to inject); every input — including the
 * latest — is also appended to `memory.archive.json` so history is never lost
 * when the active window is pruned (requirement: "save last 5 + archive latest").
 */
const MAX_MEMORY_ENTRIES = 5;

/** Monotonic suffix so concurrent atomic writes never share a temp name. */
let atomicWriteCounter = 0;

/**
 * Write a file atomically: write + fsync a temp file in the SAME directory,
 * then rename over the target. A crash mid-write leaves either the old file
 * or the new file, never a torn one. Same directory keeps the rename on one
 * filesystem, where rename replaces the target atomically. On failure the
 * temp file is removed and the original error is rethrown.
 *
 * Lives here because memory.json is the primary consumer; footprintScanner
 * and ssotManager import it for their syllabus/SSOT writes.
 */
export function writeFileAtomicSync(filePath: string, content: string): void {
    const tempPath = path.join(
        path.dirname(filePath),
        `.${path.basename(filePath)}.${process.pid}.${atomicWriteCounter++}.tmp`
    );
    let fd: number | undefined;
    try {
        fd = fs.openSync(tempPath, 'w');
        fs.writeSync(fd, content, null, 'utf8');
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = undefined;
        fs.renameSync(tempPath, filePath);
    } catch (error) {
        if (fd !== undefined) {
            try {
                fs.closeSync(fd);
            } catch {
                // already closed — the original error matters, not this one
            }
        }
        try {
            fs.unlinkSync(tempPath);
        } catch {
            // temp file may never have been created
        }
        throw error;
    }
}

/**
 * Stable local memory structure for ZombieCoder's context builder.
 */
function createDefaultMemory(): Record<string, unknown> {
    return {
        current_session: {
            id: null,
            started_at: null,
            message_count: 0,
            summary: null,
        },
        recent_context: [],
        session_index: {
            last_accessed: null,
            total_sessions: 0,
            total_archived: 0,
        },
        entries: [],
    };
}

export class MemoryManager {
    private readonly agentsDir: string;

    constructor(
        private readonly workspaceRoot: string,
        private readonly log: (message: string) => void
    ) {
        this.agentsDir = path.join(workspaceRoot, '.zombiecoder', 'agents');
    }

    public ensureDirs(): void {
        fs.mkdirSync(path.join(this.workspaceRoot, '.zombiecoder'), { recursive: true });
        fs.mkdirSync(this.agentsDir, { recursive: true });
        fs.mkdirSync(path.join(this.agentsDir, 'sessions'), { recursive: true });
        // Create memory.json UPFRONT with the FULL server-compatible structure
        // so session memory exists from the very first run AND the server's
        // readMemory()/archiveSession() never crash on missing keys.
        if (!fs.existsSync(this.getMemoryPath())) {
            try {
                writeFileAtomicSync(
                    this.getMemoryPath(),
                    JSON.stringify(createDefaultMemory(), null, 2)
                );
                this.log(`Memory file created: ${this.getMemoryPath()}`);
            } catch (error) {
                this.log(
                    `Memory file create failed: ${error instanceof Error ? error.message : String(error)}`
                );
            }
        }
    }

    public getMemoryPath(): string {
        return path.join(this.agentsDir, 'memory.json');
    }

    public getSessionsDir(): string {
        return path.join(this.agentsDir, 'sessions');
    }

    public readMemory(): SessionMemoryEntry[] {
        try {
            const raw = fs.readFileSync(this.getMemoryPath(), 'utf8');
            const parsed = JSON.parse(raw) as { entries?: SessionMemoryEntry[] };
            return Array.isArray(parsed.entries) ? parsed.entries : [];
        } catch {
            return [];
        }
    }

    public appendSession(entry: Omit<SessionMemoryEntry, 'timestamp'>): void {
        this.ensureDirs();
        // Preserve the FULL server-compatible structure — never replace the
        // whole file with just `{ entries: [...] }` (that would drop
        // current_session / recent_context / session_index again).
        let memory: Record<string, unknown> = createDefaultMemory();
        try {
            const raw = fs.readFileSync(this.getMemoryPath(), 'utf8');
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                memory = { ...memory, ...parsed };
            }
        } catch {
            // fall back to defaults
        }

        const current = Array.isArray(memory.entries)
            ? (memory.entries as SessionMemoryEntry[])
            : [];
        const stampedEntry: SessionMemoryEntry = { ...entry, timestamp: new Date().toISOString() };
        current.push(stampedEntry);
        memory.entries = current.slice(-MAX_MEMORY_ENTRIES);

        const now = stampedEntry.timestamp;
        const currentSession = (memory.current_session ?? {}) as Record<string, unknown>;
        const sessionIndex = (memory.session_index ?? {}) as Record<string, unknown>;
        if (currentSession.id !== entry.sessionId) {
            sessionIndex.total_sessions = Number(sessionIndex.total_sessions ?? 0) + 1;
            currentSession.id = entry.sessionId;
            currentSession.started_at = now;
            currentSession.message_count = 0;
        }
        currentSession.message_count = Number(currentSession.message_count ?? 0) + 1;
        currentSession.summary = entry.summary;
        sessionIndex.last_accessed = now;
        memory.current_session = currentSession;
        memory.session_index = sessionIndex;
        if (this.archiveEntry(stampedEntry)) {
            sessionIndex.total_archived = Number(sessionIndex.total_archived ?? 0) + 1;
        }

        try {
            // Atomic: a crash here must not leave a torn memory.json that the
            // next append would fail to parse and silently reset to defaults.
            writeFileAtomicSync(this.getMemoryPath(), JSON.stringify(memory, null, 2));
            this.log(`Memory appended for ${entry.agent} (${entry.sessionId})`);
        } catch (error) {
            this.log(
                `Memory write failed: ${error instanceof Error ? error.message : String(error)}`
            );
        }

        // Archive every input (including the latest) so the full history is
        // preserved even though the active window is pruned to the last
        // MAX_MEMORY_ENTRIES. One JSON object per line (JSONL) — append-only,
        // no full-file reparse needed.
    }

    /**
     * Append-only archive of every memory input. The active `entries` window
     * is pruned to the last MAX_MEMORY_ENTRIES, but the complete history is
     * kept here so the latest input is always recoverable.
     */
    private archiveEntry(entry: SessionMemoryEntry): boolean {
        try {
            const archivePath = path.join(this.agentsDir, 'memory.archive.json');
            // Append-only JSONL stays a plain append on purpose: rewriting the
            // whole archive atomically would re-read/rewrite unbounded history
            // per entry, and a crash mid-append can only tear the last line,
            // never the history before it.
            fs.appendFileSync(archivePath, JSON.stringify(entry) + '\n', 'utf8');
            return true;
        } catch (error) {
            this.log(
                `Memory archive failed: ${error instanceof Error ? error.message : String(error)}`
            );
            return false;
        }
    }
}
