# Memory System: SSOT + Syllabus + Session Memory

The ZombieCoder extension maintains a **three-file local project context** so each request can carry consistent, bounded workspace information to the configured inference backend.

## The three files

| File                 | Purpose                                                        |
| -------------------- | -------------------------------------------------------------- |
| `.zombiecoder/SSOT.md` | **Single Source of Truth** — auto-detected project info, current state, verified facts. |
| `syllabus.md` (agent knowledge) | Rules, personas, provider configs, type-safety chain — the "law" every agent follows. |
| `memory.json` (session memory) | Per-conversation notes, session archives, previous context summaries. |

## Decision rule

> **আগে SSOT। তারপর Logic। তারপর Code।** — SSOT first, then logic, then code.

If information is missing from all three files, the agent must say
*"এই মুহূর্তে আমার কাছে এই তথ্যগুলো নাই"* (I don't have this information right
now) — and may use **web search** before ever guessing.

## What the extension does with memory

`src/mission/missionManager.ts` reads the local context and `src/mission/contextBuilder.ts` builds the system message for every request:

1. Reads `.zombiecoder/SSOT.md`.
2. Reads the local agent syllabus.
3. Reads recent local conversation memory.
4. Adds the workspace folder name and available configured-server MCP tools.
5. Bounds each section and prepends it as a standard OpenAI-compatible system message. Workspace/session data is not sent as custom API fields.

`src/mission/ssotManager.ts` scans the project and generates SSOT, `memoryManager.ts` stores bounded recent memory, and `workspaceWatcher.ts` refreshes local SSOT/footprint as the workspace changes. No server-side working directory is selected or registered.

## Bounded parameters

SSOT, Memory, and Syllabus are **bounded**: if an input falls outside them, the
agent answers "আমার কাছে প্রমাণ নেই" (I have no proof) instead of inventing data.
