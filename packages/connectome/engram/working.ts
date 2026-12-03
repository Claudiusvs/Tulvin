/**
 * Working Engram API.
 *
 * Wraps the Storage layer for Baddeley & Hitch (1974) working memory.
 * Capacity is enforced at the Storage layer (Cowan 2001 ≤4 chunks per
 * session); this API just exposes session-scoped CRUD + pruning.
 *
 * Methods:
 *   add()              — full-write (Cowan-bounded; lowest-activation eviction)
 *   addBasic()         — cheap-write fast path (zero LLM)
 *   findInSession()    — list active Working engrams in a session
 *   prune()            — remove expired Working engrams (or all in a session)
 *   bind()             — append IDs to an existing Working engram's binding_refs
 *
 * Note on consolidate(): direct Working → LTM promotion is not implemented.
 * Working engrams bind references to long-term engrams and are cleared per
 * session; durable knowledge arrives through the cross-type transitions.
 */

import type { Storage, WriteResult, WriteEngramOptions } from '../storage';
import {
  createBaseEngram,
  type WorkingEngram,
  type WorkingContent,
  type EngramBase,
  type SourceProvenance,
  isWorking,
} from '../types';

export interface WorkingAddInput {
  session_id: string;
  content: string;
  consolidation_score?: number;        // defaults to 0
  expires_at?: number;                 // defaults to now + 1 hour
  binding_refs?: string[];
  source_provenance: SourceProvenance;
  base?: Partial<EngramBase>;
}

export class WorkingApi {
  constructor(private storage: Storage) {}

  async add(input: WorkingAddInput, options: WriteEngramOptions = {}): Promise<WriteResult> {
    return this.storage.writeEngram(this.build(input), options);
  }

  async addBasic(session_id: string, content: string, source_provenance: SourceProvenance): Promise<WriteResult> {
    return this.storage.writeEngram(this.build({ session_id, content, source_provenance }), {
      skipEmbedding: true,
    });
  }

  private build(input: WorkingAddInput): WorkingEngram {
    const now = Date.now();
    const wmContent: WorkingContent = {
      session_id: input.session_id,
      content: input.content,
      consolidation_score: input.consolidation_score ?? 0,
      expires_at: input.expires_at ?? now + 60 * 60 * 1000,
      binding_refs: input.binding_refs,
    };
    return {
      ...createBaseEngram('working', input.source_provenance, input.base),
      type: 'working',
      content: wmContent,
    };
  }

  /** All active (non-expired) Working engrams for a session. */
  findInSession(session_id: string, limit = 100): WorkingEngram[] {
    const now = Date.now();
    const rows = this.storage.sqlite.db
      .prepare(
        `SELECT * FROM engrams
         WHERE type = 'working' AND session_id = $s AND expires_at > $now
         ORDER BY activation_strength DESC LIMIT $limit`,
      )
      .all({ $s: session_id, $now: now, $limit: limit });
    return rows
      .map((row: any) => this.storage.sqlite.get(row.id))
      .filter((e: any): e is WorkingEngram => e !== null && isWorking(e));
  }

  /**
   * Drop expired Working engrams. If `session_id` is supplied, only that
   * session's expired entries are pruned. Returns the count removed.
   */
  prune(session_id?: string, asOf = Date.now()): number {
    const sql = session_id
      ? `DELETE FROM engrams WHERE type = 'working' AND session_id = $s AND expires_at <= $t`
      : `DELETE FROM engrams WHERE type = 'working' AND expires_at <= $t`;
    const params: Record<string, string | number | null> = { $t: asOf };
    if (session_id) params.$s = session_id;
    const r = this.storage.sqlite.db.prepare(sql).run(params);
    return Number(r.changes ?? 0);
  }

  /**
   * Append ids to an existing Working engram's binding_refs (Episodic
   * Buffer multimodal binding; Baddeley 2000). Returns the updated engram
   * or null if not found / not Working. Skips embedding (binding is a
   * structural change, not a semantic-content change).
   */
  async bind(workingId: string, refs: string[]): Promise<WorkingEngram | null> {
    const existing = this.storage.sqlite.get(workingId);
    if (!existing || !isWorking(existing)) return null;
    const merged = Array.from(new Set([...(existing.content.binding_refs ?? []), ...refs]));
    const updated: WorkingEngram = {
      ...existing,
      updated_at: Date.now(),
      content: { ...existing.content, binding_refs: merged },
    };
    await this.storage.writeEngram(updated, { skipEmbedding: true });
    return updated;
  }

  /**
   * Working → LTM promotion. Not implemented.
   * Throws explicitly so callers don't silently get unexpected behavior.
   */
  async consolidate(_workingId: string): Promise<never> {
    throw new Error('WorkingApi.consolidate is not implemented: Working engrams are cleared per session; use the cross-type transitions (e.g. consolidate) for durable memory');
  }
}
