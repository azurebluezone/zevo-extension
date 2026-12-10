/**
 * autoPhase — deterministic, prompt-driven phase selection.
 *
 * The user asked for automatic Vampire/Zombie switching instead of a
 * manual command: a request that asks for a change gets build (write/
 * shell tools offered), a request that only asks to explain, inspect or
 * report stays plan (read-only). This module is pure — no vscode import —
 * so the rule is unit-testable, and the same function decides both the
 * offered catalog and the dispatch gate for a request, so the two can
 * never disagree about the phase.
 *
 * Bias is deliberate: a build signal wins over a read signal in the same
 * sentence ("check and fix it" is build work), because withholding a
 * write tool the user asked for is the failure mode this module exists
 * to remove. Words that signal reading alone stay plan. An empty prompt
 * stays plan.
 */

import { AgentPhase } from './toolPolicy';

/**
 * English build verbs, matched on word boundaries (so `add` does not
 * fire inside `address`). Kept as one alternation for a single regex.
 */
const BUILD_SIGNAL_RE = new RegExp(
  '\\b(' +
    [
      'write', 'edit', 'create', 'add', 'remove', 'delete', 'rename',
      'move', 'refactor', 'fix', 'implement', 'apply', 'patch', 'insert',
      'replace', 'update', 'modify', 'change', 'run', 'execute', 'test',
      'build', 'compile', 'lint', 'install', 'deploy', 'commit', 'push',
      'migrate', 'generate', 'scaffold', 'save', 'format', 'setup',
      'configure', 'upgrade', 'bump', 'revert', 'merge', 'restart',
    ].join('|') +
    ')\\b',
  'i'
);

/**
 * Bengali build stems, matched as substrings because Bengali has no
 * ASCII word boundary: `লেখ` covers লেখো/লিখে/লেখা, `মুছ` covers মুছো/মুছে.
 * Bare `কর` is intentionally absent — it appears in read-only requests
 * too ("চেক কর" = check), so only change-shaped phrases are listed.
 */
const BUILD_SIGNAL_BENGALI: readonly string[] = [
  'লেখ', 'লিখ', 'তৈরি', 'বানাও', 'বানিয়ে', 'বানা', 'ঠিক কর', 'ফিক্স',
  'বদল', 'পরিবর্তন', 'এডিট', 'আপডেট', 'যোগ কর', 'সংযোজন', 'মুছ', 'ডিলিট',
  'সরাও', 'চালাও', 'রান কর', 'টেস্ট', 'ইনস্টল', 'ইন্সটল', 'ডিপ্লয়',
  'কমিট', 'পুশ', 'ইমপ্লিমেন্ট', 'অ্যাপ্লাই', 'এপ্লাই', 'করিয়ে', 'করে দে',
  'লাগাও', 'জেনারেট', 'স্ক্যাফোল্ড', 'রিফ্যাক্টর', 'মাইগ্রেট', 'সংশোধন',
];

/**
 * Explicit phase-switch phrases. A direct instruction ("switch to zombie
 * mode", "ভ্যাম্পায়ার মোডে যাও") must win over the generic verb scan:
 * without this, the phrase contains no build verb and every explicit
 * switch request silently stayed plan, so the user could not move the
 * agent between Vampire and Zombie at all.
 *
 * The phrase lists are substrings (Bengali has no ASCII word boundary)
 * and are matched case-insensitively after lowercasing.
 */
const EXPLICIT_PLAN_PHRASES: readonly string[] = [
  'vampire mode', 'vampire phase', 'plan mode', 'plan phase',
  'switch to vampire', 'switch to plan', 'go vampire', 'go plan',
  'enter vampire', 'enter plan', 'use vampire', 'use plan',
  'ভ্যাম্পায়ার মোড', 'ভ্যাম্পায়ার মুড', 'ভ্যাম্পায়ার ফেজ',
  'ভ্যাম্পায়ারে যাও', 'ভ্যাম্পায়ারে যাই', 'ভ্যাম্পায়ার কর',
  'প্ল্যান মোড', 'প্লান মোড', 'প্ল্যান ফেজ', 'প্লান ফেজ',
];

const EXPLICIT_BUILD_PHRASES: readonly string[] = [
  'zombie mode', 'zombie phase', 'build mode', 'build phase',
  'switch to zombie', 'switch to build', 'go zombie', 'go build',
  'enter zombie', 'enter build', 'use zombie', 'use build',
  'জম্বি মোড', 'জম্বি মুড', 'জম্বি ফেজ',
  'জম্বিতে যাও', 'জম্বিতে যাই', 'জম্বি কর',
  'বিল্ড মোড', 'বিল্ড ফেজ', 'বিল্ড মুড',
];

/**
 * Index of the last phrase mentioned, or -1. Taking the last mention
 * makes "জম্বি থেকে ভ্যাম্পায়ারে যাও" mean Vampire, not Zombie.
 */
function lastPhraseIndex(text: string, phrases: readonly string[]): number {
  let last = -1;
  for (const phrase of phrases) {
    const index = text.lastIndexOf(phrase);
    if (index > last) {
      last = index;
    }
  }
  return last;
}

/**
 * Which phase does this user prompt ask for?
 *
 * An explicit phase mention wins first, then build when the prompt
 * carries any build signal (English verb or Bengali stem), plan
 * otherwise. No model call, no randomness: the same prompt always
 * resolves to the same phase, so a tool-loop follow-up request keeps the
 * phase of the user turn that started it.
 */
export function classifyPromptPhase(prompt: string): AgentPhase {
  const text = (prompt ?? '').normalize('NFC').toLowerCase().trim();
  if (!text) {
    return 'plan';
  }
  const planAt = lastPhraseIndex(text, EXPLICIT_PLAN_PHRASES);
  const buildAt = lastPhraseIndex(text, EXPLICIT_BUILD_PHRASES);
  if (planAt !== -1 || buildAt !== -1) {
    return buildAt > planAt ? 'build' : 'plan';
  }
  for (const stem of BUILD_SIGNAL_BENGALI) {
    if (text.includes(stem)) {
      return 'build';
    }
  }
  return BUILD_SIGNAL_RE.test(text) ? 'build' : 'plan';
}
