import type { OpenAIModel } from '../api/types';

/** Remove duplicate model IDs while preserving the server's original order. */
export function dedupeModels(models: OpenAIModel[]): OpenAIModel[] {
  const seen = new Set<string>();
  return models.filter((model) => {
    if (seen.has(model.id)) { return false; }
    seen.add(model.id);
    return true;
  });
}

/** Human-friendly provider-picker name while retaining model IDs in tooltips. */
export function friendlyModelName(modelId: string): string {
  return modelId
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());
}
