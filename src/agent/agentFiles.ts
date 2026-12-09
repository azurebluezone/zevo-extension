/**
 * Agent definition files: Vampire (plan agent) and Zombie (build agent).
 *
 * The canonical definitions ship inside the extension at `agents/*.md`.
 * On activation they are copied to `<workspace>/.zombiecoder/agent/` so
 * the user can read and edit them per project. Copy is copy-if-absent
 * only: an existing file is the user's (possibly edited) copy and is
 * never overwritten, merged, or deleted by the extension.
 *
 * This module never throws. Every failure is logged and reported in the
 * result, so a bad workspace path or a missing shipped file can never
 * break extension activation.
 */

import * as fs from 'fs';
import * as path from 'path';

/** Agent definition files shipped in the extension's `agents/` folder. */
export const AGENT_FILE_NAMES: readonly string[] = ['vampire.md', 'zombie.md'];

export interface AgentFileFailure {
    name: string;
    error: string;
}

export interface EnsureAgentFilesResult {
    /** Files copied from the extension into the workspace on this run. */
    copied: string[];
    /** Files already present in the workspace; left exactly as they were. */
    skippedExisting: string[];
    /** Files that could not be copied; activation continues regardless. */
    failed: AgentFileFailure[];
}

/**
 * Pure decision: given the names already present in the destination
 * folder, which shipped files still need copying? Anything already
 * present — user-edited or not — is never copied over.
 */
export function planAgentFileCopies(
    existingNames: Iterable<string>,
    shippedNames: readonly string[] = AGENT_FILE_NAMES
): string[] {
    const existing = new Set(existingNames);
    return shippedNames.filter((name) => !existing.has(name));
}

let tempCounter = 0;

/**
 * Write `content` to `targetPath` only if it does not exist yet.
 *
 * The content goes to a temp file in the same directory first (write +
 * fsync), then `linkSync` creates the target name pointing at it.
 * Unlike rename — see writeFileAtomicSync in mission/memoryManager,
 * which replaces its target by design — link fails with EEXIST when the
 * target already exists, so even a file created between the existence
 * check and the write is never overwritten. Filesystems without hard
 * links fall back to rename, but only after re-checking absence.
 *
 * Returns true when the file was created, false when it already existed.
 */
function writeFileIfAbsentSync(targetPath: string, content: string): boolean {
    const tempPath = path.join(
        path.dirname(targetPath),
        `.${path.basename(targetPath)}.${process.pid}.${tempCounter++}.tmp`
    );
    let fd: number | undefined;
    try {
        fd = fs.openSync(tempPath, 'w');
        fs.writeSync(fd, content, null, 'utf8');
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = undefined;
        try {
            fs.linkSync(tempPath, targetPath);
            return true;
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'EEXIST') {
                return false;
            }
            if (code === 'EPERM' || code === 'EXDEV' || code === 'ENOTSUP' || code === 'EINVAL') {
                // No hard-link support on this filesystem. Rename is the
                // fallback, but only while the target is still absent.
                if (fs.existsSync(targetPath)) {
                    return false;
                }
                fs.renameSync(tempPath, targetPath);
                return true;
            }
            throw error;
        }
    } finally {
        if (fd !== undefined) {
            try {
                fs.closeSync(fd);
            } catch {
                // already closed — the original outcome matters, not this
            }
        }
        try {
            fs.unlinkSync(tempPath);
        } catch {
            // temp file was renamed into place, or never created
        }
    }
}

/**
 * Copy shipped `agents/*.md` into `<workspaceRoot>/.zombiecoder/agent/`,
 * skipping any file that already exists there.
 *
 * `workspaceRoot` undefined (no folder open) is a no-op: agent files
 * belong to a workspace, never to the extension install directory.
 * Never throws; failures are logged and returned.
 */
export function ensureAgentFiles(
    extensionPath: string,
    workspaceRoot: string | undefined,
    log: (message: string) => void
): EnsureAgentFilesResult {
    const result: EnsureAgentFilesResult = { copied: [], skippedExisting: [], failed: [] };

    if (!workspaceRoot) {
        log('Agent files: no workspace folder open, skipping copy.');
        return result;
    }

    const shippedDir = path.join(extensionPath, 'agents');
    const targetDir = path.join(workspaceRoot, '.zombiecoder', 'agent');

    let existingNames: string[] = [];
    try {
        existingNames = fs.readdirSync(targetDir);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            // Destination exists but cannot be read: we cannot prove a
            // file is absent, so copying could overwrite a user edit.
            // Abort the whole copy instead of guessing.
            const message = error instanceof Error ? error.message : String(error);
            log(`Agent files: cannot read ${targetDir} (${message}); skipping copy.`);
            for (const name of AGENT_FILE_NAMES) {
                result.failed.push({ name, error: message });
            }
            return result;
        }
    }

    const toCopy = planAgentFileCopies(existingNames);
    result.skippedExisting = AGENT_FILE_NAMES.filter((name) => !toCopy.includes(name));
    if (toCopy.length === 0) {
        return result;
    }

    try {
        fs.mkdirSync(targetDir, { recursive: true });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log(`Agent files: cannot create ${targetDir} (${message}); skipping copy.`);
        for (const name of toCopy) {
            result.failed.push({ name, error: message });
        }
        return result;
    }

    for (const name of toCopy) {
        try {
            const content = fs.readFileSync(path.join(shippedDir, name), 'utf8');
            const created = writeFileIfAbsentSync(path.join(targetDir, name), content);
            if (created) {
                result.copied.push(name);
                log(`Agent files: copied ${name} to ${targetDir}.`);
            } else {
                // Appeared between the directory listing and the write.
                result.skippedExisting.push(name);
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            result.failed.push({ name, error: message });
            log(`Agent files: failed to copy ${name} (${message}); continuing.`);
        }
    }

    return result;
}
