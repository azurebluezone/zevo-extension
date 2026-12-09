/**
 * FootprintScanner — language-based workspace footprint.
 *
 * Walks the workspace (bounded depth, skipping vendored/build output) and
 * tallies source files by language. The resulting footprint is written into
 * `.zombiecoder/agents/syllabus.md` as a "Workspace Footprint" section so
 * the configured inference backend can see which languages the project uses.
 */

import * as fs from 'fs';
import * as path from 'path';
import { writeFileAtomicSync } from './memoryManager';

export interface Footprint {
    languages: string[];
    counts: Record<string, number>;
    samples: Record<string, string[]>;
}

const LANGUAGE_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
    typescript: ['.ts', '.tsx', '.mts', '.cts'],
    javascript: ['.js', '.jsx', '.mjs', '.cjs'],
    python: ['.py', '.pyw'],
    php: ['.php'],
    ruby: ['.rb'],
    rust: ['.rs'],
    go: ['.go'],
    java: ['.java'],
    csharp: ['.cs'],
    cpp: ['.cpp', '.hpp', '.cc', '.cxx'],
    c: ['.c', '.h'],
    html: ['.html', '.htm'],
    css: ['.css', '.scss', '.less'],
    sql: ['.sql'],
    shell: ['.sh', '.bash', '.zsh'],
    json: ['.json'],
    markdown: ['.md'],
    yaml: ['.yml', '.yaml'],
};

const SKIP_DIRS = new Set([
    'node_modules',
    'vendor',
    '.git',
    'dist',
    'build',
    'out',
    '.zombiecoder',
    '.vscode',
    'coverage',
]);

const MAX_WALK_DEPTH = 6;
const MAX_SAMPLES_PER_LANGUAGE = 5;

/** Heading that opens the generated footprint section in syllabus.md. */
export const FOOTPRINT_SECTION_MARKER = '## 9. WORKSPACE FOOTPRINT';

/**
 * The generated section always ends with a `---` rule on its own line. That
 * terminator is the boundary of what regeneration may replace: everything
 * after it is user content and must survive verbatim.
 */
const FOOTPRINT_SECTION_TERMINATOR = '\n---\n';

export type FootprintMergeAction = 'appended' | 'replaced' | 'appended-preserved-existing';

/** Index of `marker` at the start of a line, or -1. A mid-line mention in
 * user prose is not a generated section and must not be treated as one. */
function indexOfLineStart(text: string, marker: string): number {
    let index = text.indexOf(marker);
    while (index >= 0) {
        if (index === 0 || text[index - 1] === '\n') {
            return index;
        }
        index = text.indexOf(marker, index + 1);
    }
    return -1;
}

/**
 * Merge a freshly generated footprint section into existing syllabus text
 * without ever deleting user content:
 * - no marker yet → append the section at the end;
 * - marker + generated terminator → replace only marker..terminator and keep
 *   everything below the terminator verbatim;
 * - marker without terminator → the old section may contain user edits that
 *   cannot be told apart from generated text, so keep it verbatim and append
 *   the fresh section after it (duplication is recoverable, deletion is not).
 */
export function mergeFootprintSection(
    syllabus: string,
    newSection: string
): { content: string; action: FootprintMergeAction } {
    const section = newSection.trimEnd();
    if (syllabus.trim() === '') {
        return { content: section + '\n', action: 'appended' };
    }

    const markerIndex = indexOfLineStart(syllabus, FOOTPRINT_SECTION_MARKER);
    if (markerIndex < 0) {
        return { content: syllabus.trimEnd() + '\n\n' + section + '\n', action: 'appended' };
    }

    const terminatorIndex = syllabus.indexOf(FOOTPRINT_SECTION_TERMINATOR, markerIndex);
    if (terminatorIndex < 0) {
        return {
            content: syllabus.trimEnd() + '\n\n' + section + '\n',
            action: 'appended-preserved-existing',
        };
    }

    const rest = syllabus.slice(terminatorIndex + FOOTPRINT_SECTION_TERMINATOR.length);
    const tail = rest === '' ? '\n' : rest.startsWith('\n') ? '\n' + rest : '\n\n' + rest;
    return { content: syllabus.slice(0, markerIndex) + section + tail, action: 'replaced' };
}

export class FootprintScanner {
    constructor(
        private readonly workspaceRoot: string,
        private readonly log: (message: string) => void
    ) { }

    public scan(): Footprint {
        const counts: Record<string, number> = {};
        const samples: Record<string, string[]> = {};
        this.walk(this.workspaceRoot, counts, samples, 0);

        const languages = Object.entries(counts)
            .filter(([, count]) => count > 0)
            .sort((a, b) => b[1] - a[1])
            .map(([language]) => language);

        return { languages, counts, samples };
    }

    private walk(
        dir: string,
        counts: Record<string, number>,
        samples: Record<string, string[]>,
        depth: number
    ): void {
        if (depth > MAX_WALK_DEPTH) {
            return;
        }

        let entries: string[];
        try {
            entries = fs.readdirSync(dir);
        } catch {
            return;
        }

        for (const entry of entries) {
            const fullPath = path.join(dir, entry);
            let stat: fs.Stats;
            try {
                stat = fs.statSync(fullPath);
            } catch {
                continue;
            }

            if (stat.isDirectory()) {
                if (!SKIP_DIRS.has(entry) && !entry.startsWith('.')) {
                    this.walk(fullPath, counts, samples, depth + 1);
                }
                continue;
            }

            const ext = path.extname(entry).toLowerCase();
            for (const [language, extensions] of Object.entries(LANGUAGE_EXTENSIONS)) {
                if (extensions.includes(ext)) {
                    counts[language] = (counts[language] ?? 0) + 1;
                    if ((samples[language]?.length ?? 0) < MAX_SAMPLES_PER_LANGUAGE) {
                        (samples[language] ??= []).push(fullPath);
                    }
                    break;
                }
            }
        }
    }

    /** Append/replace the "Workspace Footprint" section in the agent syllabus. */
    public updateSyllabus(footprint: Footprint): void {
        const syllabusPath = path.join(
            this.workspaceRoot,
            '.zombiecoder',
            'agents',
            'syllabus.md'
        );

        // Create syllabus with base template if it doesn't exist
        if (!fs.existsSync(syllabusPath)) {
            const baseSyllabus = `# Agent Syllabus — ${path.basename(this.workspaceRoot)}

## Core Rules
1. Follow the ZombieCoder persona in the system context.
2. Reference SSOT for project context.
3. If data is missing, state clearly that it is unknown or unverified.
4. Keep code and technical identifiers in English; communicate naturally in Bengali.
5. Ground project-specific claims in workspace evidence when available.
6. Never guess or claim to have searched the web unless that tool was used.

## Identity
- You are the ZombieCoder assistant in VS Code.
- Mission Barisal, when used, is only the configured inference backend.
- SSOT, syllabus and memory are managed locally by the ZombieCoder extension.

## Constraints
- If required information is missing, state what is unknown; do not invent a web search.
- Do not claim another product or backend identity.
`;
            try {
                fs.mkdirSync(path.dirname(syllabusPath), { recursive: true });
                writeFileAtomicSync(syllabusPath, baseSyllabus);
                this.log(`Syllabus created: ${syllabusPath}`);
            } catch (error) {
                this.log(
                    `Syllabus create failed: ${error instanceof Error ? error.message : String(error)}`
                );
                return;
            }
        }

        // Skip footprint section if no languages detected
        if (footprint.languages.length === 0) {
            return;
        }

        try {
            const syllabus = fs.readFileSync(syllabusPath, 'utf8');
            const sectionMarker = FOOTPRINT_SECTION_MARKER;

            const rows = footprint.languages
                .map((language) => {
                    const sampleFiles = (footprint.samples[language] ?? [])
                        .slice(0, 2)
                        .map((file) => `\`${path.basename(file)}\``)
                        .join(', ');
                    return `| ${language} | ${footprint.counts[language]} | ${sampleFiles || '—'} |`;
                })
                .join('\n');

            const newSection = `${sectionMarker}

Auto-detected from the active workspace by the ZombieCoder extension:

| Language | File Count | Sample Files |
|----------|-----------|--------------|
${rows}

---
`;

            // Never truncate below the marker: mergeFootprintSection replaces
            // only the generated section and preserves user content under it.
            const merged = mergeFootprintSection(syllabus, newSection);
            writeFileAtomicSync(syllabusPath, merged.content);
            if (merged.action === 'appended-preserved-existing') {
                this.log(
                    'Syllabus footprint: existing section had no generated terminator, ' +
                    'kept it verbatim and appended a fresh section instead of replacing it'
                );
            }
            this.log(
                `Syllabus footprint updated: ${footprint.languages.join(', ')} (${footprint.languages.length} languages)`
            );
        } catch (error) {
            this.log(
                `Syllabus footprint update failed: ${error instanceof Error ? error.message : String(error)}`
            );
        }
    }
}
