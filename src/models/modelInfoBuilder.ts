import type { LanguageModelChatInformation } from 'vscode';
import type { OpenAIModel } from '../api/types';
import { serverReportedContext } from '../chat/contextWindow';
import { friendlyModelName } from './modelDisplay';

export interface BuildModelInfoOptions {
  model: OpenAIModel;
  defaultMaxTokens: number;
  defaultMaxOutputTokens: number;
  capabilities: {
    imageInput: boolean;
    toolCalling: boolean;
  };
  contextOverride?: number;
  discoveredContext?: number;
}

export interface BuiltModelInfo {
  info: LanguageModelChatInformation;
  totalContext: number;
  hasServerReportedContext: boolean;
}

function validPositive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Build a VS Code model descriptor from server metadata and user defaults. */
export function buildModelInfo(options: BuildModelInfoOptions): BuiltModelInfo {
  const { model } = options;
  const serverContext = serverReportedContext(model) ?? validPositive(options.discoveredContext);
  const totalContext = validPositive(options.contextOverride)
    ?? serverContext
    ?? options.defaultMaxTokens;
  const maxOutputTokens = Math.max(1, Math.min(options.defaultMaxOutputTokens, totalContext - 1));
  const info: LanguageModelChatInformation = {
    id: model.id,
    name: friendlyModelName(model.id),
    family: model.id.split(/[-_]/)[0] || model.id,
    version: '1.0',
    // VS Code treats maxInputTokens + maxOutputTokens as the window it
    // budgets against, so input is what remains after reserving output —
    // exposing the full totalContext here overshoots by maxOutputTokens.
    maxInputTokens: Math.max(1, totalContext - maxOutputTokens),
    maxOutputTokens,
    isUserSelectable: true,
    capabilities: options.capabilities,
  };
  return { info, totalContext, hasServerReportedContext: serverContext !== undefined };
}
