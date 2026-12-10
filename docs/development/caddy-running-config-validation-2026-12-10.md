# Caddy running-config validation (2026-12-10)

Label: `LIVE_PROBE_PASSED` — the results below come from real command output,
not from a simulated `<terminal>` block.

## Scope

- cwd: /home/sahon/zombiebd
- shell: `caddy v2.11.9 h1:bhZtcRKQOq0fuLvEgCdPYvUxXyGn9kzjG4lh2332DTE=`
- config directory: `/home/sahon/zombiebd/data/`

Correction to the previous answer's claim: it said "from the workspace
structure, I can see" the config files in a `data/` directory. The files are
in /home/sahon/zombiebd/data, not in the /home/sahon/zevo-extension workspace data/ directory
(that directory does not exist in this extension repository).

## Most recent running config (used first)

Command:

```
cd /home/sahon/zombiebd
caddy validate --config data/caddy-running-config-20261208-012323.json
```

Result: `Valid configuration`, exit code 0.

Notable log lines:

- `using config from file` — `data/caddy-running-config-20261208-012323.json`
- `server is listening only on the HTTPS port but has no TLS connection policies; adding one to enable TLS` — `srv0`
- `automatic HTTP->HTTPS redirects are disabled` — `srv0`
- `enabling automatic HTTP->HTTPS redirects` — `srv1`
- `server is listening only on the HTTP port, so no automatic HTTPS will be applied to this server` — `zc_http` (warning, expected for an HTTP listener)

## Older running config (both checked)

Command:

```
caddy validate --config /home/sahon/zombiebd/data/caddy-running-config-20261208-005311.json
```

Result: `Valid configuration`, exit code 0.

It reported the same `srv0` TLS auto- addition and `srv1` redirect setup, with
no `zc_http` server in this snapshot. The `zc_http` warning above therefore
comes from a server added between the two snapshots, not from a broken config.

## Verdict

Both snapshots are valid Caddy configurations. The previous session claimed to
run the validation but printed a fabricated `<terminal>` block instead; these
are the actual runs from cwd `/home/sahon/zombiebd`.
