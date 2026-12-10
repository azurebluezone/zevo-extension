import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  MAX_REQUEST_TIMEOUT_MS,
  isValidServerUrl,
  redactUrlForDisplay,
  redactUrlsInText,
  validateGatewayConfig,
} from '../configValidation';
import { GatewayConfig } from '../../config/gatewayConfig';
import { TOKEN_CONSTANTS } from '../../chat/tokenBudget';

function baseConfig(overrides: Partial<GatewayConfig> = {}): GatewayConfig {
  return {
    serverUrl: 'https://inference.example.test',
    apiKey: '',
    requestTimeout: 60000,
    defaultMaxTokens: 128000,
    defaultMaxOutputTokens: 4096,
    enableImageInput: true,
    enableToolCalling: true,
    autoAgentPhase: true,
    enableBuiltinTools: true,
    parallelToolCalling: true,
    agentTemperature: 0,
    verboseLogging: false,
    customHeaders: {},
    extraModelOptions: {},
    perModelOptions: {},
    modelContextWindows: {},
    enableInlineCompletion: false,
    inlineCompletionModel: '',
    inlineCompletionMaxTokens: 256,
    inlineCompletionDebounce: 300,
    inlineCompletionTimeout: 3000,
    inlineCompletionMaxPrefixChars: 4000,
    inlineCompletionMaxSuffixChars: 1000,
    enableTextToolCallDetection: false,
    ...overrides,
  };
}

describe('validateGatewayConfig', () => {
  test('passes a valid config through unchanged with no issues', () => {
    const raw = baseConfig();
    const { config, issues } = validateGatewayConfig(raw);
    assert.deepEqual(config, raw);
    assert.deepEqual(issues, []);
  });

  test('does not mutate the input config', () => {
    const raw = baseConfig({ requestTimeout: -5 });
    validateGatewayConfig(raw);
    assert.equal(raw.requestTimeout, -5);
  });

  test('replaces a non-positive requestTimeout with the default', () => {
    const { config, issues } = validateGatewayConfig(baseConfig({ requestTimeout: 0 }));
    assert.equal(config.requestTimeout, DEFAULT_REQUEST_TIMEOUT_MS);
    assert.deepEqual(issues, [{ kind: 'invalidRequestTimeout', value: 0 }]);
  });

  test('clamps requestTimeout above the int32 setTimeout limit', () => {
    const huge = MAX_REQUEST_TIMEOUT_MS + 1;
    const { config, issues } = validateGatewayConfig(baseConfig({ requestTimeout: huge }));
    assert.equal(config.requestTimeout, MAX_REQUEST_TIMEOUT_MS);
    assert.deepEqual(issues, [{ kind: 'requestTimeoutClamped', value: huge }]);
  });

  test('preserves an invalid URL rather than silently selecting another server', () => {
    const { config, issues } = validateGatewayConfig(baseConfig({ serverUrl: 'not a url' }));
    assert.equal(config.serverUrl, 'not a url');
    assert.deepEqual(issues, [{ kind: 'invalidServerUrl', url: 'not a url' }]);
  });

  test('rejects an empty URL and non-HTTP protocols', () => {
    for (const serverUrl of ['', 'ws://inference.example.test', 'file:///tmp/server']) {
      const { config, issues } = validateGatewayConfig(baseConfig({ serverUrl }));
      assert.equal(config.serverUrl, serverUrl);
      assert.deepEqual(issues, [{ kind: 'invalidServerUrl', url: serverUrl }]);
    }
  });

  test('adjusts defaultMaxOutputTokens when it meets or exceeds defaultMaxTokens', () => {
    const { config, issues } = validateGatewayConfig(
      baseConfig({ defaultMaxTokens: 8000, defaultMaxOutputTokens: 8000 })
    );
    const expected = Math.max(
      TOKEN_CONSTANTS.MIN_OUTPUT_TOKENS,
      8000 - TOKEN_CONSTANTS.ADJUST_TOKEN_BUFFER
    );
    assert.equal(config.defaultMaxOutputTokens, expected);
    assert.deepEqual(issues, [
      { kind: 'outputTokensAdjusted', output: 8000, total: 8000, adjusted: expected },
    ]);
  });

  test('never adjusts output tokens below the minimum', () => {
    const { config } = validateGatewayConfig(
      baseConfig({ defaultMaxTokens: 10, defaultMaxOutputTokens: 10 })
    );
    assert.equal(config.defaultMaxOutputTokens, TOKEN_CONSTANTS.MIN_OUTPUT_TOKENS);
  });

  test('collects multiple issues in one pass', () => {
    const { issues } = validateGatewayConfig(
      baseConfig({
        serverUrl: '::bad::',
        requestTimeout: -1,
        defaultMaxTokens: 4096,
        defaultMaxOutputTokens: 5000,
      })
    );
    assert.deepEqual(
      issues.map((i) => i.kind).sort(),
      ['invalidRequestTimeout', 'invalidServerUrl', 'outputTokensAdjusted']
    );
  });
});

// Phase 4 URL-credential tests. Written 2026-12-09 as text; NOT RUN on the
// Muse machine (execution-risk constraint) — run on Sahon's machine.
describe('isValidServerUrl userinfo rejection', () => {
  test('rejects URLs with embedded userinfo', () => {
    assert.equal(isValidServerUrl('https://user:pass@inference.example.test'), false);
    assert.equal(isValidServerUrl('https://user@inference.example.test'), false);
    assert.equal(isValidServerUrl('http://:pass@inference.example.test:8000/v1'), false);
  });

  test('still accepts plain HTTP(S) URLs', () => {
    assert.equal(isValidServerUrl('https://inference.example.test'), true);
    assert.equal(isValidServerUrl('http://127.0.0.1:11434/v1'), true);
  });

  test('invalidServerUrl issue carries only the redacted URL', () => {
    const { config, issues } = validateGatewayConfig(
      baseConfig({ serverUrl: 'https://user:pass@inference.example.test/?api_key=abc' })
    );
    // Raw setting is preserved (never silently replaced)…
    assert.equal(config.serverUrl, 'https://user:pass@inference.example.test/?api_key=abc');
    // …but the issue that gets logged/toasted is redacted.
    assert.deepEqual(issues, [
      { kind: 'invalidServerUrl', url: 'https://***@inference.example.test/?api_key=***' },
    ]);
  });
});

describe('redactUrlForDisplay', () => {
  test('redacts userinfo and every query/fragment value', () => {
    assert.equal(
      redactUrlForDisplay('https://user:pass@host.example.test:8443/v1?api_key=abc&x=1#token=zzz'),
      'https://***@host.example.test:8443/v1?api_key=***&x=***#token=***'
    );
  });

  test('redacts query credentials without userinfo', () => {
    assert.equal(
      redactUrlForDisplay('https://host.example.test/v1?api_key=abc'),
      'https://host.example.test/v1?api_key=***'
    );
  });

  test('leaves credential-free URLs unchanged', () => {
    assert.equal(redactUrlForDisplay('https://host.example.test/v1'), 'https://host.example.test/v1');
    assert.equal(redactUrlForDisplay('not a url'), 'not a url');
    assert.equal(redactUrlForDisplay(''), '');
  });

  test('scrubs userinfo patterns in unparseable values', () => {
    assert.equal(redactUrlForDisplay('https://user:pass@'), 'https://***@');
  });
});

describe('redactUrlsInText', () => {
  test('redacts URLs embedded in an error message, keeping punctuation', () => {
    assert.equal(
      redactUrlsInText('Failed at https://user:pass@host.example.test/v1/models?key=abc: 404'),
      'Failed at https://***@host.example.test/v1/models?key=***: 404'
    );
  });

  test('leaves text without URLs unchanged', () => {
    assert.equal(redactUrlsInText('fetch failed: ECONNREFUSED'), 'fetch failed: ECONNREFUSED');
  });
});
