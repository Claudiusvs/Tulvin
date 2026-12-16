/**
 * harness.ts — the interactive harness: one message in, one reply out.
 *
 * Per message:
 *   1. drop bot messages and senders outside the allowlist
 *   2. handle control commands (/reset)
 *   3. optional triage: a trivial message is answered by the classifier;
 *      everything else goes on (see triage.ts and triage-gate.ts)
 *   4. route to the orchestrator seat; named seats become a delegation hint
 *   5. run the turn on the agent runtime, resuming the saved session; a fresh
 *      session gets the roster, the persona, the identity block and a replay of
 *      the recent transcript in its system prompt
 *   6. save the session id and transcript, and post the reply in chunks
 *
 * Turns in one conversation run one at a time, in arrival order.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { BandName, InteractiveConfig } from './config.js';
import { nextBand, type BandState } from './bands.js';
import type { AgentRunner } from './runner.js';
import { describeRoster, routeMessage, type Roster, type Seat } from './roster.js';
import type { SessionStore } from './session-store.js';
import { triageMessage, type Classifier, type TriageResult } from './triage.js';
import { chunkText, type ChatAdapter, type IncomingMessage } from './chat/adapter.js';

export interface HarnessDeps {
  config: Pick<InteractiveConfig, 'model' | 'bands' | 'allowedUserIds'>;
  roster: Roster;
  runner: AgentRunner;
  store: SessionStore;
  /** Present only when triage is enabled. */
  classifier?: Classifier;
  /** Where replies go. Without one, handleMessage just returns the reply. */
  adapter?: ChatAdapter;
  /** Identity block (Soma) for fresh sessions, already composed. */
  identityText?: string;
  /** Folder of per-seat persona files (`<seat id>.md`). */
  personaDir?: string;
  log?: (msg: string) => void;
}

export interface HandleOutcome {
  /** What happened: ignored, a control command, a triage answer or a full turn. */
  kind: 'ignored' | 'control' | 'trivial' | 'turn' | 'error';
  reply?: string;
  triage?: TriageResult;
  model?: string;
  seat?: string;
  resumed?: boolean;
}

const RESET_RE = /^\/reset\b/i;

export function buildSystemAppend(parts: {
  roster: Roster;
  seat: Seat;
  persona?: string;
  identityText?: string;
  replay?: string;
}): string {
  const blocks: string[] = [];
  const voice = parts.seat.voice ? ` Voice: ${parts.seat.voice}` : '';
  blocks.push(
    `You are ${parts.seat.name}, the orchestrator seat of ${parts.roster.tableName}, speaking with the user over chat.${voice}\n` +
      `Only you speak to the user. Delegate to the other seats and their specialists when their role fits, ` +
      `and report their results back yourself.`,
  );
  blocks.push(describeRoster(parts.roster));
  if (parts.persona) blocks.push(`<persona seat="${parts.seat.id}">\n${parts.persona.trim()}\n</persona>`);
  if (parts.identityText) blocks.push(parts.identityText.trim());
  else blocks.push('If the Tulvin memory tools are available, call load_identity before your first answer.');
  if (parts.replay) blocks.push(parts.replay);
  return blocks.join('\n\n');
}

export function buildTurnContent(text: string, mentioned: Seat[]): string {
  if (mentioned.length === 0) return text;
  const names = mentioned.map((s) => `${s.name} (seat "${s.id}", role ${s.role})`).join(', ');
  return `<routing-hint>The user named: ${names}. Delegate to them if it fits.</routing-hint>\n\n${text}`;
}

export function createInteractiveHarness(deps: HarnessDeps) {
  const log = deps.log ?? (() => {});
  const bandStates = new Map<string, BandState>();
  const queues = new Map<string, Promise<unknown>>();
  const allow = new Set(deps.config.allowedUserIds);

  function personaFor(seat: Seat): string | undefined {
    if (!deps.personaDir) return undefined;
    const file = path.join(deps.personaDir, `${seat.id}.md`);
    try {
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
    } catch {
      return undefined;
    }
  }

  function modelFor(seat: Seat, key: string, recommended: BandName | undefined): string {
    if (recommended) {
      const prev = bandStates.get(key) ?? { current: 'standard' as BandName, pending: null };
      const { state } = nextBand(prev, recommended);
      bandStates.set(key, state);
      return deps.config.bands[state.current];
    }
    const current = bandStates.get(key)?.current;
    if (current) return deps.config.bands[current];
    return seat.model && seat.model !== 'inherit' ? seat.model : deps.config.model;
  }

  async function reply(key: string, text: string): Promise<void> {
    if (!deps.adapter) return;
    for (const chunk of chunkText(text, deps.adapter.maxMessageChars ?? 0)) {
      await deps.adapter.send(key, chunk);
    }
  }

  async function handleOne(msg: IncomingMessage): Promise<HandleOutcome> {
    if (msg.fromBot) return { kind: 'ignored' };
    if (allow.size > 0 && !allow.has(msg.userId)) {
      log(`ignored message from user ${msg.userId} (not in allowlist)`);
      return { kind: 'ignored' };
    }
    const key = msg.conversationId;
    const text = msg.text.trim();
    if (!text) return { kind: 'ignored' };

    if (RESET_RE.test(text)) {
      deps.store.forget(key);
      bandStates.delete(key);
      const r = 'Started a new conversation. The transcript is kept for context.';
      await reply(key, r);
      return { kind: 'control', reply: r };
    }

    const route = routeMessage(deps.roster, text);
    let triage: TriageResult | undefined;
    if (deps.classifier) {
      triage = await triageMessage(deps.classifier, route.seat, text, deps.store.recent(key));
      log(`triage ${key}: ${triage.classification}${triage.reason ? ` (${triage.reason})` : ''}`);
      if (triage.classification === 'TRIVIAL' && triage.answer && route.mentioned.length === 0) {
        deps.store.append(key, 'user', text);
        deps.store.append(key, 'assistant', triage.answer);
        await reply(key, triage.answer);
        return { kind: 'trivial', reply: triage.answer, triage, seat: route.seat.id };
      }
    }

    const resume = deps.store.resumable(key);
    const model = modelFor(route.seat, key, triage?.band);
    const systemAppend = resume
      ? undefined
      : buildSystemAppend({
          roster: deps.roster,
          seat: route.seat,
          persona: personaFor(route.seat),
          identityText: deps.identityText,
          replay: deps.store.replayBlock(key, 8, { assistant: route.seat.name }),
        });

    deps.store.append(key, 'user', text);
    try {
      const result = await deps.runner.runTurn({
        content: buildTurnContent(text, route.mentioned),
        systemAppend,
        resume,
        model,
      });
      if (result.sessionId) deps.store.save(key, result.sessionId);
      const out = result.text || '(no reply)';
      deps.store.append(key, 'assistant', out);
      await reply(key, out);
      return { kind: 'turn', reply: out, triage, model, seat: route.seat.id, resumed: !!resume };
    } catch (err) {
      const r = `Something went wrong on my side: ${(err as Error).message}`;
      log(`turn failed in ${key}: ${(err as Error).stack ?? err}`);
      await reply(key, r);
      return { kind: 'error', reply: r, triage, model, seat: route.seat.id };
    }
  }

  return {
    /** Handle one message. Messages in one conversation are processed in order. */
    handleMessage(msg: IncomingMessage): Promise<HandleOutcome> {
      const prev = queues.get(msg.conversationId) ?? Promise.resolve();
      const next = prev.catch(() => {}).then(() => handleOne(msg));
      queues.set(msg.conversationId, next);
      return next;
    },
  };
}

export type InteractiveHarness = ReturnType<typeof createInteractiveHarness>;
