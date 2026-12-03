/**
 * Graph-distance rerank tests.
 *
 * Run with: bun test packages/connectome/__tests__/graph_rerank.test.ts
 *
 * Tests:
 *   - graphDistanceRerank() is a no-op when seedId is undefined
 *   - graphDistanceRerank() is a no-op when spreading activation is empty
 *   - rerank changes the ordering when seedId matches a graph-adjacent engram
 *   - blended score is higher for the adjacent engram than for an unrelated one
 *   - engine uses graph rerank when query.engramId is set
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome, createBaseEngram, type SourceProvenance, type RetrieveResult } from '..';
import { graphDistanceRerank } from '../retrieval/graph_rerank';
import type { EmbeddingAdapter } from '../storage/embedding';

const SOURCE: SourceProvenance = {
  kind: 'agent',
  ref: 'graph-rerank-test',
  time: 1_700_000_000_000,
  method: 'bun-test',
};

class MockEmbeddingAdapter implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock';
  async embed(text: string): Promise<Float32Array> {
    const v = new Float32Array(1024);
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
    for (let i = 0; i < 1024; i++) {
      h = (h * 1664525 + 1013904223) >>> 0;
      v[i] = ((h % 2000) - 1000) / 1000;
    }
    return v;
  }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return Promise.all(texts.map((t) => this.embed(t)));
  }
}

describe('graphDistanceRerank()', () => {
  let dir: string;
  let connectome: Connectome;

  // A — seed engram (the "known context")
  // B — adjacent to A via a RELATED edge (should be promoted)
  // C — unrelated to A (should stay where it was)
  let idA: string;
  let idB: string;
  let idC: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'connectome-rerank-test-'));
    connectome = new Connectome({
      sqlite: { path: ':memory:' },
      kuzu: { path: join(dir, 'kuzu') },
      embeddingAdapterOverride: new MockEmbeddingAdapter(),
      embeddingMode: 'eager',
    });
    connectome.init();

    const a = await connectome.semantic.add({
      subject: 'rerank_seed',
      predicate: 'relates_to',
      object: 'rerank_adjacent',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const b = await connectome.semantic.add({
      subject: 'rerank_adjacent',
      predicate: 'is_near',
      object: 'rerank_seed',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const c = await connectome.semantic.add({
      subject: 'rerank_unrelated',
      predicate: 'far_from',
      object: 'everything',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    idA = a.id;
    idB = b.id;
    idC = c.id;

    // Wire a direct RELATED edge A→B with high weight
    connectome.storage.kuzu.conn.querySync(`
      MATCH (x:SemanticEngram {id: '${idA}'}), (y:SemanticEngram {id: '${idB}'})
      MERGE (x)-[r:RELATED]->(y)
      ON CREATE SET r.weight = 3.0, r.edge_type = 'ltp',
                    r.last_updated = ${Date.now()}, r.retrieval_count = 1
      ON MATCH SET r.weight = 3.0
    `);
  });

  afterAll(async () => {
    await connectome.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function makeResult(id: string, score: number): RetrieveResult {
    const engram = connectome.storage.sqlite.get(id)!;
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

  test('is a no-op when seedId is undefined', () => {
    const results = [makeResult(idB, 0.9), makeResult(idC, 0.8)];
    const reranked = graphDistanceRerank(results, connectome.storage, undefined);
    expect(reranked[0].engram.id).toBe(idB);
    expect(reranked[1].engram.id).toBe(idC);
  });

  test('is a no-op when results list is empty', () => {
    const reranked = graphDistanceRerank([], connectome.storage, idA);
    expect(reranked).toHaveLength(0);
  });

  test('rerank promotes graph-adjacent engram B above unrelated C', () => {
    // Initial ordering: C first (higher raw score), B second
    // After rerank with seedId=A: B should be promoted because A→B has weight 3.0
    const results = [makeResult(idC, 0.95), makeResult(idB, 0.80)];
    const reranked = graphDistanceRerank(results, connectome.storage, idA, {
      graphProximityWeight: 0.5,
    });
    // B should now rank higher because it's directly adjacent to seed A
    expect(reranked[0].engram.id).toBe(idB);
    expect(reranked[1].engram.id).toBe(idC);
  });

  test('blended score of adjacent engram is strictly higher than pre-rerank score', () => {
    const bScore = 0.70;
    const results = [makeResult(idA, 0.90), makeResult(idB, bScore), makeResult(idC, 0.60)];
    const reranked = graphDistanceRerank(results, connectome.storage, idA, {
      graphProximityWeight: 0.3,
    });
    const bResult = reranked.find((r) => r.engram.id === idB)!;
    expect(bResult.score).toBeGreaterThan(bScore);
  });

  test('graphProximityWeight=0 leaves scores unchanged', () => {
    const results = [makeResult(idC, 0.9), makeResult(idB, 0.8)];
    const reranked = graphDistanceRerank(results, connectome.storage, idA, {
      graphProximityWeight: 0,
    });
    // No promotion since weight=0 means no blend effect on order
    // Scores should be unchanged (or trivially equal)
    expect(reranked[0].score).toBeCloseTo(results[0].score, 5);
    expect(reranked[1].score).toBeCloseTo(results[1].score, 5);
  });
});

// ─── Integration: engine uses graph rerank when query.engramId set ─────────

describe('engine graph rerank integration', () => {
  let dir: string;
  let connectome: Connectome;
  let seedId: string;
  let adjacentId: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'connectome-engine-rerank-test-'));
    connectome = new Connectome({
      sqlite: { path: ':memory:' },
      kuzu: { path: join(dir, 'kuzu') },
      embeddingAdapterOverride: new MockEmbeddingAdapter(),
      embeddingMode: 'eager',
    });
    connectome.init();

    const seed = await connectome.semantic.add({
      subject: 'engine_rerank_seed_unique',
      predicate: 'context',
      object: 'test',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const adjacent = await connectome.semantic.add({
      subject: 'engine_rerank_adjacent_unique',
      predicate: 'context',
      object: 'test',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    seedId = seed.id;
    adjacentId = adjacent.id;

    // Wire A→B
    connectome.storage.kuzu.conn.querySync(`
      MATCH (x:SemanticEngram {id: '${seedId}'}), (y:SemanticEngram {id: '${adjacentId}'})
      MERGE (x)-[r:RELATED]->(y)
      ON CREATE SET r.weight = 5.0, r.edge_type = 'ltp',
                    r.last_updated = ${Date.now()}, r.retrieval_count = 1
      ON MATCH SET r.weight = 5.0
    `);
  });

  afterAll(async () => {
    await connectome.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('retrieve with engramId returns the adjacent engram in results', async () => {
    const results = await connectome.retrieve({
      text: 'engine_rerank_adjacent_unique',
      engramId: seedId,
      types: ['semantic'],
      limit: 10,
    });
    const ids = results.map((r) => r.engram.id);
    expect(ids).toContain(adjacentId);
  });
});
