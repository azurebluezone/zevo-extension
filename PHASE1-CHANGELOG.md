# Phase 1 (Safety) — Changelog

Date: 2026-12-09. Base: `azurebluezone/Zevo-VS-Code-extensions` HEAD b961cb7.
Scope: only the six Phase 1 fixes from `PLAN-AND-EXCHANGE-2026-12-09.md`.
Method: plain-text edits only. **Nothing was run, built, compiled, or tested
on Muse's machine** (execution-risk constraint on the cloned content).
All new tests are text deliverables marked NOT RUN; Sahon runs them.

## Fix 1 — Text-embedded tool execution gated OFF by default

- Was: `src/chat/responseStreamer.ts:199-243` + `src/chat/autoToolCall.ts` —
  tool calls detected in model text always executed, `<think>` bodies scanned,
  final check ran after cancellation, duplicates of native calls re-executed,
  zero tests.
- Now: `autoToolCall.ts:49-70,112-119` detection returns nothing unless
  `enabled === true`; `responseStreamer.ts:73-83,201` flag defaults false;
  scan buffer receives visible-text pieces only (`:98-123,214-250`), so
  reasoning/`<think>` cannot enter it; cancellation checked before resolve
  and before each dispatch (`:214-250`); symmetric dedupe vs native calls via
  `toolCallDedupeKey` (`autoToolCall.ts:147-169`), native-vs-native repeats
  preserved. Setting `zombiecoder.mission-barisal.enableTextToolCallDetection`
  (default false) declared `package.json:261`, typed
  `src/config/gatewayConfig.ts:45`, read `src/provider/configService.ts:271`,
  passed `src/provider/chatRequestHandler.ts:532`.
- Tests: `src/chat/__tests__/autoToolCallGate.test.ts` — 11 tests, NOT RUN.
- Evidence: full re-read of both files; grep confirms sole production caller
  passes the flag from config (default false); fixture lengths measured as text.
- Not verified: compile, test pass, runtime. No tool-name allowlist yet
  (flagged, out of Phase 1 scope).

## Fix 2 — Workspace serverUrl trust boundary

- Was: workspace `.vscode/settings.json` could set `serverUrl`; global
  SecretStorage key + startup probe would hit an attacker host; no
  `restrictedConfigurations` in manifest.
- Now: `package.json:52-61` `capabilities.untrustedWorkspaces`
  (`supported: limited`, restricted `zombiecoder.mission-barisal.serverUrl`).
  `src/provider/configService.ts:11-199,221-243` — trust identity is the
  origin (scheme+host+port); last confirmed origin persisted in globalState;
  unconfirmed origin → config load returns blank serverUrl/apiKey/headers, so
  no probe, no key, no chat; modal Confirm/Cancel naming the origin and what
  will be sent; single-flight + debounce; confirmed host passes byte-identical.
  `src/extension.ts:21-38,108-126,143-161` — trust init before provider
  construction, startup probe gated, post-confirm reload.
- Evidence: full re-read; grep of every `fetch(` site — all derive URL from
  the gated config; package.json parses as valid JSON (checked).
- Not verified: VS Code host behaviour of restrictedConfigurations, modal,
  globalState persistence. Existing users get one confirmation prompt for
  their current host on first startup — expected. Blocked-state error strings
  in Test Connection / chat still say "No valid inference server URL
  configured" (clear message is in status bar + modal); fixing strings is a
  follow-up outside Phase 1 files.

## Fix 3 — Logging redaction

- Was: message previews, full tool arguments on parse failure, failed SSE
  payloads logged regardless of `verboseLogging`
  (`chatRequestHandler.ts:751,759,819,835`, `jsonRepair.ts:212-213`,
  `client.ts:462`).
- Now: content logs verbatim only when verbose is on; default logs carry
  counts/status/lengths. Helper `contentForLog` (`src/chat/jsonRepair.ts:32-44`);
  sites changed in `chatRequestHandler.ts` (previews `:820-839`, raw args
  `:759-761`, parse-failure args `:767`, parsed key names `:771-775`, tool
  description `:715-717`, required-property names `:723-728`),
  `jsonRepair.ts:217-221,241-242`, `client.ts:465-468` + models URL `:302-306`.
- Tests: `src/chat/__tests__/loggingRedaction.test.ts`, NOT RUN.
- Evidence: grep of every `log(` site in the three files before/after;
  edited regions re-read; existing jsonRepair test substrings preserved.
- Not verified: compile/tests/runtime. Thrown error messages containing
  server body text intentionally unchanged (parsed functionally); toasts
  embedding server text live in `notifications.ts` — flagged, not Phase 1.

## Fix 4 — Mission data loss

- Was: syllabus truncated below footprint marker
  (`footprintScanner.ts:192-194`); SSOT unconditionally overwritten on editor
  switch (`ssotManager.ts:337-353`); memory writes non-atomic, crash could
  tear JSON and silently reset history (`memoryManager.ts:152-176`).
- Now: `mergeFootprintSection` (`footprintScanner.ts:56-118`) replaces only
  marker→terminator region, preserves everything below verbatim, appends
  fresh section if terminator missing. `mergeSsotContent`
  (`ssotManager.ts:56-127`) — generated region between markers replaced, user
  text outside preserved; hand-written SSOT skipped untouched + log;
  unreadable existing file aborts with no write. `writeFileAtomicSync`
  (`memoryManager.ts:28-65`) temp+fsync+rename, used for memory, syllabus,
  SSOT writes. Archive JSONL append kept deliberate (comment in code).
- Tests: `src/mission/__tests__/missionDataLoss.test.ts` — 17 tests, NOT RUN.
- Evidence: grep — zero `writeFileSync` left in the three files; exports vs
  imports cross-checked; existing ssot/memory test expectations re-read.
- Not verified: compile/tests; Windows rename-over-existing; rename
  durability under power loss; concurrent-window last-writer-wins (no
  locking); legacy SSOT one-time duplication UX. SSOT file now shows
  HTML-comment markers + User Notes stub — visible change for Sahon.

## Fix 5 — Secret migration safety

- Was: `secretMigration.ts:101-161` stored only the merged value, then
  cleared both scopes unconditionally — non-winning scope's key deleted
  unmigrated; folder-scope plaintext silently left; a throw could kill
  activation (`extension.ts:15`).
- Now: scopes read individually via `inspect()`; plaintext deleted only for
  scopes identical to the value confirmed in SecretStorage (store + read-back,
  or identical pre-existing secret); differing scope preserved with conflict
  log (scope names only, never values); failures caught per-section,
  `migrateLegacySecrets` no longer throws for expected failure modes
  (`secretMigration.ts:89-378`). Activation wrapped: `extension.ts:30-38`
  catches, logs, warns once, activation continues.
- Tests: `src/config/__tests__/secretMigrationSafety.test.ts` — 11 tests,
  NOT RUN. Two pre-existing tests updated to the new contract
  (`secretMigration.test.ts:161,175` — they enshrined the destructive
  behaviour).
- Evidence: grep of all callers (only `secretsManager.ts` + tests,
  compatible); grep of every `log(` — no secret values interpolated;
  rewritten block re-read end to end.
- Not verified: compile/tests/host semantics. **Folder-scope plaintext is
  still not migrated**: the adapter in `secretsManager.ts:153-174` strips
  `workspaceFolderValue` and maps updates to Global, so folder values are
  invisible to the migration module; when exposed, they are now warned about
  and preserved, never cleared. Migrating them needs a resource-scoped
  adapter change — follow-up, flagged plainly.

## Fix 6 — Tests written (all NOT RUN here)

- `src/chat/__tests__/autoToolCallGate.test.ts` (11)
- `src/chat/__tests__/loggingRedaction.test.ts`
- `src/mission/__tests__/missionDataLoss.test.ts` (17)
- `src/config/__tests__/secretMigrationSafety.test.ts` (11)
- Updated: `src/config/__tests__/secretMigration.test.ts` (2 tests, new contract)
- Fixture field added: `enableTextToolCallDetection: false` in
  `client.test.ts:217`, `configValidation.test.ts:34`, `modelCatalog.test.ts:41`
  (new required GatewayConfig field).

## NOT verified (plain list)

Compile (tsc strict), lint, every test result, all runtime behaviour in
VS Code, restrictedConfigurations host behaviour, modal/globalState,
Windows rename semantics, SecretStorage consistency across windows.
Sahon's machine decides: `npm test` + live run. His verdict closes Phase 1.
