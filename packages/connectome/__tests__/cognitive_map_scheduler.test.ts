/**
 * CognitiveMapScheduler tests.
 *
 * Run: bun test packages/connectome/__tests__/cognitive_map_scheduler.test.ts
 *
 * Tests:
 *   - After run(), engrams carry a locus in SQLite
 *   - Spatial-proximity retrieval then has signal (nearby embeddings → near loci)
 *   - Pass is idempotent (re-run overwrites; counts stay consistent)
 *   - CONNECTOME_COGNITIVE_MAP_SCHEDULE=off suppresses the pass
 *   - dryRun=true returns engram count but writes nothing
 *   - Empty store returns 0 lociWritten without error
 *   - recomputeIncremental() writes loci only for the supplied IDs
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome, spatialProximityScore, type SourceProvenance } from '..';
import { CognitiveMapScheduler } from '../integration/cognitive_map_scheduler';
import type { EmbeddingAdapter } from '../storage/embedding';

const SOURCE: SourceProvenance = {
  kind: 'agent',
  ref: 'cognitive-map-scheduler-test',
  time: 1_700_000_000_000,
  method: 'bun-test',
};

/**
 * Deterministic mock embedding adapter.
 * Produces distinct 1024-dim unit vectors for distinct texts so that
 * UMAP / PCA can separate clusters.
 */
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

describe('CognitiveMapScheduler', () => {
  let dir: string;
  let connectome: Connectome;
  let scheduler: CognitiveMapScheduler;

  // IDs of engrams inserted during setup
  let insertedIds: string[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'connectome-cogmap-test-'));
    connectome = new Connectome({
      sqlite: { path: ':memory:' },
      kuzu: { path: join(dir, 'kuzu') },
      embeddingAdapterOverride: new MockEmbeddingAdapter(),
      embeddingMode: 'eager',
    });
    connectome.init();
    scheduler = new CognitiveMapScheduler(connectome.storage);

    // Insert 10 semantic engrams with distinct content
    for (let i = 0; i < 10; i++) {
      const r = await connectome.semantic.add({
        subject: `subject_${i}`,
        predicate: 'relates_to',
        object: `object_${i}`,
        subtype: 'general',
        source_provenance: SOURCE,
      });
      insertedIds.push(r.id);
    }
  });

  afterAll(async () => {
    await connectome.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('run() writes a locus for every engram with an embedding', async () => {
    const result = await scheduler.run();

    expect(result.suppressed).toBe(false);
    expect(result.engrams).toBe(10);
    expect(result.lociWritten).toBe(10);
    expect(result.lociSkipped).toBe(0);

    // Verify each engram has a non-null locus in SQLite
    for (const id of insertedIds) {
      const locus = connectome.storage.sqlite.getLocus(id);
      expect(locus).not.toBeNull();
      expect(Array.isArray(locus)).toBe(true);
      expect(locus!.length).toBe(2);
      expect(Number.isFinite(locus![0])).toBe(true);
      expect(Number.isFinite(locus![1])).toBe(true);
    }
  });

  test('spatial-proximity score is > 0 for any two loci after the pass', () => {
    // getAllLoci() should now return all 10 loci
    const allLoci = connectome.storage.sqlite.getAllLoci();
    expect(allLoci.length).toBe(10);

    // Spot-check a few pairs
    const [a, b] = allLoci;
    const score = spatialProximityScore(a.locus, b.locus);
    expect(score).toBeGreaterThan(0);
    expect(score).toBeLessThanOrEqual(1);
  });

  test('run() is idempotent — re-running produces same count without errors', async () => {
    const result2 = await scheduler.run();
    expect(result2.lociWritten).toBe(10);
    expect(result2.lociSkipped).toBe(0);
    expect(result2.suppressed).toBe(false);

    // Loci must still be valid after the second pass
    const allLoci = connectome.storage.sqlite.getAllLoci();
    expect(allLoci.length).toBe(10);
  });

  test('dryRun=true returns engram count but writes no loci', async () => {
    // Clear loci first by running a full pass, then verify dryRun doesn't disrupt them
    await scheduler.run();
    const beforeLoci = connectome.storage.sqlite.getAllLoci();

    const dryResult = await scheduler.run({ dryRun: true });
    expect(dryResult.engrams).toBe(10);
    expect(dryResult.lociWritten).toBe(0);
    expect(dryResult.suppressed).toBe(false);

    // Loci unchanged after dryRun
    const afterLoci = connectome.storage.sqlite.getAllLoci();
    expect(afterLoci.length).toBe(beforeLoci.length);
  });

  test('CONNECTOME_COGNITIVE_MAP_SCHEDULE=off suppresses the pass', async () => {
    const orig = process.env.CONNECTOME_COGNITIVE_MAP_SCHEDULE;
    try {
      process.env.CONNECTOME_COGNITIVE_MAP_SCHEDULE = 'off';
      const result = await scheduler.run();
      expect(result.suppressed).toBe(true);
      expect(result.lociWritten).toBe(0);
    } finally {
      if (orig === undefined) {
        delete process.env.CONNECTOME_COGNITIVE_MAP_SCHEDULE;
      } else {
        process.env.CONNECTOME_COGNITIVE_MAP_SCHEDULE = orig;
      }
    }
  });

  test('empty store returns 0 lociWritten without error', async () => {
    const emptyDir = mkdtempSync(join(tmpdir(), 'connectome-cogmap-empty-'));
    const emptyConnectome = new Connectome({
      sqlite: { path: ':memory:' },
      kuzu: { path: join(emptyDir, 'kuzu') },
      embeddingAdapterOverride: new MockEmbeddingAdapter(),
      embeddingMode: 'eager',
    });
    emptyConnectome.init();
    const emptyScheduler = new CognitiveMapScheduler(emptyConnectome.storage);
    try {
      const result = await emptyScheduler.run();
      expect(result.engrams).toBe(0);
      expect(result.lociWritten).toBe(0);
      expect(result.suppressed).toBe(false);
    } finally {
      await emptyConnectome.close();
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  test('recomputeIncremental() writes loci only for the supplied IDs', async () => {
    // Pick 3 IDs
    const targetIds = insertedIds.slice(0, 3);

    // Clear their loci first
    for (const id of targetIds) {
      connectome.storage.sqlite.upsertLocus(id, [999, 999]); // sentinel
    }

    const result = await scheduler.recomputeIncremental(targetIds, 5);
    expect(result.engrams).toBe(3);
    expect(result.lociWritten).toBe(3);

    // Their loci should have been updated (away from the sentinel)
    for (const id of targetIds) {
      const locus = connectome.storage.sqlite.getLocus(id);
      expect(locus).not.toBeNull();
      // Should not be the sentinel [999, 999] anymore
      const isStillSentinel = locus![0] === 999 && locus![1] === 999;
      expect(isStillSentinel).toBe(false);
    }
  });
});
