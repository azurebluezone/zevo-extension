/**
 * Resolved extension configuration. Assembled by the provider's config
 * service from workspace settings, the SecretStorage cache, and any
 * framework-supplied overrides — everything downstream reads this shape
 * instead of touching `vscode.workspace.getConfiguration` directly.
 */
export interface GatewayConfig {
  serverUrl: string;
  apiKey?: string;
  requestTimeout: number;
  defaultMaxTokens: number;
  defaultMaxOutputTokens: number;
  enableImageInput: boolean;
  enableToolCalling: boolean;
  /**
   * Automatic Vampire/Zombie phase selection (default true): a prompt
   * that asks for a change runs in build phase with the full tool catalog,
   * a read-only question runs in plan phase. When false, every request
   * stays in the safe plan phase unless the user pins a phase with the
   * 'Set Agent Phase' command.
   */
  autoAgentPhase: boolean;
  /**
   * Extension-owned agent tools (read files, list, grep, write, patch,
   * run shell) executed inside the provider rather than by the host. On by
   * default; phase and workspace-trust checks still apply, and plan phase
   * never gets write/patch/shell.
   */
  enableBuiltinTools: boolean;
  parallelToolCalling: boolean;
  agentTemperature: number;
  verboseLogging: boolean;
  customHeaders: Record<string, string>;
  extraModelOptions: Record<string, unknown>;
  /** Per-model chat-completion overrides keyed by model id / wildcard (issue #43). */
  perModelOptions: Record<string, unknown>;
  /**
   * Per-model context-window overrides (total tokens) keyed by model id /
   * wildcard. Wins over server-reported values — for servers that report the
   * wrong size or none at all, e.g. llama-server router mode (issue #55).
   */
  modelContextWindows: Record<string, number>;
  /**
   * Experimental inline (fill-in-the-middle) code completion settings. Powers a
   * standalone completion provider that runs alongside — not through — GitHub
   * Copilot, since VS Code does not expose BYOK models to its own inline
   * suggestions (issue #44, microsoft/vscode#318545).
   */
  enableInlineCompletion: boolean;
  inlineCompletionModel: string;
  inlineCompletionMaxTokens: number;
  inlineCompletionDebounce: number;
  inlineCompletionTimeout: number;
  inlineCompletionMaxPrefixChars: number;
  inlineCompletionMaxSuffixChars: number;
  /**
   * Experimental, default off: execute tool calls detected in the model's
   * visible text. Model text is untrusted, so this stays opt-in.
   */
  enableTextToolCallDetection: boolean;
}
