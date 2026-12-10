/**
 * mcpConnector — MCP connector for the user-configured server endpoint.
 *
 * MCP JSON-RPC calls use only the server URL explicitly configured in VS Code
 * Settings, via its `/mcp` endpoint:
 *
 *   1. `initialize`          → server announces protocolVersion + capabilities
 *   2. `notifications/initialized` → fire-and-forget handshake completion
 *   3. `tools/list`          → server returns its tool registry
 *   4. `tools/call`          → invoke a tool through the server (`callTool()`):
 *      sends `{jsonrpc, id, method:'tools/call', params:{name, arguments}}`
 *      using HTTP POST to the configured server's `/mcp` endpoint.
 *
 * Tool definitions returned by the configured MCP endpoint are normalized
 * into `McpToolDefinition` records for the provider.
 *
 * Newly listed tools are surfaced through the provider callback.
 *
 * Pure TypeScript — no vscode imports — so it is fully unit-testable.
 *
 * Phase enforcement: callTool() checks the agent phase allowlist
 * (agent/toolPolicy.ts) before any network traffic. In plan phase
 * (Vampire, the default) only read/search/grep-style MCP tools may
 * run; write/shell/unknown names are refused here, in code, whatever
 * the model asked for. Note this binds only calls made through this
 * connector — a tool invoked by another MCP client against the same
 * server is outside this extension's reach.
 */

import { getAgentPhase } from '../agent/agentPhase';
import { AgentPhase, isToolAllowed } from '../agent/toolPolicy';


export type McpToolSource = 'configured';

/** Normalized tool shape — OUR format, regardless of what the server sent. */
export interface McpToolSchema {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
}

export interface McpToolDefinition {
    name: string;
    description: string;
    inputSchema: McpToolSchema;
    /** Provenance of the configured MCP endpoint. */
    source: McpToolSource;
    /** Which server URL this tool came from (provenance). */
    serverUrl: string;
}

export interface McpConnectorDeps {
    /** Output-channel logger. */
    log: (message: string) => void;
    /**
     * "ছটকা টান" — fired when a previously-unknown tool appears after a
     * sync. The provider wires this to a VS Code notification.
     */
    onNewTools?: (tools: McpToolDefinition[]) => void;
    /**
     * Optional custom fetch for tests. Defaults to global `fetch`.
     */
    fetchImpl?: typeof fetch;
    /**
     * Agent phase source for the callTool allowlist gate. Defaults to
     * the module state in agent/agentPhase.ts (plan unless the user
     * explicitly entered build). Injectable for tests.
     */
    getPhase?: () => AgentPhase;
    /**
     * Auth headers for MCP requests (Phase 5), mirroring the chat
     * headers: the provider wires this to buildHeaders(apiKey,
     * customHeaders) so an authenticated MCP endpoint on the same
     * configured server receives the same credentials as chat traffic.
     * Content-Type/Accept/session headers are set by the connector and
     * win over anything returned here.
     */
    getHeaders?: () => Record<string, string>;
}

export interface McpSyncResult {
    /** All tools returned by the configured server MCP. */
    tools: McpToolDefinition[];
    /** Tools that appeared since the previous sync (empty on first sync). */
    newTools: McpToolDefinition[];
    /** Set when the configured server MCP could not be reached. */
    error?: string;
}

const MCP_JSON_RPC_VERSION = '2.0';
const MCP_PROTOCOL_VERSION = '2024-11-05';

/**
 * Normalize a single raw tool entry into OUR `McpToolDefinition` format.
 * Handles three shapes:
 *   - Standard MCP:     `{ name, description, inputSchema }`
 *   - OpenAI function:  `{ function: { name, description, parameters } }`
 *   - Loose:            `{ name, description, parameters }`
 * Returns `undefined` when the entry has no recognizable name.
 */
export function normalizeMcpTool(
    raw: unknown,
    source: McpToolSource,
    serverUrl: string
): McpToolDefinition | undefined {
    if (!raw || typeof raw !== 'object') {
        return undefined;
    }
    const entry = raw as Record<string, unknown>;

    // Standard MCP shape.
    if (typeof entry.name === 'string' && entry.inputSchema && typeof entry.inputSchema === 'object') {
        return {
            name: entry.name,
            description: typeof entry.description === 'string' ? entry.description : '',
            inputSchema: normalizeSchema(entry.inputSchema),
            source,
            serverUrl,
        };
    }

    // OpenAI function-call shape.
    const fn = entry.function as Record<string, unknown> | undefined;
    if (fn && typeof fn === 'object' && typeof fn.name === 'string') {
        return {
            name: fn.name,
            description: typeof fn.description === 'string' ? fn.description : '',
            inputSchema: normalizeSchema(
                (fn.parameters ?? { type: 'object', properties: {} }) as Record<string, unknown>
            ),
            source,
            serverUrl,
        };
    }

    // Loose shape: name + description + parameters.
    if (typeof entry.name === 'string' && entry.parameters && typeof entry.parameters === 'object') {
        return {
            name: entry.name,
            description: typeof entry.description === 'string' ? entry.description : '',
            inputSchema: normalizeSchema(entry.parameters),
            source,
            serverUrl,
        };
    }

    return undefined;
}

function normalizeSchema(raw: unknown): McpToolSchema {
    if (!raw || typeof raw !== 'object') {
        return { type: 'object', properties: {} };
    }
    const schema = raw as Record<string, unknown>;
    const properties =
        schema.properties && typeof schema.properties === 'object'
            ? (schema.properties as Record<string, unknown>)
            : {};
    const required = Array.isArray(schema.required)
        ? (schema.required as unknown[]).filter((r): r is string => typeof r === 'string')
        : undefined;
    return { type: 'object', properties, required };
}

/**
 * Normalize a raw `tools/list` result array (any shape) into our format,
 * skipping entries that fail to parse.
 */
export function normalizeMcpTools(
    rawTools: unknown,
    source: McpToolSource,
    serverUrl: string
): McpToolDefinition[] {
    if (!Array.isArray(rawTools)) {
        return [];
    }
    const tools: McpToolDefinition[] = [];
    for (const raw of rawTools) {
        const tool = normalizeMcpTool(raw, source, serverUrl);
        if (tool) {
            tools.push(tool);
        }
    }
    return tools;
}

/**
 * Diff two tool lists by name. Returns entries from `current` whose name was
 * not present in `previous`.
 */
export function detectNewTools(
    previous: McpToolDefinition[],
    current: McpToolDefinition[]
): McpToolDefinition[] {
    const known = new Set(previous.map((t) => t.name));
    return current.filter((t) => !known.has(t.name));
}

/** JSON-RPC response envelope as read off the wire (JSON or SSE-framed). */
interface JsonRpcResponse {
    id?: number | string | null;
    result?: unknown;
    error?: { code?: number; message?: string };
}

const MCP_ACCEPT = 'application/json, text/event-stream';
/** Bound tools/list pagination so a looping nextCursor cannot hang sync. */
const MAX_TOOLS_LIST_PAGES = 50;

export class McpConnector {
    private tools: McpToolDefinition[] = [];
    private lastSyncResult?: McpSyncResult;
    private readonly fetchImpl: typeof fetch;
    /** Monotonic JSON-RPC request id (Phase 5: was hardcoded to 1). */
    private nextRequestId = 1;
    /** MCP endpoint the initialize handshake completed against, if any. */
    private initializedUrl?: string;
    /** Server-issued session id to echo as Mcp-Session-Id, when given. */
    private sessionId?: string;
    /** Protocol version the server negotiated in initialize, when given. */
    private negotiatedProtocolVersion?: string;

    constructor(private readonly deps: McpConnectorDeps) {
        this.fetchImpl = deps.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
    }

    public get lastSync(): McpSyncResult | undefined {
        return this.lastSyncResult;
    }

    /** Tools returned by the configured server MCP endpoint. */
    public getAllTools(): McpToolDefinition[] {
        return [...this.tools];
    }

    /**
     * Plain-text summary injected into the ZombieCoder system message so
     * the backend can see the configured server's MCP tools.
     * Tools are listed under the configured server header.
     */
    public getToolSummary(): string {
        const parts: string[] = [];
        if (this.tools.length > 0) {
            parts.push(
                '**Configured server MCP:**',
                ...this.tools.map((t) => formatToolLine(t))
            );
        }
        if (parts.length === 0) {
            return '(no MCP tools available — configured server MCP not reachable yet)';
        }
        return parts.join('\n');
    }

    /** Fetch tools from the MCP endpoint belonging to the configured server URL. */
    public async sync(serverUrl: string): Promise<McpSyncResult> {
        const previousTools = this.tools;
        const error = await this.syncConfigured(serverUrl);
        const newTools = detectNewTools(previousTools, this.tools);
        if (newTools.length > 0) {
            this.deps.onNewTools?.(newTools);
        }
        const result: McpSyncResult = {
            tools: this.tools,
            newTools,
            ...(error ? { error } : {}),
        };
        this.lastSyncResult = result;
        return result;
    }
    /**
     * Invoke an MCP tool through the configured server (`tools/call`).
     *
     * Uses HTTP POST to the MCP endpoint of the configured server URL.
     */
    public async callTool(
        serverUrl: string,
        name: string,
        args: Record<string, unknown> = {},
        timeoutMs = 30000
    ): Promise<unknown> {
        // Phase allowlist gate: denied tools are never dispatched —
        // no request leaves the machine. Logged with name + phase.
        const phase = this.deps.getPhase?.() ?? getAgentPhase();
        if (!isToolAllowed(phase, name)) {
            this.deps.log(
                `[agent-phase] MCP tool "${name}" blocked in ${phase} phase; not dispatched`
            );
            throw new Error(
                `MCP tool "${name}" is blocked in ${phase} phase ` +
                (phase === 'plan'
                    ? '(Vampire, read-only). Ask for the change directly to enter build ' +
                      "(Zombie), or pin a phase via 'ZombieCoder: Set Agent Phase' to allow it."
                    : '(always-denied operation).')
            );
        }
        const mcpUrl = configuredMcpUrl(serverUrl);
        if (!mcpUrl) {
            throw new Error('No valid configured server URL is available for MCP.');
        }
        return this.httpMcpCall(mcpUrl, name, args, timeoutMs);
    }

    /** Headers for one MCP POST: auth (deps) under connector-owned fields. */
    private mcpHeaders(): Record<string, string> {
        const headers: Record<string, string> = {
            ...(this.deps.getHeaders?.() ?? {}),
            'Content-Type': 'application/json',
            // Streamable-HTTP MCP servers may answer with SSE framing;
            // without this Accept they are entitled to refuse (406).
            Accept: MCP_ACCEPT,
        };
        if (this.sessionId) {
            headers['Mcp-Session-Id'] = this.sessionId;
        }
        if (this.negotiatedProtocolVersion) {
            headers['MCP-Protocol-Version'] = this.negotiatedProtocolVersion;
        }
        return headers;
    }

    /**
     * POST one JSON-RPC request and read its response, whether the server
     * framed it as plain JSON or as an SSE stream (`data:` lines, matched
     * by request id; server notifications in the stream are skipped).
     * Throws on HTTP failure and on a JSON-RPC error object.
     */
    private async jsonRpcRequest(
        mcpUrl: string,
        method: string,
        params: Record<string, unknown>,
        timeoutMs?: number
    ): Promise<unknown> {
        const id = this.nextRequestId++;
        const controller = timeoutMs ? new AbortController() : undefined;
        const timer = timeoutMs
            ? setTimeout(() => controller?.abort(), timeoutMs)
            : undefined;
        try {
            const response = await this.fetchImpl(mcpUrl, {
                method: 'POST',
                redirect: 'manual',
                headers: this.mcpHeaders(),
                body: JSON.stringify({
                    jsonrpc: MCP_JSON_RPC_VERSION,
                    id,
                    method,
                    params,
                }),
                ...(controller ? { signal: controller.signal } : {}),
            });
            const sessionId = response.headers.get('mcp-session-id');
            if (sessionId) {
                this.sessionId = sessionId;
            }
            if (!response.ok) {
                throw new Error(`MCP ${method} failed with HTTP ${response.status}`);
            }
            const payload = parseJsonRpcBody(await response.text(), id);
            if (payload?.error) {
                throw new Error(
                    `MCP ${method} error: ${payload.error.message ?? 'unknown error'}`
                );
            }
            return payload?.result;
        } finally {
            if (timer) { clearTimeout(timer); }
        }
    }

    /**
     * Legacy initialize handshake (Phase 5), contained in this connector:
     * `initialize` → capture Mcp-Session-Id + negotiated protocolVersion →
     * `notifications/initialized`. Runs once per endpoint URL. A server
     * that rejects initialize (older stateless MCP that only ever spoke
     * tools/list) is not fatal: log it and continue session-less, exactly
     * as before this phase.
     */
    private async ensureInitialized(mcpUrl: string): Promise<void> {
        if (this.initializedUrl === mcpUrl) {
            return;
        }
        // New endpoint: any previous session belongs to the old one.
        this.sessionId = undefined;
        this.negotiatedProtocolVersion = undefined;
        try {
            const result = await this.jsonRpcRequest(mcpUrl, 'initialize', {
                protocolVersion: MCP_PROTOCOL_VERSION,
                capabilities: {},
                clientInfo: { name: 'zombiecoder', version: '2.0.0' },
            }) as { protocolVersion?: unknown } | undefined;
            if (typeof result?.protocolVersion === 'string') {
                this.negotiatedProtocolVersion = result.protocolVersion;
            }
            // Fire-and-forget notification: no id, no response expected
            // (202/204/empty). Failure here does not undo initialize.
            try {
                await this.fetchImpl(mcpUrl, {
                    method: 'POST',
                    redirect: 'manual',
                    headers: this.mcpHeaders(),
                    body: JSON.stringify({
                        jsonrpc: MCP_JSON_RPC_VERSION,
                        method: 'notifications/initialized',
                    }),
                });
            } catch (error) {
                this.deps.log(
                    `MCP notifications/initialized failed (continuing): ${
                        error instanceof Error ? error.message : String(error)}`
                );
            }
        } catch (error) {
            this.deps.log(
                `MCP initialize not accepted (continuing session-less): ${
                    error instanceof Error ? error.message : String(error)}`
            );
            this.sessionId = undefined;
            this.negotiatedProtocolVersion = undefined;
        }
        this.initializedUrl = mcpUrl;
    }

    private async httpMcpCall(
        mcpUrl: string,
        name: string,
        args: Record<string, unknown>,
        timeoutMs: number
    ): Promise<unknown> {
        await this.ensureInitialized(mcpUrl);
        const result = await this.jsonRpcRequest(
            mcpUrl,
            'tools/call',
            { name, arguments: args },
            timeoutMs
        ) as { isError?: unknown; content?: unknown } | undefined;
        // A tool-level failure rides in result.isError, not the JSON-RPC
        // error object — surface it instead of returning it as success.
        if (result && result.isError === true) {
            throw new Error(`MCP tool "${name}" returned an error: ${toolErrorText(result.content)}`);
        }
        return result;
    }



    private async syncConfigured(serverUrl: string): Promise<string | undefined> {
        if (!configuredMcpUrl(serverUrl)) {
            const message = 'No valid configured server URL is available for MCP.';
            this.tools = [];
            return message;
        }
        try {
            const tools = await this.fetchToolsFromServer(serverUrl, 'configured');
            this.tools = tools;
            return undefined;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.deps.log(`Configured server MCP sync failed: ${message}`);
            return message;
        }
    }

    /**
     * Perform the JSON-RPC MCP handshake against `{serverUrl}/mcp` and return
     * the normalized `tools/list` result.
     */
    private async fetchToolsFromServer(
        serverUrl: string,
        source: McpToolSource
    ): Promise<McpToolDefinition[]> {
        const mcpUrl = configuredMcpUrl(serverUrl);
        if (!mcpUrl) { throw new Error('No valid configured server URL is available for MCP.'); }

        const rawTools = await this.jsonRpcToolsList(serverUrl, mcpUrl);
        return normalizeMcpTools(rawTools, source, mcpUrl);
    }

    private async jsonRpcToolsList(_serverUrl: string, mcpUrl: string): Promise<unknown> {
        // MCP uses the same explicitly configured server URL as model/chat traffic.
        return this.httpToolsList(mcpUrl);
    }

    /**
     * tools/list with cursor pagination. Params carry only the cursor —
     * protocolVersion belongs to initialize, not here (Phase 5). A
     * JSON-RPC error throws via jsonRpcRequest instead of silently
     * yielding an empty tool list.
     */
    private async httpToolsList(mcpUrl: string): Promise<unknown> {
        await this.ensureInitialized(mcpUrl);
        const rawTools: unknown[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < MAX_TOOLS_LIST_PAGES; page++) {
            const result = await this.jsonRpcRequest(
                mcpUrl,
                'tools/list',
                cursor ? { cursor } : {}
            ) as { tools?: unknown; nextCursor?: unknown } | undefined;
            if (Array.isArray(result?.tools)) {
                rawTools.push(...result.tools);
            }
            cursor = typeof result?.nextCursor === 'string' && result.nextCursor
                ? result.nextCursor
                : undefined;
            if (!cursor) {
                return rawTools;
            }
        }
        this.deps.log(
            `MCP tools/list pagination stopped at ${MAX_TOOLS_LIST_PAGES} pages ` +
            '(nextCursor kept coming); returning tools collected so far'
        );
        return rawTools;
    }
}

/**
 * Parse a JSON-RPC response body that may be plain JSON or SSE-framed.
 * SSE events are separated by blank lines; each event's `data:` lines
 * join with '\n'. The message whose id matches the request wins;
 * notifications/requests from the server (no matching id) are skipped.
 * Falls back to the last result/error-bearing message when no id matches
 * (some servers answer with id null).
 */
function parseJsonRpcBody(body: string, requestId: number): JsonRpcResponse | undefined {
    const trimmed = body.trim();
    if (!trimmed) {
        return undefined;
    }
    const candidates: JsonRpcResponse[] = [];
    const collect = (text: string): void => {
        try {
            const parsed = JSON.parse(text) as JsonRpcResponse;
            if (parsed && typeof parsed === 'object') {
                candidates.push(parsed);
            }
        } catch {
            // Not a JSON message (heartbeat/comment); ignore.
        }
    };
    if (/^(?:event|data|id|retry):/m.test(trimmed)) {
        let dataLines: string[] = [];
        const flush = (): void => {
            if (dataLines.length > 0) {
                collect(dataLines.join('\n'));
                dataLines = [];
            }
        };
        for (const line of trimmed.split(/\r?\n/)) {
            if (line === '') {
                flush();
            } else if (line.startsWith('data:')) {
                dataLines.push(line.slice('data:'.length).replace(/^ /, ''));
            }
        }
        flush();
    } else {
        collect(trimmed);
    }
    return (
        candidates.find((c) => c.id === requestId) ??
        [...candidates].reverse().find((c) => 'result' in c || 'error' in c)
    );
}

/** Human-readable text from an MCP tool result's content blocks. */
function toolErrorText(content: unknown): string {
    if (Array.isArray(content)) {
        const texts = content
            .map((block) =>
                block && typeof block === 'object' &&
                typeof (block as Record<string, unknown>).text === 'string'
                    ? (block as Record<string, unknown>).text as string
                    : ''
            )
            .filter(Boolean);
        if (texts.length > 0) {
            return texts.join('\n');
        }
    }
    return 'unknown error';
}

function configuredMcpUrl(serverUrl: string): string | undefined {
    try {
        const parsed = new URL(serverUrl.trim());
        if (
            (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
            !parsed.hostname ||
            parsed.username ||
            parsed.password
        ) {
            // Userinfo in the server URL is rejected everywhere (see
            // isValidServerUrl); MCP must not become the bypass.
            return undefined;
        }
        const base = serverUrl.trim().replace(/\/+$/, '').replace(/\/(?:openai\/)?v1$/i, '');
        return base.endsWith('/mcp') ? base : `${base}/mcp`;
    } catch {
        return undefined;
    }
}

function formatToolLine(tool: McpToolDefinition): string {
    const schema = tool.inputSchema;
    const paramNames = Object.keys(schema.properties ?? {});
    const params = paramNames.length > 0 ? ` (params: ${paramNames.join(', ')})` : '';
    return `- \`${tool.name}\`${params} — ${tool.description || 'no description'}`;
}

