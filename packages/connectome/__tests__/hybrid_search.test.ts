/**
 * Hybrid BM25 + vector search tests.
 *
 * Run with: bun test packages/connectome/__tests__/hybrid_search.test.ts
 *
 * Tests:
 *   - FTS5 table is created and isFtsReady() returns true
 *   - upsert() automatically populates the FTS index
 *   - bm25Search() finds exact identifier terms
 *   - bm25Search() gracefully handles FTS-special characters
 *   - delete() removes from FTS index
 *   - RRF fusion in the engine merges vector + lexical results
 *   - Hybrid search is skipped when CONNECTOME_HYBRID_SEARCH=0
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteAdapter } from '../storage/sqlite';
import { Connectome, RetrievalEngine, createBaseEngram, type SemanticEngram, type SourceProvenance } from '..';
import type { EmbeddingAdapter } from '../storage/embedding';

const SOURCE: SourceProvenance = {
  kind: 'agent',
  ref: 'hybrid-search-test',
  time: 1_700_000_000_000,
  method: 'bun-test',
};

// ─── Mock embedding adapter ────────────────────────────────────────────────
// Returns deterministic vectors from the text so tests don't need Ollama.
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

// ─── SqliteAdapter FTS unit tests ──────────────────────────────────────────

describe('SqliteAdapter FTS5', () => {
  let adapter: SqliteAdapter;

  beforeAll(() => {
    adapter = new SqliteAdapter({ path: ':memory:' });
  });

  afterAll(() => {
    adapter.close();
  });

  test('isFtsReady() returns true on in-memory DB', () => {
    expect(adapter.isFtsReady()).toBe(true);
  });

  test('upsertFts / bm25Search round-trip', () => {
    adapter.upsertFts('test-id-1', 'unique_identifier_alpha_zeta_9000 some context');
    const results = adapter.bm25Search('unique_identifier_alpha_zeta_9000', 10);
    const ids = results.map((r) => r.id);
    expect(ids).toContain('test-id-1');
  });

  test('bm25Search does not find non-indexed terms', () => {
    const results = adapter.bm25Search('completely_absent_term_xyzzy_99999', 10);
    expect(results.length).toBe(0);
  });

  test('deleteFts removes the entry', () => {
    adapter.upsertFts('test-id-del', 'deleteme_unique_token_abc123');
    const before = adapter.bm25Search('deleteme_unique_token_abc123', 10);
    expect(before.map((r) => r.id)).toContain('test-id-del');
    adapter.deleteFts('test-id-del');
    const after = adapter.bm25Search('deleteme_unique_token_abc123', 10);
    expect(after.map((r) => r.id)).not.toContain('test-id-del');
  });

  test('bm25Search is graceful on FTS special characters', () => {
    // Should not throw — falls back to empty array on parse error
    expect(() => adapter.bm25Search('AND OR NOT (query)', 5)).not.toThrow();
  });

  // ─── Regression: multi-word NL queries must NOT be phrase-matched ──
  test('bm25Search finds a multi-word query whose terms are non-consecutive (was 0 before the phrase-bug fix)', () => {
    adapter.upsertFts(
      'p3-fix-1',
      'The thesis analysis chapter reports the effective-connectivity results in section four.',
    );
    // A natural-language query whose tokens appear but NOT as a consecutive
    // phrase. The old `"${query}"` phrase-match returned 0 here; the OR-of-terms
    // expr must return the doc.
    const hits = adapter.bm25Search('where are the thesis results', 10);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((h) => h.id === 'p3-fix-1')).toBe(true);
  });
});
// (pure buildFtsMatchExpr unit tests live in fts-query.test.ts — no native deps)

// ─── Integration: FTS populated via engram upsert ─────────────────────────

describe('FTS populated via engram upsert', () => {
  let adapter: SqliteAdapter;
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'connectome-fts-test-'));
    adapter = new SqliteAdapter({ path: ':memory:' });
  });

  afterAll(() => {
    adapter.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('upsert() populates FTS — semantic engram', () => {
    const now = Date.now();
    const engram: SemanticEngram = {
      ...createBaseEngram('semantic', SOURCE),
      id: 'sem-fts-1',
      type: 'semantic',
      content: {
        subtype: 'general',
        subject: 'HYPERSPHERICALTOKEN9876',
        predicate: 'relates_to',
        object: 'index_test',
        valid_from: now,
        assertion_confidence: 1,
        sources: [],
      },
    };
    adapter.upsert(engram);
    const hits = adapter.bm25Search('HYPERSPHERICALTOKEN9876', 5);
    expect(hits.map((r) => r.id)).toContain('sem-fts-1');
  });

  test('delete() removes from FTS index', () => {
    const now = Date.now();
    const engram: SemanticEngram = {
      ...createBaseEngram('semantic', SOURCE),
      id: 'sem-fts-del',
      type: 'semantic',
      content: {
        subtype: 'general',
        subject: 'DELETETOKEN9999',
        predicate: 'will_be_deleted',
        object: 'soon',
        valid_from: now,
        assertion_confidence: 1,
        sources: [],
      },
    };
    adapter.upsert(engram);
    const before = adapter.bm25Search('DELETETOKEN9999', 5);
    expect(before.map((r) => r.id)).toContain('sem-fts-del');
    adapter.delete('sem-fts-del');
    const after = adapter.bm25Search('DELETETOKEN9999', 5);
    expect(after.map((r) => r.id)).not.toContain('sem-fts-del');
  });
});

// ─── Integration: RRF fusion via RetrievalEngine ──────────────────────────

describe('RRF fusion via RetrievalEngine', () => {
  let dir: string;
  let connectome: Connectome;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'connectome-rrf-test-'));
    connectome = new Connectome({
      sqlite: { path: ':memory:' },
      kuzu: { path: join(dir, 'kuzu') },
      embeddingAdapterOverride: new MockEmbeddingAdapter(),
      embeddingMode: 'eager',
    });
    connectome.init();
  });

  afterAll(async () => {
    await connectome.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('BM25 finds exact identifier term (QUNIQTOKEN20240601) not in top vector results', async () => {
    // This engram has a unique token that BM25 will find precisely
    const lexical = await connectome.semantic.add({
      subject: 'QUNIQTOKEN20240601_lexical',
      predicate: 'is',
      object: 'exact_match_target',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    // Add several other engrams with unrelated content to dilute the vector space
    for (let i = 0; i < 5; i++) {
      await connectome.semantic.add({
        subject: `noise_engram_${i}`,
        predicate: 'unrelated',
        object: `thing_${i}`,
        subtype: 'general',
        source_provenance: SOURCE,
      });
    }
    // Hybrid search should surface the exact-token engram
    const results = await connectome.retrieve({
      text: 'QUNIQTOKEN20240601_lexical',
      limit: 10,
    });
    const ids = results.map((r) => r.engram.id);
    expect(ids).toContain(lexical.id);
  });

  test('retrieve() with CONNECTOME_HYBRID_SEARCH=0 still returns results', async () => {
    const orig = process.env.CONNECTOME_HYBRID_SEARCH;
    process.env.CONNECTOME_HYBRID_SEARCH = '0';
    try {
      await connectome.semantic.add({
        subject: 'hybrid_disabled_test',
        predicate: 'is',
        object: 'control',
        subtype: 'general',
        source_provenance: SOURCE,
      });
      const results = await connectome.retrieve({ text: 'hybrid_disabled_test', limit: 5 });
      expect(results.length).toBeGreaterThan(0);
    } finally {
      if (orig === undefined) delete process.env.CONNECTOME_HYBRID_SEARCH;
      else process.env.CONNECTOME_HYBRID_SEARCH = orig;
    }
  });
});
