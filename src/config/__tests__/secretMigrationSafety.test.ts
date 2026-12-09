/**
 * Written 2026-12-09. NOT executed on Muse machine (execution-risk
 * constraint). Run on Sahon's machine.
 *
 * Safety contract for migrateLegacySecrets: a legacy plain-text value is
 * deleted only after the identical value is confirmed in SecretStorage, and
 * a scope whose value was not migrated is never destroyed.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  ConfigurationTarget,
  LegacyConfigAccessor,
  SECRET_KEYS,
  SecretAccessor,
  migrateLegacySecrets,
} from '../secretMigration';

/** Plain-object stand-in for vscode.WorkspaceConfiguration, all three scopes. */
class FakeConfig implements LegacyConfigAccessor {
  private workspace: Record<string, unknown> = {};
  private global: Record<string, unknown> = {};
  private folder: Record<string, unknown> = {};

  constructor(private readonly events: string[] = []) {}

  setWorkspace(section: string, value: unknown): void {
    this.workspace[section] = value;
  }

  setGlobal(section: string, value: unknown): void {
    this.global[section] = value;
  }

  setFolder(section: string, value: unknown): void {
    this.folder[section] = value;
  }

  get<T>(section: string, defaultValue: T): T {
    // Merged view with VS Code precedence: workspace wins over global.
    // Folder values are not merged in, matching an unscoped configuration.
    if (Object.prototype.hasOwnProperty.call(this.workspace, section)) {
      return this.workspace[section] as T;
    }
    if (Object.prototype.hasOwnProperty.call(this.global, section)) {
      return this.global[section] as T;
    }
    return defaultValue;
  }

  inspect<T>(section: string): {
    workspaceValue?: T;
    globalValue?: T;
    workspaceFolderValue?: T;
  } {
    const pick = (bag: Record<string, unknown>): T | undefined =>
      Object.prototype.hasOwnProperty.call(bag, section) ? (bag[section] as T) : undefined;
    return {
      workspaceValue: pick(this.workspace),
      globalValue: pick(this.global),
      workspaceFolderValue: pick(this.folder),
    };
  }

  async update(section: string, value: unknown, target: ConfigurationTarget): Promise<void> {
    this.events.push(`update:${section}:${target}`);
    const bag =
      target === ConfigurationTarget.Workspace
        ? this.workspace
        : target === ConfigurationTarget.WorkspaceFolder
          ? this.folder
          : this.global;
    if (value === undefined) {
      delete bag[section];
    } else {
      bag[section] = value;
    }
  }

  rawWorkspace(section: string): unknown {
    return this.workspace[section];
  }

  rawGlobal(section: string): unknown {
    return this.global[section];
  }

  rawFolder(section: string): unknown {
    return this.folder[section];
  }
}

class FakeSecrets implements SecretAccessor {
  private readonly store_: Map<string, string> = new Map();
  failStore = false;
  failGet = false;
  /** When set, get() returns this after a store (simulates a bad read-back). */
  readBackOverride: string | undefined;
  private storedOnce = false;

  constructor(private readonly events: string[] = []) {}

  async get(key: string): Promise<string | undefined> {
    this.events.push(`secrets.get:${key}`);
    if (this.failGet) { throw new Error('keychain unavailable'); }
    if (this.storedOnce && this.readBackOverride !== undefined) {
      return this.readBackOverride;
    }
    return this.store_.get(key);
  }

  async store(key: string, value: string): Promise<void> {
    this.events.push(`secrets.store:${key}`);
    if (this.failStore) { throw new Error('keychain locked'); }
    this.storedOnce = true;
    this.store_.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.store_.delete(key);
  }

  raw(key: string): string | undefined {
    return this.store_.get(key);
  }
}

describe('migrateLegacySecrets safety', () => {
  test('does not delete legacy values when storing to SecretStorage fails', async () => {
    const config = new FakeConfig();
    config.setWorkspace('apiKey', 'workspace-key');
    config.setGlobal('apiKey', 'global-key');
    config.setGlobal('customHeaders', { Authorization: 'Bearer xyz' });
    const secrets = new FakeSecrets();
    secrets.failStore = true;
    const messages: string[] = [];

    const result = await migrateLegacySecrets(config, secrets, (m) => messages.push(m));

    assert.deepEqual(result, { apiKeyMigrated: false, customHeadersMigrated: false });
    assert.equal(config.rawWorkspace('apiKey'), 'workspace-key');
    assert.equal(config.rawGlobal('apiKey'), 'global-key');
    assert.deepEqual(config.rawGlobal('customHeaders'), { Authorization: 'Bearer xyz' });
    assert.ok(messages.some((m) => m.includes('left untouched')));
    // Failure logs must never carry the secret values themselves.
    assert.ok(!messages.join('\n').includes('workspace-key'));
    assert.ok(!messages.join('\n').includes('Bearer xyz'));
  });

  test('does not delete when the stored value cannot be confirmed by read-back', async () => {
    const config = new FakeConfig();
    config.setGlobal('apiKey', 'sk-secret');
    const secrets = new FakeSecrets();
    secrets.readBackOverride = 'something-else';

    const result = await migrateLegacySecrets(config, secrets);

    assert.equal(result.apiKeyMigrated, false);
    assert.equal(config.rawGlobal('apiKey'), 'sk-secret');
  });

  test('preserves both scopes when workspace and global hold different keys', async () => {
    const config = new FakeConfig();
    config.setWorkspace('apiKey', 'workspace-key');
    config.setGlobal('apiKey', 'global-key');
    const secrets = new FakeSecrets();
    const messages: string[] = [];

    const result = await migrateLegacySecrets(config, secrets, (m) => messages.push(m));

    // Workspace wins per existing precedence and is cleared after the store;
    // the different global key is preserved, not destroyed.
    assert.equal(result.apiKeyMigrated, true);
    assert.equal(secrets.raw(SECRET_KEYS.apiKey), 'workspace-key');
    assert.equal(config.rawWorkspace('apiKey'), undefined);
    assert.equal(config.rawGlobal('apiKey'), 'global-key');
    assert.ok(messages.some((m) => m.includes('global') && m.includes('differs')));
    assert.ok(!messages.join('\n').includes('workspace-key'));
    assert.ok(!messages.join('\n').includes('global-key'));
  });

  test('clears both scopes when they hold the identical key', async () => {
    const config = new FakeConfig();
    config.setWorkspace('apiKey', 'same-key');
    config.setGlobal('apiKey', 'same-key');
    const secrets = new FakeSecrets();

    const result = await migrateLegacySecrets(config, secrets);

    assert.equal(result.apiKeyMigrated, true);
    assert.equal(secrets.raw(SECRET_KEYS.apiKey), 'same-key');
    assert.equal(config.rawWorkspace('apiKey'), undefined);
    assert.equal(config.rawGlobal('apiKey'), undefined);
  });

  test('deletes legacy plain text only after store and confirming read-back', async () => {
    const events: string[] = [];
    const config = new FakeConfig(events);
    config.setGlobal('apiKey', 'sk-secret');
    const secrets = new FakeSecrets(events);

    await migrateLegacySecrets(config, secrets);

    const storeAt = events.indexOf(`secrets.store:${SECRET_KEYS.apiKey}`);
    const updateAt = events.indexOf(`update:apiKey:${ConfigurationTarget.Global}`);
    assert.ok(storeAt >= 0, 'expected a SecretStorage store');
    assert.ok(updateAt > storeAt, 'expected the legacy clear to happen after the store');
    // A confirming secrets.get must sit between the store and the clear.
    const confirmAt = events.indexOf(`secrets.get:${SECRET_KEYS.apiKey}`, storeAt + 1);
    assert.ok(confirmAt > storeAt && confirmAt < updateAt);
  });

  test('preserves a legacy key that differs from the existing secret', async () => {
    const config = new FakeConfig();
    config.setGlobal('apiKey', 'plain-text-key');
    const secrets = new FakeSecrets();
    await secrets.store(SECRET_KEYS.apiKey, 'already-stored');

    const result = await migrateLegacySecrets(config, secrets);

    assert.equal(result.apiKeyMigrated, false);
    assert.equal(secrets.raw(SECRET_KEYS.apiKey), 'already-stored');
    assert.equal(config.rawGlobal('apiKey'), 'plain-text-key');
  });

  test('clears a legacy key identical to the existing secret', async () => {
    const config = new FakeConfig();
    config.setGlobal('apiKey', 'already-stored');
    const secrets = new FakeSecrets();
    await secrets.store(SECRET_KEYS.apiKey, 'already-stored');

    const result = await migrateLegacySecrets(config, secrets);

    assert.equal(result.apiKeyMigrated, false);
    assert.equal(secrets.raw(SECRET_KEYS.apiKey), 'already-stored');
    assert.equal(config.rawGlobal('apiKey'), undefined);
  });

  test('warns about and preserves folder-scope plain text', async () => {
    const config = new FakeConfig();
    config.setFolder('apiKey', 'folder-key');
    const secrets = new FakeSecrets();
    const messages: string[] = [];

    const result = await migrateLegacySecrets(config, secrets, (m) => messages.push(m));

    assert.equal(result.apiKeyMigrated, false);
    assert.equal(config.rawFolder('apiKey'), 'folder-key');
    assert.equal(secrets.raw(SECRET_KEYS.apiKey), undefined);
    assert.ok(messages.some((m) => m.includes('workspace-folder scope')));
    assert.ok(!messages.join('\n').includes('folder-key'));
  });

  test('does not throw or delete on malformed setting types', async () => {
    const config = new FakeConfig();
    config.setGlobal('apiKey', 12345);
    config.setGlobal('customHeaders', 'Authorization: Bearer xyz');
    const secrets = new FakeSecrets();

    const result = await migrateLegacySecrets(config, secrets);

    assert.deepEqual(result, { apiKeyMigrated: false, customHeadersMigrated: false });
    assert.equal(config.rawGlobal('apiKey'), 12345);
    assert.equal(config.rawGlobal('customHeaders'), 'Authorization: Bearer xyz');
    assert.equal(secrets.raw(SECRET_KEYS.apiKey), undefined);
    assert.equal(secrets.raw(SECRET_KEYS.customHeaders), undefined);
  });

  test('does not throw or delete when reading SecretStorage fails', async () => {
    const config = new FakeConfig();
    config.setGlobal('apiKey', 'sk-secret');
    const secrets = new FakeSecrets();
    secrets.failGet = true;

    const result = await migrateLegacySecrets(config, secrets);

    assert.equal(result.apiKeyMigrated, false);
    assert.equal(config.rawGlobal('apiKey'), 'sk-secret');
  });

  test('migrates the global key when the workspace value is empty', async () => {
    const config = new FakeConfig();
    config.setWorkspace('apiKey', '   ');
    config.setGlobal('apiKey', 'global-key');
    const secrets = new FakeSecrets();

    const result = await migrateLegacySecrets(config, secrets);

    assert.equal(result.apiKeyMigrated, true);
    assert.equal(secrets.raw(SECRET_KEYS.apiKey), 'global-key');
    assert.equal(config.rawGlobal('apiKey'), undefined);
  });
});
