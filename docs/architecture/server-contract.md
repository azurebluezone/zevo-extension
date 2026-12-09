# Extension–server contract

The extension expects a user-configured HTTP(S) server URL and an OpenAI-compatible API. It never infers a server host or silently switches endpoints.

## Endpoints

| Path | Method | Purpose |
|---|---|---|
| `/v1/models` | GET | List available models. |
| `/v1/chat/completions` | POST | Chat and streamed responses. |
| `/v1/completions` | POST | Inline completion requests. |
| `/mcp` | POST | Optional MCP JSON-RPC `tools/list` and `tools/call`. |
| `/api/version` | GET | Optional server-version discovery. |
| `/api/show` | POST | Optional model metadata discovery. |

The base URL, including scheme, host, port and any API prefix, must be configured in VS Code Settings. API paths are derived from that value. Model-list compatibility may try `/models` only on the same configured host if `/v1/models` returns 404; this does not select another host. Chat bodies use standard OpenAI-compatible fields; workspace paths and session identifiers are included only in the extension's local system-message context, not as backend-specific request fields.

## Errors and security

- Empty/invalid server URLs are rejected; no request is made to a guessed endpoint.
- Network, TLS and HTTP errors remain errors for the configured server.
- API keys are stored using VS Code SecretStorage, not embedded in URLs.
- MCP is addressed on the configured server's `/mcp` path; there is no separately configured MCP host.

The inference server implementation and any server-side provider routing are outside this extension repository's contract.
