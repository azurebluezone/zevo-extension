/**
 * FootprintBootstrap — first-run project footprint for the agent syllabus.
 *
 * Check chain, in order:
 * 1. Does the mission folder exist? (The brief calls it `.zombie`; on disk
 *    this extension has always used `.zombiecoder/`, and the syllabus lives
 *    at `.zombiecoder/agents/syllabus.md`. Bootstrap keeps that layout
 *    instead of forking a second folder the context builder never reads.)
 * 2. Does `syllabus.md` exist?
 * 3. Is its footprint section already filled?
 *
 * Only when the section is missing or unfilled does bootstrap scan the
 * workspace and write one. The scan is deterministic and names-only:
 * top-level directory names, marker files, entry-point candidates and
 * config files that are present. File contents are never dumped into the
 * footprint. The single exception is `package.json`, whose text is read
 * only to pass to `detectStack` for Next.js dependency detection; it is
 * not written anywhere. Log candidates (from `LOG_CANDIDATES`) are
 * reported by existence, size and last-modified time only — log content
 * is never read, and a missing log is stated as "not found", never
 * guessed at.
 *
 * A filled footprint is never overwritten. Merging follows the Phase 1
 * rules: content outside the footprint section is preserved verbatim,
 * writes are atomic (`writeFileAtomicSync` from memoryManager), and an
 * existing syllabus that cannot be read aborts the write instead of
 * overwriting unseen user content.
 *
 * The pure core (filled check, structure classification, section build,
 * merge, log formatting) is separated from fs access and exported so it
 * can be unit-tested without a workspace.
 */

import * as fs from 'fs';
import * as path from 'path';
import { writeFileAtomicSync } from './memoryManager';
import { FOOTPRINT_SECTION_MARKER } from './footprintScanner';
import { detectStack, StackDetection, StackId } from './stackDetect';
import { LOG_CANDIDATES, footprintTemplate, syllabusTemplate } from './stackTemplates';

/** Marker comment stamped into a bootstrap-written footprint section. */
export const FOOTPRINT_BOOTSTRAP_MARKER = '<!-- zombiecoder:footprint-bootstrap -->';

/** Cap for name lists in the footprint so a huge root stays readable. */
const MAX_NAMES_LISTED = 50;

/**
 * Marker files that identify a project type. Presence is reported by
 * name only. Order is fixed so output is deterministic.
 */
export const MARKER_FILES: readonly string[] = [
    'artisan',
    'composer.json',
    'package.json',
    'tsconfig.json',
    'next.config.js',
    'next.config.mjs',
    'next.config.ts',
    'requirements.txt',
    'pyproject.toml',
    'setup.py',
    'Pipfile',
    'manage.py',
    'Gemfile',
    'Cargo.toml',
    'go.mod',
    'pom.xml',
    'build.gradle',
    'Dockerfile',
    'docker-compose.yml',
    'docker-compose.yaml',
    'Makefile',
];

/**
 * Entry-point candidates, probed by name (including a few conventional
 * nested paths). Only candidates that exist are reported.
 */
export const ENTRY_POINT_CANDIDATES: readonly string[] = [
    'index.php',
    'public/index.php',
    'artisan',
    'server.js',
    'index.js',
    'app.js',
    'main.js',
    'index.ts',
    'main.ts',
    'src/index.js',
    'src/index.ts',
    'src/main.js',
    'src/main.ts',
    'main.py',
    'app.py',
    'manage.py',
    'main.go',
    'Program.cs',
];

/**
 * Config files reported by name when present. `.env` itself is
 * deliberately excluded: even its name adds nothing here, and its
 * content must never be read by a names-only scan. `.env.example` is
 * the safe, committable template and is listed.
 */
export const CONFIG_FILES: readonly string[] = [
    '.env.example',
    'tsconfig.json',
    'next.config.js',
    'next.config.mjs',
    'next.config.ts',
    'vite.config.js',
    'vite.config.ts',
    'webpack.config.js',
    'phpunit.xml',
    'phpunit.xml.dist',
    'pytest.ini',
    'docker-compose.yml',
    'docker-compose.yaml',
    'Dockerfile',
    'Makefile',
    '.gitignore',
];

/** Nested paths probed (by name only) in addition to the root listing. */
const NESTED_PROBES: readonly string[] = [
    'public/index.php',
    'src/index.js',
    'src/index.ts',
    'src/main.js',
    'src/main.ts',
];

/** Directories never listed as project structure (vendored/build/VCS). */
const SKIP_DIRS = new Set([
    'node_modules',
    'vendor',
    '.git',
    'dist',
    'build',
    'out',
    'coverage',
    '.zombiecoder',
    '.vscode',
]);

export interface StructureScan {
    /** Top-level directory names, sorted, vendored/build dirs excluded. */
    topLevelDirs: string[];
    /** Marker files present at the root, in MARKER_FILES order. */
    markerFiles: string[];
    /** Entry-point candidates that exist, in candidate order. */
    entryPoints: string[];
    /** Config files present at the root, in CONFIG_FILES order. */
    configFiles: string[];
    /**
     * Every name seen (root entries plus nested probes), POSIX-style.
     * This is the set handed to `detectStack`.
     */
    present: ReadonlySet<string>;
}

export interface LogFinding {
    /** Candidate path exactly as listed in LOG_CANDIDATES. */
    candidate: string;
    exists: boolean;
    /** Byte size when the log exists; undefined when not found. */
    sizeBytes?: number;
    /** ISO last-modified time when the log exists; undefined otherwise. */
    modifiedIso?: string;
}

export type FootprintBootstrapAction =
    | 'already-filled'
    | 'written'
    | 'failed';

export interface FootprintBootstrapResult {
    action: FootprintBootstrapAction;
    syllabusPath: string;
    /** Detected stack; undefined when the section was already filled. */
    stack?: StackId;
    detail: string;
}

/**
 * Classify a root listing into structure groups. Pure: the caller
 * supplies entry names and which of them are directories, plus any
 * nested probe paths that exist. Names only — no content is involved.
 */
export function classifyStructure(
    rootNames: readonly string[],
    directoryNames: ReadonlySet<string>,
    nestedPresent: readonly string[] = []
): StructureScan {
    const present = new Set<string>([...rootNames, ...nestedPresent]);
    const topLevelDirs = rootNames
        .filter((name) => directoryNames.has(name) && !SKIP_DIRS.has(name))
        .sort();
    return {
        topLevelDirs,
        markerFiles: MARKER_FILES.filter((name) => present.has(name)),
        entryPoints: ENTRY_POINT_CANDIDATES.filter((name) => present.has(name)),
        configFiles: CONFIG_FILES.filter((name) => present.has(name)),
        present,
    };
}

/** Lines that carry no information: blanks, rules, table scaffolding. */
function isScaffoldingLine(line: string): boolean {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed === '---') {
        return true;
    }
    // Markdown table separator, e.g. |----------|-----------|.
    if (/^\|[\s:|-]+\|$/.test(trimmed)) {
        return true;
    }
    // The language scanner's table header row.
    if (/^\|\s*Language\s*\|\s*File Count\s*\|/i.test(trimmed)) {
        return true;
    }
    // The language scanner's generated intro line. A section containing
    // only the scanner's table is machine output, not a filled
    // footprint, so bootstrap is allowed to replace it (preserving
    // everything below the section terminator, per Phase 1).
    if (trimmed.startsWith('Auto-detected from the active workspace')) {
        return true;
    }
    return false;
}

/**
 * Placeholder content: TODO/TBD markers, template tokens, angle-bracket
 * blanks, and "not filled/recorded yet" stubs. A section made only of
 * placeholders is not filled.
 */
function isPlaceholderLine(line: string): boolean {
    const trimmed = line.trim();
    if (/\b(TODO|TBD|FIXME|XXX)\b/i.test(trimmed)) {
        return true;
    }
    if (trimmed.includes('{{') || trimmed.includes('}}')) {
        return true;
    }
    // A line whose only payload is an angle-bracket blank, e.g.
    // "- Stack: <fill in>" or "- <project name>".
    const withoutBlanks = trimmed
        .replace(/<[^>]*>/g, '')
        .replace(/^[-*]\s*/, '')
        .replace(/[*`]/g, '')
        .trim();
    if (trimmed.includes('<') && /^[\w\s:./-]*$/.test(withoutBlanks) && withoutBlanks.length <= 40) {
        // Short label + blank ("- Stack:") carries no filled value.
        if (!/:\s*\S/.test(trimmed.replace(/<[^>]*>/g, ''))) {
            return true;
        }
    }
    if (/not (yet )?(filled|recorded|written|set)\b/i.test(trimmed)) {
        return true;
    }
    if (/to be filled/i.test(trimmed)) {
        return true;
    }
    return false;
}

interface FootprintSectionSpan {
    /** Index of the marker heading at line start. */
    start: number;
    /** Index just past the section (terminator, next heading, or EOF). */
    end: number;
    /** Section text including the marker heading. */
    text: string;
}

/**
 * Locate every footprint section in syllabus text. A section runs from
 * the marker heading (at line start only — a mid-line mention in user
 * prose is not a section) to its `---` terminator line if present,
 * otherwise to the next `## ` heading or end of file.
 */
export function findFootprintSections(syllabus: string): FootprintSectionSpan[] {
    const spans: FootprintSectionSpan[] = [];
    let searchFrom = 0;
    for (;;) {
        let markerIndex = syllabus.indexOf(FOOTPRINT_SECTION_MARKER, searchFrom);
        while (
            markerIndex >= 0 &&
            markerIndex !== 0 &&
            syllabus[markerIndex - 1] !== '\n'
        ) {
            markerIndex = syllabus.indexOf(FOOTPRINT_SECTION_MARKER, markerIndex + 1);
        }
        if (markerIndex < 0) {
            return spans;
        }
        const bodyStart = markerIndex + FOOTPRINT_SECTION_MARKER.length;
        const terminatorIndex = syllabus.indexOf('\n---\n', bodyStart);
        const nextHeadingIndex = syllabus.indexOf('\n## ', bodyStart);
        let end: number;
        if (terminatorIndex >= 0 && (nextHeadingIndex < 0 || terminatorIndex < nextHeadingIndex)) {
            end = terminatorIndex + '\n---\n'.length;
        } else if (nextHeadingIndex >= 0) {
            end = nextHeadingIndex + 1;
        } else {
            end = syllabus.length;
        }
        spans.push({ start: markerIndex, end, text: syllabus.slice(markerIndex, end) });
        searchFrom = end;
    }
}

/**
 * Filled rule (documented contract): a footprint section is filled when
 * it exists AND contains at least one meaningful line — a line that is
 * not blank, not the marker heading, not a sub-heading, not table/rule
 * scaffolding, not the language scanner's generated table, not a
 * placeholder (TODO/TBD/template token/angle-bracket blank/"not filled
 * yet" stub), and not a verbatim line of the stack footprint template
 * (passed in as `templateLines`). Anything else — hand-written notes,
 * a bootstrap-written identity/stack/structure block — counts as
 * filled and must never be overwritten. When several footprint
 * sections exist, one filled section makes the footprint filled.
 */
export function isFootprintFilled(
    syllabus: string,
    templateLines: ReadonlySet<string> = new Set()
): boolean {
    for (const span of findFootprintSections(syllabus)) {
        for (const line of span.text.split('\n')) {
            const trimmed = line.trim();
            if (trimmed === FOOTPRINT_SECTION_MARKER || trimmed.startsWith('#')) {
                continue;
            }
            if (trimmed === FOOTPRINT_BOOTSTRAP_MARKER) {
                continue;
            }
            if (templateLines.has(trimmed)) {
                continue;
            }
            if (isScaffoldingLine(line) || isPlaceholderLine(line)) {
                continue;
            }
            // A scanner table row ("| php | 12 | `a.php` |") is machine
            // output, not filled content.
            if (/^\|[^|]+\|\s*\d+\s*\|/.test(trimmed)) {
                continue;
            }
            return true;
        }
    }
    return false;
}

/**
 * Merge a bootstrap footprint section into syllabus text without ever
 * deleting user content:
 * - already filled → return the syllabus unchanged;
 * - an unfilled section exists (placeholder template or scanner-only
 *   table — proven to carry no user content by the filled rule) →
 *   replace only that section's span, preserving everything before and
 *   after it verbatim;
 * - no section → append at the end.
 * This refines the Phase 1 mergeFootprintSection rule for the one case
 * Phase 1 could not distinguish: a marker section with no terminator.
 * Phase 1 kept it because it might hold user edits; here the filled
 * check has already proven it holds none, so replacement loses nothing
 * and avoids stacking a duplicate section on every activation.
 */
export function mergeBootstrapFootprint(
    syllabus: string,
    newSection: string,
    templateLines: ReadonlySet<string> = new Set()
): { content: string; action: 'already-filled' | 'replaced-unfilled' | 'appended' } {
    if (isFootprintFilled(syllabus, templateLines)) {
        return { content: syllabus, action: 'already-filled' };
    }
    const section = newSection.trimEnd() + '\n';
    if (syllabus.trim() === '') {
        return { content: section, action: 'appended' };
    }
    const spans = findFootprintSections(syllabus);
    if (spans.length === 0) {
        return { content: syllabus.trimEnd() + '\n\n' + section, action: 'appended' };
    }
    const span = spans[0];
    const before = syllabus.slice(0, span.start);
    const after = syllabus.slice(span.end);
    const tail = after === '' ? '' : after.startsWith('\n') ? after : '\n' + after;
    return { content: before + section + tail, action: 'replaced-unfilled' };
}

function formatNameList(names: readonly string[]): string {
    if (names.length === 0) {
        return 'none found';
    }
    const shown = names.slice(0, MAX_NAMES_LISTED).map((name) => `\`${name}\``);
    const extra = names.length - shown.length;
    return shown.join(', ') + (extra > 0 ? `, and ${extra} more` : '');
}

/**
 * Format log findings. Exists/size/last-modified only; a missing log is
 * stated as "not found". Log content is never read anywhere in this
 * module, so it cannot appear here.
 */
export function formatLogFindings(findings: readonly LogFinding[]): string[] {
    if (findings.length === 0) {
        return ['- No log candidates are defined for this stack; none were checked.'];
    }
    return findings.map((finding) =>
        finding.exists
            ? `- \`${finding.candidate}\` — exists, ${finding.sizeBytes ?? 0} bytes, ` +
              `last modified ${finding.modifiedIso ?? 'unknown'}`
            : `- \`${finding.candidate}\` — not found`
    );
}

export interface FootprintSectionInput {
    /** Workspace folder name (project identity). */
    projectName: string;
    detection: StackDetection;
    structure: StructureScan;
    logFindings: readonly LogFinding[];
}

/** Build the footprint section text. Pure and deterministic. */
export function buildFootprintSection(input: FootprintSectionInput): string {
    const evidence =
        input.detection.evidence.length > 0
            ? input.detection.evidence.map((item) => `\`${item}\``).join(', ')
            : 'no marker files found';
    const dirs =
        input.structure.topLevelDirs.length > 0
            ? formatNameList(input.structure.topLevelDirs.map((name) => `${name}/`))
            : 'none found';
    return [
        FOOTPRINT_SECTION_MARKER,
        '',
        FOOTPRINT_BOOTSTRAP_MARKER,
        '',
        'Project footprint recorded by the ZombieCoder extension on first run.',
        'Names only: no file contents were read into this section.',
        '',
        '### Project Identity',
        `- Project: ${input.projectName}`,
        `- Stack: ${input.detection.stack}`,
        `- Stack evidence: ${evidence}`,
        '',
        '### Structure Map',
        `- Top-level directories: ${dirs}`,
        `- Marker files: ${formatNameList(input.structure.markerFiles)}`,
        `- Entry-point candidates present: ${formatNameList(input.structure.entryPoints)}`,
        `- Config files present: ${formatNameList(input.structure.configFiles)}`,
        '',
        '### Logs',
        ...formatLogFindings(input.logFindings),
        '',
        '### Current State',
        '- Current state: not recorded yet. The project owner fills this in;',
        '  once filled, this section is never overwritten by the extension.',
        '',
        '---',
        '',
    ].join('\n');
}

/**
 * Verbatim lines of every stack's footprint template, used to recognise
 * an untouched template section as unfilled even when the template
 * contains guidance prose. Defensive: a template that throws or returns
 * a non-string contributes no lines.
 */
export function collectTemplateLines(): ReadonlySet<string> {
    const lines = new Set<string>();
    for (const stack of Object.keys(LOG_CANDIDATES) as StackId[]) {
        try {
            const template = footprintTemplate(stack);
            if (typeof template === 'string') {
                for (const line of template.split('\n')) {
                    const trimmed = line.trim();
                    if (trimmed !== '') {
                        lines.add(trimmed);
                    }
                }
            }
        } catch {
            // A broken template must not break bootstrap; placeholder
            // rules still apply without its lines.
        }
    }
    return lines;
}

/** Names-only structure scan of a workspace root. */
export function scanWorkspaceStructure(workspaceRoot: string): StructureScan {
    const entries = fs.readdirSync(workspaceRoot, { withFileTypes: true });
    const rootNames = entries.map((entry) => entry.name);
    const directoryNames = new Set(
        entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
    );
    const nestedPresent = NESTED_PROBES.filter((probe) =>
        fs.existsSync(path.join(workspaceRoot, ...probe.split('/')))
    );
    return classifyStructure(rootNames, directoryNames, nestedPresent);
}

/**
 * Stat the log candidates for a stack. Existence, size and
 * last-modified only — the files are never opened.
 */
export function checkLogCandidates(
    workspaceRoot: string,
    stack: StackId
): LogFinding[] {
    const candidates = LOG_CANDIDATES[stack] ?? [];
    return candidates.map((candidate) => {
        try {
            const stat = fs.statSync(path.join(workspaceRoot, ...candidate.split('/')));
            if (!stat.isFile()) {
                return { candidate, exists: false };
            }
            return {
                candidate,
                exists: true,
                sizeBytes: stat.size,
                modifiedIso: stat.mtime.toISOString(),
            };
        } catch {
            return { candidate, exists: false };
        }
    });
}

function syllabusPathFor(workspaceRoot: string): string {
    return path.join(workspaceRoot, '.zombiecoder', 'agents', 'syllabus.md');
}

/**
 * Run the bootstrap check chain for a workspace. Never throws: any
 * failure is logged and returned as action 'failed' so activation and
 * chat continue untouched.
 */
export function runFootprintBootstrap(
    workspaceRoot: string,
    log: (message: string) => void
): FootprintBootstrapResult {
    const syllabusPath = syllabusPathFor(workspaceRoot);
    try {
        // Chain step 1: mission folder. Missing folder means first run;
        // it is created below only when a write is actually needed.
        const missionDirExists = fs.existsSync(path.join(workspaceRoot, '.zombiecoder'));

        // Chain step 2: syllabus. An existing but unreadable syllabus
        // aborts with no write (Phase 1 rule: never overwrite content
        // we failed to see).
        let existing: string | null = null;
        if (fs.existsSync(syllabusPath)) {
            existing = fs.readFileSync(syllabusPath, 'utf8');
        }

        // Chain step 3: filled footprint is never overwritten, and no
        // scan (or package.json read) happens at all in that case.
        const templateLines = collectTemplateLines();
        if (existing !== null && isFootprintFilled(existing, templateLines)) {
            log('Footprint bootstrap: footprint section already filled, left unchanged');
            return {
                action: 'already-filled',
                syllabusPath,
                detail: 'footprint section already filled',
            };
        }

        // Unfilled: deterministic names-only scan. package.json text is
        // read solely for Next.js dependency detection inside
        // detectStack and is never written into the footprint.
        const structure = scanWorkspaceStructure(workspaceRoot);
        let packageJsonText: string | null = null;
        if (structure.present.has('package.json')) {
            try {
                packageJsonText = fs.readFileSync(
                    path.join(workspaceRoot, 'package.json'),
                    'utf8'
                );
            } catch {
                packageJsonText = null;
            }
        }
        const detection = detectStack(structure.present, packageJsonText);
        const logFindings = checkLogCandidates(workspaceRoot, detection.stack);
        const section = buildFootprintSection({
            projectName: path.basename(workspaceRoot),
            detection,
            structure,
            logFindings,
        });

        let base = existing;
        if (base === null) {
            // First run: seed the syllabus from the stack template when
            // available, falling back to a minimal header. The footprint
            // section is then merged in like any other case.
            try {
                const template = syllabusTemplate(detection.stack);
                base =
                    typeof template === 'string' && template.trim() !== ''
                        ? // The folder name is a known fact, not a guess:
                          // fill that one slot, leave the rest for the owner.
                          template.split('{{project_name}}').join(path.basename(workspaceRoot))
                        : `# Agent Syllabus — ${path.basename(workspaceRoot)}\n`;
            } catch {
                base = `# Agent Syllabus — ${path.basename(workspaceRoot)}\n`;
            }
        }

        const merged = mergeBootstrapFootprint(base, section, templateLines);
        if (merged.action === 'already-filled') {
            // The seeded template itself carried a filled footprint;
            // respect it exactly like a user-filled one.
            if (existing === null) {
                fs.mkdirSync(path.dirname(syllabusPath), { recursive: true });
                writeFileAtomicSync(syllabusPath, base);
            }
            log('Footprint bootstrap: template footprint already filled, left unchanged');
            return {
                action: 'already-filled',
                syllabusPath,
                stack: detection.stack,
                detail: 'template footprint already filled',
            };
        }

        fs.mkdirSync(path.dirname(syllabusPath), { recursive: true });
        writeFileAtomicSync(syllabusPath, merged.content);
        log(
            `Footprint bootstrap: ${merged.action} footprint for stack ` +
            `${detection.stack} (mission folder ${missionDirExists ? 'existed' : 'created'}): ` +
            syllabusPath
        );
        return {
            action: 'written',
            syllabusPath,
            stack: detection.stack,
            detail: `footprint ${merged.action} for stack ${detection.stack}`,
        };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log(`Footprint bootstrap failed (continuing without it): ${message}`);
        return { action: 'failed', syllabusPath, detail: message };
    }
}
