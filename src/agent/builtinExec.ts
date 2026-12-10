/**
 * builtinExec — run the extension-owned tools inside the provider.
 *
 * These tools do not depend on the VS Code host: the provider executes
 * them with Node's fs/child_process and feeds the result back to the
 * model in the same chat request (see chatRequestHandler's internal tool
 * loop). That is what makes Zombie work even when the host offers no
 * write or terminal tool.
 *
 * Safety rules, all enforced here:
 *   - every path is resolved inside the workspace roots; an absolute path
 *     or a `..` escape outside them is refused;
 *   - outputs are truncated (default 20k chars, hard cap 60k);
 *   - shell commands run with a timeout (default 30s, hard cap 120s) and
 *     are killed on timeout or cancellation;
 *   - write/patch can only touch existing workspace paths;
 *   - directory walks skip VCS, dependency and build directories.
 *
 * Pure Node module: no vscode import, so it is unit-testable with a temp
 * directory.
 */

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { spawn } from 'node:child_process';

export interface BuiltinExecContext {
  roots: readonly string[];
  /** Cancellation from the chat request; kills a running shell command. */
  signal?: AbortSignal;
  /** Default shell timeout in milliseconds (hard cap 120000). */
  timeoutMs?: number;
  /** Maximum returned characters (hard cap 60000). */
  maxOutputChars?: number;
}

export interface BuiltinExecResult {
  ok: boolean;
  content: string;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT = 20_000;
const MAX_OUTPUT = 60_000;
const MAX_FILE_BYTES = 400_000;
const MAX_READ_LINES = 800;
const MAX_GREP_FILES = 5_000;
const MAX_GREP_LINE = 300;

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'out', 'out-test', 'dist', 'build', 'coverage',
  '.zombiecoder', '.missionbarisal', '.vscode-test', '.next', '.cache',
]);

function isInside(root: string, absolute: string): boolean {
  const rel = path.relative(path.resolve(root), absolute);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Resolve `candidate` inside one of `roots`. Returns undefined for an
 * absolute or relative path that escapes every root.
 */
export function resolveInRoots(
  roots: readonly string[],
  candidate: string | undefined
): string | undefined {
  const usable = roots.filter((root) => typeof root === 'string' && root.length > 0);
  if (usable.length === 0) {
    return undefined;
  }
  const raw = (candidate ?? '').trim();
  if (raw === '') {
    return path.resolve(usable[0]);
  }
  if (path.isAbsolute(raw)) {
    const absolute = path.resolve(raw);
    return usable.some((root) => isInside(root, absolute)) ? absolute : undefined;
  }
  for (const root of usable) {
    const absolute = path.resolve(root, raw);
    if (isInside(root, absolute)) {
      return absolute;
    }
  }
  return undefined;
}

/**
 * Re-check the real path (symlink-aware) after resolution. A link inside
 * the workspace that points outside it must not be followed.
 */
async function safePath(
  roots: readonly string[],
  candidate: string | undefined
): Promise<string | undefined> {
  const absolute = resolveInRoots(roots, candidate);
  if (!absolute) {
    return undefined;
  }
  try {
    const real = await fs.realpath(absolute);
    return roots.some((root) => isInside(root, real)) ? real : undefined;
  } catch {
    // Path does not exist yet (new file): its resolved location was
    // already inside the workspace, so allow the write.
    return absolute;
  }
}

/** Truncate long tool output with an explicit marker. */
export function truncateText(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  return `${text.slice(0, max)}\n[... truncated ${text.length - max} chars ...]`;
}

function asInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

function asBool(value: unknown): boolean {
  return value === true;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function errorResult(message: string): BuiltinExecResult {
  return { ok: false, content: `ERROR: ${message}` };
}

function globToRegExp(glob: string): RegExp {
  let source = '^';
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (char === '*') {
      if (glob[i + 1] === '*') {
        source += '.*';
        i++;
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '.';
    } else {
      source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`${source}$`);
}

/** Stable, depth-first file walk that skips heavy directories. */
async function* walkFiles(start: string): AsyncGenerator<string> {
  const stack: string[] = [start];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
          stack.push(full);
        }
      } else if (entry.isFile()) {
        yield full;
      }
    }
  }
}

async function readOneFile(
  absolute: string,
  displayPath: string,
  startLine: number,
  endLine: number | undefined
): Promise<string> {
  const stat = await fs.stat(absolute);
  if (!stat.isFile()) {
    return `### ${displayPath}\nERROR: not a file`;
  }
  if (stat.size > MAX_FILE_BYTES) {
    return `### ${displayPath}\nERROR: file is ${stat.size} bytes, above the ${MAX_FILE_BYTES}-byte read cap`;
  }
  const text = await fs.readFile(absolute, 'utf8');
  if (text.includes('\u0000')) {
    return `### ${displayPath}\n(binary file, ${stat.size} bytes; not shown)`;
  }
  const lines = text.split(/\r?\n/);
  const from = Math.max(1, startLine) - 1;
  const to = endLine && endLine > 0 ? Math.min(lines.length, endLine) : lines.length;
  const slice = lines.slice(from, to);
  const shown = slice.slice(0, MAX_READ_LINES);
  const body = shown.map((line, index) => `${from + index + 1}\t${line}`).join('\n');
  const cut = shown.length < slice.length
    ? `\n[... ${slice.length - shown.length} more lines; use startLine/endLine ...]`
    : '';
  return `### ${displayPath} (${stat.size} bytes, lines ${from + 1}-${from + shown.length} of ${lines.length})\n${body}${cut}`;
}

async function readFiles(
  ctx: BuiltinExecContext,
  args: Record<string, unknown>
): Promise<BuiltinExecResult> {
  const requested = asStringArray(args.paths).slice(0, 50);
  if (requested.length === 0) {
    return errorResult('paths must be a non-empty string array');
  }
  const startLine = asInt(args.startLine) ?? 1;
  const endLine = asInt(args.endLine);
  const sections: string[] = [];
  let failures = 0;
  for (const candidate of requested) {
    const absolute = await safePath(ctx.roots, candidate);
    if (!absolute) {
      sections.push(`### ${candidate}\nERROR: path is outside the workspace`);
      failures++;
      continue;
    }
    try {
      sections.push(await readOneFile(absolute, candidate, startLine, endLine));
    } catch (error) {
      sections.push(`### ${candidate}\nERROR: ${error instanceof Error ? error.message : String(error)}`);
      failures++;
    }
  }
  return {
    ok: failures < requested.length,
    content: truncateText(sections.join('\n\n'), limitOf(ctx)),
  };
}

function limitOf(ctx: BuiltinExecContext): number {
  const requested = ctx.maxOutputChars ?? DEFAULT_MAX_OUTPUT;
  return Math.max(1_000, Math.min(MAX_OUTPUT, requested));
}

async function listDir(
  ctx: BuiltinExecContext,
  args: Record<string, unknown>
): Promise<BuiltinExecResult> {
  const start = await safePath(ctx.roots, typeof args.path === 'string' ? args.path : '');
  if (!start) {
    return errorResult('path is outside the workspace');
  }
  const depth = Math.max(1, Math.min(3, asInt(args.depth) ?? 1));
  const limit = Math.max(1, Math.min(500, asInt(args.limit) ?? 200));
  const lines: string[] = [];
  const queue: Array<{ dir: string; level: number }> = [{ dir: start, level: 0 }];
  while (queue.length > 0 && lines.length < limit) {
    const { dir, level } = queue.shift() as { dir: string; level: number };
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      lines.push(`ERROR ${dir}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (lines.length >= limit) {
        break;
      }
      const full = path.join(dir, entry.name);
      const rel = path.relative(ctx.roots[0] ?? dir, full) || entry.name;
      const indent = '  '.repeat(level);
      if (entry.isDirectory()) {
        lines.push(`${indent}${rel}/`);
        if (level + 1 < depth && !SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
          queue.push({ dir: full, level: level + 1 });
        }
      } else if (entry.isFile()) {
        const stat = await fs.stat(full).catch(() => undefined);
        lines.push(`${indent}${rel} (${stat ? stat.size : 0} bytes)`);
      }
    }
  }
  if (lines.length >= limit) {
    lines.push(`[... stopped at ${limit} entries ...]`);
  }
  return { ok: true, content: truncateText(lines.join('\n'), limitOf(ctx)) };
}

async function grep(
  ctx: BuiltinExecContext,
  args: Record<string, unknown>
): Promise<BuiltinExecResult> {
  const pattern = typeof args.pattern === 'string' ? args.pattern : '';
  if (pattern === '') {
    return errorResult('pattern must be a non-empty string');
  }
  let matcher: RegExp;
  try {
    const source = asBool(args.literal) ? pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : pattern;
    matcher = new RegExp(source, asBool(args.ignoreCase) ? 'i' : '');
  } catch (error) {
    return errorResult(`invalid pattern: ${error instanceof Error ? error.message : String(error)}`);
  }
  const glob = typeof args.glob === 'string' && args.glob.trim() !== '' ? globToRegExp(args.glob.trim()) : undefined;
  const maxResults = Math.max(1, Math.min(400, asInt(args.maxResults) ?? 100));
  const startPath = await safePath(ctx.roots, typeof args.path === 'string' ? args.path : '');
  if (!startPath) {
    return errorResult('path is outside the workspace');
  }

  const matches: string[] = [];
  let scanned = 0;
  const candidates: string[] = [];
  const stat = await fs.stat(startPath).catch(() => undefined);
  if (stat?.isFile()) {
    candidates.push(startPath);
  } else {
    for await (const file of walkFiles(startPath)) {
      candidates.push(file);
      if (candidates.length >= MAX_GREP_FILES) {
        break;
      }
    }
  }

  for (const file of candidates) {
    if (matches.length >= maxResults) {
      break;
    }
    const rel = path.relative(startPath, file).split(path.sep).join('/') || path.basename(file);
    // A bare pattern like `*.ts` matches the file name at any depth; a
    // pattern with a slash (`src/**/*.ts`) is matched against the relative
    // path. This is what callers expect from a "glob filter" in a search
    // tool, and it keeps nested matches from silently disappearing.
    if (glob && !glob.test(rel) && !glob.test(path.basename(file))) {
      continue;
    }
    const fileStat = await fs.stat(file).catch(() => undefined);
    if (!fileStat?.isFile() || fileStat.size > MAX_FILE_BYTES) {
      continue;
    }
    let text: string;
    try {
      text = await fs.readFile(file, 'utf8');
    } catch {
      continue;
    }
    scanned++;
    if (text.includes('\u0000')) {
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length && matches.length < maxResults; i++) {
      if (matcher.test(lines[i])) {
        const shown = lines[i].length > MAX_GREP_LINE
          ? `${lines[i].slice(0, MAX_GREP_LINE)}...`
          : lines[i];
        matches.push(`${rel}:${i + 1}: ${shown}`);
      }
    }
  }

  const header = `${matches.length} match(es) in ${scanned} file(s) scanned`;
  return {
    ok: true,
    content: truncateText([header, ...matches].join('\n'), limitOf(ctx)),
  };
}

async function writeFile(
  ctx: BuiltinExecContext,
  args: Record<string, unknown>
): Promise<BuiltinExecResult> {
  const candidate = typeof args.path === 'string' ? args.path : '';
  if (candidate === '') {
    return errorResult('path must be a non-empty string');
  }
  const target = await safePath(ctx.roots, candidate);
  if (!target) {
    return errorResult('path is outside the workspace');
  }
  const content = typeof args.content === 'string' ? args.content : '';
  if (content.length > MAX_FILE_BYTES) {
    return errorResult(`content is ${content.length} chars, above the ${MAX_FILE_BYTES}-char cap`);
  }
  if (args.createDirs !== false) {
    await fs.mkdir(path.dirname(target), { recursive: true });
  }
  await fs.writeFile(target, content, 'utf8');
  return { ok: true, content: `wrote ${content.length} chars to ${candidate}` };
}

async function applyPatch(
  ctx: BuiltinExecContext,
  args: Record<string, unknown>
): Promise<BuiltinExecResult> {
  const candidate = typeof args.path === 'string' ? args.path : '';
  const oldText = typeof args.oldText === 'string' ? args.oldText : '';
  const newText = typeof args.newText === 'string' ? args.newText : '';
  if (candidate === '') {
    return errorResult('path must be a non-empty string');
  }
  if (oldText === '') {
    return errorResult('oldText must be a non-empty string');
  }
  const target = await safePath(ctx.roots, candidate);
  if (!target) {
    return errorResult('path is outside the workspace');
  }
  let content: string;
  try {
    content = await fs.readFile(target, 'utf8');
  } catch (error) {
    return errorResult(`cannot read ${candidate}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const occurrences = content.split(oldText).length - 1;
  if (occurrences === 0) {
    return errorResult(`oldText not found in ${candidate}`);
  }
  if (occurrences > 1 && args.replaceAll !== true) {
    return errorResult(
      `oldText occurs ${occurrences} times in ${candidate}; pass replaceAll=true or narrow oldText`
    );
  }
  const updated = args.replaceAll === true
    ? content.split(oldText).join(newText)
    : content.replace(oldText, newText);
  await fs.writeFile(target, updated, 'utf8');
  return {
    ok: true,
    content: `replaced ${args.replaceAll === true ? occurrences : 1} occurrence(s) in ${candidate}`,
  };
}

function runProcess(
  command: string,
  cwd: string,
  timeoutMs: number,
  maxChars: number,
  signal?: AbortSignal
): Promise<BuiltinExecResult> {
  return new Promise<BuiltinExecResult>((resolve) => {
    const isWindows = process.platform === 'win32';
    const child = isWindows
      ? spawn('cmd.exe', ['/d', '/s', '/c', command], { cwd })
      : spawn('bash', ['-lc', command], { cwd });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (result: BuiltinExecResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const kill = (): void => {
      try {
        child.kill('SIGKILL');
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      kill();
      finish({
        ok: false,
        content: `ERROR: command timed out after ${timeoutMs} ms\n--- stdout ---\n${truncateText(stdout, maxChars)}`,
      });
    }, timeoutMs);
    const onAbort = (): void => {
      kill();
      finish({ ok: false, content: 'ERROR: command cancelled' });
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < maxChars * 2) {
        stdout += chunk.toString('utf8');
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < maxChars * 2) {
        stderr += chunk.toString('utf8');
      }
    });
    child.on('error', (error) => {
      finish({ ok: false, content: `ERROR: ${error.message}` });
    });
    child.on('close', (code) => {
      const parts = [`exit=${code ?? 'null'}`, '--- stdout ---', truncateText(stdout, maxChars), '--- stderr ---', truncateText(stderr, maxChars)];
      finish({ ok: code === 0, content: truncateText(parts.join('\n'), maxChars) });
    });
  });
}

async function runShell(
  ctx: BuiltinExecContext,
  args: Record<string, unknown>
): Promise<BuiltinExecResult> {
  const command = typeof args.command === 'string' ? args.command.trim() : '';
  if (command === '') {
    return errorResult('command must be a non-empty string');
  }
  const cwd = await safePath(ctx.roots, typeof args.cwd === 'string' ? args.cwd : '');
  if (!cwd) {
    return errorResult('cwd is outside the workspace');
  }
  const requested = asInt(args.timeoutMs) ?? ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timeoutMs = Math.max(1_000, Math.min(MAX_TIMEOUT_MS, requested));
  return runProcess(command, cwd, timeoutMs, limitOf(ctx), ctx.signal);
}

/**
 * Execute one builtin tool call. Unknown names and bad arguments return
 * `{ ok: false }` instead of throwing, so the model always receives a
 * readable tool result.
 */
export async function executeBuiltinTool(
  name: string,
  args: Record<string, unknown>,
  ctx: BuiltinExecContext
): Promise<BuiltinExecResult> {
  if (!Array.isArray(ctx.roots) || ctx.roots.length === 0) {
    return errorResult('no workspace folder is open');
  }
  try {
    switch (name) {
      case 'zc_read_files':
        return await readFiles(ctx, args);
      case 'zc_list_dir':
        return await listDir(ctx, args);
      case 'zc_grep':
        return await grep(ctx, args);
      case 'zc_write_file':
        return await writeFile(ctx, args);
      case 'zc_apply_patch':
        return await applyPatch(ctx, args);
      case 'zc_run_shell':
        return await runShell(ctx, args);
      default:
        return errorResult(`unknown builtin tool "${name}"`);
    }
  } catch (error) {
    return errorResult(error instanceof Error ? error.message : String(error));
  }
}
