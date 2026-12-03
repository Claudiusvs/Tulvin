/**
 * Semantic Engram API.
 *
 * Wraps the Storage layer for Tulving 1972 semantic memory + Renoult
 * 2012/2016 Personal Semantics taxonomy. Bi-temporal supersession +
 * spreading activation across the Kuzu graph.
 *
 * Methods:
 *   add()              — full-write (with optional autoInvalidate flag)
 *   addBasic()         — cheap-write fast path (zero LLM)
 *   search()           — KNN over text → top-k matching semantics
 *   traverse()         — spreading activation from a seed (1/2/3 hop)
 *   bySubtype()        — Renoult subtype filter (namespace-scoped)
 *   validAt()          — bi-temporal point-in-time query (namespace-scoped)
 *   supersede()        — set valid_to on the prior + insert new with valid_from
 *   listBySubjectPredicate() — find active facts for a subject+predicate (helper)
 *
 * Bi-temporal auto-invalidation on contradiction :
 *   When `autoInvalidate: true` (the default for add()), writing a new fact
 *   with the same subject+predicate but a different object automatically
 *   supersedes every currently-valid prior fact for that subject+predicate.
 *   Set `autoInvalidate: false` to skip (e.g. when recording parallel truths
 *   or when calling from supersede() itself to avoid recursion).
 *
 * Per-persona namespace enforcement:
 *   `namespace` on SemanticAddInput scopes the write. `bySubtype()`, `validAt()`,
 *   and `listBySubjectPredicate()` accept an optional namespace filter that
 *   restricts reads to a single namespace. The retrieval path (retrieveSemantic
 *   in per-type.ts) likewise filters by `query.namespace` when set.
 */

import type { Storage, WriteResult, WriteEngramOptions } from '../storage';
import {
  createBaseEngram,
  type SemanticEngram,
  type SemanticContent,
  type SemanticSubtype,
  type EngramBase,
  type SourceProvenance,
  isSemantic,
} from '../types';

export interface SemanticAddInput {
  subject: string;
  predicate: string;
  object: string;
  subtype: SemanticSubtype;
  valid_from?: number;                 // defaults to now
  valid_to?: number;
  expired_at?: number;
  valid_until?: number;
  assertion_confidence?: number;       // defaults to 1.0
  sources?: string[];
  source_provenance: SourceProvenance;
  base?: Partial<EngramBase>;
  /**
   * per-persona namespace scope for this fact. When set, the engram is
   * written with this namespace and contradiction detection is scoped to
   * the same namespace so persona A's facts don't auto-invalidate persona B's.
   */
  namespace?: string;
  /**
   * Auto-detect and supersede existing active facts with the same
   * subject+predicate but a different object. Default: true.
   * Set to false to record a parallel fact or when calling from supersede().
   */
  autoInvalidate?: boolean;
}

export interface TraverseHit {
  id: string;
  weight: number;
  hops: number;
  engram: SemanticEngram | null;
}

export class SemanticApi {
  constructor(private storage: Storage) {}

  async add(input: SemanticAddInput, options: WriteEngramOptions = {}): Promise<WriteResult> {
    // Auto-invalidation on contradiction.
    //
    // Tri-state via CONNECTOME_AUTO_INVALIDATE env var:
    //   'false'  — off: skip detection entirely
    //   'shadow' — run detection, LOG every would-expire row to p3_shadow_log,
    //              but expire NOTHING; used to measure detector precision at
    //              zero risk before enabling real expiry
    //   'true'   — detect + expire (the default when the env var is unset)
    //
    // An explicit `input.autoInvalidate` bool still overrides:
    //   true  → expire (regardless of env)
    //   false → skip (regardless of env)
    let mode: 'true' | 'shadow' | 'false';
    if (input.autoInvalidate === true) {
      mode = 'true';
    } else if (input.autoInvalidate === false) {
      mode = 'false';
    } else {
      const env = process.env.CONNECTOME_AUTO_INVALIDATE ?? 'true';
      mode = env === 'shadow' ? 'shadow' : env === 'false' ? 'false' : 'true';
    }

    if (mode !== 'false') {
      await this._autoInvalidateContradictions(input, mode);
    }
    return this.storage.writeEngram(this.build(input), options);
  }

  async addBasic(
    subject: string,
    predicate: string,
    object: string,
    subtype: SemanticSubtype,
    source_provenance: SourceProvenance,
  ): Promise<WriteResult> {
    return this.storage.writeEngram(
      this.build({ subject, predicate, object, subtype, source_provenance }),
      { skipEmbedding: true },
    );
  }

  private build(input: SemanticAddInput): SemanticEngram {
    const content: SemanticContent = {
      subtype: input.subtype,
      subject: input.subject,
      predicate: input.predicate,
      object: input.object,
      valid_from: input.valid_from ?? Date.now(),
      valid_to: input.valid_to,
      expired_at: input.expired_at,
      valid_until: input.valid_until,
      assertion_confidence: input.assertion_confidence ?? 1.0,
      sources: input.sources ?? [],
    };
    // propagate namespace from input into the base engram so reads can
    // filter by namespace without touching the JSON content blob.
    const base: Partial<EngramBase> = { ...input.base };
    if (input.namespace !== undefined) {
      base.namespace = input.namespace;
    }
    return {
      ...createBaseEngram('semantic', input.source_provenance, base),
      type: 'semantic',
      content,
    };
  }

  /**
   * Internal: find all currently-active semantic engrams with the same
   * subject+predicate (and same namespace) but a different object, then
   * act according to `mode`:
   *
   *   'true'   — expire each matched prior (set valid_to + expired_at = now).
   *   'shadow' — do NOT expire anything; write each match to p3_shadow_log
   *              so the detector's precision can be reviewed at zero risk.
   *
   * "Active" = valid_to IS NULL (not yet superseded) and expired_at IS NULL.
   * Only engrams within the same namespace scope are considered so that
   * per-persona facts don't collide.
   */
  private async _autoInvalidateContradictions(
    input: SemanticAddInput,
    mode: 'true' | 'shadow',
  ): Promise<void> {
    const now = Date.now();
    // Build the WHERE clause dynamically to handle nullable namespace.
    let sql: string;
    let params: Record<string, string | number | null>;
    if (input.namespace !== undefined) {
      sql = `
        SELECT id, content FROM engrams
        WHERE type = 'semantic'
          AND json_extract(content, '$.subject') = $subject
          AND json_extract(content, '$.predicate') = $predicate
          AND json_extract(content, '$.object') != $object
          AND (valid_to IS NULL)
          AND (expired_at IS NULL)
          AND namespace = $ns
      `;
      params = {
        $subject: input.subject,
        $predicate: input.predicate,
        $object: input.object,
        $ns: input.namespace,
      };
    } else {
      // null namespace: only match other null-namespace engrams so we don't
      // accidentally blow away a namespaced persona's facts.
      sql = `
        SELECT id, content FROM engrams
        WHERE type = 'semantic'
          AND json_extract(content, '$.subject') = $subject
          AND json_extract(content, '$.predicate') = $predicate
          AND json_extract(content, '$.object') != $object
          AND (valid_to IS NULL)
          AND (expired_at IS NULL)
          AND namespace IS NULL
      `;
      params = {
        $subject: input.subject,
        $predicate: input.predicate,
        $object: input.object,
      };
    }
    const rows = this.storage.sqlite.db.prepare(sql).all(params) as Array<{ id: string; content: string }>;

    if (mode === 'shadow') {
      // Shadow mode: log every would-expire row; expire NOTHING.
      for (const row of rows) {
        let priorObject = '';
        try {
          priorObject = (JSON.parse(row.content) as { object?: string }).object ?? '';
        } catch {
          priorObject = '';
        }
        this.storage.sqlite.insertP3ShadowRow({
          detected_at: now,
          subject: input.subject,
          predicate: input.predicate,
          prior_object: priorObject,
          new_object: input.object,
          prior_engram_id: row.id,
          namespace: input.namespace ?? null,
        });
      }
      return;
    }

    // mode === 'true': expire each matched prior (existing behaviour).
    for (const row of rows) {
      const prior = this.storage.sqlite.get(row.id);
      if (!prior || !isSemantic(prior)) continue;
      const invalidated: SemanticEngram = {
        ...prior,
        updated_at: now,
        content: {
          ...prior.content,
          valid_to: now,
          expired_at: now,
        },
      };
      // skipEmbedding: no content changed, just temporal invalidation fields.
      await this.storage.writeEngram(invalidated, { skipEmbedding: true });
    }
  }

  async search(query: string, k = 10): Promise<Array<{ engram: SemanticEngram; distance: number }>> {
    const hits = await this.storage.knnEngrams(query, k * 3);
    return hits
      .filter((h) => isSemantic(h.engram))
      .slice(0, k)
      .map((h) => ({ engram: h.engram as SemanticEngram, distance: h.distance }));
  }

  /**
   * Spreading activation from a seed semantic via the Kuzu graph.
   * Hydrates each hit's engram (or null if it's been deleted from SQLite).
   */
  traverse(seedId: string, hops: 1 | 2 | 3 = 2, falloff = 0.5): TraverseHit[] {
    const hits = this.storage.kuzu.spreadingActivation(seedId, hops, falloff);
    return hits.map((h) => {
      const engram = this.storage.sqlite.get(h.id);
      return {
        id: h.id,
        weight: h.weight,
        hops: h.hops,
        engram: engram && isSemantic(engram) ? engram : null,
      };
    });
  }

  /**
   * Filter by Renoult Personal-Semantics subtype.
   * optional `namespace` restricts results to a single persona's partition.
   * When `namespace` is undefined, returns engrams from ALL namespaces (global
   * view); pass an explicit null to retrieve only unnamespaced engrams.
   */
  bySubtype(subtype: SemanticSubtype, limit = 100, namespace?: string | null): SemanticEngram[] {
    let sql: string;
    let params: Record<string, string | number | null>;
    if (namespace === undefined) {
      // No namespace filter — return all (previous behaviour preserved for
      // callers that don't supply a namespace).
      sql = `SELECT * FROM engrams
             WHERE type = 'semantic' AND semantic_subtype = $s
             ORDER BY created_at DESC LIMIT $limit`;
      params = { $s: subtype, $limit: limit };
    } else if (namespace === null) {
      sql = `SELECT * FROM engrams
             WHERE type = 'semantic' AND semantic_subtype = $s AND namespace IS NULL
             ORDER BY created_at DESC LIMIT $limit`;
      params = { $s: subtype, $limit: limit };
    } else {
      sql = `SELECT * FROM engrams
             WHERE type = 'semantic' AND semantic_subtype = $s AND namespace = $ns
             ORDER BY created_at DESC LIMIT $limit`;
      params = { $s: subtype, $limit: limit, $ns: namespace };
    }
    const rows = this.storage.sqlite.db.prepare(sql).all(params);
    return rows
      .map((row: any) => this.storage.sqlite.get(row.id))
      .filter((e: any): e is SemanticEngram => e !== null && isSemantic(e));
  }

  /**
   * Bi-temporal query: semantic engrams valid at a given moment.
   * A semantic is valid at T iff `valid_from <= T` AND
   * (`valid_to IS NULL` OR `valid_to > T`) AND
   * (`valid_until IS NULL` OR `valid_until > T`).
   *
   * optional `namespace` scopes the result to a single persona partition.
   * asOf axis: callers can pass any historical timestamp to reconstruct
   * the knowledge state as of that moment (e.g. a commit timestamp for the
   * code partition — "what did we know about function X as of commit abc123?").
   */
  validAt(timestamp: number, limit = 100, namespace?: string | null): SemanticEngram[] {
    let sql: string;
    let params: Record<string, string | number | null>;
    const baseWhere = `
      type = 'semantic'
      AND valid_from <= $t
      AND (valid_to IS NULL OR valid_to > $t)
      AND (valid_until IS NULL OR valid_until > $t)
    `;
    if (namespace === undefined) {
      sql = `SELECT * FROM engrams WHERE ${baseWhere} ORDER BY valid_from DESC LIMIT $limit`;
      params = { $t: timestamp, $limit: limit };
    } else if (namespace === null) {
      sql = `SELECT * FROM engrams WHERE ${baseWhere} AND namespace IS NULL ORDER BY valid_from DESC LIMIT $limit`;
      params = { $t: timestamp, $limit: limit };
    } else {
      sql = `SELECT * FROM engrams WHERE ${baseWhere} AND namespace = $ns ORDER BY valid_from DESC LIMIT $limit`;
      params = { $t: timestamp, $limit: limit, $ns: namespace };
    }
    const rows = this.storage.sqlite.db.prepare(sql).all(params);
    return rows
      .map((row: any) => this.storage.sqlite.get(row.id))
      .filter((e: any): e is SemanticEngram => e !== null && isSemantic(e));
  }

  /**
   * Helper: return all currently-active semantic facts for a given
   * subject+predicate pair (within an optional namespace scope).
   * "Active" = valid_to IS NULL and expired_at IS NULL.
   * Useful for inspecting the current state before or after a write.
   */
  listBySubjectPredicate(
    subject: string,
    predicate: string,
    namespace?: string | null,
  ): SemanticEngram[] {
    let sql: string;
    let params: Record<string, string | number | null>;
    const baseWhere = `
      type = 'semantic'
      AND json_extract(content, '$.subject') = $subject
      AND json_extract(content, '$.predicate') = $predicate
      AND (valid_to IS NULL)
      AND (expired_at IS NULL)
    `;
    if (namespace === undefined) {
      sql = `SELECT * FROM engrams WHERE ${baseWhere} ORDER BY valid_from DESC`;
      params = { $subject: subject, $predicate: predicate };
    } else if (namespace === null) {
      sql = `SELECT * FROM engrams WHERE ${baseWhere} AND namespace IS NULL ORDER BY valid_from DESC`;
      params = { $subject: subject, $predicate: predicate };
    } else {
      sql = `SELECT * FROM engrams WHERE ${baseWhere} AND namespace = $ns ORDER BY valid_from DESC`;
      params = { $subject: subject, $predicate: predicate, $ns: namespace };
    }
    const rows = this.storage.sqlite.db.prepare(sql).all(params);
    return rows
      .map((row: any) => this.storage.sqlite.get(row.id))
      .filter((e: any): e is SemanticEngram => e !== null && isSemantic(e));
  }

  /**
   * Supersede a prior semantic engram with a new one.
   * Sets `valid_to = now` + `expired_at = now` on the prior; writes a new
   * semantic with `valid_from = now`. Returns the new engram's WriteResult.
   * Both writes happen in distinct SQLite transactions; the new write also
   * mirrors to Kuzu.
   *
   * Note: the successor write skips auto-invalidation (autoInvalidate:
   * false) because the prior is already being explicitly retired here — no
   * double-supersession needed.
   * Note: the prior's namespace is propagated to the successor unless the
   * caller explicitly overrides it in newInput.
   */
  async supersede(priorId: string, newInput: Omit<SemanticAddInput, 'valid_from'>): Promise<WriteResult> {
    const prior = this.storage.sqlite.get(priorId);
    if (!prior || !isSemantic(prior)) {
      throw new Error(`supersede: prior engram ${priorId} is not a Semantic`);
    }
    const now = Date.now();
    const updatedPrior: SemanticEngram = {
      ...prior,
      updated_at: now,
      content: {
        ...prior.content,
        valid_to: now,
        expired_at: now,
      },
    };
    // Mirror the prior update to SQLite + Kuzu (no embedding change required)
    await this.storage.writeEngram(updatedPrior, { skipEmbedding: true });
    // Write the successor — propagate namespace from prior unless caller overrides.
    const successorNamespace = newInput.namespace !== undefined
      ? newInput.namespace
      : prior.namespace;
    return this.add({
      ...newInput,
      valid_from: now,
      namespace: successorNamespace,
      autoInvalidate: false,  // prior already retired above; skip recursive scan
    });
  }
}
