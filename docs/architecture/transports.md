# Server URL and request routing

The VS Code setting `zombiecoder.mission-barisal.serverUrl` is the only server endpoint used by this extension. The setting must contain an explicit `http://` or `https://` URL. There is no hardcoded host, automatic loopback/UDS discovery, second MCP URL, or offline fallback.

Model, chat, and model-metadata discovery requests are derived from that configured URL. Optional MCP requests use its `/mcp` endpoint. The extension does not register workspace paths with the backend or send workspace/session fields outside standard chat messages. A failed connection is reported against the configured URL and is never retried against a different host. Streaming uses HTTP(S) with server-sent events (SSE) when the server supports it; SSE is a response format, not a separate server endpoint.

HTTPS/TLS uses Node/VS Code's standard TLS handling. Any required proxy must be configured in the environment hosting VS Code; the extension does not silently switch transports or hosts.

## URL normalization

The extension appends compatible API paths to the configured base URL. A trailing slash is removed; a final `/v1` or `/openai/v1` is stripped for model/chat API paths and MCP requests retain the explicitly configured path. Enter the server's base URL in VS Code Settings and verify the resulting endpoint according to the server's API documentation.

## MCP

MCP `tools/list` and `tools/call` requests use the configured server URL plus `/mcp`. MCP is not configured through a separate URL, and there is no silent transport or host fallback.

## Connection failures

If the setting is empty or invalid, no server requests are made. If the configured endpoint is unreachable or rejects a request, the error is exposed in the extension's output/status UI. Correct the URL or availability of that server in VS Code Settings.
