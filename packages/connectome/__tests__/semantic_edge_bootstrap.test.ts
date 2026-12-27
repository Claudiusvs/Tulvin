/**
 * semantic_edge_bootstrap.test.ts — unit tests for the kNN RELATED-edge
 * bootstrap.
 *
 * Tests PURE logic + the runner against in-memory fakes — no Kuzu, no
 * sqlite-vec, no MCP server. The dependency seam (SemanticEdgeBootstrapDeps) is
 * fully faked so the chunking / cosine-floor / pair-dedup / real-edge-counting
 * / resumability behavior is exercised deterministically.
 *
 * Run: bun test packages/connectome/__tests__/semantic_edge_bootstrap.test.ts
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import {
  cy,
  readThrottleMs,
  chunkArray,
  progressPct,
  pairKey,
  cosineSimilarity,
  qualifyNeighbors,
  seedNeighbors,
  runEdgeBootstrap,
  MAX_BLOCK_MS,
  type EdgeBootstrapTaskState,
  type RunEdgeBootstrapOptions,
} from '../integration/semantic-edge-bootstrap';
import type { SemanticEdgeBootstrapDeps } from '../integration/semantic-edge-bootstrap-types';

// ─── cy() ─────────────────────────────────────────────────────────────────────

describe('cy — Cypher escaping', () => {
  test('wraps strings in single quotes', () => {
    expect(cy('abc')).toBe("'abc'");
  });
  test('escapes embedded single quotes and backslashes', () => {
    expect(cy("a'b")).toBe("'a\\'b'");
    expect(cy('a\\b')).toBe("'a\\\\b'");
  });
  test('emits numeric literals unquoted', () => {
    expect(cy(42)).toBe('42');
    expect(cy(0.6)).toBe('0.6');
  });
  test('emits NULL for null/undefined', () => {
    expect(cy(null)).toBe('NULL');
    expect(cy(undefined)).toBe('NULL');
  });
});

// ─── readThrottleMs ─────────────────────────────────────────────────────────

describe('readThrottleMs — env fallback chain', () => {
  let origOwn: string | undefined;
  let origEnrich: string | undefined;
  beforeEach(() => {
    origOwn = process.env.CONNECTOME_EDGE_BOOTSTRAP_THROTTLE_MS;
    origEnrich = process.env.CONNECTOME_ENRICH_THROTTLE_MS;
    delete process.env.CONNECTOME_EDGE_BOOTSTRAP_THROTTLE_MS;
    delete process.env.CONNECTOME_ENRICH_THROTTLE_MS;
  });
  afterEach(() => {
    if (origOwn === undefined) delete process.env.CONNECTOME_EDGE_BOOTSTRAP_THROTTLE_MS;
    else process.env.CONNECTOME_EDGE_BOOTSTRAP_THROTTLE_MS = origOwn;
    if (origEnrich === undefined) delete process.env.CONNECTOME_ENRICH_THROTTLE_MS;
    else process.env.CONNECTOME_ENRICH_THROTTLE_MS = origEnrich;
  });

  test('defaults to 200 when neither var is set', () => {
    expect(readThrottleMs()).toBe(200);
  });
  test('own var wins', () => {
    process.env.CONNECTOME_EDGE_BOOTSTRAP_THROTTLE_MS = '50';
    process.env.CONNECTOME_ENRICH_THROTTLE_MS = '999';
    expect(readThrottleMs()).toBe(50);
  });
  test('falls back to enrich var', () => {
    process.env.CONNECTOME_ENRICH_THROTTLE_MS = '123';
    expect(readThrottleMs()).toBe(123);
  });
  test('accepts 0 (no throttle)', () => {
    process.env.CONNECTOME_EDGE_BOOTSTRAP_THROTTLE_MS = '0';
    expect(readThrottleMs()).toBe(0);
  });
  test('ignores non-finite / negative and falls through', () => {
    process.env.CONNECTOME_EDGE_BOOTSTRAP_THROTTLE_MS = 'abc';
    process.env.CONNECTOME_ENRICH_THROTTLE_MS = '-5';
    expect(readThrottleMs()).toBe(200);
  });
});

// ─── chunkArray ─────────────────────────────────────────────────────────────

describe('chunkArray', () => {
  test('splits into equal chunks with a smaller tail', () => {
    expect(chunkArray([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
  test('one chunk when size >= length', () => {
    expect(chunkArray([1, 2, 3], 10)).toEqual([[1, 2, 3]]);
  });
  test('empty array → empty', () => {
    expect(chunkArray([], 3)).toEqual([]);
  });
  test('throws on size <= 0', () => {
    expect(() => chunkArray([1], 0)).toThrow(RangeError);
  });
});

// ─── progressPct ────────────────────────────────────────────────────────────

describe('progressPct', () => {
  test('0 total → 0 (no divide-by-zero)', () => {
    expect(progressPct(0, 0)).toBe(0);
  });
  test('rounds to nearest integer percent', () => {
    expect(progressPct(1, 3)).toBe(33);
    expect(progressPct(2, 3)).toBe(67);
    expect(progressPct(5, 5)).toBe(100);
  });
});

// ─── pairKey — order-independent dedup ──────────────────────────────────────

describe('pairKey — canonical undirected pair', () => {
  test('order-independent', () => {
    expect(pairKey('a', 'b')).toBe(pairKey('b', 'a'));
  });
  test('distinct pairs differ', () => {
    expect(pairKey('a', 'b')).not.toBe(pairKey('a', 'c'));
  });
  test('lexicographic canonicalization', () => {
    expect(pairKey('z', 'a')).toBe('a z');
    expect(pairKey('a', 'z')).toBe('a z');
  });
});

// ─── cosineSimilarity ───────────────────────────────────────────────────────

describe('cosineSimilarity', () => {
  test('identical vectors → 1', () => {
    expect(cosineSimilarity([1, 2, 3], [1, 2, 3])).toBeCloseTo(1, 6);
  });
  test('orthogonal vectors → 0', () => {
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 6);
  });
  test('opposite vectors → -1', () => {
    expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1, 6);
  });
  test('scale-invariant', () => {
    expect(cosineSimilarity([1, 1], [2, 2])).toBeCloseTo(1, 6);
  });
  test('zero-magnitude vector → 0 (no NaN)', () => {
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });
  test('Float32Array inputs supported', () => {
    expect(cosineSimilarity(new Float32Array([1, 0]), new Float32Array([1, 0]))).toBeCloseTo(1, 6);
  });
  test('length mismatch throws', () => {
    expect(() => cosineSimilarity([1, 2], [1])).toThrow(RangeError);
  });
});

// ─── qualifyNeighbors ───────────────────────────────────────────────────────

describe('qualifyNeighbors — floor + self-drop + sort', () => {
  const cos: Record<string, number> = { a: 0.95, b: 0.7, c: 0.5, d: 0.61 };
  const lookup = (id: string): number | null => (id in cos ? cos[id] : null);

  test('drops the seed itself', () => {
    const out = qualifyNeighbors('seed', ['seed', 'a'], () => 0.9, 0.6);
    expect(out.map((x) => x.id)).toEqual(['a']);
  });
  test('keeps only cosine >= floor', () => {
    const out = qualifyNeighbors('seed', ['a', 'b', 'c', 'd'], lookup, 0.6);
    // c (0.5) drops; a,b,d kept
    expect(out.map((x) => x.id).sort()).toEqual(['a', 'b', 'd']);
  });
  test('sorted by cosine descending', () => {
    const out = qualifyNeighbors('seed', ['b', 'a', 'd'], lookup, 0.6);
    // cos: a=0.95, b=0.7, d=0.61 → descending = a, b, d
    expect(out.map((x) => x.id)).toEqual(['a', 'b', 'd']);
  });
  test('drops candidates with no resolvable vector', () => {
    const out = qualifyNeighbors('seed', ['a', 'missing'], lookup, 0.6);
    expect(out.map((x) => x.id)).toEqual(['a']);
  });
  test('floor at exactly the boundary is inclusive', () => {
    const out = qualifyNeighbors('seed', ['b'], lookup, 0.7);
    expect(out.map((x) => x.id)).toEqual(['b']);
  });
});

// ─── runEdgeBootstrap — full integration over fakes ─────────────────────────

/**
 * Build a fake deps seam. Vectors are simple 2D points; "edges written" are
 * recorded by capturing the MERGE cypher strings. The fake Kuzu always
 * "creates" an edge (RETURN count(r) = 1) unless the seed/neighbor id starts
 * with 'ghost' (simulating the store↔graph node-coverage gap → MERGE no-op).
 */
function makeFakeDeps(opts: {
  vectors: Record<string, number[]>;
  knnOrder: Record<string, string[]>; // seedId → candidate ids (in knn order, may include self)
  recent?: string[];
  capturedMerges?: string[];
}): SemanticEdgeBootstrapDeps {
  const capturedMerges = opts.capturedMerges ?? [];
  return {
    kuzuQuerySync: (cypher: string) => {
      capturedMerges.push(cypher);
      // Simulate a no-op MERGE when either endpoint is a 'ghost' (no node).
      const isGhost = /id: 'ghost/.test(cypher);
      return {
        getAllSync: () => (isGhost ? [{ n: 0 }] : [{ n: 1 }]),
      };
    },
    getEmbedding: (id: string) => {
      const v = opts.vectors[id];
      return v ? new Float32Array(v) : null;
    },
    knn: (vec: Float32Array, _k: number) => {
      // Find which seed this vector belongs to and return its candidate order.
      // Compare via Float32 round-trip tolerance (getEmbedding returns Float32Array,
      // so the plain-JS source array won't be bit-identical).
      for (const [seedId, candidate] of Object.entries(opts.knnOrder)) {
        const sv = opts.vectors[seedId];
        if (
          sv &&
          sv.length === vec.length &&
          sv.every((x, i) => Math.abs(Math.fround(x) - vec[i]) < 1e-6)
        ) {
          return candidate.map((id) => ({ id, distance: 0 }));
        }
      }
      return [];
    },
    getAllEmbeddingIds: () => Object.keys(opts.vectors),
    recentSemanticIds: (_cutoff: number, limit: number) =>
      (opts.recent ?? Object.keys(opts.vectors)).slice(0, limit),
  };
}

function makeTaskState(overrides: Partial<EdgeBootstrapTaskState> = {}): EdgeBootstrapTaskState {
  return {
    taskId: 'test-task',
    status: 'running',
    seedsTotal: 0,
    seedsProcessed: 0,
    edgesWritten: 0,
    mergesSkipped: 0,
    belowFloor: 0,
    k: 8,
    cosineFloor: 0.6,
    chunkSize: 200,
    throttleMs: 0,
    startOffset: 0,
    errors: [],
    startedAt: new Date().toISOString(),
    completedAt: null,
    errorMessage: null,
    ...overrides,
  };
}

const baseOpts: RunEdgeBootstrapOptions = {
  k: 8,
  cosineFloor: 0.6,
  edgeType: 'similarity',
  startOffset: 0,
  limit: null,
};

describe('runEdgeBootstrap — runner over fakes', () => {
  test('writes a RELATED edge for above-floor neighbors, counts real edges', async () => {
    // a and b are near-identical (cos≈1); c is orthogonal to a (cos≈0).
    const deps = makeFakeDeps({
      vectors: { a: [1, 0], b: [1, 0.01], c: [0, 1] },
      knnOrder: { a: ['a', 'b', 'c'], b: ['b', 'a', 'c'], c: ['c', 'a', 'b'] },
    });
    const state = makeTaskState();
    await runEdgeBootstrap(deps, state, baseOpts);

    expect(state.status).toBe('completed');
    expect(state.seedsProcessed).toBe(3);
    expect(state.seedsTotal).toBe(3);
    // a→b and b→a are above floor; c links to nothing above 0.6.
    expect(state.edgesWritten).toBe(2);
    expect(state.mergesSkipped).toBe(0);
  });

  test('MERGE no-op (store↔graph gap) counts as mergesSkipped, not an edge', async () => {
    // ghost1 has a vector + a near neighbor, but the Kuzu node is missing.
    const deps = makeFakeDeps({
      vectors: { ghost1: [1, 0], real: [1, 0] },
      knnOrder: { ghost1: ['ghost1', 'real'], real: ['real', 'ghost1'] },
    });
    const state = makeTaskState();
    await runEdgeBootstrap(deps, state, baseOpts);
    expect(state.status).toBe('completed');
    // ghost1→real MERGE no-ops (ghost endpoint) → skipped.
    // real→ghost1 MERGE no-ops (ghost endpoint) → skipped.
    expect(state.edgesWritten).toBe(0);
    expect(state.mergesSkipped).toBe(2);
  });

  test('respects the cosine floor — below-floor neighbors are not written', async () => {
    const deps = makeFakeDeps({
      vectors: { a: [1, 0], far: [0.2, 1] }, // cos(a,far) ≈ 0.196 < 0.6
      knnOrder: { a: ['a', 'far'], far: ['far', 'a'] },
    });
    const state = makeTaskState();
    await runEdgeBootstrap(deps, state, baseOpts);
    expect(state.edgesWritten).toBe(0);
    expect(state.belowFloor).toBeGreaterThan(0);
  });

  test('caps neighbors at k', async () => {
    // seed near 5 others, all above floor, but k=2.
    const vectors: Record<string, number[]> = {
      seed: [1, 0],
      n1: [1, 0.01], n2: [1, 0.02], n3: [1, 0.03], n4: [1, 0.04], n5: [1, 0.05],
    };
    const deps = makeFakeDeps({
      vectors,
      knnOrder: { seed: ['seed', 'n1', 'n2', 'n3', 'n4', 'n5'] },
    });
    // Only `seed` as a seed so we count its out-edges precisely.
    const state = makeTaskState();
    await runEdgeBootstrap(deps, state, { ...baseOpts, k: 2, seedIds: ['seed'] });
    expect(state.edgesWritten).toBe(2);
  });

  test('resumability — startOffset + limit slice the sorted seed set', async () => {
    const vectors: Record<string, number[]> = {
      e1: [1, 0], e2: [1, 0], e3: [1, 0], e4: [1, 0],
    };
    const knnOrder: Record<string, string[]> = {
      e1: ['e1', 'e2'], e2: ['e2', 'e3'], e3: ['e3', 'e4'], e4: ['e4', 'e1'],
    };
    const deps = makeFakeDeps({ vectors, knnOrder });
    const state = makeTaskState();
    // sorted seeds = [e1,e2,e3,e4]; offset 1 limit 2 → [e2,e3]
    await runEdgeBootstrap(deps, state, { ...baseOpts, startOffset: 1, limit: 2 });
    expect(state.seedsTotal).toBe(2);
    expect(state.seedsProcessed).toBe(2);
  });

  test('seedIds allow-list scopes the run', async () => {
    const vectors: Record<string, number[]> = { a: [1, 0], b: [1, 0], c: [1, 0] };
    const knnOrder: Record<string, string[]> = {
      a: ['a', 'b'], b: ['b', 'c'], c: ['c', 'a'],
    };
    const deps = makeFakeDeps({ vectors, knnOrder });
    const state = makeTaskState();
    await runEdgeBootstrap(deps, state, { ...baseOpts, seedIds: ['a'] });
    expect(state.seedsTotal).toBe(1);
    expect(state.seedsProcessed).toBe(1);
  });

  test('lookbackHours path uses recentSemanticIds', async () => {
    const vectors: Record<string, number[]> = { a: [1, 0], b: [1, 0], c: [1, 0] };
    const knnOrder: Record<string, string[]> = {
      a: ['a', 'b'], b: ['b', 'a'], c: ['c', 'a'],
    };
    const deps = makeFakeDeps({ vectors, knnOrder, recent: ['a', 'b'] });
    const state = makeTaskState();
    await runEdgeBootstrap(deps, state, { ...baseOpts, lookbackHours: 36, lookbackLimit: 10 });
    expect(state.seedsTotal).toBe(2); // only the 2 "recent" ids
  });

  test('lookbackHours without recentSemanticIds dep → fails cleanly', async () => {
    const deps = makeFakeDeps({ vectors: { a: [1, 0] }, knnOrder: { a: ['a'] } });
    // strip the recent fn
    delete (deps as { recentSemanticIds?: unknown }).recentSemanticIds;
    const state = makeTaskState();
    await runEdgeBootstrap(deps, state, { ...baseOpts, lookbackHours: 1 });
    expect(state.status).toBe('failed');
    expect(state.errorMessage).toContain('recentSemanticIds');
  });

  test('seed with no embedding is skipped (not an error)', async () => {
    const deps = makeFakeDeps({
      vectors: { a: [1, 0] }, // 'novec' enumerated but has no vector
      knnOrder: { a: ['a'] },
    });
    // Force getAllEmbeddingIds to include a vectorless id.
    const orig = deps.getAllEmbeddingIds;
    deps.getAllEmbeddingIds = () => [...orig(), 'novec'];
    const state = makeTaskState();
    await runEdgeBootstrap(deps, state, baseOpts);
    expect(state.status).toBe('completed');
    expect(state.seedsProcessed).toBe(2);
    expect(state.errors.length).toBe(0);
  });

  test('slow seeds: the event loop gets a turn between seeds, not only between chunks', async () => {
    const vectors: Record<string, number[]> = {};
    const knnOrder: Record<string, string[]> = {};
    for (let i = 0; i < 6; i++) {
      vectors[`s${i}`] = [1, i / 100];
      knnOrder[`s${i}`] = [`s${i}`];
    }
    const deps = makeFakeDeps({ vectors, knnOrder });
    const knn = deps.knn;
    deps.knn = (vec, k) => {
      const until = performance.now() + MAX_BLOCK_MS + 10; // one seed blocks, like a brute-force scan
      while (performance.now() < until) { /* busy */ }
      return knn(vec, k);
    };
    const state = makeTaskState(); // all 6 seeds fit in one chunk
    const seenAt: number[] = [];
    const timer = setInterval(() => seenAt.push(state.seedsProcessed), 1);
    await runEdgeBootstrap(deps, state, baseOpts);
    clearInterval(timer);
    expect(state.seedsProcessed).toBe(6);
    // Other work ran while seeds were still being processed.
    expect(seenAt.filter((n) => n > 0 && n < 6).length).toBeGreaterThanOrEqual(3);
  });

  test('idempotent in-run dedup — mutual neighbors in one shortlist MERGE once per direction', async () => {
    // Single seed; shortlist contains a duplicate of the same neighbor.
    const deps = makeFakeDeps({
      vectors: { seed: [1, 0], x: [1, 0] },
      knnOrder: { seed: ['seed', 'x', 'x'] }, // x appears twice
    });
    const state = makeTaskState();
    await runEdgeBootstrap(deps, state, { ...baseOpts, seedIds: ['seed'] });
    // Despite x twice, only one seed→x edge.
    expect(state.edgesWritten).toBe(1);
  });

  test('the MERGE cypher carries edge_type and a numeric weight', async () => {
    const captured: string[] = [];
    const deps = makeFakeDeps({
      vectors: { a: [1, 0], b: [1, 0] },
      knnOrder: { a: ['a', 'b'] },
      capturedMerges: captured,
    });
    const state = makeTaskState();
    await runEdgeBootstrap(deps, state, { ...baseOpts, seedIds: ['a'], edgeType: 'similarity' });
    const mergeCy = captured.find((c) => c.includes('MERGE (a)-[r:RELATED]->(b)'));
    expect(mergeCy).toBeDefined();
    expect(mergeCy!).toContain("r.edge_type = 'similarity'");
    expect(mergeCy!).toContain('RETURN count(r) AS n');
  });
});

// ─── seedNeighbors (shared with scripts/rebuild-graph.ts) ──────────────────

describe('seedNeighbors — the per-seed step the graph rebuild reuses', () => {
  const vecs: Record<string, number[]> = {
    s: [1, 0, 0],
    a: [0.9, 0.1, 0],
    b: [0.7, 0.7, 0],
    c: [0, 1, 0],
  };
  const deps = {
    getEmbedding: (id: string) => (vecs[id] ? Float32Array.from(vecs[id]) : null),
    knn: (_v: Float32Array, k: number) => ['s', 'a', 'b', 'c', 'gone'].slice(0, k).map((id, i) => ({ id, distance: i })),
  };

  test('asks for k+1, drops self and sub-floor candidates, best first, capped at k', () => {
    const r = seedNeighbors(deps, 's', Float32Array.from(vecs.s), 3, 0.6);
    expect(r.qualified.map((q) => q.id)).toEqual(['a', 'b']);
    expect(r.qualified[0].cosine).toBeCloseTo(cosineSimilarity(Float32Array.from(vecs.s), Float32Array.from(vecs.a)), 12);
    expect(r.belowFloor).toBe(1); // c
    expect(seedNeighbors(deps, 's', Float32Array.from(vecs.s), 1, 0.6).qualified.map((q) => q.id)).toEqual(['a']);
  });

  test('a throwing kNN propagates (the runner records it per seed)', () => {
    expect(() => seedNeighbors({ ...deps, knn: () => { throw new Error('boom'); } }, 's', Float32Array.from(vecs.s), 3, 0.6)).toThrow('boom');
  });
});
