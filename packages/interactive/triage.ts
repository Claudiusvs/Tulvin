/**
 * triage.ts — optional fast path in front of the orchestrator.
 *
 * A small model with no tools classifies each message:
 *   TRIVIAL   self-contained chit-chat it can answer itself
 *   ROUTE     anything that needs memory, tools, live state or real work
 * and, for ROUTE, recommends a model band (fast / standard / deep).
 *
 * Any doubt escalates: an unparseable reply, an empty answer, or a message the
 * deterministic live-state gate flags (triage-gate.ts) all go to the orchestrator.
 */

import type { BandName } from './config.js';
import type { Seat } from './roster.js';
import { looksLikeLiveStateQuestion } from './triage-gate.js';

export interface TriageResult {
  classification: 'TRIVIAL' | 'ROUTE';
  band?: BandName;
  /** Set only for TRIVIAL. */
  answer?: string;
  /** Why the result was escalated, when it was. */
  reason?: string;
}

/** A classifier call: system prompt + user prompt in, raw text out. */
export type Classifier = (system: string, user: string) => Promise<string>;

export function buildTriageInstructions(seat: Seat): string {
  const voice = seat.voice ? `\nVoice: ${seat.voice}` : '';
  return `You are ${seat.name}, the orchestrator the user talks to.${voice}

Classify the user's message for routing. You have NO tools on this path.

- TRIVIAL: fully self-contained; answerable now, truthfully and completely, from this conversation and general knowledge. Greetings, small talk, opinion, jokes, simple timeless facts.
  NEVER TRIVIAL: any question about the live state of a task, job, deploy, build, file, the system or the outside world ("is it done", "did you send it", "what's the status", "still running?"), and anything that needs the user's notes or memory. You cannot see that state, so you must not answer it here.
- ROUTE: everything else.

For ROUTE, also pick a band:
- fast: a simple one-step ask or a short follow-up.
- standard: the default for real work.
- deep: long multi-source synthesis or very large inputs.

When unsure, choose ROUTE.

Reply in exactly this format:
CLASSIFICATION: <TRIVIAL | ROUTE>
BAND: <fast | standard | deep, only for ROUTE>
ANSWER: <only for TRIVIAL: your reply in your voice. Never claim a status, a count or an action you cannot verify.>`;
}

export function buildTriagePrompt(userText: string, recent: Array<{ role: 'user' | 'assistant'; text: string }> = []): string {
  const ctx = recent.length
    ? `Recent conversation (oldest first):\n${recent.map((e) => `${e.role}: ${e.text}`).join('\n')}\n\n`
    : '';
  return `${ctx}New message:\n"""\n${userText}\n"""`;
}

/** Pure parse of the classifier's reply, with the live-state gate applied. */
export function parseTriage(raw: string, userText: string): TriageResult {
  const cls = raw.match(/CLASSIFICATION:\s*(TRIVIAL|ROUTE)\b/i);
  const bandM = raw.match(/BAND:\s*(fast|standard|deep)\b/i);
  const band = bandM ? (bandM[1]!.toLowerCase() as BandName) : undefined;
  if (!cls) return { classification: 'ROUTE', band, reason: 'no-classification' };
  if (cls[1]!.toUpperCase() === 'ROUTE') return { classification: 'ROUTE', band };
  if (looksLikeLiveStateQuestion(userText)) {
    return { classification: 'ROUTE', band, reason: 'live-state-gate' };
  }
  const answer = raw.match(/ANSWER:\s*([\s\S]+?)\s*$/)?.[1]?.trim();
  if (!answer) return { classification: 'ROUTE', band, reason: 'empty-answer' };
  return { classification: 'TRIVIAL', answer };
}

export async function triageMessage(
  classify: Classifier,
  seat: Seat,
  userText: string,
  recent: Array<{ role: 'user' | 'assistant'; text: string }> = [],
): Promise<TriageResult> {
  // Gate first: a live-state question never needs a classifier round trip.
  if (looksLikeLiveStateQuestion(userText)) {
    return { classification: 'ROUTE', reason: 'live-state-gate' };
  }
  try {
    const raw = await classify(buildTriageInstructions(seat), buildTriagePrompt(userText, recent));
    return parseTriage(raw, userText);
  } catch (err) {
    return { classification: 'ROUTE', reason: `classifier-error: ${(err as Error).message}` };
  }
}

const MODEL_ALIASES: Record<string, string> = { haiku: 'claude-haiku-4-5' };

/**
 * Default classifier: one Messages API call through @anthropic-ai/sdk.
 * Needs ANTHROPIC_API_KEY in the environment.
 */
export function anthropicClassifier(model: string): Classifier {
  return async (system, user) => {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    const client = new Anthropic();
    const res = await client.messages.create({
      model: MODEL_ALIASES[model] ?? model,
      max_tokens: 1024,
      system,
      messages: [{ role: 'user', content: user }],
    });
    return res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  };
}
