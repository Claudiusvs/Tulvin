/**
 * Schema-meta-engrams.
 *
 * Bartlett 1932 schemas + Piaget assimilation. Connectome supports semantic
 * engrams that reference other semantic engrams as their `object` field
 * — a single layer of meta. Recursive meta-of-meta-of-meta is rejected
 * at validation.
 *
 * The validation lives here as a separate guard (rather than in
 * packages/connectome/types.ts:validateEngram) because it needs to read the
 * existing graph, which requires a Storage handle and is async-tolerant.
 *
 * Convention: a Semantic engram's `object` is a meta reference iff it
 * exactly matches an existing Semantic engram's `id`. This is the
 * minimal-friction encoding (Anki-style; no separate "is-meta" flag).
 */

import type { Storage } from '../storage';
import { isSemantic, type SemanticEngram } from '../types';

export interface SchemaMetaValidationResult {
  isMeta: boolean;
  /** When isMeta=true, the referenced parent Semantic id. */
  parentId?: string;
  /** When the parent is itself a meta — REJECT (would be meta-of-meta). */
  rejected: boolean;
  rejectReason?: string;
}

export class SchemaMeta {
  constructor(private storage: Storage) {}

  /**
   * Validate a Semantic write for the schema-meta single-layer rule.
   * Returns rejected=true when the write would create a meta-of-meta.
   */
  validateMetaWrite(engram: SemanticEngram): SchemaMetaValidationResult {
    const objectId = engram.content.object;
    const referenced = this.storage.sqlite.get(objectId);
    if (!referenced || !isSemantic(referenced)) {
      return { isMeta: false, rejected: false };
    }
    // The write IS a meta. Now check the parent isn't itself a meta.
    const parentObjectId = referenced.content.object;
    const parentReferenced = this.storage.sqlite.get(parentObjectId);
    if (parentReferenced && isSemantic(parentReferenced)) {
      return {
        isMeta: true,
        parentId: objectId,
        rejected: true,
        rejectReason: `schema-meta single-layer: parent ${objectId} is itself a meta engram (its object ${parentObjectId} is also a Semantic). Recursion rejected.`,
      };
    }
    return { isMeta: true, parentId: objectId, rejected: false };
  }

  /**
   * Find all schema-meta engrams that reference `parentId` as their object.
   * Useful for surfacing all meta-relations attached to a base concept.
   */
  metaChildren(parentId: string, limit = 100): SemanticEngram[] {
    const rows = this.storage.sqlite.db
      .prepare(
        `SELECT * FROM engrams
         WHERE type = 'semantic'
           AND json_extract(content, '$.object') = $pid
         ORDER BY created_at DESC LIMIT $limit`,
      )
      .all({ $pid: parentId, $limit: limit });
    return rows
      .map((row: any) => this.storage.sqlite.get(row.id))
      .filter((e: any): e is SemanticEngram => e !== null && isSemantic(e));
  }

  /**
   * Resolve the parent Semantic if the engram is a meta; null otherwise.
   */
  parent(engram: SemanticEngram): SemanticEngram | null {
    const referenced = this.storage.sqlite.get(engram.content.object);
    if (!referenced || !isSemantic(referenced)) return null;
    return referenced;
  }
}
