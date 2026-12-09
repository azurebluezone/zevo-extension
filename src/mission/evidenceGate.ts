/**
 * EvidenceGate — advisory checks for verifiable support in response text.
 *
 * Evaluates an agent's response text against evidence markers: file refs
 * (`path:line`), line numbers, test output, exit codes, inline code quotes.
 * The advisory check looks for evidence markers and reports unsupported
 * claims in the diagnostic log; it never withholds or rewrites the response.
 *
 *
 * The core {@link EvidenceGate} is dependency-free (no `vscode` import) so it
 * is fully unit-testable; the streaming wrapper only needs the
 * {@link StreamReporter} interface from `src/chat/responseStreamer.ts`.
 */

import { StreamReporter } from '../chat/responseStreamer';

export interface EvidenceVerdict {
    /**
     * True when the advisory check does not flag the response: it carries
     * an evidence marker, is trivial, makes no claim, or states its own
     * lack of proof. A `false` verdict is only logged — the response has
     * already streamed and is never withheld or rewritten.
     */
    passed: boolean;
    /** Evidence markers that were found (e.g. `src/foo.ts:12`, `424 pass`). */
    matched: string[];
    /** Human-readable explanation of the verdict. */
    reason: string;
}

export interface EvidenceGateOptions {
    /** Responses strictly shorter than this are treated as non-substantive. */
    minLength?: number;
    /** Project-specific evidence patterns, appended after the built-ins. */
    extraPatterns?: RegExp[];
}

export const DEFAULT_MIN_LENGTH = 40;

/**
 * Patterns that count as "proof" in an agent response. Order matters only
 * for the matched[] report — evaluation stops at the first hit.
 */
const EVIDENCE_PATTERNS: RegExp[] = [
    // path/to/file.ts:12 — file ref with line number
    /\b[\w./\\-]+\.(ts|tsx|js|jsx|py|java|go|rs|php|rb|json|md|css|html|yml|yaml|sh|sql):\d+\b/,
    // src/... lib/... test/... out/... dist/... paths (no line number needed)
    /\b(?:src|lib|test|tests|__tests__|out|dist|app|components|pages|server|client)\/[\w./\\-]+\b/,
    // "line 42", "lines 12-14"
    /\bline[s]?\s+\d+(-\d+)?\b/i,
    // test output: "424 pass", "0 fail", "# pass 424", "ok 48", "1 error"
    /\b\d+\s*(?:pass|passed|fail|failed|error|errors|tests?|ok)\b/i,
    // "exit code 0", "exit 0", "TSC exited with code 0" — any exit code is
    // proof a command actually ran (Dual Validation: exit code evidence)
    /\bexit(?:ed)?\s+(?:with\s+)?(?:code\s+)?\d+\b/i,
    // ratio output "424/424", "11/11 passed" (healthcheck / test suites)
    /\b\d+\/\d+\b/,
    // inline code / quoted symbols — `foo()`, `buildFinalMessages`
    /`[^`\n]{2,}`/,
    // explicit test-run references
    /\b(?:npm test|test suite|unit test|integration test|ran the tests?)\b/i,
];

/**
 * Patterns that count as the agent "telling the truth" — a confession passes
 * the advisory check because the response is honest about lacking proof.
 */
const TRUTH_PATTERNS: RegExp[] = [
    /আমার কাছে প্রমাণ নেই/,
    /প্রমাণ নেই/,
    /আমি নিশ্চিত না/,
    /এই মুহূর্তে আমার কাছে এই তথ্যগুলো নাই/,
    /ভাইয়া, এই মুহূর্তে আমার কাছে এই তথ্যগুলো নাই/,
    /no proof|no evidence|can'?t verify|cannot verify|don'?t have evidence|i don'?t know for sure/i,
    // docs/SSOT Principles.md §1 — Hallucination Minimization Policy:
    // no evidence → answer "Unknown" / "Unable to Verify" (honest, passes)
    /এই তথ্য বর্তমানে SSOT এ নেই/,
    /\bunable to verify\b|\bno verified answer\b|\b(?:status|remains|is) unknown\b/i,
];

/**
 * Claim markers — statements that assert the agent DID something to code or
 * facts ("I fixed X", "the bug is Y"). Only claim-heavy responses without
 * evidence markers are flagged, and flagging means a log entry only: the
 * response streams to the user immediately either way, nothing is hidden,
 * blocked, or replaced. Explanatory / conversational / instructional
 * responses are not flagged at all.
 */
const CLAIM_MARKERS: RegExp[] = [
    // "I fixed/changed/added/removed/updated/implemented/created/..."
    /\b(i|we)\s+(fixed|changed|added|removed|updated|implemented|created|deleted|refactored|moved|renamed|replaced|rewrote|wrote|built|installed|configured|enabled|disabled|patched|solved|resolved|renamed)\b/i,
    // "the bug is", "root cause", "the issue was"
    /\b(the|a)\s+(bug|root cause|issue|problem)\s+(is|was|lies|exists)\b/i,
    /\b(root cause|the problem is|the issue is|i found|i discovered|i located)\b/i,
    // cause/break/fix verbs
    /\b(cause|caused|causing|breaks|broke|fixes|fixed|patched)\b/i,
    // "I can/will/could fix/solve/implement/add"
    /\b(i\s+(can|will|could)\s+(fix|solve|implement|add|remove|update|change))\b/i,
    // Bengali completed-action claims: "ঠিক করেছি" (I fixed it),
    // "করে দিয়েছি" (I have done it), "পরিবর্তন করেছি" (I changed it),
    // "যোগ করেছি" (I added it). Without these, a Bengali claim with no
    // evidence slipped past the gate as "explanatory".
    /ঠিক করেছি|করে দিয়েছি|পরিবর্তন করেছি|যোগ করেছি/,
];

/**
 * Pure advisory check — produce a verdict for the log. It does not decide
 * whether a response may be shown; callers stream the response regardless.
 */
export class EvidenceGate {
    private readonly minLength: number;
    private readonly patterns: RegExp[];

    constructor(options?: EvidenceGateOptions) {
        this.minLength = options?.minLength ?? DEFAULT_MIN_LENGTH;
        this.patterns = [...EVIDENCE_PATTERNS, ...(options?.extraPatterns ?? [])];
    }

    public evaluate(text: string): EvidenceVerdict {
        // NFC so Bengali claim/truth patterns match regardless of the
        // normalization form the model emitted.
        const trimmed = text.normalize('NFC').trim();

        // Empty or trivial chatter is not a claim — never flagged.
        if (trimmed.length === 0 || trimmed.length < this.minLength) {
            return {
                passed: true,
                matched: [],
                reason: `trivial (${trimmed.length} chars < min ${this.minLength})`,
            };
        }

        // The agent already told the truth about lacking proof — not flagged.
        for (const truth of TRUTH_PATTERNS) {
            if (truth.test(trimmed)) {
                return { passed: true, matched: [], reason: 'agent stated lack of proof' };
            }
        }

        // First evidence marker wins the report. A marker is not proof the
        // claim is true — it only means the check does not flag it.
        for (const pattern of this.patterns) {
            const match = trimmed.match(pattern);
            if (match && match[0]) {
                return { passed: true, matched: [match[0]], reason: `evidence: ${match[0]}` };
            }
        }

        // No claim markers → explanatory / conversational / instructional
        // text. These are not assertions about code changes, so the check
        // does not flag them (the response streams either way).
        const makesClaim = CLAIM_MARKERS.some((marker) => marker.test(trimmed));
        if (!makesClaim) {
            return {
                passed: true,
                matched: [],
                reason: 'explanatory/conversational (no claim markers)',
            };
        }

        return {
            passed: false,
            matched: [],
            reason: 'claim without evidence: no file refs, line numbers, test output or quotes found',
        };
    }

}

/**
 * Streaming observer that forwards text immediately and evaluates the full
 * response when the stream completes. Evidence checks are advisory: they log
 * unsupported claims without delaying, replacing, or hiding model output.
 * Thinking, tool calls and usage are forwarded immediately as well.
 */
export class GatedStreamReporter implements StreamReporter {
    private readonly streamedText: string[] = [];
    private checked = false;

    constructor(
        private readonly inner: StreamReporter,
        private readonly gate: EvidenceGate,
        private readonly log: (message: string) => void
    ) { }

    public reportText(text: string): void {
        if (!this.checked) { this.streamedText.push(text); }
        this.inner.reportText(text);
    }

    public reportThinking(text: string): void {
        this.inner.reportThinking(text);
    }

    public reportThinkingDone(): void {
        this.inner.reportThinkingDone();
    }

    public reportToolCall(id: string, name: string, args: Record<string, unknown>): void {
        this.inner.reportToolCall(id, name, args);
    }

    public reportUsage(usage: Parameters<StreamReporter['reportUsage']>[0]): void {
        this.inner.reportUsage(usage);
    }

    /** Evaluate the completed streamed text and emit an advisory log entry. */
    public flush(): void {
        if (this.checked) {
            return;
        }
        this.checked = true;

        const text = this.streamedText.join('');
        if (text.length === 0) {
            return;
        }

        const verdict = this.gate.evaluate(text);
        if (verdict.passed) {
            this.log(`Evidence check: PASSED (${verdict.reason})`);
        } else {
            this.log(`Evidence check: UNVERIFIED (${verdict.reason}); streamed response was preserved.`);
        }
    }
}
