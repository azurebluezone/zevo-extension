import * as vscode from 'vscode';
import { GatewayProvider } from './provider/gatewayProvider';
import { GatewayInlineCompletionProvider } from './completions/inlineCompletionProvider';
import { StatusBarManager } from './status/statusBarManager';
import { registerCommands } from './commands';
import {
  AgentMode,
  getAgentMode,
  resetAgentPhase,
  setAgentMode,
  setAgentPhaseLogHook,
} from './agent/agentPhase';
import { PERSONA_CORE_VERSION, personaCoreHash } from './agent/personaCore';
import { ensureAgentFiles } from './agent/agentFiles';
import {
  ensureServerHostConfirmed,
  initServerHostTrust,
  isServerHostConfirmed,
  serverOriginOf,
  setServerHostConfirmedHandler,
} from './provider/configService';
import { redactUrlsInText } from './provider/configValidation';

/**
 * Extension activation. Async so we can pull the API key + custom headers
 * out of SecretStorage (and migrate legacy plain-text settings, issue #28)
 * before registering the provider — otherwise the first model fetch races
 * the secret load and is sent unauthenticated.
 */
export async function activate(context: vscode.ExtensionContext): Promise<void> {
  // Agent phase starts in auto mode on every activation: the user's
  // prompt decides Vampire (read-only plan) vs Zombie (build) per
  // request. The command below can pin a phase; pinned build expires
  // after 30 minutes. Persona core identity is logged once here and
  // once per chat request.
  resetAgentPhase();
  // One output channel for activation + provider logs (the provider takes
  // ownership and registers it for disposal). No console.* anywhere: the
  // Output panel is where users are told to look.
  const outputChannel = vscode.window.createOutputChannel('ZombieCoder');
  const log = (message: string): void => outputChannel.appendLine(message);
  setAgentPhaseLogHook((message) => log(`ZombieCoder: ${message}`));
  log(
    `ZombieCoder: [agent-phase] phase=plan persona-core v${PERSONA_CORE_VERSION} sha256:${personaCoreHash()}`
  );
  // Host trust must be wired before the provider is constructed: its
  // constructor loads config and syncs MCP tools, and neither may touch a
  // workspace-supplied server host the user has not confirmed.
  initServerHostTrust(context.globalState);
  const provider = new GatewayProvider(context, outputChannel);
  // Secret load includes the legacy plain-text migration. A failure there
  // must not kill activation (no provider, commands, or status bar) — log
  // it, warn once, and continue; requests simply run without the stored
  // secrets until the user re-enters them via Configure Server.
  try {
    await provider.loadSecrets();
  } catch (error) {
    const message = redactUrlsInText(error instanceof Error ? error.message : String(error));
    log(`ZombieCoder: failed to load stored secrets: ${message}`);
    void vscode.window.showWarningMessage(
      `ZombieCoder: Failed to load stored secrets (${message}). Continuing without them; use 'ZombieCoder: Configure Server' to re-enter the API key.`
    );
  }

  context.subscriptions.push(
    vscode.lm.registerLanguageModelChatProvider('zombiecoder-mission-barisal', provider),

    // Experimental standalone inline (ghost-text) completions backed by the
    // inference server's /v1/completions endpoint. Registered unconditionally
    // for all files; it no-ops unless the user opts in via
    // `enableInlineCompletion`, so toggling the setting takes effect without a
    // reload. This runs alongside GitHub Copilot because VS Code doesn't expose
    // BYOK models to its own inline suggestions (issue #44).
    vscode.languages.registerInlineCompletionItemProvider(
      { pattern: '**' },
      new GatewayInlineCompletionProvider(provider)
    )
  );

  // Status bar entry so users can see connection state at a glance and
  // quickly refresh the model list. Without this, failed model fetches were
  // invisible unless users happened to open the model picker. The visible
  // label is context-aware (host when idle, model name during streaming,
  // model + token count after) — see status/statusBarRenderer.ts.
  const statusBar = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100
  );
  statusBar.name = 'LLM Gateway';
  // Click refreshes the gateway. The rich GHCP-style popup is the hover
  // tooltip — it's the closest stable-API approximation to a floating
  // status-bar popup. Clicking is wired to a useful action so the bar
  // isn't dead.
  statusBar.command = 'zombiecoder.mission-barisal.refreshModels';
  statusBar.show();
  context.subscriptions.push(statusBar);

  const statusManager = new StatusBarManager(
    statusBar,
    () =>
      vscode.workspace
        .getConfiguration('zombiecoder.mission-barisal')
        .get<string>('serverUrl', ''),
    () => provider.getStatusSnapshot()
  );
  context.subscriptions.push(
    statusManager,

    // Live request state: streaming → responded → idle, with errors flashing in
    // place. The provider fires `start` / `complete` / `error` events around
    // each provideLanguageModelChatResponse call.
    provider.onDidChangeRequestState((event) => statusManager.onRequest(event)),

    // Rich hover tooltip is rebuilt from the provider's snapshot — refresh it
    // whenever the snapshot changes (model refresh, request completion, session
    // totals tick) so a hovering user always sees current numbers.
    provider.onDidChangeStatusSnapshot(() => statusManager.refreshTooltip())
  );

  /**
   * Probe the gateway silently (no error toast) and render the result in the
   * status bar. Uses the provider's cached fetch so it doesn't double-hit the
   * server when VS Code is already asking for models.
   */
  const refreshStatusBar = async (): Promise<void> => {
    const configuredUrl = vscode.workspace
      .getConfiguration('zombiecoder.mission-barisal')
      .get<string>('serverUrl', '')
      .trim();
    if (!configuredUrl) {
      statusManager.setError('No inference server URL configured. Open ZombieCoder Settings to set one.');
      return;
    }
    // Never probe an unconfirmed host. This path also serves explicit
    // actions (Refresh Models, Configure Server), so it may re-ask after a
    // cancelled prompt; cancelling leaves the blocked status in place.
    if (!isServerHostConfirmed(configuredUrl)) {
      const origin = serverOriginOf(configuredUrl);
      if (!origin) {
        statusManager.setError('No valid inference server URL configured. Open ZombieCoder Settings to fix it.');
        return;
      }
      statusManager.setError(
        `Server host ${origin} is not confirmed. Requests are blocked until you confirm it.`
      );
      const confirmed = await ensureServerHostConfirmed(configuredUrl, { force: true });
      if (!confirmed) {
        return;
      }
    }
    const cts = new vscode.CancellationTokenSource();
    try {
      const models = await provider.provideLanguageModelChatInformation(
        { silent: true },
        cts.token
      );
      if (models.length > 0) {
        statusManager.setIdle(models.map((m) => m.id));
      } else {
        statusManager.setNoModels();
      }
    } catch (error) {
      statusManager.setError(error instanceof Error ? error.message : String(error));
    } finally {
      cts.dispose();
    }
  };

  // After the user confirms a new server host, reload config so the trusted
  // URL and secrets take effect immediately. `loadSecrets` re-reads
  // SecretStorage, which fires the provider's config reload; the model
  // cache is dropped because it may hold the blocked-host error.
  setServerHostConfirmedHandler(async () => {
    try {
      await provider.loadSecrets();
    } catch (error) {
      const message = redactUrlsInText(error instanceof Error ? error.message : String(error));
      log(`ZombieCoder: failed to reload secrets after host confirmation: ${message}`);
      void vscode.window.showWarningMessage(
        `ZombieCoder: Host confirmed, but reloading stored secrets failed (${message}).`
      );
    }
    provider.invalidateModelCache();
    provider.refreshModels();
    await refreshStatusBar();
  });

  // Probe immediately after activation; the request itself enforces its normal
  // cancellation/timeout behavior. An unconfirmed host is not probed —
  // refreshStatusBar asks for confirmation first.
  void refreshStatusBar();

  registerCommands(context, provider, statusManager, refreshStatusBar);

  // Ship the Vampire/Zombie agent definitions into the workspace
  // (.zombiecoder/agent/) on first run so the user can read and edit them
  // per project. Copy-if-absent only — an existing file is the user's and
  // is never overwritten. Runs last and never throws, so it cannot break
  // activation; with no folder open it is a no-op (agent files belong to
  // a workspace, never to the extension install directory).
  ensureAgentFiles(
    context.extensionPath,
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
    (message) => log(`ZombieCoder: ${message}`)
  );

  // Phase selection — auto is the default; pinning is user-only. The
  // model cannot call this; it is a user command with a quick pick.
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'zombiecoder.mission-barisal.setAgentPhase',
      async () => {
        const current = getAgentMode();
        const pick = await vscode.window.showQuickPick(
          [
            {
              label: 'Auto — per request (default)',
              description: 'Change requests run Zombie (build, all tools); read-only questions run Vampire (plan)',
              mode: 'auto' as AgentMode,
            },
            {
              label: 'Vampire — Plan (read-only)',
              description: 'Pin read/search/grep tools only; no writes, no shell',
              mode: 'plan' as AgentMode,
            },
            {
              label: 'Zombie — Build',
              description: 'Pin write/shell tools and the full tool catalog for 30 minutes, then back to auto',
              mode: 'build' as AgentMode,
            },
          ],
          {
            title: `ZombieCoder Agent Phase (current: ${current})`,
            placeHolder: 'Choose the agent phase',
          }
        );
        if (!pick) {
          return;
        }
        setAgentMode(pick.mode);
        // Auto without the setting enabled would silently stay plan, so
        // choosing Auto here also turns the setting back on.
        if (pick.mode === 'auto') {
          await vscode.workspace
            .getConfiguration('zombiecoder.mission-barisal')
            .update('autoAgentPhase', true, vscode.ConfigurationTarget.Global);
        }
        void vscode.window.showInformationMessage(
          pick.mode === 'auto'
            ? 'ZombieCoder: Auto phase — change requests run Zombie (build, all tools), read-only questions run Vampire (plan).'
            : pick.mode === 'build'
              ? 'ZombieCoder: Build phase (Zombie) — write/shell tools and the full tool catalog for 30 minutes.'
              : 'ZombieCoder: Plan phase (Vampire) — read/search/grep tools only.'
        );
      }
    )
  );
}

/**
 * Extension deactivation
 */
export function deactivate(): void {
  resetAgentPhase();
  setAgentPhaseLogHook(undefined);
}
