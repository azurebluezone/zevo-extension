import { GatewayConfig } from '../config/gatewayConfig';
import { TOKEN_CONSTANTS } from '../chat/tokenBudget';

export const DEFAULT_REQUEST_TIMEOUT_MS = 300000;
/** Maximum value for setTimeout (signed 32-bit integer). */
export const MAX_REQUEST_TIMEOUT_MS = 2147483647;

/**
 * Validate an explicitly configured HTTP(S) endpoint. The extension never
 * substitutes a local/default server: the configured URL is the only target.
 * Embedded userinfo (`https://user:pass@host`) is rejected outright: the
 * URL is stored in plain-text settings and echoed in logs/errors/status, so
 * credentials belong in the API-key secret / custom headers, never in it.
 */
export function isValidServerUrl(rawValue: string): boolean {
  const value = rawValue.trim();
  if (!value) { return false; }
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      Boolean(url.hostname) &&
      Boolean(url.host) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

/** Redact every `key=value` pair's value in a query/fragment string. */
function redactParamValues(params: string): string {
  return params
    .split('&')
    .map((pair) => {
      const eq = pair.indexOf('=');
      return eq >= 0 ? `${pair.slice(0, eq)}=***` : pair;
    })
    .join('&');
}

/**
 * A URL safe to show in logs, error messages, notifications, and the status
 * bar: userinfo collapses to `***@` and every query/fragment parameter
 * value becomes `***` (a query string is where API keys hide, under too
 * many key names to enumerate). URLs with nothing to hide are returned
 * unchanged; unparseable values still get userinfo/query patterns scrubbed.
 */
export function redactUrlForDisplay(rawUrl: string): string {
  const value = rawUrl.trim();
  try {
    const url = new URL(value);
    const hasUserinfo = Boolean(url.username || url.password);
    const hasQuery = url.search.length > 1;
    const hasFragmentParams = url.hash.includes('=');
    if (!hasUserinfo && !hasQuery && !hasFragmentParams) {
      return value;
    }
    const userinfo = hasUserinfo ? '***@' : '';
    const search = hasQuery ? `?${redactParamValues(url.search.slice(1))}` : url.search;
    const hash = hasFragmentParams
      ? `#${redactParamValues(url.hash.slice(1))}`
      : url.hash;
    return `${url.protocol}//${userinfo}${url.host}${url.pathname}${search}${hash}`;
  } catch {
    return value
      .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s"']+@/gi, '$1***@')
      .replace(/([?&][^=&#\s"']+)=[^&#\s"']*/g, '$1=***');
  }
}

/**
 * {@link redactUrlForDisplay} applied to every HTTP(S) URL embedded in a
 * larger message (fetch errors, server error bodies, toasts). Non-URL text
 * is left untouched.
 */
export function redactUrlsInText(text: string): string {
  return text.replace(/https?:\/\/[^\s"'<>\])}]+/gi, (match) => {
    // Keep trailing sentence punctuation outside the redacted URL.
    const trailing = /[.,;:!?]+$/.exec(match)?.[0] ?? '';
    const core = trailing ? match.slice(0, -trailing.length) : match;
    return redactUrlForDisplay(core) + trailing;
  });
}

/** Problems found while validating a raw config. */
export type ConfigIssue =
  | { kind: 'invalidRequestTimeout'; value: number }
  | { kind: 'requestTimeoutClamped'; value: number }
  | { kind: 'invalidServerUrl'; url: string }
  | { kind: 'outputTokensAdjusted'; output: number; total: number; adjusted: number };

/** Validate values without silently redirecting requests to another server. */
export function validateGatewayConfig(raw: GatewayConfig): {
  config: GatewayConfig;
  issues: ConfigIssue[];
} {
  const cfg: GatewayConfig = { ...raw };
  const issues: ConfigIssue[] = [];

  if (cfg.requestTimeout <= 0) {
    issues.push({ kind: 'invalidRequestTimeout', value: cfg.requestTimeout });
    cfg.requestTimeout = DEFAULT_REQUEST_TIMEOUT_MS;
  } else if (cfg.requestTimeout > MAX_REQUEST_TIMEOUT_MS) {
    issues.push({ kind: 'requestTimeoutClamped', value: cfg.requestTimeout });
    cfg.requestTimeout = MAX_REQUEST_TIMEOUT_MS;
  }

  if (!isValidServerUrl(cfg.serverUrl)) {
    // The issue is logged/toasted verbatim downstream — carry only the
    // redacted form so userinfo/query credentials never reach the UI.
    issues.push({ kind: 'invalidServerUrl', url: redactUrlForDisplay(cfg.serverUrl) });
  }

  if (cfg.defaultMaxOutputTokens >= cfg.defaultMaxTokens) {
    const adjusted = Math.max(
      TOKEN_CONSTANTS.MIN_OUTPUT_TOKENS,
      cfg.defaultMaxTokens - TOKEN_CONSTANTS.ADJUST_TOKEN_BUFFER
    );
    issues.push({
      kind: 'outputTokensAdjusted',
      output: cfg.defaultMaxOutputTokens,
      total: cfg.defaultMaxTokens,
      adjusted,
    });
    cfg.defaultMaxOutputTokens = adjusted;
  }

  return { config: cfg, issues };
}
