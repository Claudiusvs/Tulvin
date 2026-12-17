/**
 * corrections.ts — notice when the person corrects the assistant, and stage it
 * in the mistakes ledger for mistake-escalation to count.
 *
 * Detection is a handful of high-signal phrasings ("that's wrong", "didn't we
 * already…", "don't … instead"), one signature per message. Each hit becomes a
 * ledger entry headed `## YYYY-MM-DD · Auto-captured correction: <signature>`;
 * the Lesson and Prevention are left for the person (or a later pass) to fill.
 * Entries are appended; a session marker keeps one session's repeats from
 * being staged twice.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface CorrectionPattern {
  name: string;
  regex: RegExp;
}

export const CORRECTION_PATTERNS: CorrectionPattern[] = [
  { name: 'explicit-correction-marker', regex: /\bcorrection:\s+/i },
  { name: 'thats-wrong', regex: /\b(no|wait|actually|stop)\b[^.!?\n]*?\b(that'?s wrong|that'?s not right|incorrect|mistake|that'?s a mistake)\b/i },
  { name: 'dont-do-X-instead-do-Y', regex: /\bdon'?t\s+(do|write|use|implement|run|call|invoke)\b[^.!?\n]*?\binstead\b/i },
  { name: 'didnt-we-already', regex: /\bdidn'?t\s+we\s+(already|previously)\b/i },
  { name: 'you-overstated', regex: /\b(you|claude|agent)\b[^.!?\n]*?\b(overstat|wrong about|fabricat|hallucinat|made up|invented)\b/i },
  { name: 'are-you-sure', regex: /\b(are\s+you\s+sure|please\s+(verify|double[- ]check))\b/i },
];

export interface Correction {
  signature: string;
  matched: string;
  evidence: string;
}

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length <= n ? t : t.slice(0, n - 1) + '…';
};

/** The first correction pattern a message matches, if any. */
export function detectCorrection(message: string): Correction | null {
  for (const p of CORRECTION_PATTERNS) {
    const m = message.match(p.regex);
    if (m) return { signature: p.name, matched: m[0], evidence: clip(message, 240) };
  }
  return null;
}

/** Ledger entry text, in the format mistake-escalation parses. */
export function formatCorrection(c: Correction, sessionId: string, surface: string, context: string, date: string): string {
  return `## ${date} · Auto-captured correction: ${c.signature}

**Lesson.** TODO — extract the lesson from this correction. (Auto-captured from ${surface}, pattern \`${c.signature}\` matching \`${clip(c.matched, 80)}\`. Session: \`${sessionId}\`.)

**Context.** ${context ? clip(context, 240) : '(no preceding assistant message captured)'}

**Evidence.** ${c.evidence}

**Prevention.** TODO — if this pattern recurs 5+ times, mistake-escalation promotes it to a skill-repair proposal.

---

`;
}

/**
 * Stage a correction in the ledger, at most once per (session, signature).
 * Returns true when an entry was written.
 */
export function stageCorrection(
  ledger: string,
  c: Correction,
  sessionId: string,
  surface: string,
  context = '',
  now: Date = new Date(),
): boolean {
  const marker = `<!-- loops-correction ${sessionId.replace(/[^A-Za-z0-9._:-]/g, '')} ${c.signature} -->`;
  const text = existsSync(ledger) ? readFileSync(ledger, 'utf-8') : '';
  if (text.includes(marker)) return false;
  mkdirSync(dirname(ledger), { recursive: true });
  if (!text) writeFileSync(ledger, '# Mistakes ledger\n\nLessons worth not repeating. Auto-captured entries need a lesson written in.\n\n---\n\n');
  appendFileSync(ledger, `${marker}\n${formatCorrection(c, sessionId, surface, context, now.toISOString().slice(0, 10))}`);
  return true;
}
