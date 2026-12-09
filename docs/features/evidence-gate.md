# Evidence Gate

The Evidence Gate is ZombieCoder's **advisory response proof-checker**
(implementation: `src/mission/evidenceGate.ts`). It reviews the text of an
assistant response after it has streamed and logs whether claims carry evidence
markers. It is **log-only**: it never buffers, delays, replaces, withholds, or
rewrites model output.

## Why it exists

ZombieCoder's core rule is: *"First Evidence, Then Conclusion. First Truth,
Then Confidence."* An assistant that claims "I fixed the bug" without showing
the fix is not useful. The gate records unsupported claims in the output log so
the operator can see them; the user still receives the full response.

## How it works

1. `GatedStreamReporter` forwards every text part to the user immediately while
   collecting the response text for a final check. Thinking parts, tool calls,
   and usage are forwarded immediately as well.
2. When the stream completes, `flush()` evaluates the collected text and writes
   one advisory log line: `Evidence check: PASSED (...)` or
   `Evidence check: UNVERIFIED (...); streamed response was preserved.`
3. Evidence markers include file paths and `file:line` references, backticked
   code or symbols, test output, error messages, verbatim quotes, and numbers.
4. Claim markers include English completed-action claims and Bengali forms such
   as `ঠিক করেছি`, `করে দিয়েছি`, `পরিবর্তন করেছি`, and `যোগ করেছি`.

## Verdicts

| Response type | Verdict | Effect on the response |
| --- | --- | --- |
| Explanatory / conversational, no claim | not flagged | none |
| Claim + evidence marker | not flagged | none |
| Claim + no evidence marker | UNVERIFIED | log entry only |
| Response states it lacks proof | not flagged | none |
| Empty or trivial text | not flagged | none |

`UNVERIFIED` is not a block. The response has already streamed unchanged; the
verdict only explains why the gate flagged it in the log.

## Streaming contract

- `reportText` forwards to the inner reporter immediately.
- `reportThinking`, `reportThinkingDone`, `reportToolCall`, and `reportUsage`
  forward immediately.
- `flush()` only logs; it does not emit, replace, or retract a message.
- There is no truth-message substitution path in the current implementation.

## History

The original gate blocked every response that lacked evidence markers and
replaced it with a truth message, which produced the reported "context empty"
bug. Claim scoping fixed the worst part; the contract is now explicitly
advisory log-only. Older documentation described a "Blocked" result and a truth
message that no longer exist and has been rewritten to match the code.

## Interaction with the empty-response retry

When the model returns nothing at all, the request handler retries once
**without tools** before showing a diagnostic. The Evidence Gate never sees an
empty stream; it only evaluates text that was actually streamed.

## Verification

`src/mission/__tests__/evidenceGate.test.ts` covers claim/evidence/truth cases,
including Bengali claims. `src/chat/__tests__/responseStreamer.test.ts` covers
the terminal finish/refusal notes. Live behavior against a configured
inference server is `NOT_TESTED`.
