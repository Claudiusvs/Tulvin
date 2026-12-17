/**
 * triage-gate.ts — deterministic backstop for the triage fast path.
 *
 * The triage classifier runs with no tools. When it decides a message is
 * trivial it writes the reply itself, and the tool-equipped agent never runs.
 * If a short follow-up such as "still running?" is classed as trivial, a model
 * with no tools would have to invent a status. The classifier prompt forbids
 * that, but a prompt relies on the model obeying.
 *
 * This predicate recognises live-state questions in code, so the fast path is
 * escalated whatever the classifier says. It favours precision: a false
 * positive costs one full-agent turn; a false negative is a confident,
 * invented answer. Social openers ("how are you", "how's it going") do not match.
 */

const LIVE_STATE_PATTERNS: readonly RegExp[] = [
  // "still retrieving / running / deploying …"
  /\bstill\s+[a-z]+ing\b/,
  // "is it done", "is the backfill running", "are they finished"
  /\b(is|are)\b[^?]*\b(done|finished|ready|running|live|deployed|complete|completed|up)\b/,
  // "did it finish", "did you send X", "has it completed", "have you run X"
  /\b(did|has|have)\b[^?]*\b(finish|finished|complete|completed|run|ran|deploy|deployed|succeed|succeeded|fail|failed|send|sent|save|saved|push|pushed|commit|committed|work|worked|start|started)\b/,
  // "done yet", "finished now", "ready already"
  /\b(done|finished|ready|complete[d]?)\s+(yet|now|already)\b/,
  // "what's the status / progress / state"
  /\bwhat('?s|\s+is)\b[^?]*\b(status|progress|state)\b/,
  // "are you actually working on it", "are you just saying so"
  /\bare\s+you\b[^?]*\b(actually\s+)?(working|doing\s+(it|that|anything|the|so))\b/,
  /\bjust\s+saying\s+(you|it|that|so)\b/,
  // "any update", "update on the deploy"
  /\b(any\s+updates?\b|update\s+on\b)/,
  // "how far along", "how much longer/left"
  /\bhow\s+(far\s+along|much\s+(longer|left))\b/,
  // "how's the build coming along" (not bare "how's it going")
  /\bhow('?s|\s+is|\s+are)\b[^?]*\b(coming\s+along|coming|progressing|going\s+with)\b/,
];

/** True when the message asks about the live state of a task, process or action. */
export function looksLikeLiveStateQuestion(text: string): boolean {
  if (!text) return false;
  const t = text.toLowerCase();
  return LIVE_STATE_PATTERNS.some((re) => re.test(t));
}
