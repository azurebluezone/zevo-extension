# Phase 2 (.zombie templates + footprint) — Changelog

Date: 2026-12-09. Base: Phase 1 state of `azurebluezone/Zevo-VS-Code-extensions`.
Method: plain-text edits only. **Nothing was run, built, compiled, or tested
on Muse's machine** (execution-risk constraint). Tests are text marked NOT RUN.

Note on folder name: Sahon's brief says `.zombie`; the extension on disk uses
`.zombiecoder/agents/syllabus.md` and the context builder reads only that.
Phase 2 keeps the existing layout instead of forking a folder nothing reads.
A literal `.zombie` rename is a separate migration if Sahon wants it.

## 1. Stack detection — new `src/mission/stackDetect.ts` (132 lines)

- Was: no stack concept; syllabus/SSOT generated generically.
- Now: pure `detectStack(present, packageJsonText?)` (`:93`), no fs/vscode.
  Precedence documented in header: composer+artisan=laravel → composer=php →
  package+(next.config.* or "next" dependency)=next → package+tsconfig=
  typescript → package=node → pyproject/requirements/setup.py/Pipfile=python →
  bare tsconfig=typescript → unknown. Evidence lists deciding markers.
  Malformed package.json falls back to key search, never throws.

## 2. Stack templates — new `src/mission/stackTemplates.ts` (316 lines)

- `LOG_CANDIDATES` (`:26`): laravel `storage/logs/laravel.log`; php
  `error_log`, `logs/error.log`, `php_error.log`; next `.next/server.log`,
  `logs/next.log` (candidates only, Next has no standard file log); node/
  typescript `logs/app.log`, `app.log`, `error.log`; python `logs/app.log`,
  `app.log`, `django.log`; unknown none.
- `ssotTemplate` (`:195`), `syllabusTemplate` (`:248`), `footprintTemplate`
  (`:288`): fixed markdown, named `{{slots}}` each with one-line purpose
  comment, stack-specific sections for all 7 stacks. Footprint template
  reuses exported `FOOTPRINT_SECTION_MARKER` from footprintScanner and closes
  with `---` terminator matching Phase 1 merge region. Syllabus template
  excludes footprint section (scanner/bootstrap append it; no duplication).
- `ssotTemplate` is defined but not yet wired: SSOT remains owned by
  `SsotManager.regenerate()` with Phase 1 merge markers. Flagged plainly.

## 3. Footprint bootstrap — new `src/mission/footprintBootstrap.ts` (652 lines)

- Check chain (`runFootprintBootstrap` :545): mission folder → syllabus →
  footprint filled. Filled ⇒ no scan, no write. Unreadable syllabus aborts
  with no write (Phase 1 rule). Never throws; failure logs, returns `failed`.
- Filled rule (`isFootprintFilled` :326): section exists AND ≥1 meaningful
  line — placeholders, untouched template lines, and scanner-only tables are
  unfilled; hand-written/bootstrap content is filled and never overwritten.
- Names-only structure scan (`classifyStructure` :191, `scanWorkspaceStructure`
  :497): sorted top-level dirs, marker/entry/config file names; `.env`
  excluded; package.json text read only for next-dependency detection, never
  written out.
- Logs (`checkLogCandidates` :513): stat only — exists/size/last-modified;
  missing stated "not found"; log content never opened.
- Section (`buildFootprintSection` :429): identity, stack+evidence, structure
  map, log findings, current-state stub. Merge (`:371`) preserves everything
  outside the section verbatim; atomic writes via Phase 1
  `writeFileAtomicSync`. Missing syllabus seeded from `syllabusTemplate`.

## 4. Wiring — `src/mission/missionManager.ts`

- Import `:16`; bootstrap runs in `ensureMissionFiles` (`:98-123`) after SSOT
  regeneration and first in watcher callback (`:61-80`); failure logs and
  init/chat continue. Language scanner now runs only when bootstrap `failed`,
  so it cannot replace a bootstrap-written section. `footprintScanner.ts`
  untouched; Phase 1 behaviour unchanged. Primary workspace root only.

## 5. Tests written (all NOT RUN here)

- `src/mission/__tests__/stackDetect.test.ts` — 23 tests: all stacks,
  precedence, malformed package.json, `next-auth` ≠ `next`.
- `src/mission/__tests__/footprintBootstrap.test.ts` — 24 tests: filled rule,
  names-only scan, log not-found, merge preservation, write-when-missing,
  second-run no-change, hand-filled byte-identical, no content leakage.

## Static evidence actually performed

Full re-reads of new/edited files; export/import grep cross-checks; grep
confirms no `writeFileSync` in bootstrap (atomic only), two `readFileSync`
sites only (syllabus, package.json), no Bengali in new code, test glob covers
new test files, line/test counts measured as text.

## NOT verified

Compile (tsc strict), every test result, VS Code runtime, multi-root
behaviour, Windows paths. Sahon's machine decides.
