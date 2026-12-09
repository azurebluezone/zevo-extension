# Phase 3 (Vampire / Zombie agents) — Changelog

Date: 2026-12-09. Base: Phase 2 state. Method: plain-text edits only.
**Nothing was run, built, compiled, or tested on Muse's machine**
(execution-risk constraint). Tests are text marked NOT RUN.

Sahon's binding rule implemented: investigation/plan phase = read/grep only,
NO write, NO shell — enforced by code allowlist, not prompt text.
Vampire = plan agent, Zombie = build agent.

## 1. Agent definition files — `agents/vampire.md` (136 lines), `agents/zombie.md` (120)

- Vampire: read/grep/list only, no write/shell/run/build/git (including
  "read-only" shell); context slice rule; decision sizes; honesty/evidence
  rules; ভাইয়া address, Bengali conversation, teacher presentation/friend
  tone; Vampire→Zombie plan handoff shape (goal, evidence, unverified,
  scope, ordered steps with verify, decisions, risks, acceptance; open big
  decision = plan NOT READY).
- Zombie: executes Vampire's plan, no silent re-plan; plan contradicted by
  reality → stop that step with evidence; write/shell only inside plan scope;
  English code; completion report shape (such was / such I did / changed
  files path:line / test evidence exact command+result, NOT RUN marked /
  not done / risks), failure in first line.

## 2. Copy-if-absent — `src/agent/agentFiles.ts` (186 lines)

- `ensureAgentFiles` (:118) copies shipped `agents/*.md` to
  `<workspace>/.zombiecoder/agent/` only if absent; never overwrites
  user-edited files (exclusive temp+link create, EEXIST = preserved);
  per-file failure logs and continues; no workspace folder = no-op.
- Wired end of `activate()` (`src/extension.ts:194`) with
  `context.extensionPath` + first workspace folder. `.vscodeignore:33-35`
  `!agents/**` guard so packaging cannot silently drop definitions.
- Naming flag: `.zombiecoder/agent/` (singular, per spec) now sits beside
  existing `.zombiecoder/agents/` (plural, syllabus/memory). Unify only on
  Sahon's word.

## 3. Persona core in code — `src/agent/personaCore.ts` (59 lines)

- `PERSONA_CORE_VERSION='1.0.0'` (:16); `PERSONA_CORE` (:24, 1,523 chars
  ≈320 tokens: integrity gate, forbidden list, capability test,
  such-was/such-I-did, decision sizes, ভাইয়া address, Bengali/English rule,
  Vampire/Zombie phases). Compile-time constant, no config override.
- `personaCoreHash()` (:48) SHA-256 hex via node:crypto;
  `personaCoreBlock()` (:57) core + version/hash marker.
- Inclusion: `contextBuilder.ts:106` core leads mission system message,
  always returned even without mission context; `chatRequestHandler.ts:320`
  always prepends; truncation/window keep system message, so core is never
  the dropped part. Phase + version/hash logged per request and activation.

## 4. Tool allowlist enforcement — `src/agent/toolPolicy.ts` (142), `agentPhase.ts` (76)

- `isToolAllowed` (toolPolicy.ts:100): plan = deny-by-default; deny token
  beats allow token; unknown names denied; get/fetch/check/query deliberately
  not allow-verbs. Build = all except always-denied catastrophic set
  (wipe/destroy/purge/drop_table/rm_rf/force_push/reset_hard etc., documented).
- Phase state default `plan`; build entered only explicitly via command,
  expires back to plan after 30 min (per-request reset would break Copilot
  tool loop; expiry is the fail-safe, documented).
- Enforcement points (real dispatch paths):
  1. Tool catalog `chatRequestHandler.ts:723-736` — write/shell/unknown tools
     withheld from model in plan; withheld count logged.
  2. Dispatch gate `responseStreamer.ts:260-282` — native and text-detected
     calls checked before report to VS Code; denied never dispatched, logged
     name+phase, one user-visible chat note per tool per stream.
  3. MCP `tools/call` `mcpConnector.ts:257-272` — checked before network;
     denied throws + logs. (`callTool` has no production caller currently;
     MCP tools arrive via Copilot catalog, bound by points 1–2.)
- Command `zombiecoder.mission-barisal.setAgentPhase`
  "Set Agent Phase (Vampire Plan / Zombie Build)" (`package.json:110`,
  registered `extension.ts:204`, quick pick, reset on activate/deactivate).

## 5. Decision-size policy — `classifyDecision` (toolPolicy.ts:129)

Destructive/irreversible = big (confirm); shell or filesTouched>3 = medium
(inform in chat, do not stop); else small (proceed). Heuristic limits
documented in code: classification is only as honest as the op descriptor
passed in; it does not inspect tool arguments.

## 6. Tests written/updated (all NOT RUN here)

- `src/agent/__tests__/agentFiles.test.ts` — 11 tests: copy-if-absent,
  no-overwrite user-edited, partial existence, no-workspace no-op.
- `src/agent/__tests__/toolPolicy.test.ts` — 13 tests: plan allow/deny/
  unknown/case, build + always-denied, classify matrix, phase expiry.
- `src/agent/__tests__/personaCore.test.ts` — 4 tests: hash format/stability,
  block marker, core content.
- Updated: `contextBuilder.test.ts` (core always present, cap 3,000→4,300),
  `mcpConnector.test.ts` (build phase for existing call; plan denial added).

## Copilot-native limit (plain)

Tools VS Code hands this provider are bound (extension controls definitions
sent and tool-call parts reported back). Tools invoked through a different
provider/model, or another MCP client calling the same server directly,
never pass through this extension and cannot be bound here. Stated in code
comments at the enforcement points.

## Static evidence actually performed

Re-reads of new/edited files; grep wiring cross-checks; package.json valid
JSON; line/test counts measured as text; existing streamer tests use only
plan-allowed tool names (grep).

## NOT verified

Compile (tsc strict), lint, every test result, VS Code host behaviour
(quick pick, chat note), vsce packaging inclusion of `agents/`, whether real
Copilot/MCP tool names tokenize as expected (names without a read-verb are
denied in plan by design; withheld-tools log will show if additions needed).
Sahon's machine decides; his verdict closes Phase 3.
