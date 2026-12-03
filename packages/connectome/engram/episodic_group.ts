/**
 * EpisodicGroup Engram API.
 *
 * Wraps the Storage layer for the four upper tiers of Conway's (2005)
 * Self-Memory System hierarchy: general_event → lifetime_period → theme
 * → life_story. Leaf episodics use the regular EpisodicApi.
 *
 * Methods:
 *   add()              — full-write
 *   addBasic()         — cheap-write fast path (zero LLM)
 *   walkUp()           — leaf → enclosing groups, in tier order
 *   walkDown()         — group → all descendants
 *   byKind()           — list groups at a given Conway tier
 *   addEpisodicMember()  — link a leaf episodic into this group
 *   addGroupMember()     — link a lower-tier group into this group
 */

import type { Storage, WriteResult, WriteEngramOptions } from '../storage';
import {
  createBaseEngram,
  type EpisodicGroupEngram,
  type EpisodicGroupContent,
  type EpisodicGroupKind,
  type EngramBase,
  type SourceProvenance,
  isEpisodicGroup,
} from '../types';

export interface EpisodicGroupAddInput {
  kind: EpisodicGroupKind;
  title: string;
  description: string;
  member_engram_ids?: string[];
  parent_group_id?: string;
  time_range?: { start: number; end?: number };
  source_provenance: SourceProvenance;
  base?: Partial<EngramBase>;
}

export class EpisodicGroupApi {
  constructor(private storage: Storage) {}

  async add(input: EpisodicGroupAddInput, options: WriteEngramOptions = {}): Promise<WriteResult> {
    return this.storage.writeEngram(this.build(input), options);
  }

  async addBasic(input: EpisodicGroupAddInput): Promise<WriteResult> {
    return this.storage.writeEngram(this.build(input), { skipEmbedding: true });
  }

  private build(input: EpisodicGroupAddInput): EpisodicGroupEngram {
    const content: EpisodicGroupContent = {
      kind: input.kind,
      title: input.title,
      description: input.description,
      member_engram_ids: input.member_engram_ids ?? [],
      parent_group_id: input.parent_group_id,
      time_range: input.time_range,
    };
    return {
      ...createBaseEngram('episodic_group', input.source_provenance, input.base),
      type: 'episodic_group',
      content,
    };
  }

  /**
   * Walk upward from a leaf episodic through enclosing groups in Conway-tier
   * order (general_event → lifetime_period → theme → life_story).
   * Delegates to Kuzu.
   */
  walkUp(episodicId: string): Array<{ id: string; kind: string; title: string }> {
    return this.storage.kuzu.walkUp(episodicId);
  }

  /** Walk downward from a higher-tier group, returning descendants. */
  walkDown(groupId: string): { groups: string[]; episodics: string[] } {
    return this.storage.kuzu.walkDown(groupId);
  }

  /** List EpisodicGroup engrams at a given Conway tier. */
  byKind(kind: EpisodicGroupKind, limit = 100): EpisodicGroupEngram[] {
    const rows = this.storage.sqlite.db
      .prepare(
        `SELECT * FROM engrams
         WHERE type = 'episodic_group' AND group_kind = $k
         ORDER BY created_at DESC LIMIT $limit`,
      )
      .all({ $k: kind, $limit: limit });
    return rows
      .map((row: any) => this.storage.sqlite.get(row.id))
      .filter((e: any): e is EpisodicGroupEngram => e !== null && isEpisodicGroup(e));
  }

  /** Add an AGGREGATES_INTO edge in Kuzu from leaf episodic → this group. */
  addEpisodicMember(groupId: string, episodicId: string, strength = 1.0): void {
    this.storage.kuzu.aggregateEpisodicIntoGroup(episodicId, groupId, strength);
  }

  /** Add a GROUP_AGGREGATES_INTO edge in Kuzu from child group → parent group. */
  addGroupMember(parentId: string, childId: string, strength = 1.0): void {
    this.storage.kuzu.aggregateGroupIntoGroup(childId, parentId, strength);
  }
}
