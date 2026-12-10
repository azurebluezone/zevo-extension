// Unit tests for the extension-owned tool executor (real temp-directory I/O).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { executeBuiltinTool, resolveInRoots, truncateText } from '../builtinExec';

async function makeRoot(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'zc-builtin-'));
}

async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = await makeRoot();
  try {
    await run(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

describe('builtinExec — workspace path confinement', () => {
  test('relative and absolute paths inside a root resolve; escapes do not', () => {
    const root = path.resolve('/tmp/zc-root');
    assert.equal(resolveInRoots([root], 'src/a.ts'), path.join(root, 'src/a.ts'));
    assert.equal(resolveInRoots([root], path.join(root, 'b.ts')), path.join(root, 'b.ts'));
    assert.equal(resolveInRoots([root], ''), root);
    assert.equal(resolveInRoots([root], '../outside.txt'), undefined);
    assert.equal(resolveInRoots([root], '/etc/passwd'), undefined);
    assert.equal(resolveInRoots([], 'a.ts'), undefined);
  });

  test('truncateText keeps short text and marks long text', () => {
    assert.equal(truncateText('short', 10), 'short');
    const long = truncateText('x'.repeat(30), 10);
    assert.ok(long.startsWith('x'.repeat(10)));
    assert.ok(long.includes('truncated 20 chars'));
  });
});

describe('builtinExec — read, write, patch', () => {
  test('reads several files in one call with line numbers', async () => {
    await withRoot(async (root) => {
      await fs.writeFile(path.join(root, 'a.ts'), 'alpha\nbeta\n');
      await fs.mkdir(path.join(root, 'nested'));
      await fs.writeFile(path.join(root, 'nested', 'b.ts'), 'gamma\n');
      const result = await executeBuiltinTool(
        'zc_read_files',
        { paths: ['a.ts', 'nested/b.ts'] },
        { roots: [root] }
      );
      assert.equal(result.ok, true);
      assert.ok(result.content.includes('1\talpha'));
      assert.ok(result.content.includes('2\tbeta'));
      assert.ok(result.content.includes('1\tgamma'));
    });
  });

  test('refuses a read outside the workspace', async () => {
    await withRoot(async (root) => {
      const result = await executeBuiltinTool(
        'zc_read_files',
        { paths: ['../secret.txt'] },
        { roots: [root] }
      );
      assert.equal(result.ok, false);
      assert.ok(result.content.includes('outside the workspace'));
    });
  });

  test('writes a new file including parent directories', async () => {
    await withRoot(async (root) => {
      const result = await executeBuiltinTool(
        'zc_write_file',
        { path: 'src/deep/new.ts', content: 'export const x = 1;\n' },
        { roots: [root] }
      );
      assert.equal(result.ok, true);
      const written = await fs.readFile(path.join(root, 'src/deep/new.ts'), 'utf8');
      assert.equal(written, 'export const x = 1;\n');
    });
  });

  test('applies one exact replacement, refuses missing or ambiguous text', async () => {
    await withRoot(async (root) => {
      const file = path.join(root, 'code.ts');
      await fs.writeFile(file, 'const a = 1;\nconst b = 1;\n');
      const missing = await executeBuiltinTool(
        'zc_apply_patch',
        { path: 'code.ts', oldText: 'nope', newText: 'x' },
        { roots: [root] }
      );
      assert.equal(missing.ok, false);
      const ambiguous = await executeBuiltinTool(
        'zc_apply_patch',
        { path: 'code.ts', oldText: '= 1', newText: '= 2' },
        { roots: [root] }
      );
      assert.equal(ambiguous.ok, false);
      assert.ok(ambiguous.content.includes('occurs 2 times'));
      const single = await executeBuiltinTool(
        'zc_apply_patch',
        { path: 'code.ts', oldText: 'const a = 1;', newText: 'const a = 3;' },
        { roots: [root] }
      );
      assert.equal(single.ok, true);
      assert.equal(await fs.readFile(file, 'utf8'), 'const a = 3;\nconst b = 1;\n');
    });
  });
});

describe('builtinExec — grep and list', () => {
  test('grep finds matches with file:line, honours glob and skips node_modules', async () => {
    await withRoot(async (root) => {
      await fs.mkdir(path.join(root, 'src'));
      await fs.mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });
      await fs.writeFile(path.join(root, 'src', 'a.ts'), 'const needle = 1;\nother\n');
      await fs.writeFile(path.join(root, 'src', 'b.js'), 'needle again\n');
      await fs.writeFile(path.join(root, 'node_modules', 'pkg', 'c.ts'), 'needle hidden\n');
      const result = await executeBuiltinTool(
        'zc_grep',
        { pattern: 'needle', glob: '*.ts' },
        { roots: [root] }
      );
      assert.equal(result.ok, true);
      assert.ok(result.content.includes('src/a.ts:1:'));
      assert.equal(result.content.includes('b.js'), false);
      assert.equal(result.content.includes('node_modules'), false);
    });
  });

  test('list shows directories and file sizes', async () => {
    await withRoot(async (root) => {
      await fs.mkdir(path.join(root, 'src'));
      await fs.writeFile(path.join(root, 'src', 'a.ts'), '1234');
      const result = await executeBuiltinTool('zc_list_dir', { depth: 2 }, { roots: [root] });
      assert.equal(result.ok, true);
      assert.ok(result.content.includes('src/'));
      assert.ok(result.content.includes('4 bytes'));
    });
  });
});

describe('builtinExec — shell', () => {
  test('runs a command and reports exit code and output', async () => {
    await withRoot(async (root) => {
      const result = await executeBuiltinTool(
        'zc_run_shell',
        { command: 'echo hello-zc' },
        { roots: [root] }
      );
      assert.equal(result.ok, true);
      assert.ok(result.content.includes('exit=0'));
      assert.ok(result.content.includes('hello-zc'));
    });
  });

  test('a failing command reports the non-zero exit code', async () => {
    await withRoot(async (root) => {
      const result = await executeBuiltinTool(
        'zc_run_shell',
        { command: 'exit 3' },
        { roots: [root] }
      );
      assert.equal(result.ok, false);
      assert.ok(result.content.includes('exit=3'));
    });
  });

  test('cwd outside the workspace is refused', async () => {
    await withRoot(async (root) => {
      const result = await executeBuiltinTool(
        'zc_run_shell',
        { command: 'pwd', cwd: '/etc' },
        { roots: [root] }
      );
      assert.equal(result.ok, false);
      assert.ok(result.content.includes('outside the workspace'));
    });
  });
});
