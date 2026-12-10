/**
 * builtinTools — extension-owned tool definitions.
 *
 * VS Code hands the provider `options.tools`, and in a read-only chat mode
 * that catalog can contain no write, patch or shell tool at all. This
 * module defines the tools the extension provides itself, so the build
 * phase is never left without them:
 *
 *   zc_read_files   batch read (many files, line numbers) — read tier
 *   zc_list_dir     bounded directory listing              — read tier
 *   zc_grep         workspace regex search                 — read tier
 *   zc_write_file   write/overwrite a workspace file       — build only
 *   zc_apply_patch  exact oldText -> newText replacement   — build only
 *   zc_run_shell    run a shell command in the workspace   — build only
 *
 * Names are chosen so `toolPolicy` tokenizes them safely: read/list/grep
 * pass the plan allowlist, while write/patch/shell are denied in plan and
 * allowed in build. Execution happens inside the provider
 * (agent/builtinExec.ts), not through the host, so these tools work even
 * when VS Code offers none of its own.
 *
 * Pure module: no vscode import, so it is unit-testable as text.
 */

import { OpenAIToolDefinition } from '../api/types';
import { AgentPhase, isToolAllowed } from './toolPolicy';

export interface BuiltinToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** One-line call summary for the chat status line; never file content. */
  summarizeArgs: (args: Record<string, unknown>) => string;
}

function argString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === 'string' ? value : '';
}

function short(value: string, max = 120): string {
  return value.length > max ? `${value.slice(0, max)}...` : value;
}

export const BUILTIN_TOOL_SPECS: readonly BuiltinToolSpec[] = [
  {
    name: 'zc_read_files',
    description:
      'Read one or more workspace files in a single call, with line numbers. Use this instead of many single-file reads. ' +
      'Paths are relative to the workspace root; absolute paths inside the workspace are accepted.',
    parameters: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: 'File paths to read.' },
        startLine: { type: 'number', description: 'First line to return (1-based, default 1).' },
        endLine: { type: 'number', description: 'Last line to return (inclusive, default end of file).' },
      },
      required: ['paths'],
    },
    summarizeArgs: (args) => {
      const paths = Array.isArray(args.paths) ? args.paths : [];
      return `${paths.length} file(s): ${short(paths.slice(0, 3).join(', '))}`;
    },
  },
  {
    name: 'zc_list_dir',
    description:
      'List a workspace directory (default: workspace root) with file sizes, bounded by depth and entry count.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path; defaults to the workspace root.' },
        depth: { type: 'number', description: 'Recursion depth 1-3 (default 1).' },
        limit: { type: 'number', description: 'Maximum entries to return (default 200, max 500).' },
      },
    },
    summarizeArgs: (args) => `${short(argString(args, 'path') || '.')} depth=${String(args.depth ?? 1)}`,
  },
  {
    name: 'zc_grep',
    description:
      'Search workspace file contents with a JavaScript regular expression (or literal text). Returns file:line: text. ' +
      'Skips .git, node_modules, build output and binary files. Much faster than reading every file.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regular expression source (or literal text when literal=true).' },
        path: { type: 'string', description: 'File or directory to search; defaults to the workspace root.' },
        glob: { type: 'string', description: 'Optional glob filter, e.g. *.ts or src/**/*.ts.' },
        literal: { type: 'boolean', description: 'Treat pattern as literal text (default false).' },
        ignoreCase: { type: 'boolean', description: 'Case-insensitive match (default false).' },
        maxResults: { type: 'number', description: 'Maximum matches (default 100, max 400).' },
      },
      required: ['pattern'],
    },
    summarizeArgs: (args) => `${short(argString(args, 'pattern'))} in ${short(argString(args, 'path') || '.')}`,
  },
  {
    name: 'zc_write_file',
    description:
      'Write or overwrite a workspace file with the given content, creating parent directories by default. ' +
      'Read the file first when you intend to preserve existing content; for a small change prefer zc_apply_patch.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to the workspace root.' },
        content: { type: 'string', description: 'Full file content to write.' },
        createDirs: { type: 'boolean', description: 'Create parent directories (default true).' },
      },
      required: ['path', 'content'],
    },
    summarizeArgs: (args) =>
      `${short(argString(args, 'path'))} (${typeof args.content === 'string' ? args.content.length : 0} chars)`,
  },
  {
    name: 'zc_apply_patch',
    description:
      'Replace exact text in one workspace file: oldText must occur in the file (set replaceAll for every occurrence). ' +
      'This is the fastest safe way to make a small edit without rewriting the whole file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to the workspace root.' },
        oldText: { type: 'string', description: 'Exact text to find, including indentation.' },
        newText: { type: 'string', description: 'Replacement text.' },
        replaceAll: { type: 'boolean', description: 'Replace every occurrence (default false: exactly one required).' },
      },
      required: ['path', 'oldText', 'newText'],
    },
    summarizeArgs: (args) => short(argString(args, 'path')),
  },
  {
    name: 'zc_run_shell',
    description:
      'Run a shell command in the workspace and return its exit code, stdout and stderr. ' +
      'Use it for tests, builds, lint and git status. Commands are confined to the workspace directory and time out after the requested timeout.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Command line to run.' },
        cwd: { type: 'string', description: 'Working directory inside the workspace; defaults to the workspace root.' },
        timeoutMs: { type: 'number', description: 'Timeout in milliseconds (default 30000, max 120000).' },
      },
      required: ['command'],
    },
    summarizeArgs: (args) => short(argString(args, 'command')),
  },
];

export const BUILTIN_TOOL_NAMES: ReadonlySet<string> = new Set(
  BUILTIN_TOOL_SPECS.map((spec) => spec.name)
);

export function isBuiltinTool(toolName: string): boolean {
  return BUILTIN_TOOL_NAMES.has(toolName);
}

/** Definitions the phase allowlist permits, in stable declaration order. */
export function builtinToolDefinitions(phase: AgentPhase): OpenAIToolDefinition[] {
  return BUILTIN_TOOL_SPECS
    .filter((spec) => isToolAllowed(phase, spec.name))
    .map((spec) => ({
      type: 'function' as const,
      function: {
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters,
      },
    }));
}

/** Schema lookup for argument repair (`resolveToolCallArgs`). */
export function builtinToolSchema(toolName: string): Record<string, unknown> | undefined {
  return BUILTIN_TOOL_SPECS.find((spec) => spec.name === toolName)?.parameters;
}

/** Short, content-free call summary for the chat status line. */
export function summarizeBuiltinCall(toolName: string, args: Record<string, unknown>): string {
  const spec = BUILTIN_TOOL_SPECS.find((entry) => entry.name === toolName);
  try {
    return spec ? spec.summarizeArgs(args) : toolName;
  } catch {
    return toolName;
  }
}
