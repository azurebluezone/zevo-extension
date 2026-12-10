# Configuration

All settings use the `zombiecoder.mission-barisal` prefix. Open VS Code Settings and search for **ZombieCoder**, or edit `settings.json`.

## Connection

| Setting | Default | Description |
|---|---:|---|
| `serverUrl` | empty | Required `http://` or `https://` URL of the OpenAI-compatible inference server. This is the only server URL used by the extension. |
| `apiKey` | empty | Authentication key. Prefer the Configure Server command; secrets are stored in VS Code SecretStorage. Do not include a `Bearer ` prefix. |
| `requestTimeout` | `300000` | Request timeout in milliseconds. |

No default server, alternate URL, local socket probe, or Ollama fallback is used. An empty or invalid `serverUrl` prevents requests and prompts the user to configure the setting.

## Models and requests

| Setting | Default | Description |
|---|---:|---|
| `defaultMaxTokens` | `32768` | Fallback context window when the server reports none. |
| `defaultMaxOutputTokens` | `4096` | Default maximum output tokens. |
| `modelContextWindows` | `{}` | Per-model context-window overrides; supports `*` wildcard matching. |
| `enableImageInput` | `true` | Forward image parts for supported models. |
| `enableToolCalling` | `true` | Allow Copilot tools for compatible models. |
| `autoAgentPhase` | `true` | Switch Vampire (read-only plan) and Zombie (build) automatically per request. A prompt that asks for a change runs in build with the full tool catalog; a read-only question runs in plan with read/search tools. Disable to keep every request in plan unless a phase is pinned. |
| `enableBuiltinTools` | `true` | Offer the extension's own tools (batch read, list, grep, write, patch, run shell) and execute them inside the extension, so build work does not depend on the host offering write or terminal tools. Requires a trusted workspace; plan phase never gets write, patch or shell. |
| `parallelToolCalling` | `true` | Allow multiple tool calls in parallel. |
| `agentTemperature` | `0` | Sampling temperature for tool-calling requests when no request-specific value is provided. |
| `extraModelOptions` | `{}` | Parameters merged into each chat-completion request. |
| `perModelOptions` | `{}` | Parameters by exact model ID or wildcard. |
| `verboseLogging` | `false` | Log full request bodies; may expose conversation content in the Output panel. |

Sampling merge order (lowest to highest): `extraModelOptions`, matching `perModelOptions`, then request-specific options from Copilot.

## Inline completions (experimental)

| Setting | Default | Description |
|---|---:|---|
| `enableInlineCompletion` | `false` | Enable standalone server-backed ghost-text completions. |
| `inlineCompletionModel` | empty | Model ID; blank uses the first model returned by the configured server. |
| `inlineCompletionMaxTokens` | `256` | Maximum generated tokens per completion. |
| `inlineCompletionDebounce` | `300` | Delay in milliseconds after typing. |
| `inlineCompletionTimeout` | `3000` | Per-request timeout in milliseconds. |
| `inlineCompletionMaxPrefixChars` | `4000` | Maximum text before the cursor sent as context. |
| `inlineCompletionMaxSuffixChars` | `1000` | Maximum text after the cursor sent as context. |

## Example

Replace the example host with the endpoint you operate:

```jsonc
{
  "zombiecoder.mission-barisal.serverUrl": "https://inference.example.org",
  "zombiecoder.mission-barisal.requestTimeout": 300000,
  "zombiecoder.mission-barisal.enableToolCalling": true
}
```
