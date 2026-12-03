/**
 * Graph-aware retrieval.
 *
 * Three behaviors, all behind the `CONNECTOME_GRAPH_RETRIEVAL=on` flag.
 * When the flag is off (default), every function in this module is a
 * fast no-op — the caller gets back its input unchanged so the existing
 * default path stays byte-identical.
 *
 * ─────────────────────────────────────────────────────────────────────
 * Behavior 1: Cognitive-map locus passthrough
 *
 *   `buildCandidateLociMap`  — reads stored per-engram loci from SQLite
 *                              for all candidates.
 *   `deriveQueryLocus`       — picks the locus of the top semantic
 *                              candidate as the query-seed locus.
 *                              When no semantic candidate has a locus
 *                              the query locus stays undefined and the
 *                              spatial factor in composeOne remains 1.0.
 *
 * ─────────────────────────────────────────────────────────────────────
 * Behavior 2: Graph traversal for text queries
 *
 *   `multiSeedGraphRerank`   — generalisation of `graphDistanceRerank`
 *                              (which fires only when query.engramId is
 *                              set). Seeds from the top-K semantic hits,
 *                              runs spreading activation from each seed
 *                              via KuzuAdapter, aggregates proximity
 *                              scores, and blends them into the
 *                              post-compose result scores. Capped to
 *                              `maxSeeds` seeds (default 3) and
 *                              `hops` Kuzu hops (default 2).
 *
 * ─────────────────────────────────────────────────────────────────────
 * Behavior 3: Community / entity anchoring
 *
 *   `communityBoost`         — reads each candidate's `metadata.community_id`
 *                              and computes a per-candidate boost based on
 *                              how many other *high-scoring* candidates share
 *                              the same community.  Engrams that cluster with
 *                              the best-matching candidates get a minor lift.
 *                              Graceful no-op when no community_id metadata
 *                              exists (entities haven't been extracted yet).
 *
 * ─────────────────────────────────────────────────────────────────────
 * Fallback contract
 *
 *   Every public function returns a safe default (input unchanged / empty
 *   map / no score mutations) when:
 *     - the flag is off
 *     - Kuzu raises any exception
 *     - SQLite raises any exception
 *   No function ever throws — graph steps always fail-soft.
 */

import type { Storage } from '../storage';
import type { Candidate } from './per-type';
import type { RetrieveResult } from './types';
import { isSemantic } from '../types';

/**
 * 2D coordinate in the cognitive map — mirrors cognitive_map.Locus.
 * Re-declared here to avoid importing cognitive_map/index.ts (which
 * pulls in umap-js, a native-binding package not available in test
 * environments without the full stack).
 */
type Locus = [number, number];

/**
 * Inline spatial proximity score — same formula as cognitive_map.spatialProximityScore.
 * 1 / (1 + euclidean_distance(a, b))  ∈ (0, 1].
 * Inlined here so graph_retrieval.ts has zero native-binary dependencies.
 */
function spatialProximityScore(a: Locus, b: Locus): number {
  const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
  return 1 / (1 + dist);
}

// ─── Flag gate ────────────────────────────────────────────────────────────────

/**
 * Returns true when CONNECTOME_GRAPH_RETRIEVAL=on.
 * Exported so tests can assert the gate without a Storage dependency.
 */
export function isGraphRetrievalEnabled(): boolean {
  return process.env.CONNECTOME_GRAPH_RETRIEVAL === 'on';
}

// ─── Behavior 1: Cognitive-map locus passthrough ──────────────────────────────

/**
 * Read stored per-engram loci from SQLite for each candidate.
 * Returns an empty Map (no-op) when the flag is off or SQLite throws.
 */
export function buildCandidateLociMap(
  storage: Storage,
  candidates: Candidate[],
): Map<string, Locus> {
  if (!isGraphRetrievalEnabled()) return new Map();
  try {
    const out = new Map<string, Locus>();
    for (const c of candidates) {
      const loc = storage.sqlite.getLocus(c.engram.id);
      if (loc) out.set(c.engram.id, loc);
    }
    return out;
  } catch {
    return new Map();
  }
}

/**
 * Derive a query locus from the top-scoring semantic candidate that has
 * a stored locus. The top semantic hit's locus approximates the
 * "semantic neighbourhood" the query lives in — nearby candidates get a
 * spatial boost via composeOne's spatial factor.
 *
 * Returns undefined when:
 *   - the flag is off
 *   - no semantic candidate has a stored locus
 *   - any error is raised
 */
export function deriveQueryLocus(
  storage: Storage,
  candidates: Candidate[],
): Locus | undefined {
  if (!isGraphRetrievalEnabled()) return undefined;
  try {
    // Walk candidates in the order they arrived (highest relevance first
    // from per-type retrievers); take the first semantic hit with a locus.
    for (const c of candidates) {
      if (!isSemantic(c.engram)) continue;
      const loc = storage.sqlite.getLocus(c.engram.id);
      if (loc) return loc;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

// ─── Behavior 2: Multi-seed graph traversal rerank ───────────────────────────

export interface MultiSeedRerankOptions {
  /**
   * How many top semantic candidates to use as seeds.
   * Default 3.  Higher = richer graph coverage, more Kuzu queries.
   */
  maxSeeds?: number;
  /**
   * Spreading-activation hop depth per seed. Default 2.
   * Passed to KuzuAdapter.spreadingActivation().
   */
  hops?: number;
  /**
   * Weight applied to graph proximity in the blended score.
   * blendedScore = score × (1 + graphProximityWeight × proximity)
   * Default 0.25.
   */
  graphProximityWeight?: number;
}

/**
 * Rerank `results` by blending graph proximity from up to `maxSeeds`
 * top semantic candidates into each result's composite score.
 *
 * Seeds are the top semantic hits (by current score) from `results`.
 * Spreading activation is run from each seed independently; per-target
 * proximity weights are accumulated (summed) across seeds, then
 * normalised to [0, 1] before blending.
 *
 * Returns `results` unchanged (no sort, no score mutation) when:
 *   - the flag is off
 *   - results is empty
 *   - no semantic hits in results (nothing to seed from)
 *   - spreading activation finds no neighbours for any seed
 *   - any Kuzu error
 */
export function multiSeedGraphRerank(
  results: RetrieveResult[],
  storage: Storage,
  options: MultiSeedRerankOptions = {},
): RetrieveResult[] {
  if (!isGraphRetrievalEnabled()) return results;
  if (results.length === 0) return results;

  const maxSeeds = options.maxSeeds ?? 3;
  const hops = options.hops ?? 2;
  const weight = options.graphProximityWeight ?? 0.25;

  // Pick top-K semantic candidates from the result list as seeds.
  const semResults = results
    .filter((r) => isSemantic(r.engram))
    .slice(0, maxSeeds);

  if (semResults.length === 0) return results;

  // Accumulate per-target proximity weights across all seeds.
  const rawProximity = new Map<string, number>();
  let anySpread = false;

  for (const seed of semResults) {
    try {
      const spread = storage.kuzu.spreadingActivation(seed.engram.id, hops);
      if (spread.length === 0) continue;
      anySpread = true;
      for (const s of spread) {
        rawProximity.set(s.id, (rawProximity.get(s.id) ?? 0) + s.weight);
      }
    } catch {
      // Kuzu unavailable or no node for this id — skip this seed.
    }
  }

  if (!anySpread) return results;

  // Normalise to [0, 1].
  const maxProx = Math.max(...rawProximity.values());
  const proxMap = new Map<string, number>();
  for (const [id, w] of rawProximity) {
    proxMap.set(id, maxProx > 0 ? w / maxProx : 0);
  }

  // Blend proximity into scores; re-sort.
  const reranked = results.map((r) => {
    const prox = proxMap.get(r.engram.id) ?? 0;
    if (prox === 0) return r;
    return { ...r, score: r.score * (1 + weight * prox) };
  });

  reranked.sort((a, b) => b.score - a.score);
  return reranked;
}

// ─── Behavior 3: Community / entity anchoring ─────────────────────────────────

export interface CommunityBoostOptions {
  /**
   * How many top results to count as "high-scoring" for the community
   * signal. Default 5.
   */
  topK?: number;
  /**
   * Maximum boost applied per community-member.
   * Default 0.05 — community anchor is a hint, not a determinant.
   */
  maxBoost?: number;
}

/**
 * Apply a minor score boost to candidates that share a community_id with
 * other high-scoring results.
 *
 * Algorithm:
 *   1. Count how many of the top-K results (by score) belong to each
 *      community_id.
 *   2. For every result, if its community appears in the top-K cluster,
 *      apply a boost proportional to the cluster size.
 *
 * Graceful no-op when:
 *   - the flag is off
 *   - no result carries metadata.community_id
 *   - any error
 *
 * The input array is NOT mutated. A new sorted array is returned.
 */
export function communityBoost(
  results: RetrieveResult[],
  options: CommunityBoostOptions = {},
): RetrieveResult[] {
  if (!isGraphRetrievalEnabled()) return results;
  if (results.length === 0) return results;

  try {
    const topK = options.topK ?? 5;
    const maxBoost = options.maxBoost ?? 0.05;

    // Count community representation in the top-K.
    const topResults = results.slice(0, topK);
    const communityCounts = new Map<string, number>();
    for (const r of topResults) {
      const cid = r.engram.metadata?.community_id;
      if (typeof cid === 'string') {
        communityCounts.set(cid, (communityCounts.get(cid) ?? 0) + 1);
      } else if (typeof cid === 'number') {
        const key = String(cid);
        communityCounts.set(key, (communityCounts.get(key) ?? 0) + 1);
      }
    }

    // If no community metadata found, it's a no-op.
    if (communityCounts.size === 0) return results;

    // Apply boost.
    const boosted = results.map((r) => {
      const cid = r.engram.metadata?.community_id;
      if (cid === undefined || cid === null) return r;
      const key = typeof cid === 'number' ? String(cid) : String(cid);
      const count = communityCounts.get(key) ?? 0;
      if (count === 0) return r;
      // Boost scales with cluster density; cap at maxBoost.
      const boost = Math.min(maxBoost, (count / topK) * maxBoost);
      return { ...r, score: r.score * (1 + boost) };
    });

    boosted.sort((a, b) => b.score - a.score);
    return boosted;
  } catch {
    return results;
  }
}

// ─── Composite: full graph-aware post-compose pass ───────────────────

/**
 * Apply all three graph-aware behaviors in sequence:
 *   1. Community boost
 *   2. Multi-seed graph traversal rerank
 *
 * Locus passthrough (behavior 1) is handled upstream in the engine
 * before composeAll so it flows through composeOne naturally.
 *
 * Returns `results` unchanged when the flag is off or all sub-passes
 * are no-ops.  Always fail-soft.
 */
export function applyGraphAwareRerank(
  results: RetrieveResult[],
  storage: Storage,
  rerankOptions?: MultiSeedRerankOptions,
  communityOptions?: CommunityBoostOptions,
): RetrieveResult[] {
  if (!isGraphRetrievalEnabled()) return results;
  // Community boost first (cheap, metadata-only).
  const afterCommunity = communityBoost(results, communityOptions);
  // Graph traversal rerank (Kuzu queries, more expensive).
  const afterGraph = multiSeedGraphRerank(afterCommunity, storage, rerankOptions);
  return afterGraph;
}

// ─── Spatial factor preview (for diagnostics / tests) ────────────────────────

/**
 * Given a set of candidates with their loci and a queryLocus, compute
 * the spatial proximity score for each.  This is the same formula used
 * inside composeOne — exported here so tests can validate the locus
 * passthrough behavior without going through the full compose stack.
 *
 * Returns an empty Map when the flag is off or queryLocus is undefined.
 */
export function computeSpatialScores(
  candidateLoci: Map<string, Locus>,
  queryLocus: Locus | undefined,
): Map<string, number> {
  if (!isGraphRetrievalEnabled() || !queryLocus) return new Map();
  const out = new Map<string, number>();
  for (const [id, locus] of candidateLoci) {
    out.set(id, spatialProximityScore(queryLocus, locus));
  }
  return out;
}
