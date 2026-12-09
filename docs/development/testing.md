# Testing

Tests are colocated with source files under `src/**/__tests__/*.test.ts`.

## Run checks

```bash
npm test
npm run test-compile
npm run lint
```

`npm test` compiles the test TypeScript project and runs Node's test runner. `npm run test-compile` checks production source only.

## Core behaviors

The suite covers API request construction, model parsing and context budgeting, streaming and tool-call handling, configuration validation, URL routing, MCP normalization, and status UI formatting. Transport tests use ephemeral local servers/sockets and verify that only an explicitly provided URL is selected.

Add tests beside the relevant module in `src/<area>/__tests__/<name>.test.ts`, using `node:test` and `node:assert/strict`.
