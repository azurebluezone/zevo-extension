# Provider and request behavior

ZombieCoder is the VS Code product and client-side agent layer. It calls the OpenAI-compatible inference backend selected by the user in `zombiecoder.mission-barisal.serverUrl`; Mission Barisal can serve in that backend role. ZombieCoder owns the planner/executor interaction exposed through VS Code tools, the Bengali-first persona, prompt sanitation, local SSOT/syllabus/memory/watchdog, and response evidence checks. It does not contain an endpoint fallback chain or automatically select another host.

## Request handling

- An empty or invalid URL blocks requests and prompts the user to configure it.
- Standard OpenAI-compatible messages carry a bounded system prompt with the ZombieCoder persona and extension-owned workspace context. No custom `workspace` or `session_id` chat fields are sent.
- A connection or HTTP error is reported against the configured endpoint; the extension does not redirect to localhost, another provider, UDS, or Ollama.
- Chat streaming uses the configured server's HTTP(S) chat completion endpoint. SSE is a response format supported by the server, not an alternate endpoint.
- When tool calling produces an empty response, the extension may retry that same configured endpoint once without tools before reporting a diagnostic.
