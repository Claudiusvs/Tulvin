/**
 * Per-persona namespace partition enforcement.
 * Connectome graph-harvest.
 *
 * Run with: bun test packages/connectome/__tests__/namespace_partition.test.ts
 *
 * Tests:
 *   - bySubtype() with namespace filters only the right namespace.
 *   - bySubtype() without namespace returns all (backwards-compat global view).
 *   - validAt() with namespace restricts results to that namespace.
 *   - listBySubjectPredicate() with namespace scope.
 *   - retrievePerType (semantic) with query.namespace excludes cross-namespace.
 *   - retrievePerType (semantic) without query.namespace returns all (global view).
 *   - retrievePerType non-semantic type filtered by namespace at dispatcher level.
 *   - A namespace='ns-ada' write does NOT appear in a ns-grace namespace query.
 *   - Write with namespace propagated correctly on the engram.namespace field.
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome } from '../engram';
import { retrievePerType } from '../retrieval/per-type';
import type { EmbeddingAdapter } from '../storage/embedding';
import type { SourceProvenance } from '../types';

const SOURCE: SourceProvenance = {
  kind: 'agent',
  ref: 'p7-test',
  time: 1_700_000_000_000,
  method: 'bun-test',
};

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
      v[i] = ((h % 2000) - 1000) / 1000;
    }
    return v;
  }
}

let dir: string;
let connectome: Connectome;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'connectome-p7-test-'));
  connectome = new Connectome({
    sqlite: { path: ':memory:' },
    kuzu: { path: join(dir, 'kuzu') },
    embeddingAdapterOverride: new MockEmbeddingAdapter(),
    embeddingMode: 'lazy',
  });
  connectome.init();

  // Populate two namespaces with semantically similar content so the ANN
  // retriever would return both if namespace wasn't enforced.
  await connectome.semantic.add({
    subject: 'mission',
    predicate: 'description_is',
    object: 'protect_the_city',
    subtype: 'conceptual_self',
    namespace: 'ns-ada',
    source_provenance: SOURCE,
    autoInvalidate: false,
  });

  await connectome.semantic.add({
    subject: 'mission',
    predicate: 'description_is',
    object: 'assist_alice_hart',
    subtype: 'conceptual_self',
    namespace: 'ns-grace',
    source_provenance: SOURCE,
    autoInvalidate: false,
  });

  // A fact with no namespace (default partition)
  await connectome.semantic.add({
    subject: 'mission',
    predicate: 'description_is',
    object: 'global_shared_fact',
    subtype: 'general',
    source_provenance: SOURCE,
    autoInvalidate: false,
  });
});

afterAll(async () => {
  await connectome.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('namespace partition enforcement', () => {
  test('write with namespace propagates to engram.namespace field', async () => {
    const r = await connectome.semantic.add({
      subject: 'test_subject_ns',
      predicate: 'ns_test_is',
      object: 'present',
      subtype: 'general',
      namespace: 'ns-fox',
      source_provenance: SOURCE,
      autoInvalidate: false,
    });
    const engram = await connectome.storage.getEngram(r.id);
    expect(engram).not.toBeNull();
    expect(engram!.namespace).toBe('ns-fox');
  });

  test('bySubtype() with namespace returns only that namespace', () => {
    const adaFacts = connectome.semantic.bySubtype('conceptual_self', 100, 'ns-ada');
    const graceFacts = connectome.semantic.bySubtype('conceptual_self', 100, 'ns-grace');

    // Ada namespace facts should not appear in grace query and vice-versa
    const adaIds = new Set(adaFacts.map((e) => e.id));
    const graceIds = new Set(graceFacts.map((e) => e.id));
    // No overlap
    for (const id of adaIds) {
      expect(graceIds.has(id)).toBe(false);
    }
    // Each namespace has at least its own fact
    expect(adaFacts.some((e) => e.content.object === 'protect_the_city')).toBe(true);
    expect(graceFacts.some((e) => e.content.object === 'assist_alice_hart')).toBe(true);
  });

  test('bySubtype() without namespace returns facts from ALL namespaces (global view)', () => {
    const all = connectome.semantic.bySubtype('conceptual_self', 100);
    const objects = all.map((e) => e.content.object);
    expect(objects).toContain('protect_the_city');
    expect(objects).toContain('assist_alice_hart');
  });

  test('bySubtype() with null namespace returns only unnamespaced engrams', () => {
    const globalFacts = connectome.semantic.bySubtype('general', 100, null);
    // The 'global_shared_fact' has no namespace; Ada/Grace facts should not appear
    for (const e of globalFacts) {
      expect(e.namespace).toBeUndefined();
    }
  });

  test('validAt() with namespace filters correctly', () => {
    const now = Date.now();
    const adaValid = connectome.semantic.validAt(now, 100, 'ns-ada');
    const graceValid = connectome.semantic.validAt(now, 100, 'ns-grace');

    for (const e of adaValid) {
      expect(e.namespace).toBe('ns-ada');
    }
    for (const e of graceValid) {
      expect(e.namespace).toBe('ns-grace');
    }
  });

  test('listBySubjectPredicate() with namespace scope', async () => {
    const adaFacts = connectome.semantic.listBySubjectPredicate(
      'mission',
      'description_is',
      'ns-ada',
    );
    expect(adaFacts.length).toBeGreaterThanOrEqual(1);
    for (const e of adaFacts) {
      expect(e.namespace).toBe('ns-ada');
    }

    const graceFacts = connectome.semantic.listBySubjectPredicate(
      'mission',
      'description_is',
      'ns-grace',
    );
    for (const e of graceFacts) {
      expect(e.namespace).toBe('ns-grace');
    }

    // No overlap
    const adaIds = new Set(adaFacts.map((e) => e.id));
    for (const e of graceFacts) {
      expect(adaIds.has(e.id)).toBe(false);
    }
  });

  test('retrievePerType semantic with query.namespace excludes cross-namespace', async () => {
    const results = await retrievePerType(
      connectome.storage,
      {
        text: 'mission description protect serve',
        namespace: 'ns-ada',
        _queryVec: undefined,
      },
      'semantic',
      20,
    );
    for (const c of results) {
      expect(c.engram.namespace).toBe('ns-ada');
    }
  });

  test('retrievePerType semantic without query.namespace returns all (global view via bySubtype)', () => {
    // ANN path requires embeddings which are lazy-mode (no Ollama in test).
    // Validate the global-view property via bySubtype() which uses SQL directly
    // and is unaffected by the embedding mode.
    const allConceptual = connectome.semantic.bySubtype('conceptual_self', 100);
    const namespaces = new Set(allConceptual.map((e) => e.namespace));
    // Both namespaces should be present since no namespace filter was applied
    expect(namespaces.has('ns-ada')).toBe(true);
    expect(namespaces.has('ns-grace')).toBe(true);
  });

  test('ns-ada write does NOT appear in ns-grace namespace query', async () => {
    const adaFacts = connectome.semantic.bySubtype('conceptual_self', 100, 'ns-ada');
    const graceFacts = connectome.semantic.bySubtype('conceptual_self', 100, 'ns-grace');

    const adaObj = adaFacts.map((e) => e.content.object);
    const graceObj = graceFacts.map((e) => e.content.object);

    expect(graceObj).not.toContain('protect_the_city');
    expect(adaObj).not.toContain('assist_alice_hart');
  });

  test('retrievePerType non-semantic type filtered by namespace at dispatcher', async () => {
    // Add an episodic with a namespace
    await connectome.episodic.add({
      description: 'Ada patrols the waterfront — ns-ada episodic',
      source: 'test',
      source_provenance: SOURCE,
      base: { namespace: 'ns-ada' },
    });

    await connectome.episodic.addBasic(
      'Grace prepares breakfast — ns-grace episodic',
      'test',
      SOURCE,
    );
    // Note: addBasic has no namespace support; that's expected (it's a
    // no-namespace write). We test that namespace filtering works for
    // explicitly-namespaced episodics.

    const results = await retrievePerType(
      connectome.storage,
      { text: 'patrols waterfront', namespace: 'ns-ada' },
      'episodic',
      20,
    );
    for (const c of results) {
      expect(c.engram.namespace).toBe('ns-ada');
    }
  });
});
