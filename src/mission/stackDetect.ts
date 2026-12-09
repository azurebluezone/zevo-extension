/**
 * Stack detection for the `.zombie` templates.
 *
 * Pure function over a workspace-root scan: the caller supplies the set of
 * normalized POSIX relative paths present at the workspace root (files and
 * directories) and, when available, the raw text of `package.json`. No
 * filesystem access and no VS Code import, so the rules are unit-testable
 * without a workspace.
 *
 * Precedence (first matching rule decides; later markers are ignored):
 * 1. `composer.json` + `artisan`            -> laravel
 * 2. `composer.json`                        -> php
 * 3. `package.json` + a Next config file
 *    (`next.config.js` / `.mjs` / `.ts`) or a `next` dependency in
 *    `package.json`                         -> next
 * 4. `package.json` + `tsconfig.json`       -> typescript
 *    (choice: a TypeScript project is labelled by its language, not by the
 *    generic Node runtime, so templates can ask about tsconfig and build
 *    output; a `package.json` with no tsconfig falls through to rule 5)
 * 5. `package.json` alone                   -> node
 * 6. `pyproject.toml` | `requirements.txt` | `setup.py` | `Pipfile`
 *                                           -> python
 * 7. `tsconfig.json` without `package.json` -> typescript
 * 8. anything else                          -> unknown
 *
 * Mixed roots therefore resolve PHP/Laravel first, then the JS family, then
 * Python, then a bare tsconfig. `evidence` lists the marker names that
 * decided the result, in the order they were checked.
 */

export type StackId =
    | 'laravel'
    | 'php'
    | 'next'
    | 'node'
    | 'python'
    | 'typescript'
    | 'unknown';

export interface StackDetection {
    stack: StackId;
    evidence: string[];
}

const NEXT_CONFIG_FILES: readonly string[] = [
    'next.config.js',
    'next.config.mjs',
    'next.config.ts',
];

const PYTHON_MARKERS: readonly string[] = [
    'pyproject.toml',
    'requirements.txt',
    'setup.py',
    'Pipfile',
];

/**
 * Look up a root marker in the scan set. The set is documented as already
 * normalized, but tolerate a leading `./` and a trailing `/` on directory
 * entries so a slightly unnormalized caller still detects correctly.
 */
function has(present: ReadonlySet<string>, marker: string): boolean {
    return (
        present.has(marker) ||
        present.has(`./${marker}`) ||
        present.has(`${marker}/`) ||
        present.has(`./${marker}/`)
    );
}

/**
 * True when `package.json` text declares a `next` dependency. Parses the
 * JSON when possible and checks `dependencies` and `devDependencies`;
 * malformed JSON falls back to a `"next":` key search so a broken file
 * still yields a best-effort answer instead of throwing.
 */
function hasNextDependency(packageJsonText: string | null | undefined): boolean {
    if (!packageJsonText) {
        return false;
    }
    try {
        const pkg = JSON.parse(packageJsonText) as {
            dependencies?: Record<string, string>;
            devDependencies?: Record<string, string>;
        };
        return Boolean(pkg.dependencies?.next ?? pkg.devDependencies?.next);
    } catch {
        return /"next"\s*:/.test(packageJsonText);
    }
}

export function detectStack(
    present: ReadonlySet<string>,
    packageJsonText?: string | null
): StackDetection {
    // Rules 1-2: PHP family. `artisan` next to `composer.json` is Laravel.
    if (has(present, 'composer.json')) {
        if (has(present, 'artisan')) {
            return { stack: 'laravel', evidence: ['composer.json', 'artisan'] };
        }
        return { stack: 'php', evidence: ['composer.json'] };
    }

    // Rules 3-5: JS family, keyed on `package.json`.
    if (has(present, 'package.json')) {
        const nextConfig = NEXT_CONFIG_FILES.find((file) => has(present, file));
        if (nextConfig) {
            return { stack: 'next', evidence: ['package.json', nextConfig] };
        }
        if (hasNextDependency(packageJsonText)) {
            return { stack: 'next', evidence: ['package.json', '"next" dependency'] };
        }
        if (has(present, 'tsconfig.json')) {
            return { stack: 'typescript', evidence: ['package.json', 'tsconfig.json'] };
        }
        return { stack: 'node', evidence: ['package.json'] };
    }

    // Rule 6: Python markers, in the order listed above.
    const pythonMarker = PYTHON_MARKERS.find((file) => has(present, file));
    if (pythonMarker) {
        return { stack: 'python', evidence: [pythonMarker] };
    }

    // Rule 7: a bare tsconfig (no package.json) is still TypeScript.
    if (has(present, 'tsconfig.json')) {
        return { stack: 'typescript', evidence: ['tsconfig.json'] };
    }

    return { stack: 'unknown', evidence: [] };
}
