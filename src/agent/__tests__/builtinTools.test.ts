// Unit tests for the extension-owned tool definitions.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_TOOL_NAMES,
  builtinToolDefinitions,
  builtinToolSchema,
  isBuiltinTool,
  summarizeBuiltinCall,
} from '../builtinTools';

describe('builtinTools — phase filtering', () => {
  test('build offers every builtin tool', () => {
    const names = builtinToolDefinitions('build').map((definition) => definition.function.name);
    assert.deepEqual(names, [
      'zc_read_files',
      'zc_list_dir',
      'zc_grep',
      'zc_write_file',
      'zc_apply_patch',
      'zc_run_shell',
    ]);
    for (const name of names) {
      assert.equal(BUILTIN_TOOL_NAMES.has(name), true, name);
    }
  });

  test('plan offers read/list/grep only — no write, patch or shell', () => {
    const names = builtinToolDefinitions('plan').map((definition) => definition.function.name);
    assert.deepEqual(names, ['zc_read_files', 'zc_list_dir', 'zc_grep']);
    assert.equal(names.includes('zc_write_file'), false);
    assert.equal(names.includes('zc_apply_patch'), false);
    assert.equal(names.includes('zc_run_shell'), false);
  });

  test('definitions carry a function name, description and schema', () => {
    for (const definition of builtinToolDefinitions('build')) {
      assert.equal(definition.type, 'function');
      assert.ok(definition.function.name.startsWith('zc_'));
      assert.ok((definition.function.description ?? '').length > 20);
      const schema = definition.function.parameters as { type?: string; properties?: unknown };
      assert.equal(schema.type, 'object');
      assert.ok(schema.properties);
    }
  });
});

describe('builtinTools — name and schema lookups', () => {
  test('isBuiltinTool is exact and does not claim host tools', () => {
    assert.equal(isBuiltinTool('zc_read_files'), true);
    assert.equal(isBuiltinTool('read_file'), false);
    assert.equal(isBuiltinTool('run_in_terminal'), false);
    assert.equal(isBuiltinTool(''), false);
  });

  test('schema lookup returns the same object used in the definition', () => {
    const schema = builtinToolSchema('zc_grep');
    assert.equal((schema as { required?: string[] }).required?.[0], 'pattern');
    assert.equal(builtinToolSchema('nope'), undefined);
  });

  test('status summary never includes file content', () => {
    const summary = summarizeBuiltinCall('zc_write_file', {
      path: 'src/a.ts',
      content: 'SECRET BODY',
    });
    assert.ok(summary.includes('src/a.ts'));
    assert.equal(summary.includes('SECRET BODY'), false);
    assert.equal(summarizeBuiltinCall('unknown_tool', {}), 'unknown_tool');
  });
});
