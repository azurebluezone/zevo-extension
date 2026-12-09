/**
 * Fixed markdown templates for the `.zombie` workspace files, per stack.
 *
 * Each template is a stable shape with named `{{slot_name}}` placeholders;
 * every slot carries a one-line HTML comment stating its purpose, so a
 * model (or a human) filling the template knows what belongs there without
 * inventing structure. Templates are pure string builders: no filesystem,
 * no VS Code import.
 *
 * The footprint template reuses `FOOTPRINT_SECTION_MARKER` from
 * footprintScanner.ts and ends its section with a `---` rule on its own
 * line, matching the generated-section format `mergeFootprintSection`
 * replaces in place (its terminator constant is not exported, so the
 * format is replicated here, not imported).
 */

import type { StackId } from './stackDetect';
import { FOOTPRINT_SECTION_MARKER } from './footprintScanner';

/**
 * Candidate log file paths per stack, relative to the workspace root, in
 * probe order. Candidates only: existence must be checked by the caller.
 * Next.js has no standard file log (it logs to stdout), so its entries are
 * conventions some projects adopt, not framework defaults.
 */
export const LOG_CANDIDATES: Record<StackId, string[]> = {
    laravel: ['storage/logs/laravel.log'],
    php: ['error_log', 'logs/error.log', 'php_error.log'],
    next: ['.next/server.log', 'logs/next.log'],
    node: ['logs/app.log', 'app.log', 'error.log'],
    python: ['logs/app.log', 'app.log', 'django.log'],
    // Same candidates as node: a TypeScript service runs on Node.
    typescript: ['logs/app.log', 'app.log', 'error.log'],
    unknown: [],
};

interface StackDetails {
    /** SSOT architecture bullets; each carries one slot + purpose comment. */
    architecture: string[];
    /** Syllabus stack-focus checks, plain bullets. */
    checks: string[];
    /** Conventional key paths listed in the footprint section. */
    footprintPaths: string[];
}

const STACK_DETAILS: Record<StackId, StackDetails> = {
    laravel: {
        architecture: [
            '- **Routes:** {{routes_summary}} <!-- purpose: route files and the main route groups they define -->',
            '- **Controllers:** {{controllers_summary}} <!-- purpose: controller layout and where request handling lives -->',
            '- **Models:** {{models_summary}} <!-- purpose: Eloquent models and their key relationships -->',
            '- **Migrations:** {{migrations_summary}} <!-- purpose: migration state and any pending schema changes -->',
            '- **Queues:** {{queues_summary}} <!-- purpose: queue driver, jobs, and scheduled tasks -->',
        ],
        checks: [
            'Route, controller, model, and migration changes stay consistent with each other.',
            'Queue jobs and scheduled tasks are named when a change touches background work.',
            'Config is read through Laravel config/env, never hardcoded credentials.',
        ],
        footprintPaths: [
            'routes/web.php',
            'routes/api.php',
            'app/Http/Controllers/',
            'app/Models/',
            'database/migrations/',
            'storage/logs/laravel.log',
        ],
    },
    php: {
        architecture: [
            '- **Entry points:** {{entry_points}} <!-- purpose: public PHP files that receive requests -->',
            '- **Includes / autoload:** {{includes_summary}} <!-- purpose: how files are loaded (Composer autoload, require/include) -->',
            '- **Config:** {{config_summary}} <!-- purpose: where configuration and credentials are loaded from -->',
        ],
        checks: [
            'Entry points stay thin; shared logic lives in included/autoloaded files.',
            'Config and credentials come from config/env, never hardcoded in entry files.',
            'Output escaping is checked wherever request data reaches HTML.',
        ],
        footprintPaths: [
            'index.php',
            'composer.json',
            'config/',
            'includes/',
        ],
    },
    next: {
        architecture: [
            '- **App router:** {{app_router_summary}} <!-- purpose: app/ route segments, layouts, and server/client component split -->',
            '- **API routes:** {{api_routes_summary}} <!-- purpose: route handlers under app/api and what each one serves -->',
            '- **Components:** {{components_summary}} <!-- purpose: component folders and shared UI conventions -->',
            '- **Env:** {{env_summary}} <!-- purpose: required environment variables, names only, never values -->',
        ],
        checks: [
            'Server vs client component boundary is stated for every new component.',
            'API route handlers validate input and never leak secrets to the client.',
            'Env variables are listed by name only; values never enter these files.',
        ],
        footprintPaths: [
            'app/',
            'app/api/',
            'components/',
            'next.config.js',
            '.env.local',
        ],
    },
    node: {
        architecture: [
            '- **Entry:** {{entry_summary}} <!-- purpose: the main entry file and how the process starts -->',
            '- **Scripts:** {{scripts_summary}} <!-- purpose: package.json scripts for start, build, and test -->',
            '- **Env:** {{env_summary}} <!-- purpose: required environment variables, names only, never values -->',
        ],
        checks: [
            'Start/test scripts in package.json match how the project is actually run.',
            'Env variables are listed by name only; values never enter these files.',
            'Long-running processes state their port and shutdown behaviour.',
        ],
        footprintPaths: [
            'package.json',
            'index.js',
            'server.js',
            'src/',
        ],
    },
    python: {
        architecture: [
            '- **Entry:** {{entry_summary}} <!-- purpose: the main module/script and how it is run -->',
            '- **Virtual environment:** {{venv_summary}} <!-- purpose: venv location and Python version -->',
            '- **Dependencies:** {{dependencies_summary}} <!-- purpose: dependency file and the key packages relied on -->',
        ],
        checks: [
            'The venv and Python version are named before any run/test claim.',
            'New dependencies are added to the dependency file, not only installed.',
            'Secrets come from env/config, never hardcoded in modules.',
        ],
        footprintPaths: [
            'main.py',
            'app.py',
            'requirements.txt',
            'pyproject.toml',
            '.venv/',
        ],
    },
    typescript: {
        architecture: [
            '- **tsconfig:** {{tsconfig_summary}} <!-- purpose: tsconfig highlights (target, module, strictness, path aliases) -->',
            '- **Build output:** {{build_output_summary}} <!-- purpose: compiler output directory and how the build is run -->',
            '- **Entry:** {{entry_summary}} <!-- purpose: the main entry file and how the process starts -->',
        ],
        checks: [
            'Type errors are reported from the compiler, not assumed away.',
            'Build output directory is never hand-edited; source is the truth.',
            'Path aliases in tsconfig match the runtime resolver.',
        ],
        footprintPaths: [
            'tsconfig.json',
            'package.json',
            'src/',
            'dist/',
        ],
    },
    unknown: {
        architecture: [
            '- **Entry points:** {{entry_points}} <!-- purpose: files that start or serve the project -->',
            '- **Source layout:** {{source_layout}} <!-- purpose: main source directories and what each holds -->',
            '- **Config:** {{config_summary}} <!-- purpose: where configuration is loaded from -->',
        ],
        checks: [
            'Stack is unconfirmed: state what marker files were looked for.',
            'Do not assume a framework; ground claims in files that exist.',
        ],
        footprintPaths: [
            '(no conventional paths: stack unknown)',
        ],
    },
};

function bulletList(lines: string[]): string {
    return lines.join('\n');
}

function logCandidateList(stack: StackId): string {
    const candidates = LOG_CANDIDATES[stack];
    if (candidates.length === 0) {
        return '- (no known log candidates for this stack)';
    }
    return candidates.map((candidate) => `- \`${candidate}\``).join('\n');
}

/**
 * SSOT template: project identity, stack, architecture, rules, and current
 * state. Filled once, then kept current; slots are replaced with facts,
 * never left as placeholders in a finished file.
 */
export function ssotTemplate(stack: StackId): string {
    const details = STACK_DETAILS[stack];
    return `# {{project_name}} — SSOT
<!-- purpose: project name, exactly as the owner calls it -->

> Single source of truth for this project. Facts only: if a slot cannot be
> filled from workspace evidence, write "unknown" instead of guessing.

## Project Identity
- **Name:** {{project_name}} <!-- purpose: project name, exactly as the owner calls it -->
- **Purpose:** {{project_purpose}} <!-- purpose: what the project does, in one or two lines -->
- **Owner:** {{project_owner}} <!-- purpose: who owns decisions for this project -->
- **Workspace root:** {{workspace_root}} <!-- purpose: absolute or relative root path of the project -->

## Stack
- **Detected stack:** ${stack}
- **Detection evidence:** {{stack_evidence}} <!-- purpose: marker files that decided the stack, from detectStack -->
- **Runtime / version:** {{runtime_version}} <!-- purpose: language runtime and version actually in use -->
- **Package manager:** {{package_manager}} <!-- purpose: dependency tool and lockfile in use -->

## Architecture
- **Overview:** {{architecture_overview}} <!-- purpose: how the parts fit together, in a short paragraph -->
${bulletList(details.architecture)}
- **Data flow:** {{data_flow}} <!-- purpose: how a request/input moves through the system to output/storage -->
- **External services:** {{external_services}} <!-- purpose: APIs/services depended on, names only, never keys -->

## Rules
- **Project rules:** {{project_rules}} <!-- purpose: owner-set rules that must not be broken -->
- **Do not touch:** {{do_not_touch}} <!-- purpose: files/areas that need owner approval before changes -->
- Code and comments in English; completion claims need visible evidence.

## Current State
- **Status:** {{current_status}} <!-- purpose: where the project stands right now -->
- **Active goal:** {{active_goal}} <!-- purpose: the goal currently being worked on, or "none" -->
- **Known issues:** {{known_issues}} <!-- purpose: open bugs/limitations, honestly listed -->
- **Last verified:** {{last_verified}} <!-- purpose: what was last checked, how, and when -->
- **Next step:** {{next_step}} <!-- purpose: the single next action -->

## Key Paths
- **Entry:** {{entry_path}} <!-- purpose: main entry file path -->
- **Config:** {{config_path}} <!-- purpose: main config file/dir path -->
- **Tests:** {{tests_path}} <!-- purpose: test directory or command location -->
- **Log candidates:**
${logCandidateList(stack)}
`;
}

/**
 * Syllabus template: how the agent works on this project, plus the goal
 * contract for the active piece of work. The generated workspace footprint
 * section is appended by the footprint scanner; it is not part of this
 * template, so regeneration never duplicates it.
 */
export function syllabusTemplate(stack: StackId): string {
    const details = STACK_DETAILS[stack];
    return `# Agent Syllabus — {{project_name}}
<!-- purpose: project name, exactly as the owner calls it -->

## Purpose
How work is done on this project: one goal at a time, evidence before
completion claims, and honest status when something is unverified.

- **Stack:** ${stack}
- **Project summary:** {{project_summary}} <!-- purpose: one-line summary of what this project is -->

## Stack Focus
${details.checks.map((check) => `- ${check}`).join('\n')}

## Goal Contract
- **Goal:** {{goal}} <!-- purpose: the single outcome this contract must deliver -->
- **In scope:** {{in_scope}} <!-- purpose: what this goal includes -->
- **Out of scope:** {{out_of_scope}} <!-- purpose: what this goal explicitly does not include -->
- **Fractions:** {{fractions}} <!-- purpose: the goal split into ordered fractions, each independently checkable -->
- **Test command:** {{test_command}} <!-- purpose: exact command that proves the goal, or "none — static checks only" -->
- **Evidence:** {{evidence}} <!-- purpose: evidence required before completion may be claimed -->
- **Status:** {{status}} <!-- purpose: not-started | in-progress | blocked | done, with date -->

## Working Rules
- **Project rules:** {{project_rules}} <!-- purpose: owner-set rules that must not be broken -->
- Investigation before writing; state limitations plainly.
- A mistake admitted plainly is fine; a false completion claim is not.

## Session Notes
- **Notes:** {{session_notes}} <!-- purpose: dated notes the next session must not lose -->
`;
}

/**
 * Footprint template: the generated workspace-footprint section. It opens
 * with the scanner's section marker at line start and closes with a `---`
 * rule on its own line, so `mergeFootprintSection` can replace exactly
 * this section on regeneration and preserve everything after it.
 */
export function footprintTemplate(stack: StackId): string {
    const details = STACK_DETAILS[stack];
    return `${FOOTPRINT_SECTION_MARKER}

Auto-detected from the active workspace by the ZombieCoder extension:

- **Stack:** ${stack}
- **Detection evidence:** {{stack_evidence}} <!-- purpose: marker files that decided the stack, from detectStack -->
- **Scanned at:** {{scanned_at}} <!-- purpose: ISO timestamp of the footprint scan -->
- **File count:** {{file_count}} <!-- purpose: number of files counted in the scan -->

### Languages

| Language | File Count | Sample Files |
|----------|-----------|--------------|
{{language_rows}}
<!-- purpose: one table row per detected language, scanner format -->

### Key Paths
${details.footprintPaths.map((candidate) => `- \`${candidate}\``).join('\n')}
- **Confirmed key paths:** {{confirmed_key_paths}} <!-- purpose: conventional paths above that actually exist in this workspace -->

### Log Candidates
${logCandidateList(stack)}
- **Confirmed log path:** {{confirmed_log_path}} <!-- purpose: first log candidate that exists, or "none found" -->

---
`;
}
