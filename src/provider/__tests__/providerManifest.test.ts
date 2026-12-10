import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * VS Code only offers provider-group actions in the chat model picker when a
 * group is stored in its own `chatLanguageModels.json`. A provider that
 * declares a `configuration` schema but has no stored group makes those
 * actions throw "Language model provider group <name> for vendor <vendor> not
 * found" (verified in VS Code 1.149, `languageModels.ts`). Declaring
 * `managementCommand` routes the gear to our own Configure Server command and
 * skips the group lookup entirely.
 */
interface ProviderContribution {
  vendor: string;
  displayName: string;
  managementCommand?: string;
}

interface Manifest {
  contributes: {
    languageModelChatProviders: ProviderContribution[];
    commands: { command: string }[];
  };
}

const manifest = JSON.parse(
  readFileSync(join(__dirname, '..', '..', '..', 'package.json'), 'utf8')
) as Manifest;

describe('language model provider manifest', () => {
  test('gears the ZombieCoder provider to its Configure Server command', () => {
    const provider = manifest.contributes.languageModelChatProviders.find(
      (entry) => entry.vendor === 'zombiecoder-mission-barisal'
    );
    assert.ok(provider, 'ZombieCoder provider contribution is missing');
    assert.equal(
      provider.managementCommand,
      'zombiecoder.mission-barisal.manage',
      'managementCommand must point at the Configure Server command'
    );
    assert.ok(
      manifest.contributes.commands.some(
        (entry) => entry.command === provider.managementCommand
      ),
      'managementCommand is not a contributed command'
    );
  });
});
