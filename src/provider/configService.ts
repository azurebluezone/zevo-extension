import * as vscode from 'vscode';
import { GatewayConfig } from '../config/gatewayConfig';
import { TOKEN_CONSTANTS } from '../chat/tokenBudget';
import {
  ConfigIssue,
  DEFAULT_REQUEST_TIMEOUT_MS,
  MAX_REQUEST_TIMEOUT_MS,
  validateGatewayConfig,
} from './configValidation';

/**
 * Server-host trust boundary.
 *
 * `serverUrl` can come from workspace settings, so a cloned repository could
 * otherwise point the extension at a host of its choosing and receive the
 * user's API key, custom headers, and chat content on window open (the
 * startup probe included). To close that path, the effective server origin
 * must match the last origin the user explicitly confirmed; the confirmed
 * origin is persisted in `globalState` (never in workspace state, which the
 * workspace itself controls). Until the user confirms a new origin,
 * {@link ConfigService.load} returns a config with no server URL and no
 * secrets, so model fetch, chat, inline completion, and MCP sync all stay
 * off that host. `restrictedConfigurations` in package.json additionally
 * keeps workspace settings from setting `serverUrl` at all in Restricted
 * Mode; this confirmation covers trusted workspaces too.
 *
 * Trust is keyed on the origin (scheme + host + port), so an `http://`
 * downgrade or a port change on the same hostname re-prompts, while a path
 * change on a confirmed origin does not.
 */
const CONFIRMED_SERVER_ORIGIN_KEY = 'zombiecoder.confirmedServerOrigin';

/** Delay before a config-load-triggered prompt, so typing a URL in settings doesn't pop a modal per keystroke. */
const CONFIRMATION_PROMPT_DELAY_MS = 600;

let hostTrustState: vscode.Memento | undefined;
let confirmedOriginInMemory: string | undefined;
let pendingConfirmation: { origin: string; promise: Promise<boolean> } | undefined;
let confirmationTimer: ReturnType<typeof setTimeout> | undefined;
/** Last origin we prompted for this session; blocks re-prompt spam until an explicit refresh forces it. */
let lastPromptedOrigin: string | undefined;
let onServerHostConfirmed: (() => void | Promise<void>) | undefined;

/**
 * Origin of a valid HTTP(S) server URL, or `undefined` for empty/invalid
 * values. Never includes userinfo — and a URL carrying userinfo is invalid
 * (see `isValidServerUrl`), so it gets no origin and the trust gate in
 * {@link ConfigService.load} blanks it instead of prompting to confirm it.
 */
export function serverOriginOf(serverUrl: string): string | undefined {
  try {
    const url = new URL(serverUrl.trim());
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      !url.host ||
      url.username ||
      url.password
    ) {
      return undefined;
    }
    return url.origin;
  } catch {
    return undefined;
  }
}

/**
 * Wire the trust store. Called from `activate` before the provider is
 * constructed, because the provider constructor already loads config (and
 * would otherwise probe an unconfirmed workspace-supplied host).
 */
export function initServerHostTrust(state: vscode.Memento): void {
  hostTrustState = state;
  confirmedOriginInMemory = state.get<string>(CONFIRMED_SERVER_ORIGIN_KEY);
}

/**
 * Register the callback that reloads config after a confirmation, so the
 * newly trusted host takes effect without a window reload. Owned by
 * `extension.ts`, which holds the provider reference.
 */
export function setServerHostConfirmedHandler(
  handler: () => void | Promise<void>
): void {
  onServerHostConfirmed = handler;
}

function confirmedServerOrigin(): string | undefined {
  // Re-read the memento so a confirmation in another window unblocks this
  // one on its next config load.
  return hostTrustState?.get<string>(CONFIRMED_SERVER_ORIGIN_KEY) ?? confirmedOriginInMemory;
}

/** True when `serverUrl` is valid and its origin is the user-confirmed one. */
export function isServerHostConfirmed(serverUrl: string): boolean {
  const origin = serverOriginOf(serverUrl);
  return origin !== undefined && origin === confirmedServerOrigin();
}

/**
 * Ask the user to confirm a new server origin. Resolves `true` only when
 * the origin is (now) confirmed. Concurrent calls for the same origin share
 * one prompt. Without `force`, an origin already prompted this session is
 * not re-asked (config loads happen per settings keystroke); explicit user
 * actions such as Refresh Models pass `force` so a cancelled prompt can be
 * retried.
 */
export async function ensureServerHostConfirmed(
  serverUrl: string,
  options?: { force?: boolean }
): Promise<boolean> {
  const origin = serverOriginOf(serverUrl);
  if (!origin) {
    return false;
  }
  if (origin === confirmedServerOrigin()) {
    return true;
  }
  if (pendingConfirmation?.origin === origin) {
    return pendingConfirmation.promise;
  }
  if (pendingConfirmation) {
    // A prompt for a different origin is already open; wait for it instead
    // of stacking modals, then re-evaluate against the latest state.
    await pendingConfirmation.promise.catch(() => false);
    return ensureServerHostConfirmed(serverUrl, options);
  }
  if (!options?.force && lastPromptedOrigin === origin) {
    return false;
  }
  if (confirmationTimer) {
    clearTimeout(confirmationTimer);
    confirmationTimer = undefined;
  }
  lastPromptedOrigin = origin;
  const promise = promptForServerHostConfirmation(origin);
  pendingConfirmation = { origin, promise };
  try {
    return await promise;
  } finally {
    if (pendingConfirmation?.promise === promise) {
      pendingConfirmation = undefined;
    }
  }
}

async function promptForServerHostConfirmation(origin: string): Promise<boolean> {
  const previous = confirmedServerOrigin();
  const choice = await vscode.window.showWarningMessage(
    `ZombieCoder: Send your API key, custom headers, and chat content to ${origin}? ` +
      'The server URL can be set by workspace settings, so confirm this host is yours before anything is sent to it.' +
      (previous ? ` Previously confirmed host: ${previous}.` : ''),
    { modal: true },
    'Confirm',
    'Cancel'
  );
  if (choice !== 'Confirm') {
    return false;
  }
  confirmedOriginInMemory = origin;
  lastPromptedOrigin = undefined;
  try {
    await hostTrustState?.update(CONFIRMED_SERVER_ORIGIN_KEY, origin);
  } catch {
    // Persistence failed; the in-memory confirmation still applies for this
    // session and the user will be asked again next window.
  }
  try {
    await onServerHostConfirmed?.();
  } catch {
    // The host is confirmed either way; the reload callback surfaces its
    // own failures. A later config load will pick the confirmed host up.
  }
  return true;
}

/**
 * Debounced prompt trigger for config loads: if the origin is still the
 * configured, unconfirmed one after a short pause, ask. Typing in settings
 * keeps resetting the timer instead of stacking modals.
 */
function scheduleServerHostConfirmation(serverUrl: string): void {
  const origin = serverOriginOf(serverUrl);
  if (!origin || pendingConfirmation?.origin === origin || lastPromptedOrigin === origin) {
    return;
  }
  if (confirmationTimer) {
    clearTimeout(confirmationTimer);
  }
  confirmationTimer = setTimeout(() => {
    confirmationTimer = undefined;
    const currentUrl = vscode.workspace
      .getConfiguration('zombiecoder.mission-barisal')
      .get<string>('serverUrl', '');
    if (serverOriginOf(currentUrl) === origin) {
      void ensureServerHostConfirmed(currentUrl);
    }
  }, CONFIRMATION_PROMPT_DELAY_MS);
}

interface ConfigServiceDeps {
  /** Resolved API key — framework override wins over the SecretStorage cache. */
  getApiKey: () => string;
  /** Custom headers snapshot from the SecretStorage cache. */
  getCustomHeaders: () => Record<string, string>;
  log: (message: string) => void;
  promptOpenSettings: (message: string) => void;
}

/**
 * Reads the extension's workspace settings into a validated `GatewayConfig`.
 *
 * `apiKey` and `customHeaders` come from the in-memory secret cache
 * populated by the secrets manager. The legacy plain-text settings of the
 * same name are still read by the migration path, but are cleared once
 * their values are safely in SecretStorage (issue #28). Until the secrets
 * load, the cache holds empty values — an early model fetch would just send
 * unauthenticated requests.
 *
 * Owns the notification-dedupe state so the user isn't toasted on every
 * keystroke while editing a value in the settings UI.
 */
export class ConfigService {
  /** Tracks the last values we warned about, to avoid notification spam on each keystroke in the settings UI. */
  private lastInvalidUrlNotified?: string;
  private lastOutputTokenAdjustmentNotified?: { output: number; total: number };
  private lastUnconfirmedOriginLogged?: string;

  constructor(private readonly deps: ConfigServiceDeps) { }

  public load(): GatewayConfig {
    const { config, issues } = validateGatewayConfig(this.readRawConfig());
    this.reportIssues(issues);
    // Host trust gate: an unconfirmed origin gets no URL and no secrets, so
    // nothing downstream (model probe, chat, inline completion, MCP sync)
    // can reach it. The raw setting is left untouched; confirming the host
    // reloads config and the same value then passes through unchanged.
    const origin = serverOriginOf(config.serverUrl);
    if (config.serverUrl.trim() && !isServerHostConfirmed(config.serverUrl)) {
      const label = origin ?? 'the configured server URL';
      if (this.lastUnconfirmedOriginLogged !== label) {
        this.lastUnconfirmedOriginLogged = label;
        this.deps.log(
          `WARNING: Server host ${label} is not confirmed; requests are blocked until the user confirms it.`
        );
      }
      scheduleServerHostConfirmation(config.serverUrl);
      return { ...config, serverUrl: '', apiKey: '', customHeaders: {} };
    }
    this.lastUnconfirmedOriginLogged = undefined;
    return config;
  }

  private readRawConfig(): GatewayConfig {
    const config = vscode.workspace.getConfiguration('zombiecoder.mission-barisal');
    return {
      serverUrl: config.get<string>('serverUrl', ''),
      apiKey: this.deps.getApiKey(),
      requestTimeout: config.get<number>('requestTimeout', DEFAULT_REQUEST_TIMEOUT_MS),
      defaultMaxTokens: config.get<number>('defaultMaxTokens', TOKEN_CONSTANTS.DEFAULT_CONTEXT_TOKENS),
      defaultMaxOutputTokens: config.get<number>(
        'defaultMaxOutputTokens',
        TOKEN_CONSTANTS.FALLBACK_OUTPUT_TOKENS
      ),
      enableImageInput: config.get<boolean>('enableImageInput', true),
      enableToolCalling: config.get<boolean>('enableToolCalling', true),
      autoAgentPhase: config.get<boolean>('autoAgentPhase', true),
      enableBuiltinTools: config.get<boolean>('enableBuiltinTools', true),
      parallelToolCalling: config.get<boolean>('parallelToolCalling', true),
      agentTemperature: config.get<number>('agentTemperature', 0),
      verboseLogging: config.get<boolean>('verboseLogging', false),
      customHeaders: { ...this.deps.getCustomHeaders() },
      extraModelOptions: config.get<Record<string, unknown>>('extraModelOptions', {}) ?? {},
      perModelOptions: config.get<Record<string, unknown>>('perModelOptions', {}) ?? {},
      modelContextWindows: config.get<Record<string, number>>('modelContextWindows', {}) ?? {},
      enableInlineCompletion: config.get<boolean>('enableInlineCompletion', false),
      inlineCompletionModel: config.get<string>('inlineCompletionModel', ''),
      inlineCompletionMaxTokens: config.get<number>('inlineCompletionMaxTokens', 256),
      inlineCompletionDebounce: config.get<number>('inlineCompletionDebounce', 300),
      inlineCompletionTimeout: config.get<number>('inlineCompletionTimeout', 3000),
      inlineCompletionMaxPrefixChars: config.get<number>('inlineCompletionMaxPrefixChars', 4000),
      inlineCompletionMaxSuffixChars: config.get<number>('inlineCompletionMaxSuffixChars', 1000),
      enableTextToolCallDetection: config.get<boolean>('enableTextToolCallDetection', false),
    };
  }

  /**
   * Map validation issues onto output-channel lines and (de-duplicated)
   * toasts, and reset the dedupe keys for anything that is now valid so
   * future regressions are re-surfaced.
   */
  private reportIssues(issues: ConfigIssue[]): void {
    if (!issues.some((i) => i.kind === 'invalidServerUrl')) {
      // URL became valid — reset the dedupe key so future invalid values are
      // re-surfaced.
      this.lastInvalidUrlNotified = undefined;
    }
    if (!issues.some((i) => i.kind === 'outputTokensAdjusted')) {
      // Valid configuration — reset the dedupe key.
      this.lastOutputTokenAdjustmentNotified = undefined;
    }

    for (const issue of issues) {
      switch (issue.kind) {
        case 'invalidRequestTimeout':
          this.deps.log(
            `ERROR: requestTimeout must be > 0; using default ${DEFAULT_REQUEST_TIMEOUT_MS}`
          );
          break;
        case 'requestTimeoutClamped':
          this.deps.log(
            `WARNING: requestTimeout (${issue.value}) exceeds the maximum value of ${MAX_REQUEST_TIMEOUT_MS} ms (signed 32-bit integer). Setting to ${MAX_REQUEST_TIMEOUT_MS}.`
          );
          break;
        case 'invalidServerUrl':
          this.reportInvalidUrl(issue.url);
          break;
        case 'outputTokensAdjusted':
          this.reportOutputTokensAdjusted(issue);
          break;
        default: {
          const _never: never = issue;
          throw new Error(`Unexpected config issue: ${String(_never)}`);
        }
      }
    }
  }

  private reportInvalidUrl(url: string): void {
    this.deps.log(
      `ERROR: No valid server URL is configured (${JSON.stringify(url)}). Set 'zombiecoder.mission-barisal.serverUrl' in VS Code Settings.`
    );
    // Only surface the UI prompt if we haven't already warned about this
    // exact value — otherwise the user gets a new modal for every keystroke
    // while they're typing a URL in settings.
    if (this.lastInvalidUrlNotified !== url) {
      this.lastInvalidUrlNotified = url;
      setImmediate(() => {
        this.deps.promptOpenSettings(
          `ZombieCoder: Invalid Server URL ${JSON.stringify(url)}. Open Settings to fix.`
        );
      });
    }
  }

  private reportOutputTokensAdjusted(
    issue: Extract<ConfigIssue, { kind: 'outputTokensAdjusted' }>
  ): void {
    this.deps.log(
      `WARNING: zombiecoder.mission-barisal.defaultMaxOutputTokens (${issue.output}) >= defaultMaxTokens (${issue.total}). Adjusting to ${issue.adjusted}.`
    );
    // Only pop a toast when the values the user is typing actually change,
    // otherwise every keystroke during settings editing produces a warning.
    const last = this.lastOutputTokenAdjustmentNotified;
    if (last?.output !== issue.output || last?.total !== issue.total) {
      this.lastOutputTokenAdjustmentNotified = { output: issue.output, total: issue.total };
      vscode.window.showWarningMessage(
        `ZombieCoder: 'defaultMaxOutputTokens' was >= 'defaultMaxTokens'. Adjusted to ${issue.adjusted} to avoid request errors.`
      );
    }
  }
}
