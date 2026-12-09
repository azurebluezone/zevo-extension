# Architecture overview

The ZombieCoder extension registers a VS Code language-model provider. Model listing, chat, model metadata probes, and optional MCP requests use only the user-configured `zombiecoder.mission-barisal.serverUrl` endpoint. Mission Barisal may be deployed as the OpenAI-compatible backend, but the extension retains the product identity and owns local project context, persona, sanitation, memory and advisory log-only response checks (response text is never buffered, withheld, or rewritten).

```text
VS Code / Copilot Chat
        │
        ▼
Language-model provider → request conversion / token budget → HTTP(S) client
        │
        └── only the endpoint configured in VS Code Settings

ZombieCoder extension modules → local workspace SSOT / syllabus / memory
                    │
                    └── bounded context in standard OpenAI chat messages
```

## Main modules

| Module | Responsibility |
|---|---|
| `src/extension.ts` | Activation and VS Code provider/command registration. |
| `src/provider/` | Provider lifecycle, configuration, model catalog, secrets and request handling. |
| `src/api/` | OpenAI-compatible model, chat and completion requests. |
| `src/chat/` | Message conversion, token budgeting, streaming and tool-call repair. |
| `src/mission/` | Workspace context, MCP HTTP calls, memory and evidence/prompt helpers. |
| `src/status/` | Status bar and connection information. |
| `src/commands/` | Configure, refresh and reset commands. |

An empty/invalid URL does not select a fallback server. See [Server URL routing](transports.md).
