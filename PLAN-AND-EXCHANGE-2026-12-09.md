# Plan and Exchange — Zevo Extension Clean Rebuild

Date: 2026-12-09. Sahon's orders: plan my way; investigation phase = no write,
no shell; Vampire = plan agent, Zombie = build agent; self-check, then zip to
a Google Drive folder; state what will be made, what will be done, what is
given in exchange — before work starts.

## Fixed rules (from Sahon, binding on the design)

1. **Investigation phase: read-only.** No write tool, no shell tool. Enforced
   by tool allowlist in code, not by prompt request.
2. **Vampire = plan agent. Zombie = build agent.** Vampire plans, Zombie
   executes. Simple.
3. Delivery: self-checked zip in a Google Drive folder
   (`Zevo-Extension-Clean`), one zip per phase, with evidence inside.
4. One work at a time. A phase closes with evidence before the next opens.

## What I will make, phase by phase

### Phase 1 — Safety (first exchange)
Fix the top flaws from analysis, nothing else:
- Text-embedded tool execution: gated — off by default, never from `<think>`,
  never after cancel, no double-execute with native calls.
- Workspace `serverUrl` trust boundary: workspace settings cannot silently
  redirect the global key/chat; restricted configuration + explicit confirm
  on host change.
- Logging: message previews / tool arguments / failed payloads only when
  verbose logging is on.
- Mission data loss: no syllabus truncation, no SSOT overwrite on editor
  switch, atomic memory writes.
- Tests for each fix (the paths that had zero tests get tests first).

### Phase 2 — .zombie templates + footprint
Stack templates (PHP, Laravel, Node, Next, Python, TypeScript), footprint
bootstrap scan (structure + named log paths), footprint section write.

### Phase 3 — Vampire / Zombie agents
Two agent files, tool allowlists per phase (investigation read-only, no
shell), persona core in code (consent-lock, hashed), decision-size rules,
"ভাইয়া" address, Bengali conversation, English code.

### Phase 4 — Investigation tool + intent checker
Grep-bundle investigation tool; intent checker file; 2-fail breaker →
"ভাইয়া, কাজটি হচ্ছে না।" Bengali intent layer.

### Phase 5 — Real evidence gate + compiler + watchdog
Completion blocked in code without test evidence; compiler step per stack;
watchdog footprint updates + changed-files list on delivery.

### Phase 6 — Memory, archive, blank-response, true docs
Last-10 session memory + archive; blank first response fix with repro;
docs rewritten to claim only what code does.

## What I will do (method, every phase)

Spec → build → self-check (unit tests I write + static verification,
file:line evidence) → zip → Google Drive folder `Zevo-Extension-Clean` →
report in Bengali audio: এমন ছিল, এমন করেছি, প্রমাণ এই।

Honest limit: the existing repo code cannot be executed on Muse's machine
(execution-risk check). My self-check is fresh unit tests + static proof.
The live VS Code run is on Sahon's machine; his verdict closes each phase.

## What Sahon gets in exchange

- Per phase: one zip (source + tests + changelog with file:line) in Drive,
  Bengali audio report, evidence he can check without trusting my word.
- End state: same features, clean code, Vampire/Zombie discipline in code,
  footprint/SSOT/syllabus loop, gates that actually block.
- No phase starts without his word on the previous one.

## What Sahon gives

- One cup of tea if the plan is liked. Verdict per phase. Live run on his
  machine. Answers to the 4 open questions when they block a phase
  (paste tool shape, agent file location, log paths, build repo) —
  defaults chosen by Muse until then: agent files shipped in extension,
  copied to `.zombie/agent/` on first run; build in a clean copy, zip
  delivered, repo push only on his word.
