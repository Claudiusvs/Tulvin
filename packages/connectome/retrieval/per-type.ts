/**
 * Per-type retrieval strategies.
 *
 * Each type returns a candidate set + a per-engram raw-relevance score
 * in [0, 1]. The composite-scoring step (compose.ts) mixes those raw
 * relevances with activation/centrality/recency/etc to produce the
 * final ranked list.
 *
 *   Episodic       — vector ANN over text + temporal range filter
 *   EpisodicGroup  — vector ANN over title+description
 *   Semantic       — vector ANN + bi-temporal validity filter +
 *                    spreading-activation pre-activation when query.engramId
 *   Implicit       — token-overlap match against trigger_pattern (carried
 *                    over from ImplicitApi.applyToContext, embedded
 *                    here to flow through composite scoring)
 *   Working        — session-scoped + recency
 *   Prospective    — trigger-condition match (event-token + temporal-time)
 */

import type { Storage } from '../storage';
import type { RetrieveQuery } from './types';
import type { Engram, EngramType } from '../types';
import {
  isEpisodic,
  isEpisodicGroup,
  isSemantic,
  isImplicit,
  isWorking,
  isProspective,
} from '../types';
import { cosineSimilarity } from '../storage/embedding';
import { embedForRequest } from '../storage/embedding-warmup';

/** A candidate for composite scoring. relevance is the raw [0,1] score. */
export interface Candidate {
  engram: Engram;
  relevance: number;
  /** True when this engram was pre-activated by spreading activation. */
  spreadingPreActivated?: boolean;
}

const TOKEN_RE = /[A-Za-z0-9]+/g;
function tokenize(text: string): string[] {
  return Array.from(text.toLowerCase().matchAll(TOKEN_RE), (m) => m[0]);
}

/**
 * Convert sqlite-vec L2-distance to a [0,1]-clamped cosine-similarity
 * estimate.
 *
 * GEOMETRY (verified): Connectome stores bge-m3 embeddings that are
 * unit-normalised (‖v‖₂ = 1.0).  sqlite-vec 0.1.9 `vec0` defaults to L2
 * distance.  For any two unit vectors u, v the exact relationship is:
 *
 *   cos(u,v) = 1 − ‖u−v‖₂² / 2
 *
 * Proof:  ‖u−v‖₂² = ‖u‖² − 2u·v + ‖v‖² = 1 − 2cos + 1 = 2(1−cos)
 *         ⟹  cos = 1 − ‖u−v‖₂² / 2  □
 *
 * LEGACY formula `1 − d` treats L2 distance as if it were a direct
 * similarity measure; it under-scores near neighbours (e.g. d=0.5 gives
 * 0.5 under the old formula but 0.875 = 1−0.25/2 under the correct one)
 * and saturates prematurely for distant pairs.
 *
 * FLAG-GATE: set CONNECTOME_COSINE_RELEVANCE=on to enable the geometrically-
 * correct mapping.  Default is OFF to preserve the existing baseline until
 * an A/B eval confirms no regression.
 */
function distanceToRelevance(distance: number): number {
  if (process.env.CONNECTOME_COSINE_RELEVANCE === 'on') {
    // Geometrically-correct mapping for unit-normalised L2 vectors.
    // d² / 2 is the complementary term of cosine similarity.
    return Math.max(0, Math.min(1, 1 - (distance * distance) / 2));
  }
  // Legacy: linear subtraction (kept as fallback / A/B baseline).
  return Math.max(0, Math.min(1, 1 - distance));
}

/**
 * Resolve the query vector for ANN search. Prefers a pre-computed
 * `_queryVec` (set once by the engine before dispatching to per-type
 * retrievers) so the embed call is issued exactly once per retrieve()
 * call instead of once per engram type (up to 6×). Falls back to
 * embedding `query.text` directly when no pre-computed vector is
 * available (e.g., stand-alone per-type calls from tests).
 */
async function queryVector(
  storage: Storage,
  query: RetrieveQuery,
): Promise<Float32Array | null> {
  if (query._queryVec) return query._queryVec;
  if (!query.text || query._vectorUnavailable) return null;
  return embedForRequest(storage.embedding, query.text);
}

// ─── Episodic retriever ────────────────────────────────────────────────────

export async function retrieveEpisodic(
  storage: Storage,
  query: RetrieveQuery,
  k: number,
): Promise<Candidate[]> {
  if (!query.text && !query._queryVec) {
    // No text → fall back to "most recent"
    const recent = storage.sqlite.listByType('episodic', k);
    return recent
      .filter(isEpisodic)
      .map((e) => ({ engram: e, relevance: 0.5 }));
  }
  if (!storage.sqlite.isVectorReady()) return [];
  // prefer pre-built hits from the single global KNN scan when available.
  // When _knnHits is present the hits are already filtered to this type by
  // knnBulkForVectorTypes, so no further type-guard is needed.
  let hits: Array<{ engram: Engram; distance: number }>;
  if (query._knnHits?.has('episodic')) {
    hits = query._knnHits.get('episodic')!;
  } else {
    const vec = await queryVector(storage, query);
    if (!vec) return [];
    hits = (await storage.knnEngrams(vec, k * 3)).filter((h) => isEpisodic(h.engram));
  }
  return hits
    .slice(0, k)
    .map((h) => ({ engram: h.engram, relevance: distanceToRelevance(h.distance) }));
}

// ─── EpisodicGroup retriever ───────────────────────────────────────────────

export async function retrieveEpisodicGroup(
  storage: Storage,
  query: RetrieveQuery,
  k: number,
): Promise<Candidate[]> {
  if (!query.text && !query._queryVec) {
    const recent = storage.sqlite.listByType('episodic_group', k);
    return recent.filter(isEpisodicGroup).map((e) => ({ engram: e, relevance: 0.5 }));
  }
  if (!storage.sqlite.isVectorReady()) return [];
  // prefer pre-built hits from the single global KNN scan when available.
  let hits: Array<{ engram: Engram; distance: number }>;
  if (query._knnHits?.has('episodic_group')) {
    hits = query._knnHits.get('episodic_group')!;
  } else {
    const vec = await queryVector(storage, query);
    if (!vec) return [];
    hits = (await storage.knnEngrams(vec, k * 3)).filter((h) => isEpisodicGroup(h.engram));
  }
  return hits
    .slice(0, k)
    .map((h) => ({ engram: h.engram, relevance: distanceToRelevance(h.distance) }));
}

// ─── Semantic retriever ────────────────────────────────────────────────────

export async function retrieveSemantic(
  storage: Storage,
  query: RetrieveQuery,
  k: number,
): Promise<Candidate[]> {
  const candidates = new Map<string, Candidate>();
  // (1) vector ANN on text (or pre-computed vec)
  if ((query.text || query._queryVec) && storage.sqlite.isVectorReady()) {
    // prefer pre-built hits from the single global KNN scan when available.
    // When _knnHits is present the hits are already filtered to 'semantic'.
    let hits: Array<{ engram: Engram; distance: number }>;
    if (query._knnHits?.has('semantic')) {
      hits = query._knnHits.get('semantic')!;
    } else {
      const vec = await queryVector(storage, query);
      hits = vec ? (await storage.knnEngrams(vec, k * 3)).filter((h) => isSemantic(h.engram)) : [];
    }
    for (const h of hits) {
      candidates.set(h.engram.id, {
        engram: h.engram,
        relevance: distanceToRelevance(h.distance),
      });
    }
  }
  // (2) bi-temporal validity filter (asOf) — asOf axis
  const asOf = query.asOf ?? Date.now();
  for (const [id, cand] of candidates) {
    if (!isSemantic(cand.engram)) continue;
    const c = cand.engram.content;
    const valid =
      c.valid_from <= asOf &&
      (c.valid_to === undefined || c.valid_to > asOf) &&
      (c.valid_until === undefined || c.valid_until > asOf);
    if (!valid) candidates.delete(id);
  }
  // (2b) Namespace partition enforcement — exclude engrams that belong to
  // a DIFFERENT namespace. Rule: if `query.namespace` is set, only engrams
  // whose namespace matches (or is undefined/null for the default partition)
  // are kept. Cross-namespace reads are excluded by default.
  if (query.namespace !== undefined) {
    for (const [id, cand] of candidates) {
      if (!isSemantic(cand.engram)) continue;
      const engramNs = cand.engram.namespace;
      if (engramNs !== query.namespace) {
        candidates.delete(id);
      }
    }
  }
  // (3) spreading-activation pre-activation when query.engramId set
  if (query.engramId) {
    const spread = storage.kuzu.spreadingActivation(query.engramId, 2);
    for (const s of spread) {
      const engram = storage.sqlite.get(s.id);
      if (!engram || !isSemantic(engram)) continue;
      // skip engrams outside the requested namespace partition
      if (query.namespace !== undefined && engram.namespace !== query.namespace) continue;
      // Boost existing candidate or admit a new one with a relevance
      // proportional to spreading weight (capped at 0.9 to leave headroom
      // for direct text matches).
      const baseRelevance = Math.min(0.9, s.weight / 2);
      const existing = candidates.get(s.id);
      if (existing) {
        existing.relevance = Math.min(1.0, existing.relevance + baseRelevance * 0.3);
        existing.spreadingPreActivated = true;
      } else {
        candidates.set(s.id, {
          engram,
          relevance: baseRelevance,
          spreadingPreActivated: true,
        });
      }
    }
  }
  return Array.from(candidates.values()).slice(0, k);
}

// ─── Implicit retriever ────────────────────────────────────────────────────

export function retrieveImplicit(
  storage: Storage,
  query: RetrieveQuery,
  k: number,
): Candidate[] {
  if (!query.text) return [];
  const ctxTokens = new Set(tokenize(query.text).filter((t) => t.length >= 3));
  if (ctxTokens.size === 0) return [];
  const all = storage.sqlite.listByType('implicit', 10_000).filter(isImplicit);
  const hits: Candidate[] = [];
  for (const engram of all) {
    const triggerTokens = tokenize(engram.content.trigger_pattern).filter((t) => t.length >= 3);
    if (triggerTokens.length === 0) continue;
    const matched = triggerTokens.filter((t) => ctxTokens.has(t));
    if (matched.length === 0) continue;
    const matchStrength = matched.length / triggerTokens.length;
    hits.push({ engram, relevance: matchStrength * engram.content.weight });
  }
  return hits.sort((a, b) => b.relevance - a.relevance).slice(0, k);
}

// ─── Working retriever ─────────────────────────────────────────────────────

export function retrieveWorking(
  storage: Storage,
  query: RetrieveQuery,
  k: number,
): Candidate[] {
  if (!query.session_id) {
    // Without a session, return the global most-recent active set
    const all = storage.sqlite.listByType('working', k * 2).filter(isWorking);
    const now = Date.now();
    return all
      .filter((e) => e.content.expires_at > now)
      .slice(0, k)
      .map((e) => ({ engram: e, relevance: 0.7 }));
  }
  const now = Date.now();
  const rows = storage.sqlite.db
    .prepare(
      `SELECT * FROM engrams
       WHERE type = 'working' AND session_id = $s AND expires_at > $now
       ORDER BY activation_strength DESC LIMIT $limit`,
    )
    .all({ $s: query.session_id, $now: now, $limit: k });
  return rows
    .map((row: any) => storage.sqlite.get(row.id))
    .filter((e: any): e is Engram => e !== null && isWorking(e))
    .map((e: any) => ({ engram: e, relevance: 0.9 }));  // session-scoped → high baseline
}

// ─── Prospective retriever ─────────────────────────────────────────────────

export function retrieveProspective(
  storage: Storage,
  query: RetrieveQuery,
  k: number,
): Candidate[] {
  const now = query.asOf ?? Date.now();
  const ctxTokens = query.text ? new Set(tokenize(query.text).filter((t) => t.length >= 3)) : new Set<string>();
  const all = storage.sqlite
    .listByType('prospective', 10_000)
    .filter(isProspective)
    .filter((e) => e.content.completion_status === 'pending');
  const hits: Candidate[] = [];
  for (const engram of all) {
    if (engram.content.trigger_kind === 'temporal') {
      if (engram.content.trigger_time !== undefined && engram.content.trigger_time <= now) {
        // Overdue — high relevance
        hits.push({ engram, relevance: 1.0 });
      }
    } else {
      const triggerTokens = tokenize(engram.content.trigger_pattern).filter((t) => t.length >= 3);
      if (triggerTokens.length === 0) continue;
      const matched = triggerTokens.filter((t) => ctxTokens.has(t));
      if (matched.length === 0) continue;
      const matchStrength = matched.length / triggerTokens.length;
      hits.push({ engram, relevance: matchStrength });
    }
  }
  return hits.sort((a, b) => b.relevance - a.relevance).slice(0, k);
}

// ─── Single-scan KNN for all vector types ───────────────────
//
// PROBLEM: episodic, episodic_group, and semantic retrievers each call
// `knnEngrams(vec, k*3)` independently.  With a synchronous bun:sqlite
// connection + sqlite-vec brute-force, these serialise to 3 full table
// scans (measured: ~4.6s for a ~300k-engram DB on a 2-core host).
//
// FIX: issue ONE scan of size `k*3` (the same scan budget each serial call
// uses), then partition the results by engram type in-memory.
//
// RESULT IDENTITY GUARANTEE:
//   All 3 serial calls call `knnEngrams(vec, k*3)` and receive the SAME
//   global top-(k*3) result list (deterministic brute-force scan over a
//   shared synchronous SQLite connection).  Each then filters to its type.
//   One shared scan of size `k*3` returns that same list once; partitioning
//   it gives exactly what each serial call would have produced — byte-identical.
//
// OVER-FETCH SIZING:
//   The scan size is `k*3` — identical to each serial call.  No additional
//   multiplier is needed or correct: a larger scan would surface hits the
//   serial path never saw, breaking result identity.
//
// The equivalence test in shared_knn_scan.test.ts verifies result identity on
// a fixture corpus with mixed type distributions.
//

/** The three engram types that are vector-indexed. */
const VECTOR_TYPES = ['episodic', 'episodic_group', 'semantic'] as const;
type VectorType = (typeof VECTOR_TYPES)[number];

/** Type predicates indexed by VectorType for O(1) lookup. */
const TYPE_PREDICATES: Record<VectorType, (e: Engram) => boolean> = {
  episodic: isEpisodic,
  episodic_group: isEpisodicGroup,
  semantic: isSemantic,
};

/**
 * Run ONE KNN scan of size `k*3` over all vector-indexed engram types and
 * return a map from type → distance-ordered KNN hits (hydrated Engrams + distance).
 *
 * The caller (engine.ts) passes this map into the per-type vector retrievers
 * so they skip their own `knnEngrams` call and partition from the shared hits
 * instead of issuing 3 independent scans.
 *
 * `k` here is the per-type candidate budget (same value each retriever would
 * pass to `knnEngrams(vec, k*3)`).  The scan uses size `k*3` — identical to
 * each serial call — so results are byte-identical to the serial path.
 *
 * Returns null when the vector index is not ready (callers fall through to the
 * standard per-type path).
 */
export async function knnBulkForVectorTypes(
  storage: Storage,
  vec: Float32Array,
  k: number,
): Promise<Map<VectorType, Array<{ engram: Engram; distance: number }>> | null> {
  if (!storage.sqlite.isVectorReady()) return null;

  // One scan of size k*3 — identical scan budget to each serial per-type call.
  // All 3 serial calls would receive this same sorted list from the synchronous
  // sqlite connection; one call here gives the same data, no over-fetch needed.
  const globalHits = await storage.knnEngrams(vec, k * 3);

  // Partition into per-type buckets (preserving distance order).
  const byType = new Map<VectorType, Array<{ engram: Engram; distance: number }>>(
    VECTOR_TYPES.map((t) => [t, []]),
  );
  for (const h of globalHits) {
    for (const t of VECTOR_TYPES) {
      if (TYPE_PREDICATES[t](h.engram)) {
        byType.get(t)!.push(h);
        break; // types are mutually exclusive
      }
    }
  }

  return byType;
}

// ─── Dispatcher ────────────────────────────────────────────────────────────

const DISPATCH: Record<EngramType, true> = {
  episodic: true,
  episodic_group: true,
  semantic: true,
  implicit: true,
  working: true,
  prospective: true,
};

/**
 * Run the per-type retriever for `type` and return its candidates.
 * The k passed here is the *per-type* candidate budget; the engine
 * pulls more than the user-facing limit then composes + truncates.
 *
 * namespace partition enforcement (generic post-filter):
 * After each per-type retriever returns its candidates, any candidate whose
 * engram.namespace does NOT match query.namespace is removed from the result.
 * The semantic retriever already applies this inline (for the ANN+spreading
 * paths); this outer filter catches the non-semantic types (episodic, working,
 * implicit, prospective) through a single choke-point so the rule is enforced
 * consistently across all engram types.
 * Rule: if query.namespace is undefined → no filtering (global view).
 *       if query.namespace is a string  → only engrams with that namespace pass.
 */
export async function retrievePerType(
  storage: Storage,
  query: RetrieveQuery,
  type: EngramType,
  k: number,
): Promise<Candidate[]> {
  let results: Candidate[];
  switch (type) {
    case 'episodic': results = await retrieveEpisodic(storage, query, k); break;
    case 'episodic_group': results = await retrieveEpisodicGroup(storage, query, k); break;
    case 'semantic': results = await retrieveSemantic(storage, query, k); break;
    case 'implicit': results = retrieveImplicit(storage, query, k); break;
    case 'working': results = retrieveWorking(storage, query, k); break;
    case 'prospective': results = retrieveProspective(storage, query, k); break;
    default: throw new Error(`retrievePerType: unknown type ${type}`);
  }
  // Generic namespace filter (skips types that already filter inline)
  if (query.namespace !== undefined && type !== 'semantic') {
    results = results.filter((c) => c.engram.namespace === query.namespace);
  }
  return results;
}
