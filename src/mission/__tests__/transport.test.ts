import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import { parseServerUrl, buildTransportChain, probeTransport, resolveActiveTransport } from '../transport';

describe('parseServerUrl', () => {
    test('retains explicit HTTP(S) URL and path', () => {
        assert.deepEqual(parseServerUrl('https://api.example.test/v1/'), {
            kind: 'http', baseUrl: 'https://api.example.test',
        });
    });

    test('rejects empty, bare hosts, socket and non-HTTP schemes without guessing', () => {
        for (const value of ['', 'localhost:9999', '/tmp/server.sock', 'unix:///tmp/server.sock', 'ws://example.test']) {
            assert.equal(parseServerUrl(value).baseUrl, '', value);
        }
    });

    // Phase 4: written 2026-12-09 as text; NOT RUN on the Muse machine.
    test('rejects URLs with embedded userinfo', () => {
        assert.equal(parseServerUrl('https://user:pass@api.example.test').baseUrl, '');
        assert.equal(parseServerUrl('https://user@api.example.test/v1').baseUrl, '');
    });
});

describe('buildTransportChain', () => {
    test('contains exactly the configured target', () => {
        assert.deepEqual(buildTransportChain('https://api.example.test/v1'), [
            { kind: 'http', baseUrl: 'https://api.example.test' },
        ]);
        assert.deepEqual(buildTransportChain(''), [{ kind: 'http', baseUrl: '' }]);
    });
});

describe('probeTransport', () => {
    test('probes the configured endpoint', async () => {
        const server = http.createServer((_req, res) => res.end('{}'));
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const port = (server.address() as { port: number }).port;
        try {
            assert.equal(await probeTransport({ kind: 'http', baseUrl: `http://127.0.0.1:${port}` }), true);
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });

    test('unreachable probe preserves configured endpoint instead of redirecting', async () => {
        const configuredUrl = 'http://127.0.0.1:1';
        assert.equal(await probeTransport({ kind: 'http', baseUrl: configuredUrl }, undefined, { probeTimeoutMs: 250 }), false);
        assert.equal((await resolveActiveTransport(configuredUrl, undefined, { probeTimeoutMs: 250 })).baseUrl, configuredUrl);
    });
});
