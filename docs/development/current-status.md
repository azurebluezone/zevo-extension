# Current project status

- **Status date:** 2026-12-10
- **Extension version:** 2.0.2
- **Branch:** `main`
- **Remote:** `https://github.com/azurebluezone/zevo-extension.git`

## Product and routing

- The user-facing product and VS Code provider display name are **ZombieCoder**. The compatibility-sensitive extension name, settings namespace, command IDs, and provider vendor ID remain unchanged.
- ZombieCoder is the extension-side persona and context layer. Mission Barisal may be used as the configured OpenAI-compatible inference backend.
- The extension requires an explicit HTTP(S) `zombiecoder.mission-barisal.serverUrl`. Empty/invalid values do not select another endpoint; redirects are not followed. URLs carrying userinfo are rejected.
- Model/chat and optional MCP requests use only the configured server. MCP uses that server's `/mcp` endpoint. The extension does not register workspace paths, send custom `workspace`/`session_id` chat fields, or offer a separate working-directory picker.
- Workspace context is managed locally and bounded in the system message. Workspace folder names are shared instead of absolute paths, and absolute roots are redacted from generated SSOT/syllabus/memory context before transmission.
- Evidence checks are advisory and log-only: they do not buffer, delay, replace, withhold, or suppress responses. Normal request timeouts, cancellation, and legitimate debounces remain enabled.
- Agent phase is automatic per request (2.0.2): a prompt that asks for a change runs in build (Zombie, write/shell tools and the full phase-allowed catalog); a read-only question runs in plan (Vampire, read/search tools). `autoAgentPhase` (default `true`) controls it, and the Set Agent Phase command can pin Auto, Vampire, or Zombie.
- The extension provides its own tools and executes them inside the provider: `zc_read_files` (batched, line-numbered), `zc_list_dir`, `zc_grep` (workspace regex, skips VCS/dependency/build dirs), `zc_write_file`, `zc_apply_patch` (exact `oldText`/`newText`) and `zc_run_shell` (workspace-confined, timeout and output caps). They are offered by phase (plan gets read/list/grep only) and do not depend on the host catalog containing write or terminal tools. `enableBuiltinTools` (default `true`, trusted workspace required) controls them.

## Latest local verification

- `npm test`: **664 passed, 0 failed (138 suites)**.
- `npm run test-compile`: passed.
- `npm run lint -- --max-warnings 0`: passed (0 errors, 0 warnings).
- `npm run esbuild`: passed.
- `npm run package`: passed; produced `zombiecoder-mission-barisal-2.0.2.vsix` (about 92 files, 300 KB) containing the builtin tools and the auto phase switch.
- `git diff --check` and JSON parsing for `package.json` / `package-lock.json`: passed.
- `assets/icon-128.png`: verified as a 128×128 RGBA PNG.

## Dependency and external-test caveats

- `npm audit --omit=dev` previously reported zero production dependency vulnerabilities; it was not re-run in this audit.
- The full development dependency audit previously reported two moderate advisories involving `@vscode/vsce` / `minimatch`; no forced major downgrade was applied.
- Marketplace publication and end-to-end connectivity against a user's configured inference server were not tested.
- The optional `zc-extension` reference repository could not be inspected because the supplied URL returned 404.

## Open audit findings

See [known-issues.md](known-issues.md) for the current findings, severity, evidence, and planned fixes.

## Git status at time of this note

The working-tree changes were audited, committed to `main`, and pushed to `origin/main`; local `HEAD` was checked against `origin/main` after the push.
