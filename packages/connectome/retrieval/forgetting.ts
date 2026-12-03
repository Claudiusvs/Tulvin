/**
 * Forgetting-curve probabilistic retrieval + Retrieval-Induced Forgetting
 *.
 *
 * Two related mechanisms drawn from cognitive psychology:
 *
 * 1. Forgetting-curve gate (Ebbinghaus 1885; replicated Murre & Dros
 *    2015). Retrieval probability follows an exponential anchored at
 *    the engram's `last_accessed`:
 *
 *      P(retrieval) = max(decay_floor, exp(-λ × Δt))
 *
 *    Engrams below a configurable retrieval-probability threshold are
 *    *gated out* of the result set entirely (i.e., behaviorally "not
 *    accessible right now"). Calling `recordRetrieval` resets the
 *    anchor (Linton 1975 retrieval-strengthens-trace; same mechanism
 *    that drives the spacing effect).
 *
 * 2. Retrieval-induced forgetting (Anderson, Bjork & Bjork 1994).
 *    Retrieving engram A inhibits *similar* (vector-near) engrams that
 *    were NOT retrieved. The inhibition is a small decrement on
 *    activation_strength of the unretrieved similar engrams.
 */

import type { Storage } from '../storage';
import type { Engram } from '../types';
import { DEFAULT_DECAY_LAMBDAS } from './types';

/** Default retrieval-probability cutoff for the Ebbinghaus gate. */
export const DEFAULT_FORGETTING_THRESHOLD = 0.10;

/**
 * Floor for the SOFT forgetting penalty (see `softForgettingPenalty`).
 * A gate-failing candidate is down-ranked by at most this factor — never
 * removed — so a strongly-relevant but stale engram can still surface.
 */
export const DEFAULT_SOFT_FORGETTING_FLOOR = 0.2;

export interface ForgettingGateOptions {
  /** Probability threshold below which the engram is gated out. Default 0.10. */
  threshold?: number;
  /** Override per-type λ; otherwise uses DEFAULT_DECAY_LAMBDAS. */
  lambdas?: Partial<Record<keyof typeof DEFAULT_DECAY_LAMBDAS, number>>;
  /** Synthetic clock for tests. Defaults to Date.now(). */
  now?: number;
}

/**
 * Returns the retrieval probability for an engram given its last-accessed
 * + decay rate. Honors `decay_floor` as a floor on the probability.
 */
export function retrievalProbability(engram: Engram, options: ForgettingGateOptions = {}): number {
  const lambdas = { ...DEFAULT_DECAY_LAMBDAS, ...(options.lambdas ?? {}) };
  const lambda = lambdas[engram.type];
  if (!lambda) return 1;
  const now = options.now ?? Date.now();
  const dt = Math.max(0, now - engram.last_accessed);
  const raw = Math.exp(-lambda * dt);
  const floor = engram.decay_floor ?? 0;
  return Math.max(floor, raw);
}

/**
 * Apply the Ebbinghaus probabilistic-retrieval gate to a list of
 * candidates. Returns only those whose retrieval probability is at or
 * above the threshold.
 *
 * `priority='critical'` engrams bypass the gate (constraint-pattern: hard
 * rules MUST be retrievable regardless of recency).
 */
export function applyForgettingGate(
  candidates: Engram[],
  options: ForgettingGateOptions = {},
): { kept: Engram[]; filtered: Array<{ engram: Engram; probability: number }> } {
  const threshold = options.threshold ?? DEFAULT_FORGETTING_THRESHOLD;
  const kept: Engram[] = [];
  const filtered: Array<{ engram: Engram; probability: number }> = [];
  for (const e of candidates) {
    if (e.priority === 'critical') {
      kept.push(e);
      continue;
    }
    const p = retrievalProbability(e, options);
    if (p >= threshold) kept.push(e);
    else filtered.push({ engram: e, probability: p });
  }
  return { kept, filtered };
}

// ─── Soft forgetting (down-rank instead of drop) ──────────────────────────────

export interface SoftForgettingOptions {
  /** Probability cutoff. At/above it the penalty is 1.0. Default 0.10. */
  threshold?: number;
  /**
   * Lower bound on the penalty multiplier. A candidate that has fully decayed
   * is multiplied by at most this much (never 0), so relevance can still pull
   * it into the result set. Default 0.2.
   */
  floor?: number;
}

/**
 * SOFT forgetting penalty — the down-rank alternative to the hard gate.
 *
 * Maps a retrieval probability `p ∈ [0,1]` to a multiplicative score penalty
 * `m ∈ [floor, 1]`:
 *
 *   - `p >= threshold`  → `m = 1.0`  (no penalty — fully "accessible")
 *   - `p <  threshold`  → `m` ramps *linearly* from `1.0` (at p = threshold)
 *                         down to `floor` (at p = 0)
 *
 * This replaces the binary cutoff with the FadeMem-style "soft forgetting,
 * never hard deletion" pattern: a stale engram is *demoted*, not removed, so a
 * sufficiently relevant old memory can still surface. Composing this multiplier
 * into the final score is monotonic in `p`, so it can only push faded engrams
 * *down* the ranking — never above a fresher, equally-relevant one.
 *
 * Pure + deterministic (no clock, no storage) so it is fully unit-testable
 * without native deps. `priority='critical'` is handled by the caller (such
 * engrams are never penalised), mirroring `applyForgettingGate`.
 */
export function softForgettingPenalty(
  probability: number,
  options: SoftForgettingOptions = {},
): number {
  const threshold = options.threshold ?? DEFAULT_FORGETTING_THRESHOLD;
  const floor = options.floor ?? DEFAULT_SOFT_FORGETTING_FLOOR;
  // Guard against degenerate inputs so the function is total over all reals.
  const p = Number.isFinite(probability) ? Math.max(0, Math.min(1, probability)) : 1;
  if (p >= threshold) return 1.0;
  if (threshold <= 0) return 1.0; // no sub-threshold band → never penalise
  // Linear ramp from `floor` (at p=0) to 1.0 (at p=threshold).
  const t = p / threshold; // ∈ [0,1)
  const m = floor + (1 - floor) * t;
  // Clamp into [floor, 1] defensively.
  return Math.max(floor, Math.min(1, m));
}

/**
 * Compute the per-engram soft-forgetting penalty map for a candidate set.
 *
 * Returns a `Map<engramId, multiplier>` carrying only the engrams whose
 * multiplier is < 1 (i.e. actually penalised); engrams at or above threshold,
 * and `priority='critical'` engrams, are omitted (treated as multiplier 1.0 by
 * the caller). This is the soft analogue of `applyForgettingGate.filtered`:
 * the engine keeps ALL candidates and hands this map to compose for down-ranking
 * instead of removing the failed ones.
 */
export function computeSoftForgettingPenalties(
  candidates: Engram[],
  options: ForgettingGateOptions & SoftForgettingOptions = {},
): Map<string, number> {
  const threshold = options.threshold ?? DEFAULT_FORGETTING_THRESHOLD;
  const penalties = new Map<string, number>();
  for (const e of candidates) {
    if (e.priority === 'critical') continue; // never penalise hard rules
    const p = retrievalProbability(e, options);
    if (p >= threshold) continue; // accessible — no penalty
    const m = softForgettingPenalty(p, { threshold, floor: options.floor });
    if (m < 1) penalties.set(e.id, m);
  }
  return penalties;
}

// ─── Retrieval-Induced Forgetting (Anderson, Bjork & Bjork 1994) ──────────

export interface RifOptions {
  /** Strength of the activation decrement. Default 0.05. */
  delta?: number;
  /** Minimum cosine similarity to count as "similar enough" to be inhibited. Default 0.7. */
  similarityThreshold?: number;
  /** Maximum number of similar candidates to inhibit per retrieval. Default 5. */
  maxInhibitTargets?: number;
}

export interface RifResult {
  inhibited: Array<{ id: string; oldActivation: number; newActivation: number; similarity: number }>;
}

/**
 * Apply RIF to engrams *near* the retrieved set but NOT in it.
 *
 * For each retrieved engram with an embedding, find up to
 * `maxInhibitTargets` near-cosine engrams that aren't in `retrievedIds`,
 * and decrement their activation_strength by `delta` (floored at
 * `decay_floor`). Persists changes via SQLite UPDATE.
 *
 * Skips when the SQLite vec table isn't loaded or the retrieved set is
 * empty.
 */
export async function applyRif(
  storage: Storage,
  retrievedEngrams: Engram[],
  options: RifOptions = {},
): Promise<RifResult> {
  if (retrievedEngrams.length === 0 || !storage.sqlite.isVectorReady()) {
    return { inhibited: [] };
  }
  const delta = options.delta ?? 0.05;
  const similarityThreshold = options.similarityThreshold ?? 0.7;
  const maxInhibitTargets = options.maxInhibitTargets ?? 5;

  const retrievedIds = new Set(retrievedEngrams.map((e) => e.id));
  const inhibited: RifResult['inhibited'] = [];
  const inhibitedIds = new Set<string>();

  const updateStmt = storage.sqlite.db.prepare(
    'UPDATE engrams SET activation_strength = $a WHERE id = $id',
  );

  for (const retrieved of retrievedEngrams) {
    const queryVec = storage.sqlite.getEmbedding(retrieved.id);
    if (!queryVec) continue;
    // Pull more than maxInhibitTargets to allow filtering out the retrieved set
    const candidates = storage.sqlite.knn(queryVec, maxInhibitTargets + retrievedIds.size + 5);
    let count = 0;
    for (const c of candidates) {
      if (count >= maxInhibitTargets) break;
      if (retrievedIds.has(c.id) || inhibitedIds.has(c.id)) continue;
      // sqlite-vec returns L2 distance; convert to a cosine-similarity
      // estimate.  For unit-normalised bge-m3 vectors:
      //   cos = 1 − d² / 2  (see distanceToRelevance in per-type.ts).
      // Flag-gated to match the cosine-relevance mapping; defaults to legacy formula.
      const similarity = process.env.CONNECTOME_COSINE_RELEVANCE === 'on'
        ? Math.max(0, 1 - (c.distance * c.distance) / 2)
        : Math.max(0, 1 - c.distance);
      if (similarity < similarityThreshold) continue;
      const candEngram = storage.sqlite.get(c.id);
      if (!candEngram || candEngram.priority === 'critical') continue;
      const old = candEngram.activation_strength;
      const floor = candEngram.decay_floor ?? 0;
      const next = Math.max(floor, old - delta);
      if (Math.abs(next - old) < 1e-9) continue;
      updateStmt.run({ $a: next, $id: c.id });
      inhibited.push({ id: c.id, oldActivation: old, newActivation: next, similarity });
      inhibitedIds.add(c.id);
      count += 1;
    }
  }
  return { inhibited };
}

/**
 * Record that an engram was retrieved — resets the forgetting-curve
 * anchor by updating `last_accessed` + incrementing `retrieval_count`.
 * (The activation increment from Hebbian retrieval-strengthening lives
 * in plasticity.ts; this just resets the time-since-access anchor.)
 */
export function recordRetrieval(storage: Storage, engramId: string, now = Date.now()): void {
  storage.sqlite.db
    .prepare('UPDATE engrams SET last_accessed = $t, retrieval_count = retrieval_count + 1 WHERE id = $id')
    .run({ $t: now, $id: engramId });
}
