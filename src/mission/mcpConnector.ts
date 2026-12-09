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

export class McpConnector {
    private tools: McpToolDefinition[] = [];
    private lastSyncResult?: McpSyncResult;
    private readonly fetchImpl: typeof fetch;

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
                    ? '(Vampire, read-only). Switch to build (Zombie) via ' +
                      "'ZombieCoder: Set Agent Phase' to allow it."
                    : '(always-denied operation).')
            );
        }
        const mcpUrl = configuredMcpUrl(serverUrl);
        if (!mcpUrl) {
            throw new Error('No valid configured server URL is available for MCP.');
        }
        return this.httpMcpCall(mcpUrl, name, args, timeoutMs);
    }

    private async httpMcpCall(
        mcpUrl: string,
        name: string,
        args: Record<string, unknown>,
        timeoutMs: number
    ): Promise<unknown> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await this.fetchImpl(mcpUrl, {
                method: 'POST',
                redirect: 'manual',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    jsonrpc: MCP_JSON_RPC_VERSION,
                    id: 1,
                    method: 'tools/call',
                    params: { name, arguments: args },
                }),
                signal: controller.signal,
            });
            if (!response.ok) {
                throw new Error(`MCP tools/call failed with HTTP ${response.status}`);
            }
            const payload = (await response.json()) as {
                result?: unknown;
                error?: { message?: string };
            };
            if (payload?.error) {
                throw new Error(`MCP tools/call error: ${payload.error.message ?? 'unknown error'}`);
            }
            return payload?.result;
        } finally {
            clearTimeout(timer);
        }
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

    private async httpToolsList(mcpUrl: string): Promise<unknown> {
        const response = await this.fetchImpl(mcpUrl, {
            method: 'POST',
            redirect: 'manual',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(this.buildToolsListRequest()),
        });
        return this.parseToolsResponse(response);
    }

    private async parseToolsResponse(response: Response): Promise<unknown> {
        if (!response.ok) {
            throw new Error(`MCP tools/list failed with HTTP ${response.status}`);
        }
        const payload = (await response.json()) as {
            result?: { tools?: unknown };
        };
        return payload?.result?.tools;
    }

    private buildToolsListRequest(): Record<string, unknown> {
        return {
            jsonrpc: MCP_JSON_RPC_VERSION,
            id: 1,
            method: 'tools/list',
            params: {
                protocolVersion: MCP_PROTOCOL_VERSION,
            },
        };
    }
}

function configuredMcpUrl(serverUrl: string): string | undefined {
    try {
        const parsed = new URL(serverUrl.trim());
        if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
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

