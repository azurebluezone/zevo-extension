# Known issues

**Audit date:** 2026-12-09  
**Extension version:** 2.0.0  
**Scope:** `src/`, `docs/`  
**Method:** source review plus `npm run test-compile`, `npm test`, `npm run lint`, and `npm run esbuild`.

## Verification baseline

| Check | Result |
| --- | --- |
| `npm run test-compile` | exit 0 |
| `npm test` | 572 passed, 0 failed, 115 suites |
| `npm run lint` | 0 errors, 5 `no-console` warnings |
| `npm run esbuild` | exit 0 |

Items marked `NOT_TESTED` were confirmed by reading the source but were not reproduced against a live inference server. They should get a runtime test while being fixed.

## Resolved during this audit

- `src/config/secretMigration.ts:170` declared an unused `config` binding (`TS6133`). The test build failed before any test ran. The unused binding was removed, after which the full suite compiled and passed. A CI gate (`lint` + `test-compile` + `test`) would have blocked this earlier.

## Open issues

| # | Severity | Area | Summary | Evidence |
| --- | --- | --- | --- | --- |
| 1 | High | Chat history | Only the latest user turn is sent; earlier user and assistant turns are dropped. | `src/chat/conversationWindow.ts:8-20`; `src/provider/chatRequestHandler.ts:355` |
| 2 | High | Sanitizer | Image-only user messages are dropped and image parts are lost when user messages merge. | `src/mission/promptSanitizer.ts:20-37`, `:111-113`, `:140-148` |
| 3 | High | Sanitizer | `<context>`, `<skills>`, `<agents>` blocks are stripped from every role, including user content. | `src/mission/promptSanitizer.ts:6-10`, `:56-81`, `:107` |
| 4 | Medium | Sanitizer | A user message of 300+ characters with two boilerplate keywords is dropped as Copilot boilerplate. | `src/mission/promptSanitizer.ts:40-53`, `:100-104` |
| 5 | High | Tool selection | The relevance tokenizer is ASCII-only, so Bengali prompts contribute no tool-selection tokens. | `src/provider/chatRequestHandler.ts:658` |
| 6 | Medium | Tool selection | Reasoning-model tool disabling uses name substrings instead of the discovered `toolsSupported` capability. | `src/provider/chatRequestHandler.ts:377-390`; `src/provider/modelCatalog.ts:215` |
| 7 | Medium | Discovery | A transient `/api/show` failure is cached as "no metadata" until `reset()`. | `src/discovery/ollamaDiscovery.ts:138-144`, `:158-165` |
| 8 | Medium | Request building | `extraOptions` is merged last without a reserved-key blocklist; it can override `model`, `messages`, `max_tokens`, `tools`, and related fields. | `src/api/requestBuilder.ts:50-55`; call site `src/provider/chatRequestHandler.ts:494-508` |
| 9 | Medium | Transport | The SSE parser accepts only the exact `data: ` prefix; servers that send `data:{...}` have their events ignored. | `src/api/client.ts:144-145`, `:457-458` |
| 10 | Medium | Security | A model-fetch error includes the configured URL verbatim, so userinfo or query credentials can appear in logs and notifications. | `src/api/client.ts:302-314`; `src/provider/configValidation.ts:12-25` |
| 11 | Low | Evidence gate | Comments and docs describe blocking or replacing text, but the implementation is advisory and streams text immediately. | `src/provider/chatRequestHandler.ts:518-529` versus `:545`; `src/mission/evidenceGate.ts:154-208`; `docs/features/evidence-gate.md:29-33`, `:51-55`; `README.md:29` |
| 12 | Low | Logging | Five direct `console.log` / `console.error` calls bypass the extension output channel and produce the 5 lint warnings. | `src/extension.ts:35`, `:36`, `:52`, `:171`, `:197` |

## Details and suggested fixes

### 1. Multi-turn history is dropped

`selectCurrentTurnMessages()` keeps only messages from the latest user turn onward. Everything before it is discarded except `system` messages. A follow-up such as "make that better" therefore reaches the model without the previous answer it refers to.

**Fix:** keep at least the previous two turns, or store a bounded assistant summary in the system context. Add a regression test that asserts a completed prior assistant answer survives.

### 2. Image parts are not preserved

`getMessageText()` extracts text only. An image-only user message produces an empty string and is removed by the empty-payload check. When two consecutive user messages merge, the content is replaced by a string, so the image part disappears.

**Fix:** merge structured content arrays instead of replacing them with text, and keep non-text parts when the text is empty. Add tests for image-only and mixed parts.

### 3. Instruction tags are stripped from user content

`stripInstructionBlocksFast()` removes `context`, `skills`, `agents`, and related blocks from every message role. A user who pastes legitimate XML or code containing one of those tags loses that content.

**Fix:** apply tag stripping only to the Copilot system wrapper, or restrict it to roles and tag positions that are known to be injected boilerplate.

### 4. User text can be mistaken for boilerplate

Boilerplate detection runs on all roles. A 300+ character user message that repeats two listed keywords is discarded.

**Fix:** apply the heuristic to the Copilot wrapper only, or require structural markers instead of keyword count.

### 5. ASCII-only tool tokenizer

Tool relevance splits the prompt on `[^a-z0-9_]+`. Bengali words normalise to empty fragments, so only core tools and alphabetical order decide what is sent.

**Fix:** tokenize with Unicode property escapes (`\p{L}\p{M}\p{N}`), normalise Bengali inflections, and keep the existing English path.

### 6. Name-based reasoning-model detection

`isReasoningModel` matches substrings such as `r1`, `reasoning`, and `nonthinking`. The Ollama discovery layer already exposes `toolsSupported` (`modelCatalog.ts:215`), but the handler does not consult it. A model whose name contains one of those strings loses tools even when it supports them.

**Fix:** prefer discovered capability; use the name heuristic only when no capability was reported, and log why tools were disabled.

### 7. Negative Ollama discovery results are permanent

`enrichModel()` stores `undefined` for any non-cancelled failure, including timeouts and HTTP 500 responses. The entry stays until `reset()`, so one transient failure removes metadata for the rest of the configuration generation.

**Fix:** cache only successful parses, or give negative results a short TTL and retry on the next model refresh.

### 8. `extraOptions` can override protocol fields

`buildChatRequest()` copies every `extraOptions` key except those beginning with `_`. The call site spreads `options.modelOptions` last, so caller options can replace `model`, `messages`, `max_tokens`, `tools`, `tool_choice`, and `parallel_tool_calls`. The disallowed list is not enforced.

**Fix:** add a reserved-key blocklist and allow only sampler keys (`temperature`, `top_p`, `top_k`, `min_p`, `repeat_penalty`, and similar). Add a test that asserts `model` and `messages` cannot be overridden.

### 9. Strict SSE prefix

`SSE_DATA_PREFIX` is `data: ` and `parseSseLine()` returns `null` for anything that does not start with it. A compliant server may send `data:{...}` with no space.

**Fix:** accept `data:` with optional following whitespace, and add a fixture for the no-space form.

### 10. URL credentials can leak into errors

`isValidServerUrl()` accepts userinfo and query strings. `tryFetchModels()` hides the URL in the 404 alternate-path log unless verbose logging is on, but its final error still interpolates the URL:

`Failed to fetch models from ${url}: ...`

That message can reach a notification or the status bar.

**Fix:** redact userinfo and query values before logging, or reject userinfo in URL validation. Add a fixture with `http://user:pass@host/v1`.

### 11. Evidence gate documentation is stale

The handler comment says text parts are buffered until the stream ends and then replaced by a proof message. The implementation streams text immediately (`GatedStreamReporter.reportText`) and only logs an advisory verdict in `flush()`. `docs/features/evidence-gate.md` still describes a "Blocked" result, and `README.md` calls the feature "response validation".

**Fix:** decide the intended contract. If advisory is correct, update the comment, docs, and README; if blocking is correct, implement buffering with an explicit timeout and tests. Do not leave the two descriptions in place.

### 12. Direct console logging

Five calls bypass the extension output channel. They are the only lint warnings in the project.

**Fix:** route them through a single `LogOutputChannel` and remove the lint warnings.

## Priority order for the fix pass

1. Add the CI gate: `npm run lint`, `npm run test-compile`, and `npm test` on every change.
2. Fix the sanitizer data loss (issues 2, 3, and 4) and add image/XML fixtures.
3. Fix the Unicode tool tokenizer and use discovered `toolsSupported` (issues 5 and 6).
4. Accept `data:` without a space and redact URL credentials (issues 9 and 10).
5. Add the reserved-key blocklist (issue 8).
6. Keep at least two turns of chat history (issue 1).
7. Add a TTL for negative Ollama results (issue 7).
8. Align evidence-gate comments and docs (issue 11) and move console calls to the output channel (issue 12).

## Fix-pass ground rules

- Do not weaken or delete existing tests; add one regression test per fixed issue.
- Exercise issues 7, 9, and 10 against a real configured server; the source review alone is `NOT_TESTED`.
- Never commit `.zombiecoder/`, build output, local audio, or credentials; the repository `.gitignore` already excludes them.
