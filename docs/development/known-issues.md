# Known issues

- **Audit date:** 2026-12-09
- **Extension version:** 2.0.0
- **Scope:** working-tree update across `src/`, `docs/`, `.gitignore`, and `package.json`
- **Method:** diff review plus `npm run test-compile`, `npm test`, `npm run lint -- --max-warnings 0`, `npm run esbuild`, `npm run package`, and `git diff --check`.

## Verification baseline

| Check | Result |
| --- | --- |
| `npm run test-compile` | exit 0 |
| `npm test` | 633 passed, 0 failed, 128 suites |
| `npm run lint -- --max-warnings 0` | exit 0, 0 errors, 0 warnings |
| `npm run esbuild` | exit 0 |
| `npm run package` | exit 0, 87 files, about 268 KB |
| `git diff --check` | exit 0 |
| `package.json` JSON parse | exit 0 |
| `assets/icon-128.png` | 128×128 RGBA PNG |

Items marked `NOT_TESTED` were verified by reading the source and running unit
tests, but were not reproduced against a live inference or MCP server.

## Resolved during this audit

The working tree is a fix pass for the 12 findings in the previous audit. All
12 were re-checked against the current source and the passing suite.

| # | Previous finding | Resolution evidence |
| --- | --- | --- |
| 1 | Only the latest user turn was sent | `src/chat/conversationWindow.ts:40` defaults to 2 turns; `:76-119` keeps the prior user/assistant pair under an 8192-token history budget; covered by `src/chat/__tests__/conversationWindow.test.ts`. |
| 2 | Image parts were dropped or lost on merge | `src/mission/promptSanitizer.ts:124-145` preserves non-text parts, `:227-232` keeps images from a dropped wrapper, `:244-250` keeps image-only messages, and `:274-280` merges as structured parts. |
| 3 | Instruction tags were stripped from every role | `src/mission/promptSanitizer.ts:18-21` separates Copilot-specific tags; `:207-241` strips only an identified wrapper candidate. Later user content passes verbatim. |
| 4 | Legitimate 300+ character user text could be dropped as boilerplate | `src/mission/promptSanitizer.ts:30-37` requires 4 distinct phrases and `:60-78` applies the check; wrapper scoping is at `:207-241`. |
| 5 | Tool-relevance tokenizer was ASCII-only | `src/chat/toolSelection.ts:52-66` uses Unicode property escapes and keeps combining marks; `src/chat/__tests__/toolSelection.test.ts` passes 11 tests including Bengali prompts. |
| 6 | Reasoning-model tool disabling used name substrings only | Discovered capability is exposed at `src/provider/modelCatalog.ts:97-99` and preferred at `src/provider/chatRequestHandler.ts:372-381`; fallback logic is `src/chat/toolSelection.ts:165-176`. |
| 7 | A transient Ollama discovery failure was cached forever | `src/discovery/ollamaDiscovery.ts:138` adds a 5-minute negative TTL; `:186-203` expires per-model negatives and `:207-235` re-probes a negative detection verdict. |
| 8 | `extraOptions` could override `model`, `messages`, or tools | `src/api/requestBuilder.ts:36-46` defines reserved keys and `:68-72` strips them before merge. |
| 9 | SSE required the exact `data: ` prefix | `src/api/client.ts:155-156` accepts `data:` and `:498-504` strips at most one space; `[DONE]` is handled as a terminal sentinel. |
| 10 | Configured URL credentials could leak into logs and notifications | `src/provider/configValidation.ts:15-29` rejects userinfo; `:50-83` redacts userinfo and query values; redaction is applied in `client.ts`, `commands/index.ts`, `chat/errorDiagnostics.ts`, `status/format.ts`, `status/statusBarManager.ts`, `extension.ts`, `notifications.ts`, and `transport.ts`. |
| 11 | Evidence-gate docs described blocking and replacement | `docs/features/evidence-gate.md`, `README.md`, and the handler comment now describe the log-only contract; `GatedStreamReporter` forwards text immediately (`src/mission/evidenceGate.ts:170-225`). |
| 12 | Direct `console.*` calls bypassed the output channel | `src/extension.ts:37-42` creates one output channel and wires it into the provider; no `console.*` calls remain in non-test `src/` files. |

Additional fixes made during this audit:

- `.gitignore` lost its secret/artifact block in the working-tree update. The
  `.env*`, PEM/key, audio, coverage, scratch, and OS-noise rules were restored
  (`.gitignore:16-41`); credentials and local audio must never be committed.
- `package.json:10` pointed at a different repository
  (`Zevo-VS-Code-extensions.git`, remote HEAD `b961cb7`) than the configured
  `origin` (`zevo-extension.git`, HEAD `526a24e`). It now matches `origin`.
- `docs/development/current-status.md` had reverted to the 2026-11-30 state
  (wrong remote, 435-test count, old package size). It now records the current
  remote, 633-test baseline, and package result.
- `README.md:37` and `docs/usage/configuration.md:19` still advertised
  `defaultMaxTokens: 262144` while the manifest now sets `32768`; both docs
  were aligned to the manifest.
- The only lint warning (`ThinkingPart` naming) was renamed to
  `thinkingPartCtor` in `src/provider/chatRequestHandler.ts:809`.

## Open issues

| # | Severity | Area | Summary | Evidence |
| --- | --- | --- | --- | --- |
| 1 | Low | MCP transport | A failed `initialize` handshake is cached as initialized, so it is not retried until `reset()` or the endpoint changes. The `notifications/initialized` response body is also not consumed. | `src/mission/mcpConnector.ts:381-423` (assignment at `:422`), notification request at `:400-412`. |
| 2 | Low | Test hygiene | Many test comments still say "NOT RUN" or "written as text", but the suite runs and passes all 633 tests. | `src/chat/__tests__/toolSelection.test.ts:1-2`, `src/mission/__tests__/promptSanitizer.test.ts:1`, `src/chat/__tests__/conversationWindow.test.ts:1`, `src/provider/__tests__/configValidation.test.ts:120`, and others. |
| 3 | Low | Product decision | The manifest default `defaultMaxTokens` changed from `262144` to `32768` in this working tree; docs now match the manifest, but the intended default for large-context servers should be confirmed. The code fallback constant remains `8192`. | `package.json:147-150`; `README.md:37`; `docs/usage/configuration.md:19`; `src/chat/tokenBudget.ts:15`. |

## Details and suggested fixes

### 1. MCP handshake failure is cached

`ensureInitialized()` sets `this.initializedUrl = mcpUrl` after the try/catch,
including the branch that logs "initialize not accepted (continuing
session-less)". A transient network error or a 5xx on the first sync therefore
suppresses the handshake for the rest of the configuration generation. The
notification POST is fire-and-forget but its response body is not consumed or
cancelled, which can leave a connection undrained.

**Suggested fix:** mark the endpoint initialized only after a successful
handshake. If legacy servers that reject `initialize` need to stay session-less,
cache that rejection under a separate, short-lived verdict instead of treating
it as success. Consume or cancel the notification response body.

### 2. Test comments are stale

The test runner executed every compiled test file, including the newer Phase 4
and Phase 5 tests; the run reports 633 passed. Comments such as "NOT RUN — not
executed on Muse's machine" now contradict the repository state.

**Suggested fix:** in a small docs-only cleanup, remove the stale "NOT RUN"
wording or replace it with the date the test entered the passing suite. Do not
change test behavior.

### 3. Confirm the `defaultMaxTokens` change

The working tree changes the manifest default from `262144` to `32768`. This is
a user-visible behavior change: servers that report no context size will now be
budgeted at 32K instead of 256K. The docs were aligned to the manifest so they
are no longer contradictory, but the product intent still needs a decision.

**Suggested fix:** confirm `32768` is deliberate. If large-context servers need
the old value, revert the manifest and both docs together; keep
`TOKEN_CONSTANTS.DEFAULT_CONTEXT_TOKENS` as the last-resort fallback only.

## External-test caveats

- Issues 7, 9, and 10 are covered by unit tests but were not exercised against
  a live Ollama server or a configured remote endpoint in this audit.
- MCP framing (`initialize`, session headers, SSE responses, pagination) is
  unit-tested with local fixtures; a live streamable-HTTP MCP server was
  `NOT_TESTED`.
- Marketplace publication and end-to-end connectivity against a user's
  inference server remain `NOT_TESTED`.

## Priority order for the next pass

1. Decide the `defaultMaxTokens` product default (issue 3).
2. Add retry/backoff for a failed MCP initialize (issue 1).
3. Clean up stale test comments (issue 2).
4. Run the live-server probes for Ollama discovery, SSE spacing, URL
   redaction, and MCP transport.

## Audit ground rules

- Do not weaken or delete existing tests; add one regression test per fixed
  issue.
- Never commit `.zombiecoder/`, build output, local audio, or credentials. The
  repository `.gitignore` now excludes them again.
- A source-only verification is `NOT_TESTED`, not a pass, until the live path
  is exercised.
