/**
 * Helpers for moving the legacy `apiKey` / `customHeaders` settings out of
 * VS Code's plain-text user/workspace configuration and into the per-extension
 * SecretStorage. See issue #28 — users were storing bearer tokens via the
 * `customHeaders` setting (e.g. `Authorization: Bearer ...`), where they sat
 * in `settings.json` indefinitely.
 *
 * The functions in here are kept free of any `vscode` imports so the
 * migration logic can be unit-tested with plain object stand-ins.
 */

/** Keys used in SecretStorage. Mirrors the legacy setting names so logs read clearly. */
export const SECRET_KEYS = {
  apiKey: 'zombiecoder.mission-barisal.apiKey',
  customHeaders: 'zombiecoder.mission-barisal.customHeaders',
} as const;

/** Subset of `vscode.WorkspaceConfiguration` we use during migration. */
export interface LegacyConfigAccessor {
  get<T>(section: string, defaultValue: T): T;
  inspect<T>(section: string): {
    workspaceValue?: T;
    globalValue?: T;
    workspaceFolderValue?: T;
  } | undefined;
  /** Pass `undefined` to remove the value at the given target. */
  update(section: string, value: unknown, target: ConfigurationTarget): Thenable<void> | Promise<void>;
}

/**
 * Mirrors the numeric values of `vscode.ConfigurationTarget` so callers
 * don't need to import `vscode` here (which lets the migration logic be unit
 * tested with no editor stand-ins). The provider's adapter translates these
 * back into real `vscode.ConfigurationTarget` values. PascalCase keys/value
 * to match the editor API exactly.
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export const ConfigurationTarget = {
  Global: 1,
  Workspace: 2,
  WorkspaceFolder: 3,
} as const;
export type ConfigurationTarget = (typeof ConfigurationTarget)[keyof typeof ConfigurationTarget];

/** Subset of `vscode.SecretStorage` we use. */
export interface SecretAccessor {
  get(key: string): Thenable<string | undefined> | Promise<string | undefined>;
  store(key: string, value: string): Thenable<void> | Promise<void>;
  delete(key: string): Thenable<void> | Promise<void>;
}

export interface MigrationResult {
  /** True when the legacy plain-text apiKey was copied into secrets during this run. */
  apiKeyMigrated: boolean;
  /** True when the legacy plain-text customHeaders were copied into secrets during this run. */
  customHeadersMigrated: boolean;
}

/**
 * Parse the JSON string we stash in SecretStorage back into an object. Bad
 * JSON (or anything that doesn't parse as an object) returns `{}` rather than
 * throwing — a corrupted secret shouldn't crash the extension.
 */
export function parseCustomHeadersJson(
  raw: string | undefined,
  log: (msg: string) => void = () => { /* no-op */ }
): Record<string, string> {
  if (!raw) { return {}; }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    log(`Failed to parse customHeaders secret JSON: ${error instanceof Error ? error.message : String(error)}`);
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    log('customHeaders secret was not a JSON object; ignoring.');
    return {};
  }
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value === 'string' && name.length > 0) {
      result[name] = value;
    }
  }
  return result;
}

/**
 * Copy any plain-text `apiKey` / `customHeaders` from VS Code settings into
 * SecretStorage and clear the legacy settings. Idempotent — re-runs after the
 * legacy values are already gone are no-ops.
 *
 * Safety rules (a legacy value is the user's only copy until proven stored):
 * - A plain-text value is deleted only after the identical value is confirmed
 *   present in SecretStorage, either stored+read back by this run or already
 *   there from before.
 * - Scopes are read individually, not via the merged `get()`. When workspace
 *   and global hold different values, the workspace one wins (existing
 *   precedence) and the other is left untouched with a conflict log — never
 *   silently destroyed.
 * - Won't overwrite a secret that already has a different value, and won't
 *   delete a legacy value that differs from the stored secret.
 * - Expected failures (store/read/clear errors, malformed setting types) are
 *   logged and reported via the result instead of thrown, so migration can
 *   never break activation. Secret values are never logged.
 */
export async function migrateLegacySecrets(
  config: LegacyConfigAccessor,
  secrets: SecretAccessor,
  log: (msg: string) => void = () => { /* no-op */ }
): Promise<MigrationResult> {
  const apiKeyMigrated = await migrateSection<string>({
    section: 'apiKey',
    secretKey: SECRET_KEYS.apiKey,
    config,
    secrets,
    log,
    normalize: normalizeApiKey,
    serialize: (value) => value,
    deserialize: (raw) => raw.trim(),
    isEmpty: (value) => value.length === 0,
    describe: () => '',
  });
  const customHeadersMigrated = await migrateSection<Record<string, string>>({
    section: 'customHeaders',
    secretKey: SECRET_KEYS.customHeaders,
    config,
    secrets,
    log,
    normalize: normalizeCustomHeaders,
    serialize: serializeCustomHeaders,
    deserialize: deserializeCustomHeaders,
    isEmpty: (value) => Object.keys(value).length === 0,
    describe: (value) => ` (${Object.keys(value).length} entries)`,
  });
  return { apiKeyMigrated, customHeadersMigrated };
}

/** One scope's raw legacy value. `target` is undefined when the scope is unknown. */
interface ScopeValue {
  scope: string;
  target: ConfigurationTarget | undefined;
  raw: unknown;
}

type Normalized<T> =
  | { state: 'empty' }
  | { state: 'invalid' }
  | { state: 'value'; value: T };

interface MigrateSectionArgs<T> {
  section: string;
  secretKey: string;
  config: LegacyConfigAccessor;
  secrets: SecretAccessor;
  log: (msg: string) => void;
  normalize: (raw: unknown) => Normalized<T>;
  /** Canonical string form; used for storage and for equality checks. */
  serialize: (value: T) => string;
  /** Parse an existing secret back; undefined when it cannot be understood. */
  deserialize: (raw: string) => T | undefined;
  isEmpty: (value: T) => boolean;
  /** Log-safe summary (counts only, never values). */
  describe: (value: T) => string;
}

/** Migrate one legacy setting. Returns true only on a confirmed store. */
async function migrateSection<T>(args: MigrateSectionArgs<T>): Promise<boolean> {
  const { section, secretKey, secrets, log } = args;
  try {
    const entries = collectScopeValues(args);
    const valueEntries: Array<{ entry: ScopeValue; value: T }> = [];
    for (const entry of entries) {
      const normalized = args.normalize(entry.raw);
      if (normalized.state === 'invalid') {
        log(
          `Legacy ${section} setting at ${entry.scope} scope has an unexpected type; ` +
          'leaving it untouched.'
        );
      } else if (normalized.state === 'value') {
        valueEntries.push({ entry, value: normalized.value });
      }
    }
    if (valueEntries.length === 0) {
      return false;
    }
    // Entries are ordered workspace-before-global, matching VS Code precedence.
    const winning = valueEntries[0];
    const winningSerialized = args.serialize(winning.value);

    let existing: string | undefined;
    try {
      existing = await secrets.get(secretKey);
    } catch (error) {
      log(
        `Could not read existing ${section} secret (${errorMessage(error)}); ` +
        'legacy plain-text value left untouched.'
      );
      return false;
    }

    if (existing !== undefined && existing.trim().length > 0) {
      const existingValue = args.deserialize(existing);
      if (existingValue === undefined) {
        log(
          `Existing ${section} secret could not be understood; not overwriting it ` +
          'and leaving the legacy plain-text value untouched.'
        );
        return false;
      }
      if (!args.isEmpty(existingValue)) {
        log(`Found legacy ${section} setting but a secret already exists; not overwriting.`);
        await clearCapturedScopes(args, valueEntries, args.serialize(existingValue));
        return false;
      }
      // An empty stored secret holds nothing worth protecting; fall through.
    }

    try {
      await secrets.store(secretKey, winningSerialized);
    } catch (error) {
      log(
        `Failed to store legacy ${section} setting in SecretStorage (${errorMessage(error)}); ` +
        'plain-text value left untouched.'
      );
      return false;
    }

    // Delete plain text only after the store is confirmed by reading it back.
    let readBack: string | undefined;
    try {
      readBack = await secrets.get(secretKey);
    } catch (error) {
      log(
        `Stored legacy ${section} setting but could not confirm it (${errorMessage(error)}); ` +
        'plain-text value left untouched for now.'
      );
      return false;
    }
    const readBackValue = readBack === undefined ? undefined : args.deserialize(readBack);
    if (readBackValue === undefined || args.serialize(readBackValue) !== winningSerialized) {
      log(
        `Stored legacy ${section} setting but read-back did not match; ` +
        'plain-text value left untouched for now.'
      );
      return false;
    }

    log(`Migrated legacy ${section} setting${args.describe(winning.value)} into SecretStorage.`);
    await clearCapturedScopes(args, valueEntries, winningSerialized);
    return true;
  } catch (error) {
    log(`Legacy ${section} migration did not complete (${errorMessage(error)}); no value was deleted.`);
    return false;
  }
}

/**
 * Read each scope's legacy value separately so a non-winning scope is never
 * mistaken for the migrated one. Falls back to the merged `get()` only when
 * inspection shows nothing (its scope is then unknown, so it can be migrated
 * but not auto-cleared).
 */
function collectScopeValues<T>(args: MigrateSectionArgs<T>): ScopeValue[] {
  const { section, config, log } = args;
  const inspection = config.inspect(section);
  const entries: ScopeValue[] = [];
  if (inspection?.workspaceValue !== undefined) {
    entries.push({ scope: 'workspace', target: ConfigurationTarget.Workspace, raw: inspection.workspaceValue });
  }
  if (inspection?.globalValue !== undefined) {
    entries.push({ scope: 'global', target: ConfigurationTarget.Global, raw: inspection.globalValue });
  }
  if (inspection?.workspaceFolderValue !== undefined) {
    // Folder scope cannot be migrated or cleared from this module: the config
    // adapter (SecretsManager.legacyConfigAccessor) builds an unscoped
    // configuration and maps every non-Workspace target to Global, so an
    // update aimed at WorkspaceFolder would delete the global value instead.
    // Warn loudly and preserve it until the adapter exposes a folder-scoped
    // accessor per workspace folder.
    if (args.normalize(inspection.workspaceFolderValue).state !== 'empty') {
      log(
        `Legacy ${section} setting also exists at workspace-folder scope in plain text. ` +
        'It was not migrated or cleared: this module has no folder-scoped config accessor. ' +
        'Remove it manually from the folder settings, or update the config adapter to expose one.'
      );
    }
  }
  if (entries.length === 0) {
    const merged: unknown = config.get(section, undefined);
    if (merged !== undefined) {
      entries.push({ scope: 'unknown', target: undefined, raw: merged });
    }
  }
  return entries;
}

/**
 * Clear exactly those scopes whose value is identical to the value confirmed
 * in SecretStorage. A scope holding a different value is preserved and the
 * conflict logged (without values) so the user can reconcile it manually.
 */
async function clearCapturedScopes<T>(
  args: MigrateSectionArgs<T>,
  valueEntries: Array<{ entry: ScopeValue; value: T }>,
  capturedSerialized: string
): Promise<void> {
  const { section, config, log } = args;
  for (const { entry, value } of valueEntries) {
    if (args.serialize(value) !== capturedSerialized) {
      log(
        `Legacy ${section} setting at ${entry.scope} scope differs from the value in ` +
        'SecretStorage; leaving that plain-text copy untouched so it is not lost.'
      );
      continue;
    }
    if (entry.target === undefined) {
      log(
        `Legacy ${section} setting was captured in SecretStorage, but its scope is ` +
        'unknown, so the plain-text copy could not be cleared automatically.'
      );
      continue;
    }
    try {
      await config.update(section, undefined, entry.target);
    } catch (error) {
      log(
        `Legacy ${section} setting is safe in SecretStorage, but clearing the ` +
        `${entry.scope}-scope plain-text copy failed (${errorMessage(error)}).`
      );
    }
  }
}

function normalizeApiKey(raw: unknown): Normalized<string> {
  if (typeof raw !== 'string') { return { state: 'invalid' }; }
  const trimmed = raw.trim();
  return trimmed.length === 0 ? { state: 'empty' } : { state: 'value', value: trimmed };
}

function normalizeCustomHeaders(raw: unknown): Normalized<Record<string, string>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { return { state: 'invalid' }; }
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    // Any entry we cannot represent exactly makes the whole value invalid:
    // migrating a filtered copy and deleting the original would lose data.
    if (name.length === 0 || typeof value !== 'string') { return { state: 'invalid' }; }
    result[name] = value;
  }
  return Object.keys(result).length === 0 ? { state: 'empty' } : { state: 'value', value: result };
}

/** Canonical JSON (sorted keys) so equality does not depend on key order. */
function serializeCustomHeaders(headers: Record<string, string>): string {
  const sorted: Record<string, string> = {};
  for (const name of Object.keys(headers).sort()) {
    sorted[name] = headers[name];
  }
  return JSON.stringify(sorted);
}

function deserializeCustomHeaders(raw: string): Record<string, string> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const normalized = normalizeCustomHeaders(parsed);
  if (normalized.state === 'value') { return normalized.value; }
  return normalized.state === 'empty' ? {} : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Compose the user-facing toast for a successful migration. Returns
 * `undefined` when nothing was migrated, so callers can suppress the
 * notification entirely in that case.
 */
export function formatMigrationToast(result: MigrationResult): string | undefined {
  const moved: string[] = [];
  if (result.apiKeyMigrated) { moved.push('API key'); }
  if (result.customHeadersMigrated) { moved.push('custom headers'); }
  if (moved.length === 0) { return undefined; }
  return `LLM Gateway: ${moved.join(' and ')} moved into VS Code's secret storage. Use "Configure Server" to update them.`;
}
