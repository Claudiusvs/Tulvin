/**
 * Graph-distance rerank.
 *
 * Uses the existing KuzuAdapter.spreadingActivation() to get proximity
 * weights from a seed engram, then blends those weights into the
 * post-compose scores:
 *
 *   blendedScore = score × (1 + graphProximityWeight × proximity)
 *
 * where `proximity` is the spreading-activation weight (already
 * normalised by the Kuzu adapter: direct-edge = edge_weight,
 * multi-hop = product × falloff).
 *
 * This is a pure re-ordering pass — it does NOT modify any stored state.
 * Kuzu querySync is used throughout (async path segfaults on Bun).
 */

import type { Storage } from '../storage';
import type { RetrieveResult } from './types';

export interface GraphRerankOptions {
  /**
   * Weight given to graph proximity when blending scores.
   * Default 0.3.  Set to 0 to effectively disable reranking.
   */
  graphProximityWeight?: number;
  /**
   * Spreading-activation hop depth.  Default 2.
   * Passed directly to KuzuAdapter.spreadingActivation().
   */
  hops?: number;
}

/**
 * Rerank `results` by blending graph proximity from `seedId` into each
 * result's existing composite score.  Returns a new sorted array;
 * the original is not mutated.
 *
 * No-ops when:
 *   - seedId is undefined
 *   - no results
 *   - spreading activation returns nothing (empty graph, missing node)
 */
export function graphDistanceRerank(
  results: RetrieveResult[],
  storage: Storage,
  seedId: string | undefined,
  options: GraphRerankOptions = {},
): RetrieveResult[] {
  if (!seedId || results.length === 0) return results;

  const weight = options.graphProximityWeight ?? 0.3;
  const hops = options.hops ?? 2;

  let spread: Array<{ id: string; weight: number; hops: number }>;
  try {
    spread = storage.kuzu.spreadingActivation(seedId, hops);
  } catch {
    // Kuzu unavailable or empty graph — return unchanged
    return results;
  }

  if (spread.length === 0) return results;

  // Build a proximity map: id → normalised [0,1] weight
  const maxWeight = Math.max(...spread.map((s) => s.weight));
  const proximityMap = new Map<string, number>();
  for (const s of spread) {
    proximityMap.set(s.id, maxWeight > 0 ? s.weight / maxWeight : 0);
  }

  // Apply blended score and re-sort
  const reranked = results.map((r) => {
    const proximity = proximityMap.get(r.engram.id) ?? 0;
    if (proximity === 0) return r;
    const blended = r.score * (1 + weight * proximity);
    return { ...r, score: blended };
  });

  reranked.sort((a, b) => b.score - a.score);
  return reranked;
}
