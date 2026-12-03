/**
 * Louvain partitioner tests.
 *
 * Run: bun test packages/connectome/__tests__/louvain_partition.test.ts
 *
 * Covers the pure, dependency-free partitionLouvain() helper that replaced the
 * bespoke O(n²) inline Louvain. This file imports ONLY louvain_partition.ts
 * (graphology + graphology-communities-louvain are pure-JS / Bun-native), so it
 * runs without the kuzu / sqlite-vec native bindings — the repo's pattern for
 * locally-testable helpers.
 *
 * The load-bearing test is the ≥100k-node synthetic benchmark with a WALL-CLOCK
 * CEILING: it is a regression guard so the "<10k
 * nodes" scale assumption (which the old inline impl quietly violated by ~33×,
 * timing out at ~4 min on a single sweep over a ~300k-node graph) can never
 * silently rot back in. A correct, edge-bounded Louvain finishes 100k nodes in
 * well under the ceiling.
 */

import { describe, expect, test } from 'bun:test';
import {
  partitionLouvain,
  remapToRepresentativeIds,
  type LouvainEdge,
} from '../integration/louvain_partition';

/** Deterministic small PRNG (mulberry32) so the benchmark graph is reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Build a synthetic clustered graph: `clusters` blocks of `perCluster` nodes
 * each, with dense intra-cluster edges and a handful of weak inter-cluster
 * bridges. Returns the node ids, the cluster each node belongs to, and the edge
 * list — a graph with unambiguous community structure Louvain should recover.
 */
function buildClusteredGraph(
  clusters: number,
  perCluster: number,
  intraEdgesPerNode: number,
  bridgesPerClusterPair: number,
  rng: () => number,
): { nodeIds: string[]; clusterOf: Map<string, number>; edges: LouvainEdge[] } {
  const nodeIds: string[] = [];
  const clusterOf = new Map<string, number>();
  const clusterNodes: string[][] = [];

  for (let c = 0; c < clusters; c++) {
    const block: string[] = [];
    for (let n = 0; n < perCluster; n++) {
      // Zero-pad so lexicographic order == numeric order (stable representative).
      const id = `n${String(c).padStart(4, '0')}_${String(n).padStart(5, '0')}`;
      nodeIds.push(id);
      clusterOf.set(id, c);
      block.push(id);
    }
    clusterNodes.push(block);
  }

  const edges: LouvainEdge[] = [];

  // Dense intra-cluster edges: each node links to a few random peers in-block,
  // PLUS a ring so every block is guaranteed connected (no accidental isolates).
  for (let c = 0; c < clusters; c++) {
    const block = clusterNodes[c];
    for (let i = 0; i < block.length; i++) {
      edges.push({ from: block[i], to: block[(i + 1) % block.length], weight: 5 });
      for (let k = 0; k < intraEdgesPerNode; k++) {
        const j = Math.floor(rng() * block.length);
        if (j !== i) edges.push({ from: block[i], to: block[j], weight: 5 });
      }
    }
  }

  // Sparse, WEAK inter-cluster bridges between consecutive clusters only, so the
  // block structure dominates modularity and Louvain keeps the clusters apart.
  for (let c = 0; c + 1 < clusters; c++) {
    for (let b = 0; b < bridgesPerClusterPair; b++) {
      const a = clusterNodes[c][Math.floor(rng() * perCluster)];
      const d = clusterNodes[c + 1][Math.floor(rng() * perCluster)];
      edges.push({ from: a, to: d, weight: 1 });
    }
  }

  return { nodeIds, clusterOf, edges };
}

describe('partitionLouvain — correctness', () => {
  test('empty graph → empty map', () => {
    expect(partitionLouvain([], []).size).toBe(0);
  });

  test('no edges → every node is its own singleton community (id === own id)', () => {
    const ids = ['a', 'b', 'c'];
    const part = partitionLouvain(ids, []);
    expect(part.size).toBe(3);
    for (const id of ids) expect(part.get(id)).toBe(id);
    expect(new Set(part.values()).size).toBe(3);
  });

  test('three tight cliques with no bridges → exactly 3 communities', () => {
    const rng = mulberry32(1);
    const { nodeIds, clusterOf, edges } = buildClusteredGraph(3, 6, 4, 0, rng);
    const part = partitionLouvain(nodeIds, edges);

    // Each cluster's nodes share one community id...
    for (let c = 0; c < 3; c++) {
      const members = nodeIds.filter((id) => clusterOf.get(id) === c);
      const cids = new Set(members.map((id) => part.get(id)));
      expect(cids.size).toBe(1);
    }
    // ...and there are exactly 3 distinct communities.
    expect(new Set(part.values()).size).toBe(3);
  });

  test('community id is a STRING node id == lexicographically-smallest member', () => {
    const rng = mulberry32(2);
    const { nodeIds, clusterOf, edges } = buildClusteredGraph(2, 5, 3, 0, rng);
    const part = partitionLouvain(nodeIds, edges);

    for (let c = 0; c < 2; c++) {
      const members = nodeIds.filter((id) => clusterOf.get(id) === c);
      const cid = part.get(members[0])!;
      expect(typeof cid).toBe('string');
      // The representative must be the smallest member id of its community.
      const sameCommunity = members.filter((id) => part.get(id) === cid);
      const smallest = [...sameCommunity].sort()[0];
      expect(cid).toBe(smallest);
    }
  });

  test('resolution parameter is honoured (higher γ → ≥ as many communities)', () => {
    const rng = mulberry32(3);
    const { nodeIds, edges } = buildClusteredGraph(4, 8, 4, 1, rng);
    const low = new Set(partitionLouvain(nodeIds, edges, { resolution: 0.5 }).values()).size;
    const high = new Set(partitionLouvain(nodeIds, edges, { resolution: 3 }).values()).size;
    expect(high).toBeGreaterThanOrEqual(low);
  });

  test('parallel / reverse-direction edges between a pair are folded, not errored', () => {
    // The graph-enrichment pipeline writes RELATED both directions; ensure that
    // doesn't throw on the undirected non-multi graph and still clusters.
    const ids = ['x', 'y', 'z'];
    const edges: LouvainEdge[] = [
      { from: 'x', to: 'y', weight: 2 },
      { from: 'y', to: 'x', weight: 2 }, // reverse of the same pair
      { from: 'y', to: 'z', weight: 2 },
      { from: 'z', to: 'y', weight: 2 },
      { from: 'x', to: 'z', weight: 2 },
      { from: 'z', to: 'x', weight: 2 },
    ];
    const part = partitionLouvain(ids, edges);
    expect(part.size).toBe(3);
    // One triangle → all three in one community.
    expect(new Set(part.values()).size).toBe(1);
  });
});

describe('remapToRepresentativeIds', () => {
  test('maps integer community indices to smallest member node id', () => {
    // community 0 = {b, a, c}; community 1 = {z, y}
    const assignment = { b: 0, a: 0, c: 0, z: 1, y: 1 };
    const out = remapToRepresentativeIds(assignment);
    expect(out.get('a')).toBe('a');
    expect(out.get('b')).toBe('a');
    expect(out.get('c')).toBe('a');
    expect(out.get('y')).toBe('y');
    expect(out.get('z')).toBe('y');
  });
});

describe('partitionLouvain — scale benchmark (regression guard)', () => {
  // The old inline O(n²) Louvain timed out at ~4 min on ONE sweep of a
  // ~300k-node graph. A correct edge-bounded Louvain does 100k nodes in seconds.
  // Ceiling is deliberately generous (CI / cold-cache headroom) while still being
  // ~1-2 orders of magnitude below the old timeout, so it can only fail if the
  // O(n²) behaviour ever regresses.
  const NODES = 100_000;
  const WALL_CLOCK_CEILING_MS = 30_000;

  test(
    `partitions ${NODES.toLocaleString()} nodes under ${WALL_CLOCK_CEILING_MS}ms and recovers the cluster structure`,
    () => {
      const clusters = 200;
      const perCluster = NODES / clusters; // 500
      const rng = mulberry32(42);

      const { nodeIds, clusterOf, edges } = buildClusteredGraph(
        clusters,
        perCluster,
        6, // intra edges per node — dense within cluster
        2, // weak bridges between consecutive clusters
        rng,
      );
      expect(nodeIds.length).toBe(NODES);

      const start = performance.now();
      const part = partitionLouvain(nodeIds, edges);
      const elapsedMs = performance.now() - start;

      // 1. Wall-clock ceiling — the load-bearing assertion.
      expect(elapsedMs).toBeLessThan(WALL_CLOCK_CEILING_MS);

      // 2. Every node got an assignment.
      expect(part.size).toBe(NODES);

      // 3. Structure recovered: far fewer communities than nodes, and within the
      //    same order of magnitude as the planted cluster count (Louvain may
      //    merge a few adjacent weakly-bridged blocks — allow a generous band).
      const communityCount = new Set(part.values()).size;
      expect(communityCount).toBeGreaterThan(clusters / 4);
      expect(communityCount).toBeLessThan(clusters * 4);
      expect(communityCount).toBeLessThan(NODES / 10);

      // 4. Spot-check: a sampled cluster's members mostly land together.
      //    (Louvain on a planted-partition graph keeps dense blocks intact.)
      const sampleCluster = 100;
      const members = nodeIds.filter((id) => clusterOf.get(id) === sampleCluster);
      const cidCounts = new Map<string, number>();
      for (const id of members) {
        const cid = part.get(id)!;
        cidCounts.set(cid, (cidCounts.get(cid) ?? 0) + 1);
      }
      const dominant = Math.max(...cidCounts.values());
      // ≥90% of the block shares a single community.
      expect(dominant / members.length).toBeGreaterThanOrEqual(0.9);

      // eslint-disable-next-line no-console
      console.log(
        `[louvain bench] ${NODES} nodes, ${edges.length} edges → ${communityCount} communities in ${elapsedMs.toFixed(0)}ms`,
      );
    },
    60_000, // bun-test per-test timeout: 2× the assertion ceiling for safety
  );
});
