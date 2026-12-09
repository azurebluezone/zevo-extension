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
        assert.deepEqual(requested, [`${CONFIGURED_URL}/mcp`]);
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
        assert.deepEqual(requested, [`${CONFIGURED_URL}/mcp`]);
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
        assert.equal(fetchCalls, 1);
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
