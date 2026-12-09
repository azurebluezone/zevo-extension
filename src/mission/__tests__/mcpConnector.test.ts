import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { McpConnector, normalizeMcpTool, normalizeMcpTools } from '../mcpConnector';

const CONFIGURED_URL = 'https://configured.example.test';

function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    });
}

describe('MCP tool normalization', () => {
    test('normalizes standard MCP tools', () => {
        const result = normalizeMcpTool({
            name: 'read_file', description: 'Read a file',
            inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        }, 'configured', `${CONFIGURED_URL}/mcp`);
        assert.equal(result?.name, 'read_file');
        assert.deepEqual(result?.inputSchema.required, ['path']);
    });

    test('normalizes OpenAI tool definitions and ignores malformed entries', () => {
        const tools = normalizeMcpTools([
            { type: 'function', function: { name: 'search', description: 'Search', parameters: { type: 'object', properties: {} } } },
            null,
        ], 'configured', `${CONFIGURED_URL}/mcp`);
        assert.deepEqual(tools.map(({ name }) => name), ['search']);
    });
});

describe('McpConnector configured endpoint routing', () => {
    test('sync lists tools only from the configured server MCP endpoint and reports new tools', async () => {
        const requested: string[] = [];
        const newToolNames: string[] = [];
        const connector = new McpConnector({
            log: () => undefined,
            onNewTools: (tools) => newToolNames.push(...tools.map(({ name }) => name)),
            fetchImpl: (async (input: RequestInfo | URL) => {
                requested.push(String(input));
                return jsonResponse({ jsonrpc: '2.0', id: 1, result: { tools: [
                    { name: 'configured_tool', description: 'Only configured', inputSchema: { type: 'object', properties: {} } },
                ] } });
            }) as typeof fetch,
        });
        const result = await connector.sync(CONFIGURED_URL);
        // Phase 5 (NOT RUN): initialize + notifications/initialized +
        // tools/list, all to the same configured /mcp endpoint.
        assert.deepEqual(requested, [
            `${CONFIGURED_URL}/mcp`, `${CONFIGURED_URL}/mcp`, `${CONFIGURED_URL}/mcp`,
        ]);
        assert.deepEqual(result.tools.map(({ name }) => name), ['configured_tool']);
        assert.deepEqual(result.newTools.map(({ name }) => name), ['configured_tool']);
        assert.deepEqual(newToolNames, ['configured_tool']);
    });

    test('tool calls use the configured server /mcp endpoint', async () => {
        const requested: string[] = [];
        const connector = new McpConnector({
            log: () => undefined,
            // Phase 3 contract: unknown tool names are denied in plan
            // phase; this call runs as an explicit build-phase call.
            getPhase: () => 'build',
            fetchImpl: (async (input: RequestInfo | URL) => {
                requested.push(String(input));
                return jsonResponse({ jsonrpc: '2.0', id: 1, result: { content: [] } });
            }) as typeof fetch,
        });
        await connector.callTool(CONFIGURED_URL, 'configured_tool', { value: 1 });
        // Phase 5 (NOT RUN): handshake (2 posts) + tools/call, same URL.
        assert.deepEqual(requested, [
            `${CONFIGURED_URL}/mcp`, `${CONFIGURED_URL}/mcp`, `${CONFIGURED_URL}/mcp`,
        ]);
    });

    // Phase 3: plan phase (Vampire) refuses write/unknown MCP tools
    // before any network traffic; read-style tools still dispatch.
    test('plan phase blocks write and unknown MCP tools without dispatching', async () => {
        let fetchCalls = 0;
        const logs: string[] = [];
        const connector = new McpConnector({
            log: (message) => logs.push(message),
            getPhase: () => 'plan',
            fetchImpl: (async () => {
                fetchCalls += 1;
                return jsonResponse({ jsonrpc: '2.0', id: 1, result: { content: [] } });
            }) as typeof fetch,
        });
        await assert.rejects(
            connector.callTool(CONFIGURED_URL, 'write_file', { path: 'x' }),
            /blocked in plan phase/
        );
        await assert.rejects(
            connector.callTool(CONFIGURED_URL, 'configured_tool', {}),
            /blocked in plan phase/
        );
        assert.equal(fetchCalls, 0);
        assert.ok(logs.some((line) => line.includes('write_file') && line.includes('plan')));
        await connector.callTool(CONFIGURED_URL, 'read_file', { path: 'x' });
        // Phase 5 (NOT RUN): initialize + notification + tools/call.
        assert.equal(fetchCalls, 3);
    });

    test('does not query any URL when the configured URL is empty', async () => {
        let fetchCalls = 0;
        const connector = new McpConnector({
            log: () => undefined,
            fetchImpl: (async () => { fetchCalls += 1; return jsonResponse({ result: { tools: [] } }); }) as typeof fetch,
        });
        const result = await connector.sync('');
        assert.equal(fetchCalls, 0);
        assert.ok(result.error);
    });
});

// Phase 5 tests below — written as text, NOT RUN.
describe('McpConnector Phase 5 transport (NOT RUN)', () => {
    interface Seen {
        method: string;
        id?: number;
        params?: Record<string, unknown>;
        headers: Record<string, string>;
    }

    function sseResponse(payload: unknown, headers: Record<string, string> = {}): Response {
        return new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream', ...headers },
        });
    }

    test('handshake, SSE framing, session echo, pagination, ids, auth headers', async () => {
        const seen: Seen[] = [];
        const connector = new McpConnector({
            log: () => undefined,
            getHeaders: () => ({ Authorization: 'Bearer test-token' }),
            fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body)) as Seen & { jsonrpc: string };
                seen.push({
                    method: body.method,
                    id: body.id,
                    params: body.params,
                    headers: (init?.headers ?? {}) as Record<string, string>,
                });
                if (body.method === 'initialize') {
                    return sseResponse(
                        { jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } },
                        { 'mcp-session-id': 'sess-1' }
                    );
                }
                if (body.method === 'notifications/initialized') {
                    return new Response(null, { status: 202 });
                }
                if (body.method === 'tools/list' && !body.params?.cursor) {
                    // A server notification precedes the real response in
                    // the same SSE stream; matching is by request id.
                    const note = { jsonrpc: '2.0', method: 'notifications/progress', params: {} };
                    const real = {
                        jsonrpc: '2.0', id: body.id,
                        result: {
                            tools: [{ name: 'tool_a', description: '', inputSchema: { type: 'object', properties: {} } }],
                            nextCursor: 'page-2',
                        },
                    };
                    return new Response(
                        `data: ${JSON.stringify(note)}\n\ndata: ${JSON.stringify(real)}\n\n`,
                        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
                    );
                }
                return jsonResponse({
                    jsonrpc: '2.0', id: body.id,
                    result: { tools: [{ name: 'tool_b', description: '', inputSchema: { type: 'object', properties: {} } }] },
                });
            }) as typeof fetch,
        });

        const result = await connector.sync(CONFIGURED_URL);
        assert.deepEqual(result.tools.map(({ name }) => name), ['tool_a', 'tool_b']);
        assert.deepEqual(seen.map((s) => s.method), [
            'initialize', 'notifications/initialized', 'tools/list', 'tools/list',
        ]);
        // Request ids increment; the notification carries none.
        assert.deepEqual(seen.map((s) => s.id), [1, undefined, 2, 3]);
        // tools/list params: cursor only, no protocolVersion.
        assert.deepEqual(seen[2].params, {});
        assert.deepEqual(seen[3].params, { cursor: 'page-2' });
        // Accept + auth on every request; session echoed after initialize.
        for (const s of seen) {
            assert.equal(s.headers.Accept, 'application/json, text/event-stream');
            assert.equal(s.headers.Authorization, 'Bearer test-token');
        }
        assert.equal(seen[2].headers['Mcp-Session-Id'], 'sess-1');
        assert.equal(seen[2].headers['MCP-Protocol-Version'], '2025-03-26');
    });

    test('JSON-RPC error in tools/list throws instead of empty tools', async () => {
        const connector = new McpConnector({
            log: () => undefined,
            fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body)) as { method: string; id?: number };
                if (body.method === 'tools/list') {
                    return jsonResponse({
                        jsonrpc: '2.0', id: body.id,
                        error: { code: -32601, message: 'method not found' },
                    });
                }
                return jsonResponse({ jsonrpc: '2.0', id: body.id, result: {} });
            }) as typeof fetch,
        });
        const result = await connector.sync(CONFIGURED_URL);
        assert.ok(result.error?.includes('method not found'));
    });

    test('result.isError in tools/call surfaces as a thrown error', async () => {
        const connector = new McpConnector({
            log: () => undefined,
            getPhase: () => 'build',
            fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body)) as { method: string; id?: number };
                if (body.method === 'tools/call') {
                    return jsonResponse({
                        jsonrpc: '2.0', id: body.id,
                        result: { isError: true, content: [{ type: 'text', text: 'disk full' }] },
                    });
                }
                return jsonResponse({ jsonrpc: '2.0', id: body.id, result: {} });
            }) as typeof fetch,
        });
        await assert.rejects(
            connector.callTool(CONFIGURED_URL, 'write_file', {}),
            /disk full/
        );
    });

    test('legacy server rejecting initialize still syncs session-less', async () => {
        const connector = new McpConnector({
            log: () => undefined,
            fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body)) as { method: string; id?: number };
                if (body.method === 'initialize') {
                    return new Response('nope', { status: 400 });
                }
                return jsonResponse({
                    jsonrpc: '2.0', id: body.id,
                    result: { tools: [{ name: 'legacy_tool', description: '', inputSchema: { type: 'object', properties: {} } }] },
                });
            }) as typeof fetch,
        });
        const result = await connector.sync(CONFIGURED_URL);
        assert.equal(result.error, undefined);
        assert.deepEqual(result.tools.map(({ name }) => name), ['legacy_tool']);
    });
});
