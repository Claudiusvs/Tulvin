/**
 * Episodic Engram API.
 *
 * Wraps the unified Storage layer with leaf-episodic conveniences.
 * Tulving 1972 episodic memory — specific events at specific times,
 * autonoetic recall flavor.
 *
 * Methods:
 *   add()              — full-write with options (eager embedding default)
 *   addBasic()         — cheap-write fast path (zero LLM)
 *   search()           — KNN over text → top-k matching episodics
 *   timeline()         — query by event_time range
 *   recent()           — N most recently created episodics
 *   byParentGroup()    — episodics belonging to a Conway general_event
 */

import type { Storage, WriteResult, WriteEngramOptions } from '../storage';
import {
  createBaseEngram,
  type EpisodicEngram,
  type EpisodicContent,
  type EngramBase,
  type SourceProvenance,
  type RecollectionMode,
  isEpisodic,
} from '../types';

export interface EpisodicAddInput {
  description: string;
  source: string;
  event_time?: number;                 // defaults to now
  conversation_ref?: string;
  recollection_mode?: RecollectionMode;
  parent_group_id?: string;
  source_provenance: SourceProvenance;
  base?: Partial<EngramBase>;
}

export class EpisodicApi {
  constructor(private storage: Storage) {}

  /**
   * Full-fat write. Honors the storage layer's embedding mode (eager by
   * default → embedded synchronously + pattern-separation probe runs).
   */
  async add(input: EpisodicAddInput, options: WriteEngramOptions = {}): Promise<WriteResult> {
    const engram = this.build(input);
    return this.storage.writeEngram(engram, options);
  }

  /**
   * Cheap-write fast path. Skips embedding + pattern-separation. Pure
   * SQLite + Kuzu writes, zero LLM calls. Embedding can be backfilled
   * later via Storage.ensureEmbedding(). Spec acceptance criterion:
   * `< 50ms` per write.
   */
  async addBasic(description: string, source: string, source_provenance: SourceProvenance): Promise<WriteResult> {
    const engram = this.build({ description, source, source_provenance });
    return this.storage.writeEngram(engram, { skipEmbedding: true });
  }

  private build(input: EpisodicAddInput): EpisodicEngram {
    const content: EpisodicContent = {
      event_time: input.event_time ?? Date.now(),
      description: input.description,
      source: input.source,
      conversation_ref: input.conversation_ref,
      recollection_mode: input.recollection_mode,
      parent_group_id: input.parent_group_id,
    };
    return {
      ...createBaseEngram('episodic', input.source_provenance, input.base),
      type: 'episodic',
      content,
    };
  }

  /** KNN over text. Returns top-k episodics ranked by semantic similarity. */
  async search(query: string, k = 10): Promise<Array<{ engram: EpisodicEngram; distance: number }>> {
    const hits = await this.storage.knnEngrams(query, k * 3);
    return hits
      .filter((h) => isEpisodic(h.engram))
      .slice(0, k)
      .map((h) => ({ engram: h.engram as EpisodicEngram, distance: h.distance }));
  }

  /**
   * Episodics whose event_time falls in [from, to]. Returns most recent first.
   * `from` and `to` are Unix-ms; `to` defaults to now.
   */
  timeline(from: number, to = Date.now(), limit = 100): EpisodicEngram[] {
    const rows = this.storage.sqlite.db
      .prepare(
        `SELECT * FROM engrams
         WHERE type = 'episodic' AND event_time >= $from AND event_time <= $to
         ORDER BY event_time DESC LIMIT $limit`,
      )
      .all({ $from: from, $to: to, $limit: limit });
    return rows
      .map((row: any) => this.storage.sqlite.get(row.id))
      .filter((e: any): e is EpisodicEngram => e !== null && isEpisodic(e));
  }

  /** N most recently CREATED episodics (created_at desc). */
  recent(limit = 10): EpisodicEngram[] {
    const rows = this.storage.sqlite.listByType('episodic', limit);
    return rows.filter(isEpisodic);
  }

  /** Episodics belonging to a Conway general_event group via parent_group_id. */
  byParentGroup(groupId: string, limit = 100): EpisodicEngram[] {
    const rows = this.storage.sqlite.db
      .prepare(
        `SELECT * FROM engrams
         WHERE type = 'episodic' AND parent_group_id = $g
         ORDER BY event_time DESC LIMIT $limit`,
      )
      .all({ $g: groupId, $limit: limit });
    return rows
      .map((row: any) => this.storage.sqlite.get(row.id))
      .filter((e: any): e is EpisodicEngram => e !== null && isEpisodic(e));
  }
}
