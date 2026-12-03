/**
 * Event-loop yield assertions — starvation hardening for #NNN.
 *
 * Verifies that CellAssembly.run(), CommunityDetection.run(), and
 * CognitiveMapScheduler.run() yield the event loop at least once during a
 * pass over >100 nodes, so the HTTP server stays responsive during nightly
 * maintenance.
 *
 * Technique: schedule a setImmediate callback BEFORE calling run(), then
 * assert it has fired BY THE TIME run() resolves.  If the pass was fully
 * synchronous, the callback would only fire after run() returned — i.e. the
 * assert would fail.
 *
 * Run: bun test packages/connectome/__tests__/event_loop_yield.test.ts
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome, type SourceProvenance } from '..';
import { CellAssembly } from '../integration/cell_assembly';
import { CommunityDetection } from '../integration/community_detection';
import { CognitiveMapScheduler } from '../integration/cognitive_map_scheduler';
import type { EmbeddingAdapter } from '../storage/embedding';

const SOURCE: SourceProvenance = {
  kind: 'agent',
  ref: 'event-loop-yield-test',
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

/**
 * Returns a promise that resolves once the setImmediate queue has been
 * drained.  Schedules the callback BEFORE the caller awaits the passed
 * promise, so if `fn` is truly cooperative the callback fires MID-EXECUTION
 * (guaranteed at the first yield point that comes after a YIELD_EVERY
 * boundary).
 */
async function assertYields(label: string, fn: () => Promise<unknown>): Promise<void> {
  let yielded = false;
  // Schedule a micro-task that flips the flag on the *next* event-loop turn.
  // Any cooperative yield inside fn() will process this callback.
  setImmediate(() => { yielded = true; });
  await fn();
  expect(
    yielded,
    `${label}: expected at least one cooperative yield (setImmediate) during the pass`,
  ).toBe(true);
}

describe('event-loop yield — starvation hardening', () => {
  let dir: string;
  let connectome: Connectome;
  // IDs of inserted semantics for graph wiring
  let nodeIds: string[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'connectome-yield-test-'));
    connectome = new Connectome({
      sqlite: { path: ':memory:' },
      kuzu: { path: join(dir, 'kuzu') },
      embeddingAdapterOverride: new MockEmbeddingAdapter(),
      embeddingMode: 'eager',
    });
    connectome.init();

    // Insert 150 semantic engrams (> YIELD_EVERY=100) so the write-back loops
    // cross the yield boundary at least once.
    for (let i = 0; i < 150; i++) {
      const r = await connectome.semantic.add({
        subject: `node_${i}`,
        predicate: 'relates_to',
        object: `object_${i}`,
        subtype: 'general',
        source_provenance: SOURCE,
      });
      nodeIds.push(r.id);
    }

    // Wire a simple ring of RELATED edges so PageRank and Louvain have graph
    // structure to work with (without edges, both return trivially fast).
    for (let i = 0; i < nodeIds.length; i++) {
      const a = nodeIds[i];
      const b = nodeIds[(i + 1) % nodeIds.length];
      try {
        connectome.storage.kuzu.conn.querySync(`
          MATCH (x:SemanticEngram {id: '${a}'}), (y:SemanticEngram {id: '${b}'})
          MERGE (x)-[r:RELATED]->(y)
          ON CREATE SET r.weight = 1.0, r.edge_type = 'ltp',
                        r.last_updated = ${Date.now()}, r.retrieval_count = 1
          ON MATCH SET r.weight = 1.0
        `);
      } catch {
        // best-effort
      }
    }
  });

  afterAll(async () => {
    await connectome.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('CellAssembly.run() yields the event loop at least once for >100 nodes', async () => {
    const ca = new CellAssembly(connectome.storage);
    await assertYields('CellAssembly.run()', () => ca.run());
  });

  test('CommunityDetection.run() yields the event loop at least once for >100 nodes', async () => {
    const cd = new CommunityDetection(connectome.storage, null);
    await assertYields('CommunityDetection.run()', () => cd.run());
  });

  test('CognitiveMapScheduler.run() yields the event loop at least once (pre-UMAP + post-UMAP)', async () => {
    const cms = new CognitiveMapScheduler(connectome.storage);
    await assertYields('CognitiveMapScheduler.run()', () => cms.run());
  });
});
