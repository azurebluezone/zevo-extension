import * as vscode from 'vscode';
import { GatewayProvider } from '../provider/gatewayProvider';
import { StatusBarManager } from '../status/statusBarManager';

interface ResetDeps {
  provider: GatewayProvider;
  statusManager: StatusBarManager;
  refreshStatusBar: () => Promise<void>;
  outputChannel: vscode.OutputChannel;
}

/** Clear extension-local state and reconnect to the configured endpoint. */
export async function resetAllCommand(deps: ResetDeps): Promise<void> {
  const { provider, refreshStatusBar, outputChannel } = deps;
  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'ZombieCoder — Resetting extension state...',
      cancellable: false,
    },
    async (progress) => {
      progress.report({ message: 'Clearing extension cache...' });
      provider.invalidateModelCache();
      provider.clearAllState();
      outputChannel.appendLine('Extension state cleared; reconnecting to configured server URL.');
      progress.report({ message: 'Connecting to the configured server...' });
      await refreshStatusBar();
      vscode.window.showInformationMessage(
        'ZombieCoder: Extension state reset. The configured server was not restarted.'
      );
    }
  );
}
