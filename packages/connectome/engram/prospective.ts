/**
 * Prospective Engram API.
 *
 * Wraps the Storage layer for Einstein & McDaniel prospective memory:
 * future intentions with triggers (temporal | event-based).
 *
 * Methods:
 *   add()              — full-write
 *   addBasic()         — cheap-write fast path (zero LLM)
 *   check()            — return prospectives whose triggers fire for the
 *                        given context + current time
 *   surface()          — overdue + due-soon prospectives, ranked by urgency
 *   markStatus()       — update completion_status (pending → triggered →
 *                        completed | expired | cancelled)
 *
 * Note: complete()→Episodic conversion (the canonical Prospective→Episodic
 * transition once an action completes) is a cross-type transition.
 * markStatus('completed') here just updates the status; doesn't yet emit
 * the Episodic record.
 */

import type { Storage, WriteResult, WriteEngramOptions } from '../storage';
import {
  createBaseEngram,
  type ProspectiveEngram,
  type ProspectiveContent,
  type ProspectiveStatus,
  type TriggerKind,
  type EngramBase,
  type SourceProvenance,
  isProspective,
} from '../types';

export interface ProspectiveAddInput {
  trigger_pattern: string;
  trigger_kind: TriggerKind;
  intended_action: string;
  completion_criteria: string;
  trigger_time?: number;               // for temporal triggers
  trigger_context?: string;            // for event-based triggers
  completion_status?: ProspectiveStatus;  // defaults to 'pending'
  source_provenance: SourceProvenance;
  base?: Partial<EngramBase>;
}

export interface CheckHit {
  engram: ProspectiveEngram;
  reason: 'temporal' | 'event';
}

const TOKEN_RE = /[A-Za-z0-9]+/g;
function tokenize(text: string): string[] {
  return Array.from(text.toLowerCase().matchAll(TOKEN_RE), (m) => m[0]);
}

export class ProspectiveApi {
  constructor(private storage: Storage) {}

  async add(input: ProspectiveAddInput, options: WriteEngramOptions = {}): Promise<WriteResult> {
    return this.storage.writeEngram(this.build(input), options);
  }

  async addBasic(input: ProspectiveAddInput): Promise<WriteResult> {
    return this.storage.writeEngram(this.build(input), { skipEmbedding: true });
  }

  private build(input: ProspectiveAddInput): ProspectiveEngram {
    const content: ProspectiveContent = {
      trigger_pattern: input.trigger_pattern,
      trigger_kind: input.trigger_kind,
      trigger_time: input.trigger_time,
      trigger_context: input.trigger_context,
      intended_action: input.intended_action,
      completion_criteria: input.completion_criteria,
      completion_status: input.completion_status ?? 'pending',
    };
    return {
      ...createBaseEngram('prospective', input.source_provenance, input.base),
      type: 'prospective',
      content,
    };
  }

  /**
   * Return prospectives whose triggers fire for the given context + time.
   * For `temporal` triggers: trigger_time <= currentTime.
   * For `event` triggers: ≥1 non-trivial token shared between
   *                        trigger_pattern and the supplied context.
   * Only returns engrams with completion_status = 'pending'.
   */
  check(context: string, currentTime = Date.now()): CheckHit[] {
    const ctxTokens = new Set(tokenize(context).filter((t) => t.length >= 3));
    const all = this.storage.sqlite
      .listByType('prospective', 10_000)
      .filter(isProspective)
      .filter((e) => e.content.completion_status === 'pending');
    const hits: CheckHit[] = [];
    for (const engram of all) {
      if (engram.content.trigger_kind === 'temporal') {
        if (engram.content.trigger_time !== undefined && engram.content.trigger_time <= currentTime) {
          hits.push({ engram, reason: 'temporal' });
        }
      } else {
        // event-based: token-overlap match
        const triggerTokens = tokenize(engram.content.trigger_pattern).filter((t) => t.length >= 3);
        if (triggerTokens.some((t) => ctxTokens.has(t))) {
          hits.push({ engram, reason: 'event' });
        }
      }
    }
    return hits;
  }

  /**
   * Return prospectives that are overdue (temporal trigger fired, status
   * still 'pending') OR due within the next `dueSoonWindowMs` window.
   * Sorted by trigger_time ascending. Caller can use this to surface
   * intents in the active context.
   */
  surface(now = Date.now(), dueSoonWindowMs = 24 * 60 * 60 * 1000): ProspectiveEngram[] {
    const horizon = now + dueSoonWindowMs;
    const rows = this.storage.sqlite.db
      .prepare(
        `SELECT * FROM engrams
         WHERE type = 'prospective'
           AND completion_status = 'pending'
           AND trigger_time IS NOT NULL
           AND trigger_time <= $horizon
         ORDER BY trigger_time ASC`,
      )
      .all({ $horizon: horizon });
    return rows
      .map((row: any) => this.storage.sqlite.get(row.id))
      .filter((e: any): e is ProspectiveEngram => e !== null && isProspective(e));
  }

  /**
   * Update a Prospective engram's lifecycle status.
   * Note: 'completed' status here updates the field; the canonical
   * Prospective→Episodic *engram conversion* is a cross-type transition.
   */
  async markStatus(prospectiveId: string, status: ProspectiveStatus): Promise<ProspectiveEngram | null> {
    const existing = this.storage.sqlite.get(prospectiveId);
    if (!existing || !isProspective(existing)) return null;
    const updated: ProspectiveEngram = {
      ...existing,
      updated_at: Date.now(),
      content: { ...existing.content, completion_status: status },
    };
    await this.storage.writeEngram(updated, { skipEmbedding: true });
    return updated;
  }
}
