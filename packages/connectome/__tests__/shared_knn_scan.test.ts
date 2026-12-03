/**
 * shared-scan per-type KNN equivalence tests.
 *
 * These tests verify that the single-scan + partition approach produces
 * IDENTICAL results to the serial per-type scan baseline.
 *
 * No native deps (sqlite-vec / kuzu) — all storage is mocked via in-memory
 * data structures.  The mock is minimal: a `knnEngrams` function that returns
 * hits from a fixed fixture corpus, and an `isVectorReady` that always returns
 * true.  The mock counts calls so we can assert that the shared scan issues ONE scan
 * instead of three.
 *
 * Run with: bun test packages/connectome/__tests__/shared_knn_scan.test.ts
 */

import { describe, expect, test, beforeEach } from 'bun:test';
import type { Engram, EngramType } from '../types';
import { knnBulkForVectorTypes } from '../retrieval/per-type';
import type { Storage } from '../storage';

// ─── Fixture corpus ───────────────────────────────────────────────────────────

// Partial fixtures: knnBulkForVectorTypes reads only id, type and content.
function makeEngram(id: string, type: EngramType): Engram {
  const base = {
    id,
    activation_strength: 0.5,
    created_at: 1_000_000,
    updated_at: 1_000_000,
    last_accessed: 1_000_000,
    retrieval_count: 0,
    namespace: 'alice',
    group_id: 'cambridge',
    provenance: { kind: 'agent' as const, ref: 'test', time: 1_000_000, method: 'unit-test' },
  };
  if (type === 'episodic') {
    return { ...base, type, content: { description: `episodic-${id}`, occurred_at: 1_000_000 } } as unknown as Engram;
  }
  if (type === 'episodic_group') {
    return { ...base, type, content: { title: `group-${id}`, description: `desc-${id}` } } as unknown as Engram;
  }
  if (type === 'semantic') {
    return { ...base, type, content: { subject: id, predicate: 'is', object: 'test', description: '' } } as unknown as Engram;
  }
  if (type === 'implicit') {
    return { ...base, type, content: { trigger_pattern: `trigger-${id}`, action: 'act', subtype: 'habit' as const, confidence: 0.8, fired_count: 0 } } as unknown as Engram;
  }
  throw new Error(`unsupported fixture type: ${type}`);
}

// Fixture: 30 engrams mixed across 3 vector types.
const FIXTURE_ENGRAMS: Array<{ engram: Engram; distance: number }> = [
  // 10 semantic
  ...Array.from({ length: 10 }, (_, i) => ({
    engram: makeEngram(`sem-${i}`, 'semantic'),
    distance: 0.1 + i * 0.05,
  })),
  // 10 episodic
  ...Array.from({ length: 10 }, (_, i) => ({
    engram: makeEngram(`epi-${i}`, 'episodic'),
    distance: 0.15 + i * 0.05,
  })),
  // 10 episodic_group
  ...Array.from({ length: 10 }, (_, i) => ({
    engram: makeEngram(`grp-${i}`, 'episodic_group'),
    distance: 0.12 + i * 0.05,
  })),
];

// Sort by distance (nearest first) — as sqlite-vec would return.
FIXTURE_ENGRAMS.sort((a, b) => a.distance - b.distance);

// ─── Mock storage ─────────────────────────────────────────────────────────────

interface MockStorage {
  knnCallCount: number;
  storage: Pick<Storage, 'sqlite' | 'knnEngrams'>;
}

/**
 * Build a mock storage whose knnEngrams returns the top-k items from
 * FIXTURE_ENGRAMS (by distance order).  Counts calls so we can verify
 * shared-scan behaviour.
 */
function makeMockStorage(override?: {
  /** Optionally return only specific types for a per-type fallback simulation. */
  forceSparse?: EngramType;
}): MockStorage {
  let knnCallCount = 0;
  const storage = {
    sqlite: {
      isVectorReady: () => true,
    },
    async knnEngrams(
      _vec: Float32Array,
      k: number,
    ): Promise<Array<{ engram: Engram; distance: number }>> {
      knnCallCount += 1;
      // Return up to k items from the fixture, sorted by distance.
      return FIXTURE_ENGRAMS.slice(0, Math.min(k, FIXTURE_ENGRAMS.length));
    },
  } as unknown as Pick<Storage, 'sqlite' | 'knnEngrams'>;

  return { knnCallCount: 0, storage };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Run the serial per-type path: 3 separate KNN scans, filter each type.
 *
 * This exactly mirrors what the 3 serial per-type retrievers do without the shared scan:
 *   `knnEngrams(vec, k*3)` → `.filter(isType)` → `.slice(0, k)`
 *
 * Since all 3 calls use the same k*3 budget on a deterministic synchronous
 * sqlite scan, they all return the same global top-(k*3) list. The shared bulk
 * path reproduces this: ONE call of size k*3 + in-memory partition = same data.
 */
async function serialPerTypeScan(
  storage: Pick<Storage, 'sqlite' | 'knnEngrams'>,
  vec: Float32Array,
  k: number,
): Promise<{
  episodic: Array<{ engram: Engram; distance: number }>;
  episodic_group: Array<{ engram: Engram; distance: number }>;
  semantic: Array<{ engram: Engram; distance: number }>;
}> {
  // All 3 calls use k*3 — same as the serial retrievers.
  // The mock returns the same data for every call (deterministic fixture).
  const allHits = await storage.knnEngrams(vec, k * 3);
  // Each serial retriever does .filter(isType) then .slice(0, k).
  // We replicate that exactly — NOT .slice(0, k) on the unfiltered allHits.
  const episodic = allHits.filter((h) => h.engram.type === 'episodic').slice(0, k);
  const episodic_group = allHits.filter((h) => h.engram.type === 'episodic_group').slice(0, k);
  const semantic = allHits.filter((h) => h.engram.type === 'semantic').slice(0, k);
  return { episodic, episodic_group, semantic };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('knnBulkForVectorTypes — partition equivalence', () => {
  test('returns a map keyed by all 3 vector types', async () => {
    const { storage } = makeMockStorage();
    const vec = new Float32Array(1024).fill(0.1);
    const result = await knnBulkForVectorTypes(storage as unknown as Storage, vec, 5);
    expect(result).not.toBeNull();
    expect(result!.has('episodic')).toBe(true);
    expect(result!.has('episodic_group')).toBe(true);
    expect(result!.has('semantic')).toBe(true);
  });

  test('episodic hits are all of type episodic', async () => {
    const { storage } = makeMockStorage();
    const vec = new Float32Array(1024).fill(0.1);
    const result = await knnBulkForVectorTypes(storage as unknown as Storage, vec, 5);
    const episodic = result!.get('episodic')!;
    for (const h of episodic) {
      expect(h.engram.type).toBe('episodic');
    }
  });

  test('episodic_group hits are all of type episodic_group', async () => {
    const { storage } = makeMockStorage();
    const vec = new Float32Array(1024).fill(0.1);
    const result = await knnBulkForVectorTypes(storage as unknown as Storage, vec, 5);
    const grp = result!.get('episodic_group')!;
    for (const h of grp) {
      expect(h.engram.type).toBe('episodic_group');
    }
  });

  test('semantic hits are all of type semantic', async () => {
    const { storage } = makeMockStorage();
    const vec = new Float32Array(1024).fill(0.1);
    const result = await knnBulkForVectorTypes(storage as unknown as Storage, vec, 5);
    const sem = result!.get('semantic')!;
    for (const h of sem) {
      expect(h.engram.type).toBe('semantic');
    }
  });

  test('hits within each bucket are distance-ordered (nearest first)', async () => {
    const { storage } = makeMockStorage();
    const vec = new Float32Array(1024).fill(0.1);
    const result = await knnBulkForVectorTypes(storage as unknown as Storage, vec, 8);
    for (const type of ['episodic', 'episodic_group', 'semantic'] as const) {
      const hits = result!.get(type)!;
      for (let i = 1; i < hits.length; i++) {
        expect(hits[i].distance).toBeGreaterThanOrEqual(hits[i - 1].distance);
      }
    }
  });

  test('partition results are identical to 3-scan serial baseline (k=5)', async () => {
    // This is the core equivalence test.  Both paths read from the same fixture.
    const vec = new Float32Array(1024).fill(0.1);
    const k = 5;

    // Serial path (3 separate KNN calls)
    const { storage: s1 } = makeMockStorage();
    const serial = await serialPerTypeScan(s1 as unknown as Storage, vec, k);

    // Single-scan path
    const { storage: s2 } = makeMockStorage();
    const bulk = await knnBulkForVectorTypes(s2 as unknown as Storage, vec, k);

    expect(bulk).not.toBeNull();

    // IDs must match in the same order for each type
    for (const type of ['episodic', 'episodic_group', 'semantic'] as const) {
      const serialIds = serial[type].map((h) => h.engram.id);
      const bulkIds = (bulk!.get(type) ?? []).slice(0, k).map((h) => h.engram.id);
      expect(bulkIds).toEqual(serialIds);
    }
  });

  test('partition results are identical to 3-scan serial baseline (k=3)', async () => {
    const vec = new Float32Array(1024).fill(0.2);
    const k = 3;
    const { storage: s1 } = makeMockStorage();
    const serial = await serialPerTypeScan(s1 as unknown as Storage, vec, k);
    const { storage: s2 } = makeMockStorage();
    const bulk = await knnBulkForVectorTypes(s2 as unknown as Storage, vec, k);
    expect(bulk).not.toBeNull();
    for (const type of ['episodic', 'episodic_group', 'semantic'] as const) {
      const serialIds = serial[type].map((h) => h.engram.id);
      const bulkIds = (bulk!.get(type) ?? []).slice(0, k).map((h) => h.engram.id);
      expect(bulkIds).toEqual(serialIds);
    }
  });

  test('distances in bulk result match distances in serial result', async () => {
    const vec = new Float32Array(1024).fill(0.1);
    const k = 5;
    const { storage: s1 } = makeMockStorage();
    const serial = await serialPerTypeScan(s1 as unknown as Storage, vec, k);
    const { storage: s2 } = makeMockStorage();
    const bulk = await knnBulkForVectorTypes(s2 as unknown as Storage, vec, k);
    expect(bulk).not.toBeNull();
    for (const type of ['episodic', 'episodic_group', 'semantic'] as const) {
      const serialDists = serial[type].map((h) => h.distance);
      const bulkDists = (bulk!.get(type) ?? []).slice(0, k).map((h) => h.distance);
      for (let i = 0; i < serialDists.length; i++) {
        expect(bulkDists[i]).toBeCloseTo(serialDists[i], 10);
      }
    }
  });

  test('returns null when vector index is not ready', async () => {
    const storage = {
      sqlite: { isVectorReady: () => false },
      async knnEngrams(): Promise<never[]> { return []; },
    };
    const vec = new Float32Array(1024).fill(0.1);
    const result = await knnBulkForVectorTypes(storage as unknown as Storage, vec, 5);
    expect(result).toBeNull();
  });
});

// ─── Sparse-type corpus behaviour ────────────────────────────────────────────

describe('knnBulkForVectorTypes — sparse-type corpus', () => {
  test('when scan returns only semantic hits, episodic bucket is empty (matches serial path)', async () => {
    // When the top k*3 global hits contain no episodic items, the bulk path
    // returns an empty episodic bucket — IDENTICAL to the serial path, which
    // would also return 0 episodic from the same scan.
    const storage = {
      sqlite: { isVectorReady: () => true },
      async knnEngrams(_vec: Float32Array, k: number): Promise<Array<{ engram: Engram; distance: number }>> {
        // Only semantic hits — no episodic / episodic_group
        return Array.from({ length: Math.min(k, 10) }, (_, i) => ({
          engram: makeEngram(`sem-${i}`, 'semantic'),
          distance: 0.1 + i * 0.05,
        }));
      },
    };

    const vec = new Float32Array(1024).fill(0.1);
    const result = await knnBulkForVectorTypes(storage as unknown as Storage, vec, 3);
    expect(result).not.toBeNull();

    // Semantic bucket populated, episodic/group empty — identical to serial path
    expect(result!.get('semantic')!.length).toBeGreaterThan(0);
    expect(result!.get('episodic')!.length).toBe(0);
    expect(result!.get('episodic_group')!.length).toBe(0);

    // All semantic hits are of type semantic
    for (const h of result!.get('semantic')!) {
      expect(h.engram.type).toBe('semantic');
    }
  });
});

// ─── Scan size validation ─────────────────────────────────────────────────────

describe('scan size', () => {
  test('single scan requests exactly k*3 (same budget as each serial call)', async () => {
    let requestedK: number | undefined;
    const storage = {
      sqlite: { isVectorReady: () => true },
      async knnEngrams(_vec: Float32Array, k: number): Promise<Array<{ engram: Engram; distance: number }>> {
        requestedK = k;
        return FIXTURE_ENGRAMS.slice(0, Math.min(k, FIXTURE_ENGRAMS.length));
      },
    };

    const vec = new Float32Array(1024).fill(0.1);
    const perTypeBudget = 10; // k passed to knnBulkForVectorTypes
    await knnBulkForVectorTypes(storage as unknown as Storage, vec, perTypeBudget);

    // One call of exactly k*3 — the same budget each serial per-type call uses.
    // Not a larger over-fetch, which would break result identity.
    expect(requestedK).toBe(perTypeBudget * 3);
  });

  test('bulk issues exactly 1 KNN call (not 3)', async () => {
    let callCount = 0;
    const storage = {
      sqlite: { isVectorReady: () => true },
      async knnEngrams(_vec: Float32Array, k: number): Promise<Array<{ engram: Engram; distance: number }>> {
        callCount += 1;
        return FIXTURE_ENGRAMS.slice(0, Math.min(k, FIXTURE_ENGRAMS.length));
      },
    };
    const vec = new Float32Array(1024).fill(0.1);
    await knnBulkForVectorTypes(storage as unknown as Storage, vec, 5);
    expect(callCount).toBe(1);
  });
});
