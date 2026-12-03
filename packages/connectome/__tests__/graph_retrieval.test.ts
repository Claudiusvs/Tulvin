/**
 * Graph-aware retrieval — unit tests.
 *
 * Run with: bun test packages/connectome/__tests__/graph_retrieval.test.ts
 *
 * Constraint: same as extraction.test.ts / graph_enrichment.test.ts —
 * no native binaries (ollama / kuzu / umap-js).  Tests cover:
 *
 *   Flag-gate
 *   - isGraphRetrievalEnabled() returns false when env var absent
 *   - isGraphRetrievalEnabled() returns false when env var is 'off'
 *   - isGraphRetrievalEnabled() returns true when env var is 'on'
 *   - buildCandidateLociMap() is a no-op when flag is off
 *   - deriveQueryLocus() returns undefined when flag is off
 *   - multiSeedGraphRerank() returns input unchanged when flag is off
 *   - communityBoost() returns input unchanged when flag is off
 *   - applyGraphAwareRerank() returns input unchanged when flag is off
 *   - computeSpatialScores() returns empty map when flag is off
 *
 *   communityBoost — logic tests (no Storage dependency)
 *   - no-op when no results have community_id metadata
 *   - candidates sharing a high-scoring community get a score boost
 *   - boost is bounded by maxBoost
 *   - candidates without community_id are unaffected by community boost
 *   - results remain sorted by score after boost
 *   - topK parameter controls which results count as the high-scoring anchor
 *
 *   multiSeedGraphRerank — structure tests (stub Storage)
 *   - returns input unchanged when results is empty
 *   - returns input unchanged when no semantic candidates in results
 *   - properly blends proximity: boosted score > original score
 *   - gracefully handles Storage.kuzu.spreadingActivation throwing
 *   - normalises proximity scores relative to max (score proportional)
 *
 *   computeSpatialScores — pure math tests (no Storage)
 *   - returns empty map when queryLocus is undefined
 *   - computes spatialProximityScore for each candidate locus
 *   - identical loci produce score 1.0
 *   - distant loci produce score < 1.0
 *
 *   Locus passthrough — integration of buildCandidateLociMap + deriveQueryLocus
 *   - buildCandidateLociMap returns loci for candidates that have stored loci
 *   - buildCandidateLociMap omits candidates without stored loci
 *   - deriveQueryLocus picks the first semantic candidate with a locus
 *   - deriveQueryLocus skips non-semantic candidates
 *   - deriveQueryLocus returns undefined when no semantic candidate has a locus
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import {
  isGraphRetrievalEnabled,
  buildCandidateLociMap,
  deriveQueryLocus,
  multiSeedGraphRerank,
  communityBoost,
  applyGraphAwareRerank,
  computeSpatialScores,
} from '../retrieval/graph_retrieval';
import type { RetrieveResult } from '../retrieval/types';
import type { Candidate } from '../retrieval/per-type';
import type { Engram } from '../types';

// Locus type: [x, y] 2D coordinate — matches cognitive_map.Locus without the import.
type Locus = [number, number];

// Pure spatial proximity formula (mirrors cognitive_map.spatialProximityScore).
// Inlined here to avoid importing umap-js (native dep) via cognitive_map/index.ts.
function spatialProximityScore(a: Locus, b: Locus): number {
  const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
  return 1 / (1 + dist);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

let savedEnv: string | undefined;

function setFlag(val: string | undefined) {
  if (val === undefined) {
    delete process.env.CONNECTOME_GRAPH_RETRIEVAL;
  } else {
    process.env.CONNECTOME_GRAPH_RETRIEVAL = val;
  }
}

function makeRetrieveResult(
  id: string,
  score: number,
  type: 'semantic' | 'episodic' | 'implicit' = 'semantic',
  communityId?: string | number,
): RetrieveResult {
  const engram = {
    id,
    type,
    group_id: 'test',
    activation_strength: 0.5,
    uncertainty: 0.0,
    last_accessed: Date.now(),
    tags: [],
    metadata: communityId !== undefined ? { community_id: communityId } : undefined,
    content: {
      subtype: 'general',
      subject: id,
      predicate: 'test',
      object: 'value',
      valid_from: Date.now(),
      assertion_confidence: 0.9,
      source_provenance: { kind: 'agent', ref: 'test', time: Date.now(), method: 'test' },
    },
  } as unknown as Engram;

  return {
    engram,
    score,
    relevance: score,
    recencyFactor: 1,
    activationFactor: 1,
    centralityFactor: 1,
    emotionFactor: 1,
    uncertaintyFactor: 1,
    diversityFactor: 1,
    passedForgettingGate: true,
    spreadingPreActivated: false,
  };
}

function makeCandidate(
  id: string,
  relevance = 0.8,
  type: 'semantic' | 'episodic' = 'semantic',
): Candidate {
  return {
    engram: makeRetrieveResult(id, relevance, type).engram,
    relevance,
  };
}

/**
 * Stub Storage that simulates loci stored in SQLite.
 * No native binary required.
 */
function makeStubStorage(lociById: Map<string, Locus>) {
  return {
    sqlite: {
      getLocus(id: string): Locus | null {
        return lociById.get(id) ?? null;
      },
    },
    kuzu: {
      spreadingActivation(
        seedId: string,
        _hops: number,
      ): Array<{ id: string; weight: number; hops: number }> {
        // Return empty spread by default (no graph edges in stub).
        return [];
      },
    },
  };
}

/**
 * Stub Storage where kuzu.spreadingActivation returns
 * pre-wired neighbors for given seeds.
 */
function makeSpreadingStubStorage(
  spreadMap: Map<string, Array<{ id: string; weight: number; hops: number }>>,
) {
  return {
    sqlite: { getLocus: (_id: string) => null },
    kuzu: {
      spreadingActivation(
        seedId: string,
        _hops: number,
      ): Array<{ id: string; weight: number; hops: number }> {
        return spreadMap.get(seedId) ?? [];
      },
    },
  };
}

/**
 * Stub Storage where kuzu.spreadingActivation always throws.
 */
function makeThrowingKuzuStorage() {
  return {
    sqlite: { getLocus: (_id: string) => null },
    kuzu: {
      spreadingActivation(_seedId: string, _hops: number): never {
        throw new Error('Kuzu unavailable');
      },
    },
  };
}

// ─── Flag-gate tests ──────────────────────────────────────────────────────────

describe('isGraphRetrievalEnabled — flag-gate', () => {
  beforeEach(() => { savedEnv = process.env.CONNECTOME_GRAPH_RETRIEVAL; });
  afterEach(() => { setFlag(savedEnv); });

  test('returns false when env var is absent', () => {
    setFlag(undefined);
    expect(isGraphRetrievalEnabled()).toBe(false);
  });

  test('returns false when env var is "off"', () => {
    setFlag('off');
    expect(isGraphRetrievalEnabled()).toBe(false);
  });

  test('returns false when env var is empty string', () => {
    setFlag('');
    expect(isGraphRetrievalEnabled()).toBe(false);
  });

  test('returns true when env var is "on"', () => {
    setFlag('on');
    expect(isGraphRetrievalEnabled()).toBe(true);
  });
});

describe('Flag-gated no-ops (flag off)', () => {
  beforeEach(() => { savedEnv = process.env.CONNECTOME_GRAPH_RETRIEVAL; setFlag(undefined); });
  afterEach(() => { setFlag(savedEnv); });

  test('buildCandidateLociMap returns empty Map when flag off', () => {
    const storage = makeStubStorage(new Map([['a', [1, 2] as Locus]]));
    const candidates = [makeCandidate('a')];
    const result = buildCandidateLociMap(storage as any, candidates);
    expect(result.size).toBe(0);
  });

  test('deriveQueryLocus returns undefined when flag off', () => {
    const storage = makeStubStorage(new Map([['a', [1, 2] as Locus]]));
    const candidates = [makeCandidate('a')];
    const result = deriveQueryLocus(storage as any, candidates);
    expect(result).toBeUndefined();
  });

  test('multiSeedGraphRerank returns input unchanged when flag off', () => {
    const storage = makeSpreadingStubStorage(new Map());
    const results = [makeRetrieveResult('a', 0.9), makeRetrieveResult('b', 0.8)];
    const reranked = multiSeedGraphRerank(results, storage as any);
    expect(reranked).toBe(results);   // same reference — not copied
  });

  test('communityBoost returns input unchanged when flag off', () => {
    const results = [
      makeRetrieveResult('a', 0.9, 'semantic', 'c1'),
      makeRetrieveResult('b', 0.8, 'semantic', 'c1'),
    ];
    const boosted = communityBoost(results);
    expect(boosted).toBe(results);
  });

  test('applyGraphAwareRerank returns input unchanged when flag off', () => {
    const storage = makeSpreadingStubStorage(new Map());
    const results = [makeRetrieveResult('a', 0.9)];
    const out = applyGraphAwareRerank(results, storage as any);
    expect(out).toBe(results);
  });

  test('computeSpatialScores returns empty map when flag off', () => {
    const loci = new Map<string, Locus>([['a', [0, 0]]]);
    const out = computeSpatialScores(loci, [1, 1]);
    expect(out.size).toBe(0);
  });
});

// ─── communityBoost — logic tests ────────────────────────────────────────────

describe('communityBoost (flag on)', () => {
  beforeEach(() => { savedEnv = process.env.CONNECTOME_GRAPH_RETRIEVAL; setFlag('on'); });
  afterEach(() => { setFlag(savedEnv); });

  test('no-op when no result has community_id metadata', () => {
    const results = [
      makeRetrieveResult('a', 0.9, 'semantic', undefined),
      makeRetrieveResult('b', 0.7, 'semantic', undefined),
    ];
    const originalScoreA = results[0].score;
    const originalScoreB = results[1].score;
    const boosted = communityBoost(results);
    expect(boosted[0].score).toBeCloseTo(originalScoreA);
    expect(boosted[1].score).toBeCloseTo(originalScoreB);
  });

  test('candidates sharing a high-scoring community get a score boost', () => {
    const results = [
      makeRetrieveResult('a', 0.9, 'semantic', 'c1'),  // top result, community c1
      makeRetrieveResult('b', 0.8, 'semantic', 'c1'),  // also c1 — should be boosted
      makeRetrieveResult('c', 0.7, 'semantic', 'c2'),  // different community
    ];
    const boosted = communityBoost(results, { topK: 3, maxBoost: 0.1 });

    // b is in the dominant community (c1 appears 2/3 times in top-3)
    const bResult = boosted.find((r) => r.engram.id === 'b')!;
    const cResult = boosted.find((r) => r.engram.id === 'c')!;
    // b: c1 count=2 → boost = min(0.1, 2/3 × 0.1) = 0.0667 → score > 0.8 × 1.0667 > 0.8
    expect(bResult.score).toBeGreaterThan(0.8);
    // c: c2 count=1 → boost = min(0.1, 1/3 × 0.1) = 0.0333 → c gets a minor boost too
    // The key assertion is that b (dominant community) is boosted MORE than c
    expect(bResult.score - 0.8).toBeGreaterThan(cResult.score - 0.7);
  });

  test('boost does not exceed maxBoost', () => {
    const maxBoost = 0.05;
    const results = [
      makeRetrieveResult('a', 1.0, 'semantic', 'c1'),
      makeRetrieveResult('b', 0.9, 'semantic', 'c1'),
      makeRetrieveResult('c', 0.8, 'semantic', 'c1'),
    ];
    const boosted = communityBoost(results, { topK: 3, maxBoost });
    for (const r of boosted) {
      const original = results.find((x) => x.engram.id === r.engram.id)!.score;
      const diff = r.score - original;
      expect(diff).toBeLessThanOrEqual(original * maxBoost + 1e-9);
    }
  });

  test('candidates without community_id are unaffected', () => {
    const results = [
      makeRetrieveResult('a', 0.9, 'semantic', 'c1'),
      makeRetrieveResult('b', 0.8, 'semantic', undefined),  // no community
    ];
    const boosted = communityBoost(results, { topK: 5, maxBoost: 0.1 });
    const bResult = boosted.find((r) => r.engram.id === 'b')!;
    expect(bResult.score).toBeCloseTo(0.8);  // unchanged
  });

  test('results remain sorted by score after boost', () => {
    const results = [
      makeRetrieveResult('a', 0.9, 'semantic', 'c1'),
      makeRetrieveResult('b', 0.8, 'semantic', 'c1'),
      makeRetrieveResult('c', 0.7, 'semantic', 'c2'),
    ];
    const boosted = communityBoost(results);
    for (let i = 1; i < boosted.length; i++) {
      expect(boosted[i - 1].score).toBeGreaterThanOrEqual(boosted[i].score);
    }
  });

  test('topK=1 means only top result counts for community signal', () => {
    const results = [
      makeRetrieveResult('a', 0.9, 'semantic', 'c1'),  // top-1 anchor
      makeRetrieveResult('b', 0.7, 'semantic', 'c1'),  // would be boosted if topK>=2
      makeRetrieveResult('c', 0.5, 'semantic', 'c2'),
    ];
    // topK=1: only result 'a' is in the anchor window.
    // c1 appears 1/1 time → full community boost.
    // But b is ALSO in c1 and should be boosted because c1 is in the anchor.
    const boosted = communityBoost(results, { topK: 1, maxBoost: 0.1 });
    const bResult = boosted.find((r) => r.engram.id === 'b')!;
    expect(bResult.score).toBeGreaterThan(0.7);  // c1 is represented in top-1

    // c is NOT in the anchor community (c2 not in top-1)
    const cResult = boosted.find((r) => r.engram.id === 'c')!;
    expect(cResult.score).toBeCloseTo(0.5);
  });

  test('numeric community_id works as well as string', () => {
    const results = [
      makeRetrieveResult('a', 0.9, 'semantic', 42),
      makeRetrieveResult('b', 0.8, 'semantic', 42),
    ];
    const boosted = communityBoost(results, { topK: 5, maxBoost: 0.1 });
    const bResult = boosted.find((r) => r.engram.id === 'b')!;
    expect(bResult.score).toBeGreaterThan(0.8);
  });

  test('no-op on empty results', () => {
    const boosted = communityBoost([]);
    expect(boosted).toHaveLength(0);
  });
});

// ─── multiSeedGraphRerank — stub-storage tests ───────────────────────────────

describe('multiSeedGraphRerank (flag on)', () => {
  beforeEach(() => { savedEnv = process.env.CONNECTOME_GRAPH_RETRIEVAL; setFlag('on'); });
  afterEach(() => { setFlag(savedEnv); });

  test('returns input unchanged when results is empty', () => {
    const storage = makeSpreadingStubStorage(new Map());
    const out = multiSeedGraphRerank([], storage as any);
    expect(out).toHaveLength(0);
  });

  test('returns input unchanged when no semantic candidates in results', () => {
    const results = [
      makeRetrieveResult('a', 0.9, 'episodic'),
      makeRetrieveResult('b', 0.8, 'implicit'),
    ];
    const storage = makeSpreadingStubStorage(new Map());
    const out = multiSeedGraphRerank(results, storage as any);
    // No seeds picked (no semantic candidates) → input unchanged
    expect(out[0].score).toBeCloseTo(results[0].score);
    expect(out[1].score).toBeCloseTo(results[1].score);
  });

  test('returns input unchanged when spreading activation is empty for all seeds', () => {
    const results = [
      makeRetrieveResult('a', 0.9, 'semantic'),
      makeRetrieveResult('b', 0.8, 'semantic'),
    ];
    // No neighbors wired → spreading activation returns [] for every seed
    const storage = makeSpreadingStubStorage(new Map());
    const out = multiSeedGraphRerank(results, storage as any);
    expect(out[0].score).toBeCloseTo(results[0].score);
    expect(out[1].score).toBeCloseTo(results[1].score);
  });

  test('boosts score of a candidate adjacent to the top seed', () => {
    // 'a' is the top semantic seed.
    // 'b' is adjacent to 'a' in the graph (weight 2.0).
    // 'c' has no graph neighbours.
    const results = [
      makeRetrieveResult('a', 0.9, 'semantic'),
      makeRetrieveResult('c', 0.85, 'semantic'),  // raw score higher than b
      makeRetrieveResult('b', 0.8, 'semantic'),   // graph adjacent to a
    ];
    const spreadMap = new Map([
      ['a', [{ id: 'b', weight: 2.0, hops: 1 }]],
    ]);
    const storage = makeSpreadingStubStorage(spreadMap);
    const out = multiSeedGraphRerank(results, storage as any, {
      graphProximityWeight: 0.5,
      maxSeeds: 1,
    });
    const bResult = out.find((r) => r.engram.id === 'b')!;
    expect(bResult.score).toBeGreaterThan(0.8);  // boosted
  });

  test('re-orders results so graph-adjacent candidate ranks above non-adjacent', () => {
    const results = [
      makeRetrieveResult('a', 0.9, 'semantic'),
      makeRetrieveResult('c', 0.85, 'semantic'),  // high raw score, no adjacency
      makeRetrieveResult('b', 0.50, 'semantic'),  // low raw score, directly adjacent
    ];
    const spreadMap = new Map([
      ['a', [{ id: 'b', weight: 5.0, hops: 1 }]],
    ]);
    const storage = makeSpreadingStubStorage(spreadMap);
    const out = multiSeedGraphRerank(results, storage as any, {
      graphProximityWeight: 1.0,
      maxSeeds: 1,
    });
    const bIdx = out.findIndex((r) => r.engram.id === 'b');
    const cIdx = out.findIndex((r) => r.engram.id === 'c');
    // b's boosted score (0.5 × 1 + 1.0 × 1.0 = 1.0) should beat c (0.85)
    expect(bIdx).toBeLessThan(cIdx);
  });

  test('gracefully handles Kuzu throwing — returns input unchanged', () => {
    const results = [
      makeRetrieveResult('a', 0.9, 'semantic'),
      makeRetrieveResult('b', 0.8, 'semantic'),
    ];
    const storage = makeThrowingKuzuStorage();
    const out = multiSeedGraphRerank(results, storage as any);
    // All seeds threw → anySpread=false → input returned unchanged
    expect(out[0].score).toBeCloseTo(results[0].score);
    expect(out[1].score).toBeCloseTo(results[1].score);
  });

  test('maxSeeds limits the number of seeds queried', () => {
    let queriedSeeds: string[] = [];
    const storage = {
      sqlite: { getLocus: (_id: string) => null },
      kuzu: {
        spreadingActivation(seedId: string, _hops: number) {
          queriedSeeds.push(seedId);
          return [];
        },
      },
    };
    const results = [
      makeRetrieveResult('a', 0.9, 'semantic'),
      makeRetrieveResult('b', 0.8, 'semantic'),
      makeRetrieveResult('c', 0.7, 'semantic'),
      makeRetrieveResult('d', 0.6, 'semantic'),
    ];
    multiSeedGraphRerank(results, storage as any, { maxSeeds: 2 });
    expect(queriedSeeds.length).toBeLessThanOrEqual(2);
  });

  test('proximity scores are normalised: highest-proximity candidate gets max blend', () => {
    const results = [
      makeRetrieveResult('a', 0.9, 'semantic'),
      makeRetrieveResult('b', 0.5, 'semantic'),  // weight 4.0 → normalised 1.0
      makeRetrieveResult('c', 0.5, 'semantic'),  // weight 2.0 → normalised 0.5
    ];
    const spreadMap = new Map([
      ['a', [
        { id: 'b', weight: 4.0, hops: 1 },
        { id: 'c', weight: 2.0, hops: 1 },
      ]],
    ]);
    const storage = makeSpreadingStubStorage(spreadMap);
    const out = multiSeedGraphRerank(results, storage as any, {
      graphProximityWeight: 1.0,
      maxSeeds: 1,
    });
    const bResult = out.find((r) => r.engram.id === 'b')!;
    const cResult = out.find((r) => r.engram.id === 'c')!;
    // b: 0.5 × (1 + 1.0 × 1.0) = 1.0
    // c: 0.5 × (1 + 1.0 × 0.5) = 0.75
    expect(bResult.score).toBeCloseTo(1.0, 5);
    expect(cResult.score).toBeCloseTo(0.75, 5);
    expect(bResult.score).toBeGreaterThan(cResult.score);
  });
});

// ─── computeSpatialScores — pure math tests ───────────────────────────────────

describe('computeSpatialScores (flag on)', () => {
  beforeEach(() => { savedEnv = process.env.CONNECTOME_GRAPH_RETRIEVAL; setFlag('on'); });
  afterEach(() => { setFlag(savedEnv); });

  test('returns empty map when queryLocus is undefined', () => {
    const loci = new Map<string, Locus>([['a', [0, 0]]]);
    const out = computeSpatialScores(loci, undefined);
    expect(out.size).toBe(0);
  });

  test('identical loci produce score 1.0', () => {
    const loci = new Map<string, Locus>([['a', [3, 7]]]);
    const out = computeSpatialScores(loci, [3, 7]);
    expect(out.get('a')).toBeCloseTo(1.0, 5);
  });

  test('distant loci produce score less than 1.0', () => {
    const loci = new Map<string, Locus>([['a', [100, 100]]]);
    const out = computeSpatialScores(loci, [0, 0]);
    expect(out.get('a')).toBeLessThan(1.0);
    expect(out.get('a')).toBeGreaterThan(0);
  });

  test('score matches direct spatialProximityScore call', () => {
    const queryLocus: Locus = [2, 5];
    const candidateLocus: Locus = [4, 1];
    const loci = new Map<string, Locus>([['a', candidateLocus]]);
    const out = computeSpatialScores(loci, queryLocus);
    expect(out.get('a')).toBeCloseTo(spatialProximityScore(queryLocus, candidateLocus), 8);
  });

  test('processes multiple candidates correctly', () => {
    const queryLocus: Locus = [0, 0];
    const loci = new Map<string, Locus>([
      ['near', [1, 0]],
      ['far',  [10, 0]],
    ]);
    const out = computeSpatialScores(loci, queryLocus);
    expect(out.get('near')!).toBeGreaterThan(out.get('far')!);
  });
});

// ─── Locus passthrough — stub-storage tests ────────────────────────────────────

describe('buildCandidateLociMap (flag on)', () => {
  beforeEach(() => { savedEnv = process.env.CONNECTOME_GRAPH_RETRIEVAL; setFlag('on'); });
  afterEach(() => { setFlag(savedEnv); });

  test('returns loci for candidates that have stored loci', () => {
    const lociById = new Map<string, Locus>([
      ['a', [1, 2]],
      ['b', [3, 4]],
    ]);
    const storage = makeStubStorage(lociById);
    const candidates = [makeCandidate('a'), makeCandidate('b'), makeCandidate('c')];
    const out = buildCandidateLociMap(storage as any, candidates);
    expect(out.get('a')).toEqual([1, 2]);
    expect(out.get('b')).toEqual([3, 4]);
    expect(out.has('c')).toBe(false);  // no locus stored for c
  });

  test('returns empty map when no candidates have stored loci', () => {
    const storage = makeStubStorage(new Map());
    const candidates = [makeCandidate('a'), makeCandidate('b')];
    const out = buildCandidateLociMap(storage as any, candidates);
    expect(out.size).toBe(0);
  });

  test('returns empty map when candidates list is empty', () => {
    const storage = makeStubStorage(new Map([['a', [1, 0] as Locus]]));
    const out = buildCandidateLociMap(storage as any, []);
    expect(out.size).toBe(0);
  });

  test('gracefully handles SQLite throwing — returns empty map', () => {
    const storage = {
      sqlite: {
        getLocus(_id: string): never {
          throw new Error('SQLite error');
        },
      },
      kuzu: { spreadingActivation: () => [] },
    };
    const candidates = [makeCandidate('a')];
    const out = buildCandidateLociMap(storage as any, candidates);
    expect(out.size).toBe(0);
  });
});

describe('deriveQueryLocus (flag on)', () => {
  beforeEach(() => { savedEnv = process.env.CONNECTOME_GRAPH_RETRIEVAL; setFlag('on'); });
  afterEach(() => { setFlag(savedEnv); });

  test('picks the first semantic candidate with a stored locus', () => {
    const lociById = new Map<string, Locus>([
      ['sem1', [5, 10]],
    ]);
    const storage = makeStubStorage(lociById);
    const candidates = [
      makeCandidate('sem1', 0.9, 'semantic'),
      makeCandidate('sem2', 0.8, 'semantic'),  // no locus
    ];
    const locus = deriveQueryLocus(storage as any, candidates);
    expect(locus).toEqual([5, 10]);
  });

  test('skips non-semantic candidates even if they have loci', () => {
    const lociById = new Map<string, Locus>([
      ['ep1', [1, 2]],    // episodic — should be skipped
      ['sem1', [5, 10]],  // semantic — should be picked
    ]);
    const storage = makeStubStorage(lociById);
    // episodic comes first in candidates, semantic second
    const candidates = [
      makeCandidate('ep1', 0.9, 'episodic'),
      makeCandidate('sem1', 0.8, 'semantic'),
    ];
    const locus = deriveQueryLocus(storage as any, candidates);
    // Should skip ep1 and return sem1's locus
    expect(locus).toEqual([5, 10]);
  });

  test('returns undefined when no semantic candidate has a stored locus', () => {
    const storage = makeStubStorage(new Map());
    const candidates = [
      makeCandidate('sem1', 0.9, 'semantic'),
      makeCandidate('sem2', 0.8, 'semantic'),
    ];
    const locus = deriveQueryLocus(storage as any, candidates);
    expect(locus).toBeUndefined();
  });

  test('returns undefined when candidates is empty', () => {
    const storage = makeStubStorage(new Map([['a', [1, 2] as Locus]]));
    const locus = deriveQueryLocus(storage as any, []);
    expect(locus).toBeUndefined();
  });

  test('gracefully handles SQLite throwing — returns undefined', () => {
    const storage = {
      sqlite: {
        getLocus(_id: string): never {
          throw new Error('SQLite error');
        },
      },
      kuzu: { spreadingActivation: () => [] },
    };
    const candidates = [makeCandidate('sem1', 0.9, 'semantic')];
    const locus = deriveQueryLocus(storage as any, candidates);
    expect(locus).toBeUndefined();
  });
});

// ─── applyGraphAwareRerank — composite pipeline test ─────────────────────────

describe('applyGraphAwareRerank (flag on)', () => {
  beforeEach(() => { savedEnv = process.env.CONNECTOME_GRAPH_RETRIEVAL; setFlag('on'); });
  afterEach(() => { setFlag(savedEnv); });

  test('applies community boost then graph traversal in sequence', () => {
    // Setup: 'a' is top seed with c1 community; 'b' is adjacent in graph AND c1;
    // 'c' has c2 community and no adjacency.
    const results = [
      makeRetrieveResult('a', 0.9, 'semantic', 'c1'),
      makeRetrieveResult('c', 0.85, 'semantic', 'c2'),
      makeRetrieveResult('b', 0.50, 'semantic', 'c1'),
    ];
    const spreadMap = new Map([
      ['a', [{ id: 'b', weight: 5.0, hops: 1 }]],
    ]);
    const storage = makeSpreadingStubStorage(spreadMap);
    const out = applyGraphAwareRerank(results, storage as any, {
      graphProximityWeight: 1.0,
      maxSeeds: 1,
    });

    // Results should be sorted; b should have been promoted.
    for (let i = 1; i < out.length; i++) {
      expect(out[i - 1].score).toBeGreaterThanOrEqual(out[i].score);
    }

    // b was boosted by both community (shares c1 with top-K anchor) AND graph proximity
    const bResult = out.find((r) => r.engram.id === 'b')!;
    expect(bResult.score).toBeGreaterThan(0.5);
  });

  test('no-op composite when no community metadata and no graph edges', () => {
    const results = [
      makeRetrieveResult('a', 0.9),
      makeRetrieveResult('b', 0.8),
    ];
    const storage = makeSpreadingStubStorage(new Map());
    const out = applyGraphAwareRerank(results, storage as any);
    expect(out[0].score).toBeCloseTo(0.9);
    expect(out[1].score).toBeCloseTo(0.8);
  });
});
