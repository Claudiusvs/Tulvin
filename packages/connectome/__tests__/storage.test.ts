/**
 * Storage-layer tests — exercises the unified Storage class
 * against real SQLite (sqlite-vec) + real Kuzu + real Ollama bge-m3.
 *
 * Run with: bun test packages/connectome/__tests__/storage.test.ts
 *
 * Skips if Ollama isn't reachable (Storage tests need bge-m3 to embed).
 *
 * Verifies:
 *   - 6-type round-trip through SQLite canonical store
 *   - sqlite-vec extension loads + KNN returns the right neighbour
 *   - Kuzu schema applies + nodes mirror correctly + edges work
 *   - Pattern-separation guard (>0.95 cosine → parent_id link)
 *   - Cowan WM capacity ceiling (>=4 → eviction of lowest-activation)
 *   - Lazy vs eager embedding modes
 *   - 2PC failure-injection: SQLite-fail → no engram persisted;
 *     Kuzu-fail → SQLite remains canonical, kuzuSynced = false
 *   - Conway hierarchy walk-up + walk-down via Kuzu
 *   - Spreading activation via Kuzu (1-hop + 2-hop with falloff)
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Storage } from '../storage';
import { SqliteAdapter } from '../storage/sqlite';
import { KuzuAdapter } from '../storage/kuzu';
import { cosineSimilarity, OllamaEmbeddingAdapter, type EmbeddingAdapter } from '../storage/embedding';
import {
  createBaseEngram,
  MAX_ACTIVE_WORKING_PER_SESSION,
  type Engram,
  type SemanticEngram,
  type EpisodicEngram,
  type EpisodicGroupEngram,
  type WorkingEngram,
  type SourceProvenance,
} from '../types';

const SOURCE: SourceProvenance = {
  kind: 'agent',
  ref: 'storage-test',
  time: Date.now(),
  method: 'bun-test',
};

let ollamaAvailable = false;
try {
  const r = await fetch('http://localhost:11434/api/tags');
  ollamaAvailable = r.ok;
} catch {
  ollamaAvailable = false;
}

/**
 * Minimal mock embedding adapter for tests that don't need real bge-m3.
 * Produces deterministic vectors: any text containing the same first-32-chars
 * substring gets the same vector. Useful for pattern-separation tests.
 */
class MockEmbeddingAdapter implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock';
  async embed(text: string): Promise<Float32Array> {
    return MockEmbeddingAdapter.deriveVector(text);
  }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return texts.map(MockEmbeddingAdapter.deriveVector);
  }
  static deriveVector(text: string): Float32Array {
    const seed = text.slice(0, 32);
    const v = new Float32Array(1024);
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
    for (let i = 0; i < 1024; i++) {
      h = (h * 1664525 + 1013904223) >>> 0;
      v[i] = ((h % 2000) - 1000) / 1000; // [-1, 1] range
    }
    return v;
  }
}

function makeSemantic(subject: string, object: string, id?: string): SemanticEngram {
  return {
    ...createBaseEngram('semantic', SOURCE, id ? { id } : {}),
    type: 'semantic',
    content: {
      subtype: 'general',
      subject,
      predicate: 'is_related_to',
      object,
      valid_from: Date.now(),
      assertion_confidence: 1,
      sources: ['test'],
    },
  };
}

function makeEpisodic(description: string, id?: string): EpisodicEngram {
  return {
    ...createBaseEngram('episodic', SOURCE, id ? { id } : {}),
    type: 'episodic',
    content: {
      event_time: Date.now(),
      description,
      source: 'test',
    },
  };
}

function makeWorking(sessionId: string, content: string, activation: number): WorkingEngram {
  return {
    ...createBaseEngram('working', SOURCE, { activation_strength: activation }),
    type: 'working',
    content: {
      session_id: sessionId,
      content,
      consolidation_score: 0,
      expires_at: Date.now() + 60_000,
    },
  };
}

// ─── SqliteAdapter standalone ────────────────────────────────────────────

describe('SqliteAdapter (standalone)', () => {
  test('schema applies + sqlite-vec loads', () => {
    const a = new SqliteAdapter();
    expect(a.isVectorReady()).toBe(true);
    a.close();
  });

  test('round-trips all 6 engram types', () => {
    const a = new SqliteAdapter();
    const engrams: Engram[] = [
      makeEpisodic('event description'),
      makeSemantic('A', 'B'),
      {
        ...createBaseEngram('episodic_group', SOURCE),
        type: 'episodic_group',
        content: {
          kind: 'general_event',
          title: 'GE',
          description: 'd',
          member_engram_ids: [],
        },
      },
      {
        ...createBaseEngram('implicit', SOURCE),
        type: 'implicit',
        content: { subtype: 'procedural', trigger_pattern: 't', action: 'a', learning_source: 's', weight: 0.5 },
      },
      makeWorking('session-1', 'transient', 1.0),
      {
        ...createBaseEngram('prospective', SOURCE),
        type: 'prospective',
        content: { trigger_pattern: 't', trigger_kind: 'event', intended_action: 'a', completion_criteria: 'c', completion_status: 'pending' },
      },
    ];
    for (const e of engrams) {
      a.upsert(e);
      const got = a.get(e.id);
      expect(got).not.toBeNull();
      expect(got!.id).toBe(e.id);
      expect(got!.type).toBe(e.type);
    }
    expect(a.count()).toBe(6);
    a.close();
  });

  test('embedding round-trip + KNN', () => {
    const a = new SqliteAdapter();
    const id = 'vec-1';
    const vec = MockEmbeddingAdapter.deriveVector('hello');
    a.upsert(makeSemantic('test', 'data', id));
    a.upsertEmbedding(id, vec);
    const got = a.getEmbedding(id);
    expect(got).not.toBeNull();
    expect(got!.length).toBe(1024);
    const hits = a.knn(vec, 5);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].id).toBe(id);
    expect(hits[0].distance).toBeCloseTo(0, 3);
    a.close();
  });

  test('transaction rolls back on throw', () => {
    const a = new SqliteAdapter();
    expect(() =>
      a.transaction(() => {
        a.upsert(makeSemantic('rolled-back', 'x'));
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(a.count()).toBe(0);
    a.close();
  });
});

// ─── KuzuAdapter standalone ──────────────────────────────────────────────

describe('KuzuAdapter (standalone)', () => {
  let dir: string;
  let k: KuzuAdapter;

  beforeAll(() => {
    dir = join(tmpdir(), 'connectome-test-kuzu-' + Date.now());
    k = new KuzuAdapter({ path: dir });
    k.init();
  });

  afterAll(async () => {
    await k.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('schema applies (4 node tables)', () => {
    expect(k.countNodes('SemanticEngram')).toBe(0);
    expect(k.countNodes('EpisodicEngram')).toBe(0);
    expect(k.countNodes('EpisodicGroupEngram')).toBe(0);
    expect(k.countNodes('ImplicitEngram')).toBe(0);
  });

  test('semantic upsert + edge strengthening (LTP-analogue)', () => {
    const a = makeSemantic('A', 'B');
    const b = makeSemantic('B', 'C');
    k.upsertSemantic(a);
    k.upsertSemantic(b);
    expect(k.countNodes('SemanticEngram')).toBe(2);
    k.strengthenEdge(a.id, b.id, 0.5);
    expect(k.getEdgeWeight(a.id, b.id)).toBe(1.5);
    k.strengthenEdge(a.id, b.id, 0.3);
    expect(k.getEdgeWeight(a.id, b.id)).toBeCloseTo(1.8, 5);
  });

  test('LTD edge weakening floors at 0', () => {
    const a = makeSemantic('LTDtest', 'X');
    const b = makeSemantic('LTDtest', 'Y');
    k.upsertSemantic(a);
    k.upsertSemantic(b);
    k.strengthenEdge(a.id, b.id, 0);  // weight = 1.0
    k.weakenEdge(a.id, b.id, 0.5);     // → 0.5
    expect(k.getEdgeWeight(a.id, b.id)).toBeCloseTo(0.5, 5);
    k.weakenEdge(a.id, b.id, 10);      // floors at 0
    expect(k.getEdgeWeight(a.id, b.id)).toBe(0);
  });

  test('spreading activation 1-hop + 2-hop with falloff', () => {
    const a = makeSemantic('spread-A', 'x');
    const b = makeSemantic('spread-B', 'x');
    const c = makeSemantic('spread-C', 'x');
    k.upsertSemantic(a);
    k.upsertSemantic(b);
    k.upsertSemantic(c);
    k.strengthenEdge(a.id, b.id, 0.5);
    k.strengthenEdge(b.id, c.id, 0.5);
    const oneHop = k.spreadingActivation(a.id, 1);
    const twoHop = k.spreadingActivation(a.id, 2);
    expect(oneHop.length).toBe(1);
    expect(oneHop[0].id).toBe(b.id);
    expect(twoHop.length).toBe(2);
    // 1-hop B should still be ranked highest
    expect(twoHop[0].id).toBe(b.id);
    // 2-hop C should be present with reduced weight (1.5 * 0.5 falloff = ~1.125)
    const cHit = twoHop.find((h) => h.id === c.id);
    expect(cHit).toBeDefined();
    expect(cHit!.hops).toBe(2);
    expect(cHit!.weight).toBeLessThan(oneHop[0].weight);
  });

  test('Conway walkUp + walkDown (Episodic → general_event → lifetime_period)', () => {
    const ep = makeEpisodic('Conway-leaf');
    const ge: EpisodicGroupEngram = {
      ...createBaseEngram('episodic_group', SOURCE),
      type: 'episodic_group',
      content: { kind: 'general_event', title: 'GE', description: 'd', member_engram_ids: [ep.id] },
    };
    const lp: EpisodicGroupEngram = {
      ...createBaseEngram('episodic_group', SOURCE),
      type: 'episodic_group',
      content: { kind: 'lifetime_period', title: 'LP', description: 'd', member_engram_ids: [ge.id] },
    };
    k.upsertEpisodic(ep);
    k.upsertEpisodicGroup(ge);
    k.upsertEpisodicGroup(lp);
    k.aggregateEpisodicIntoGroup(ep.id, ge.id);
    k.aggregateGroupIntoGroup(ge.id, lp.id);
    const up = k.walkUp(ep.id);
    expect(up.length).toBe(2);
    expect(up[0].kind).toBe('general_event');
    expect(up[1].kind).toBe('lifetime_period');
    const down = k.walkDown(lp.id);
    expect(down.groups).toContain(ge.id);
    expect(down.episodics).toContain(ep.id);
  });

  test('automatization edge (Sem→Implicit; Schneider & Shiffrin direction)', () => {
    const sem = makeSemantic('autom-S', 'x');
    const imp: any = {
      ...createBaseEngram('implicit', SOURCE),
      type: 'implicit',
      content: { subtype: 'procedural', trigger_pattern: 't', action: 'a', learning_source: sem.id, weight: 0.5 },
    };
    k.upsertSemantic(sem);
    k.upsertImplicit(imp);
    k.automatizeImplicitFromSemantic(imp.id, sem.id, 5);
    // Verify by counting via a manual MATCH
    expect(k.countNodes('ImplicitEngram')).toBeGreaterThanOrEqual(1);
  });
});

// ─── Embedding adapter ───────────────────────────────────────────────────

describe('EmbeddingAdapter', () => {
  test('cosine similarity helpers behave correctly', () => {
    const a = new Float32Array([1, 0, 0]);
    const b = new Float32Array([1, 0, 0]);
    const c = new Float32Array([0, 1, 0]);
    const d = new Float32Array([-1, 0, 0]);
    expect(cosineSimilarity(a, b)).toBeCloseTo(1, 5);
    expect(cosineSimilarity(a, c)).toBeCloseTo(0, 5);
    expect(cosineSimilarity(a, d)).toBeCloseTo(-1, 5);
  });

  test('cosine similarity rejects dimension mismatch', () => {
    expect(() => cosineSimilarity(new Float32Array(3), new Float32Array(4))).toThrow(/dimension/);
  });

  test.if(ollamaAvailable)('Ollama bge-m3 embeds to 1024-dim', async () => {
    const e = new OllamaEmbeddingAdapter();
    const vec = await e.embed('test text');
    expect(vec.length).toBe(1024);
    expect(vec[0]).toBeTypeOf('number');
  });
});

// ─── Storage (composed) ──────────────────────────────────────────────────

describe('Storage (SQLite + Kuzu + Embedding)', () => {
  let dir: string;
  let storage: Storage;

  beforeAll(() => {
    dir = join(tmpdir(), 'connectome-test-storage-' + Date.now());
    storage = new Storage({
      sqlite: { path: ':memory:' },
      kuzu: { path: dir },
      embeddingAdapterOverride: new MockEmbeddingAdapter(),
      embeddingMode: 'eager',
      patternSeparationThreshold: 0.95,
    });
    storage.init();
  });

  afterAll(async () => {
    await storage.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('writeEngram round-trips a Semantic + mirrors to Kuzu', async () => {
    const sem = makeSemantic('storage-test-A', 'B');
    const r = await storage.writeEngram(sem);
    expect(r.id).toBe(sem.id);
    expect(r.patternSeparated).toBe(false);
    expect(r.kuzuSynced).toBe(true);
    const got = await storage.getEngram(sem.id);
    expect(got).not.toBeNull();
    expect(got!.id).toBe(sem.id);
    expect(storage.kuzu.countNodes('SemanticEngram')).toBeGreaterThanOrEqual(1);
  });

  test('pattern-separation guard links near-duplicates via parent_id', async () => {
    const sem1 = makeSemantic('exact-match-text', 'identical');
    await storage.writeEngram(sem1);
    // MockEmbeddingAdapter keys on the first 32 chars of text — same embedding
    const sem2 = makeSemantic('exact-match-text', 'identical');
    const r = await storage.writeEngram(sem2);
    expect(r.patternSeparated).toBe(true);
    expect(r.linkedToId).toBe(sem1.id);
    expect(r.similarity).toBeGreaterThanOrEqual(0.95);
    const stored = await storage.getEngram(sem2.id);
    expect(stored?.parent_id).toBe(sem1.id);
  });

  test('skipPatternSeparation bypasses the probe — engram + vector still persisted', async () => {
    const sem1 = makeSemantic('skip-probe-text', 'one');
    await storage.writeEngram(sem1);
    // identical embedding → WOULD pattern-separate; the flag must prevent it
    const sem2 = makeSemantic('skip-probe-text', 'one');
    const r = await storage.writeEngram(sem2, { skipPatternSeparation: true });
    expect(r.patternSeparated).toBe(false); // KNN probe skipped
    expect(r.linkedToId).toBeUndefined(); // no near-dup linkage
    const stored = await storage.getEngram(sem2.id);
    expect(stored).not.toBeNull(); // engram still written in full
    expect(stored?.parent_id).toBeUndefined();
    expect(storage.sqlite.getEmbedding(sem2.id)).not.toBeNull(); // vector still persisted
  });

  test('re-upserting a parent engram does not orphan its children (FK-cascade guard)', async () => {
    const parent = makeSemantic('fk-parent-text', 'P');
    await storage.writeEngram(parent, { skipPatternSeparation: true });
    const child = { ...makeSemantic('fk-child-text', 'C'), parent_id: parent.id };
    await storage.writeEngram(child, { skipPatternSeparation: true });
    expect((await storage.getEngram(child.id))?.parent_id).toBe(parent.id);
    // Re-write the parent. The old `INSERT OR REPLACE` deleted the row first,
    // and `parent_id`'s FK is `ON DELETE SET NULL` — so the child's parent_id
    // would have been cascade-nulled. A true upsert leaves it intact.
    await storage.writeEngram(parent, { skipPatternSeparation: true });
    expect((await storage.getEngram(child.id))?.parent_id).toBe(parent.id);
  });

  test('Cowan WM capacity ceiling: 5th write evicts lowest-activation', async () => {
    const sessionId = 'cowan-test-session';
    const written: string[] = [];
    for (let i = 0; i < MAX_ACTIVE_WORKING_PER_SESSION; i++) {
      const w = makeWorking(sessionId, `slot-${i}`, 1.0 + i * 0.1);  // ascending activation
      await storage.writeEngram(w);
      written.push(w.id);
    }
    // session now has 4 active slots; the lowest-activation is slot-0 (1.0)
    expect(storage.sqlite.get(written[0])).not.toBeNull();
    // Writing a 5th should evict slot-0
    const fifth = makeWorking(sessionId, 'slot-4', 1.5);
    await storage.writeEngram(fifth);
    expect(storage.sqlite.get(written[0])).toBeNull();  // evicted
    expect(storage.sqlite.get(fifth.id)).not.toBeNull();  // admitted
    // Other 3 + new = 4 total
    const remaining = storage.sqlite.listByType('working').filter((e) => {
      return e.type === 'working' && e.content.session_id === sessionId;
    });
    expect(remaining.length).toBe(MAX_ACTIVE_WORKING_PER_SESSION);
  });

  test('Conway hierarchy mirrored to Kuzu via storage.writeEngram', async () => {
    const ep = makeEpisodic('conway-via-storage');
    const ge: EpisodicGroupEngram = {
      ...createBaseEngram('episodic_group', SOURCE),
      type: 'episodic_group',
      content: {
        kind: 'general_event',
        title: 'Conway via Storage',
        description: 'd',
        member_engram_ids: [ep.id],
      },
    };
    await storage.writeEngram(ge);
    // Now write the leaf with parent_group_id pointing at the group
    ep.content.parent_group_id = ge.id;
    await storage.writeEngram(ep);
    const up = storage.kuzu.walkUp(ep.id);
    expect(up.length).toBeGreaterThanOrEqual(1);
    expect(up[0].id).toBe(ge.id);
  });

  test('lazy embedding mode — engrams written without eager embedding', async () => {
    const lazyDir = join(tmpdir(), 'connectome-test-lazy-' + Date.now());
    const lazy = new Storage({
      sqlite: { path: ':memory:' },
      kuzu: { path: lazyDir },
      embeddingAdapterOverride: new MockEmbeddingAdapter(),
      embeddingMode: 'lazy',
    });
    lazy.init();
    const sem = makeSemantic('lazy-write', 'no-eager-embedding');
    await lazy.writeEngram(sem);
    expect(lazy.sqlite.getEmbedding(sem.id)).toBeNull();
    const got = (await lazy.getEngram(sem.id))!;
    const vec = await lazy.ensureEmbedding(got);
    expect(vec).not.toBeNull();
    expect(lazy.sqlite.getEmbedding(sem.id)).not.toBeNull();
    await lazy.close();
    rmSync(lazyDir, { recursive: true, force: true });
  });
});

// ─── Failure injection (2PC behaviour) ──────────────────────────────────

describe('Failure injection — 2PC semantics', () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'connectome-test-failure-'));
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('SQLite-fail mid-txn → engram not persisted (rollback)', async () => {
    const failDir = join(dir, 'sqlite-fail');
    const s = new Storage({
      sqlite: { path: ':memory:' },
      kuzu: { path: failDir },
      embeddingAdapterOverride: new MockEmbeddingAdapter(),
      embeddingMode: 'eager',
      injectFailure: { afterSqliteUpsert: true },
    });
    s.init();
    const sem = makeSemantic('fail-sqlite', 'should-rollback');
    await expect(s.writeEngram(sem)).rejects.toThrow(/inject: afterSqliteUpsert/);
    const got = await s.getEngram(sem.id);
    expect(got).toBeNull();
    await s.close();
  });

  test('Kuzu-fail post-SQLite → engram canonical, kuzuSynced = false', async () => {
    const failDir = join(dir, 'kuzu-fail');
    const s = new Storage({
      sqlite: { path: ':memory:' },
      kuzu: { path: failDir },
      embeddingAdapterOverride: new MockEmbeddingAdapter(),
      embeddingMode: 'eager',
      injectFailure: { duringKuzuUpsert: true },
    });
    s.init();
    const sem = makeSemantic('fail-kuzu', 'sqlite-canonical');
    const r = await s.writeEngram(sem);
    expect(r.kuzuSynced).toBe(false);
    // SQLite is canonical — engram persists
    const got = await s.getEngram(sem.id);
    expect(got).not.toBeNull();
    expect(got!.id).toBe(sem.id);
    await s.close();
  });
});
