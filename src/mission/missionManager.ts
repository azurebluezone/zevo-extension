/**
 * MissionManager — maintains extension-owned ZombieCoder workspace context.
 *
 * It creates local SSOT/syllabus/memory files, watches project changes, and
 * exposes bounded context to the request builder.
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { SsotManager } from './ssotManager';
import { WorkspaceWatcher } from './workspaceWatcher';
import { FootprintScanner } from './footprintScanner';
import { MemoryManager } from './memoryManager';
import { runFootprintBootstrap } from './footprintBootstrap';

export interface MissionContext {
    workspaceRoot: string;
    ssot: string;
    syllabus: string;
    memorySummary: string;
    /**
     * Plain-text list of tools returned by the configured MCP endpoint.
     * Injected into the system message so the model knows the available tools
     * instead of wandering.
     */
    mcpTools: string;
}

export interface MissionManagerDeps {
    /**
     * Resolve the current MCP tool summary. Provided by the gateway provider
     * so MissionManager stays decoupled from the McpConnector.
     */
    getMcpTools?: () => string;
}

export class MissionManager implements vscode.Disposable {
    private readonly ssot: SsotManager;
    private readonly watcher: WorkspaceWatcher;
    private readonly footprint: FootprintScanner;
    private readonly memory: MemoryManager;
    private readonly memoryRoot: string;
    private readonly log: (message: string) => void;
    private readonly deps: MissionManagerDeps;
    private initialized = false;
    private readonly sessionId = randomUUID();

    constructor(
        context: vscode.ExtensionContext,
        log: (message: string) => void,
        deps?: MissionManagerDeps
    ) {
        this.log = log;
        this.deps = deps ?? {};
        const workspaceRoot =
            vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? context.extensionUri.fsPath;
        this.memoryRoot = workspaceRoot;
        this.ssot = new SsotManager(workspaceRoot, log);
        this.watcher = new WorkspaceWatcher(this.ssot, log, () => {
            // New directory/file detected → refresh the workspace footprint so
            // the syllabus's "WORKSPACE FOOTPRINT" section stays current.
            // A filled bootstrap footprint is never overwritten, so the
            // language scanner only runs when bootstrap could not fill it.
            try {
                const bootstrap = runFootprintBootstrap(workspaceRoot, this.log);
                if (bootstrap.action === 'written' || bootstrap.action === 'already-filled') {
                    return;
                }
                const footprint = this.footprint.scan();
                this.footprint.updateSyllabus(footprint);
                this.log(
                    `Footprint updated after new files/dirs (${footprint.languages.length} language(s))`
                );
            } catch (error) {
                this.log(
                    `Footprint update failed: ${error instanceof Error ? error.message : String(error)}`
                );
            }
        });
        this.footprint = new FootprintScanner(workspaceRoot, log);
        this.memory = new MemoryManager(workspaceRoot, log);
    }

    public get workspaceRoot(): string {
        return this.ssot.rootDir;
    }
    /**
     * Create `.zombiecoder/` (SSOT + syllabus + memory) client-side. Runs once
     * per extension activation. No user permission prompt on first run.
     */
    public ensureMissionFiles(): void {
        if (this.initialized) {
            return;
        }
        this.initialized = true;

        try {
            this.memory.ensureDirs();
            const ssotContent = this.ssot.regenerate();
            // Footprint bootstrap: writes the project footprint section
            // when it is missing/unfilled, never overwrites a filled one,
            // and never throws — a failure logs and mission init (and
            // chat) continue. The language scanner is the fallback only
            // when bootstrap failed, since it would otherwise replace
            // the bootstrap section it just wrote.
            let bootstrapAction = 'failed';
            try {
                bootstrapAction = runFootprintBootstrap(this.workspaceRoot, this.log).action;
            } catch (error) {
                this.log(
                    `Footprint bootstrap failed (continuing): ${error instanceof Error ? error.message : String(error)}`
                );
            }
            let languageNote = `footprint bootstrap ${bootstrapAction}`;
            if (bootstrapAction === 'failed') {
                const footprint = this.footprint.scan();
                this.footprint.updateSyllabus(footprint);
                languageNote = `${footprint.languages.length} language(s) detected`;
            }
            this.watcher.start();

            this.log(
                `Mission files ensured: SSOT (${ssotContent.length} chars), ${languageNote}`
            );
        } catch (error) {
            this.log(
                `Mission init failed: ${error instanceof Error ? error.message : String(error)}`
            );
        }
    }

    /**
     * Resolve the workspace folder the user is CURRENTLY working in:
     * the folder of the active text editor (multi-root aware), falling back
     * to the primary workspace root. This makes chat context follow the
     * active project instead of always using folder[0].
     */
    private resolveActiveWorkspaceRoot(): string {
        const folders = vscode.workspace.workspaceFolders ?? [];
        if (folders.length <= 1) {
            return this.workspaceRoot;
        }
        const editor = vscode.window.activeTextEditor;
        if (editor) {
            const folder = vscode.workspace.getWorkspaceFolder(editor.document.uri);
            if (folder) {
                return folder.uri.fsPath;
            }
        }
        return this.workspaceRoot;
    }

    /** Assemble the context block injected as the clean system message. */
    public getMissionContext(): MissionContext {
        // Multi-root aware: use the ACTIVE editor's folder so context follows
        // whichever project the user is actually working on.
        const activeRoot = this.resolveActiveWorkspaceRoot();

        let syllabus = '';
        try {
            const syllabusPath = path.join(
                activeRoot,
                '.zombiecoder',
                'agents',
                'syllabus.md'
            );
            if (fs.existsSync(syllabusPath)) {
                syllabus = fs.readFileSync(syllabusPath, 'utf8');
            }
        } catch {
            syllabus = '';
        }

        let ssot = '';
        try {
            const ssotPath = path.join(activeRoot, '.zombiecoder', 'SSOT.md');
            if (fs.existsSync(ssotPath)) {
                ssot = fs.readFileSync(ssotPath, 'utf8');
            }
        } catch {
            ssot = '';
        }

        let memorySummary = '(no session memory yet)';
        try {
            const memPath = path.join(
                activeRoot,
                '.zombiecoder',
                'agents',
                'memory.json'
            );
            if (fs.existsSync(memPath)) {
                const parsed = JSON.parse(fs.readFileSync(memPath, 'utf8')) as {
                    entries?: Array<{ timestamp?: string; agent?: string; summary?: string }>;
                };
                const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
                if (entries.length > 0) {
                    memorySummary = entries
                        .slice(-3)
                        .map(
                            (entry) =>
                                `- [${entry.timestamp ?? ''}] ${entry.agent ?? ''}: ${entry.summary ?? ''}`
                        )
                        .join('\n');
                }
            }
        } catch {
            memorySummary = '(no session memory yet)';
        }

        return {
            workspaceRoot: activeRoot,
            ssot,
            syllabus,
            memorySummary,
            mcpTools: this.deps.getMcpTools?.() ?? '(MCP tools not synced yet)',
        };
    }

    /**
     * Append a memory entry after a successful chat request.
     * This ensures memory.json is populated even when the model can't call tools.
     */
    public appendMemoryEntry(agent: string, summary: string): void {
        const activeRoot = this.resolveActiveWorkspaceRoot();
        if (activeRoot !== this.memoryRoot) {
            new MemoryManager(activeRoot, this.log).appendSession({
                sessionId: this.sessionId,
                agent,
                summary,
            });
            return;
        }
        this.memory.appendSession({ sessionId: this.sessionId, agent, summary });
    }

    public dispose(): void {
        this.watcher.dispose();
    }
}
