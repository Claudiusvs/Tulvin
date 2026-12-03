/**
 * Pure Louvain partitioner.
 *
 * Replaces the bespoke, hand-rolled O(n²) Louvain that lived inline in
 * community_detection.ts (quadratic community-sum scans +
 * single-level / Phase-1-only, which timed out at ~4 min on one sweep over
 * a ~300k-node graph). This module wraps the mature, edge-bounded
 * `graphology-communities-louvain` library (391k downloads/mo, `fastLocalMoves`
 * incremental Σ_tot bookkeeping, weighted + directed + resolution), which the
 * audit explicitly recommended.
 *
 * Kept dependency-free of Connectome's native deps (kuzu / sqlite-vec): it
 * takes a plain `{ nodeIds, edges }` snapshot and returns a
 * `Map<nodeId, communityId>`. `graphology` + `graphology-communities-louvain`
 * are both pure-JS / Bun-native, so this module is unit-testable locally
 * without the native bindings (the repo pattern for testable helpers).
 *
 * Output contract (preserved from the old impl so downstream callers don't
 * change): `communityId` is a STRING — the lexicographically-smallest member
 * node id of each community (a stable, meaningful "representative node id",
 * exactly the semantics the old code produced for a node that never moved).
 * This keeps `community_id` substring-safe for summarizeCommunity()'s
 * `Community <id>: N members` fallback and stable across re-runs of the same
 * partition.
 */

import Graph from 'graphology';
import louvain from 'graphology-communities-louvain';

export interface LouvainEdge {
  from: string;
  to: string;
  weight: number;
}

export interface LouvainPartitionOptions {
  /** Resolution parameter γ — higher = more/smaller communities. Default 1. */
  resolution?: number;
  /**
   * Optional RNG for the library's randomWalk traversal. Pass a deterministic
   * RNG (e.g. a seeded generator) for reproducible partitions in tests.
   * Omitted → library default (Math.random, no randomWalk).
   */
  rng?: () => number;
}

/**
 * Partition the snapshot into communities using graphology Louvain.
 *
 * The graph is treated as UNDIRECTED for modularity (mergeUndirectedEdge),
 * matching the old impl which symmetrised directed RELATED edges. Parallel /
 * reverse-direction RELATED edges between the same pair are folded by summing
 * their weights (mergeUndirectedEdge with an updater), so the bidirectional
 * edges the graph-enrichment pipeline writes don't double-count nor error.
 *
 * @param nodeIds  All SemanticEngram node ids (so isolated nodes get their own
 *                 singleton community, preserving the old behaviour).
 * @param edges    RELATED edges with weights.
 * @returns        Map of nodeId → communityId (string, see module header).
 */
export function partitionLouvain(
  nodeIds: string[],
  edges: LouvainEdge[],
  options: LouvainPartitionOptions = {},
): Map<string, string> {
  if (nodeIds.length === 0) return new Map();

  const graph = new Graph({ type: 'undirected', multi: false, allowSelfLoops: false });

  // Add every node first so isolated nodes participate (own singleton community).
  for (const id of nodeIds) {
    if (!graph.hasNode(id)) graph.addNode(id);
  }

  let edgeCount = 0;
  for (const e of edges) {
    if (e.from === e.to) continue; // skip self-loops (disallowed above)
    // Defensive: an edge may reference a node not in nodeIds (stale Kuzu row).
    if (!graph.hasNode(e.from)) graph.addNode(e.from);
    if (!graph.hasNode(e.to)) graph.addNode(e.to);
    const w = Number.isFinite(e.weight) && e.weight > 0 ? e.weight : 1;
    // Fold parallel / reverse RELATED edges between the same pair by SUMMING
    // their weight (the graph is undirected + non-multi). mergeUndirectedEdge's
    // attribute-merge OVERWRITES, so read the existing weight first and add to
    // it explicitly rather than letting the later edge clobber the earlier one.
    if (graph.hasUndirectedEdge(e.from, e.to)) {
      const cur = (graph.getUndirectedEdgeAttribute(e.from, e.to, 'weight') as number) ?? 0;
      graph.setUndirectedEdgeAttribute(e.from, e.to, 'weight', cur + w);
    } else {
      graph.addUndirectedEdge(e.from, e.to, { weight: w });
    }
    edgeCount++;
  }

  // No edges → every node is its own community (matches old totalWeight===0 path).
  if (edgeCount === 0 || graph.size === 0) {
    return new Map(nodeIds.map((id) => [id, id]));
  }

  // graphology Louvain: returns { [nodeId]: communityIndex (number) }.
  // Edge-bounded, fastLocalMoves on by default. Weighted via the 'weight' attr.
  const assignment = louvain(graph, {
    resolution: options.resolution ?? 1,
    getEdgeWeight: 'weight',
    ...(options.rng ? { rng: options.rng, randomWalk: true } : {}),
  }) as Record<string, number>;

  return remapToRepresentativeIds(assignment);
}

/**
 * Re-key the library's integer community indices to a stable STRING id: the
 * lexicographically-smallest member node id of each community. Preserves the
 * old impl's "communityId is a node id" contract (and stability across runs
 * given the same partition), independent of the library's arbitrary integer
 * labelling.
 */
export function remapToRepresentativeIds(
  assignment: Record<string, number>,
): Map<string, string> {
  // index → smallest member node id
  const rep = new Map<number, string>();
  for (const nodeId in assignment) {
    const idx = assignment[nodeId];
    const cur = rep.get(idx);
    if (cur === undefined || nodeId < cur) rep.set(idx, nodeId);
  }

  const out = new Map<string, string>();
  for (const nodeId in assignment) {
    const idx = assignment[nodeId];
    out.set(nodeId, rep.get(idx)!);
  }
  return out;
}
