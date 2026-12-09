# Troubleshooting

## Model does not appear

1. Set `zombiecoder.mission-barisal.serverUrl` in VS Code Settings to the explicit HTTP(S) base URL of your OpenAI-compatible server.
2. Verify that server's model endpoint is reachable from the VS Code extension host and returns a compatible model list.
3. If authentication is required, configure the API key using the Configure Server command.
4. Run **Test Server Connection**, then **Refresh Models**.
5. Inspect the **ZombieCoder** Output channel.

The extension does not supply a default URL or try another host. A connection error is for the configured URL only. The ZombieCoder extension manages local SSOT, syllabus, memory, persona, and response checks; Mission Barisal, if used, is the configured backend.

## Connection refused, timeout or TLS error

- Confirm hostname, port, scheme (`http` versus `https`) and any server-specific base path in Settings.
- Check the endpoint from the same machine/environment where VS Code runs.
- Verify firewall, certificate trust and server availability.
- The Reset Extension State + Reconnect command clears extension caches only; it does not stop or restart the inference server.

## Authentication failure

Use the Configure Server command to store the key in VS Code SecretStorage. Enter the key without the `Bearer ` prefix unless the backend requires a custom authorization scheme.

## Empty response or tool calls not executed

- Check model/server compatibility with OpenAI-compatible tool calling.
- Temporarily disable `enableToolCalling` to determine whether the server supports basic chat.
- Reduce the context budget or disable parallel calls if the backend struggles with large requests.

## Privacy and diagnostics

`verboseLogging` may write request bodies, including conversation content, to the Output channel. Leave it disabled unless diagnosing an issue.
