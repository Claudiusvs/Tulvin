/**
 * Tests for Myelin's suggestion pass.
 *
 * Two suites:
 *   - `rankSuggestions` — pure ranking, no IO.
 *   - `runSuggestPass`  — orchestrator with in-memory Connectome + mocked AnkiClient.
 *
 * Run with: bun test packages/myelin/__tests__/suggest.test.ts
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome, createBaseEngram } from '@connectome';
import { AnkiClient, type CreateNoteFields } from '../anki-client';
import { parseSuggestFilter, rankSuggestions, runSuggestPass, type SuggestRow } from '../suggest';
import { decksUnder } from '../card';

const DECK_SUGGESTED = decksUnder().suggested;
import type { Engram, SourceProvenance } from '@connectome';
import type { EmbeddingAdapter } from '@connectome/storage/embedding';

const PROV: SourceProvenance = { kind: 'document', ref: 'test', time: Date.now(), method: 'test' };

class MockEmbedding implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock';
  async embed(): Promise<Float32Array> { return new Float32Array(1024).fill(0.01); }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return texts.map(() => new Float32Array(1024).fill(0.01));
  }
}

class MockAnkiClient extends AnkiClient {
  notes: Array<{ id: number; deck: string; fields: CreateNoteFields }> = [];
  decks = new Set<string>();
  failOnId: number | null = null;
  private nextId = 200_000;
  constructor() { super({ url: 'http://mock' }); }
  override async version(): Promise<number> { return 6; }
  override async ensureDeck(name: string): Promise<number> { this.decks.add(name); return this.nextId++; }
  override async createNote(deck: string, fields: CreateNoteFields): Promise<number> {
    if (!this.decks.has(deck)) throw new Error(`unknown deck: ${deck}`);
    const id = this.nextId++;
    if (this.failOnId !== null && id === this.failOnId) throw new Error('duplicate');
    this.notes.push({ id, deck, fields });
    return id;
  }
}

// ───────────────────────────────────────────────────────────────────────────
// Suite 1: pure ranking

describe('rankSuggestions (pure)', () => {
  test('orders by `salience × (retrieval_count + 1)` descending', () => {
    const rows: SuggestRow[] = [
      { id: 'a', salience_score: 0.3, retrieval_count: 4, tags: [] }, // 0.3 × 5 = 1.5
      { id: 'b', salience_score: 0.8, retrieval_count: 2, tags: [] }, // 0.8 × 3 = 2.4
      { id: 'c', salience_score: 0.5, retrieval_count: 0, tags: [] }, // 0.5 × 1 = 0.5
    ];
    const r = rankSuggestions(rows, 10);
    expect(r.map((x) => x.id)).toEqual(['b', 'a', 'c']);
  });

  test('`anki` tag triples the score', () => {
    const rows: SuggestRow[] = [
      { id: 'plain', salience_score: 0.9, retrieval_count: 9, tags: [] }, //  9.0
      { id: 'anki',  salience_score: 0.3, retrieval_count: 4, tags: ['anki'] }, // 1.5 × 3 = 4.5
      { id: 'topic', salience_score: 0.4, retrieval_count: 3, tags: ['topic'] }, // 1.6
    ];
    const r = rankSuggestions(rows, 10);
    expect(r[0].id).toBe('plain');
    expect(r[1].id).toBe('anki'); // beats `topic` only because of the boost
    expect(r[2].id).toBe('topic');
  });

  test('slices to `limit`', () => {
    const rows: SuggestRow[] = Array.from({ length: 5 }, (_, i) => ({
      id: `e${i}`,
      salience_score: 1.0,
      retrieval_count: 5 - i,
      tags: [],
    }));
    expect(rankSuggestions(rows, 2)).toHaveLength(2);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// Suite 2: orchestrator integration

let dir: string;
let connectome: Connectome;
let anki: MockAnkiClient;

function semantic(id: string, salience: number, count: number, tags: string[] = [], source = 'vault'): Engram {
  return {
    ...createBaseEngram('semantic', PROV, {
      id,
      salience_score: salience,
      retrieval_count: count,
      tags,
      metadata: { source },
    }),
    type: 'semantic',
    content: {
      subtype: 'general',
      subject: id,
      predicate: 'is',
      object: `value-${id}`,
      valid_from: 0,
      assertion_confidence: 0.85,
      sources: [id],
    },
  };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'myelin-suggest-test-'));
  connectome = new Connectome({
    sqlite: { path: ':memory:' },
    kuzu: { path: join(dir, 'kuzu') },
    embeddingAdapterOverride: new MockEmbedding(),
    embeddingMode: 'lazy',
  });
  connectome.init();

  // Seed 5 candidates with varying scores.
  await connectome.storage.writeEngram(semantic('hi-1', 0.9, 10));              //  9.9
  await connectome.storage.writeEngram(semantic('hi-2', 0.5, 4));               //  2.5
  await connectome.storage.writeEngram(semantic('tagged', 0.3, 3, ['anki']));   //  1.2 × 3 = 3.6
  await connectome.storage.writeEngram(semantic('lo-1', 0.1, 1));               //  0.2
  await connectome.storage.writeEngram(semantic('lo-2', 0.05, 0));              //  0.05

  // A pre-enrolled engram — must be excluded from suggestions.
  const enrolled = semantic('already-carded', 1.0, 100);
  enrolled.metadata = {
    ...(enrolled.metadata ?? {}),
    myelin_card: { anki_note_id: 1, deck: 'Connectome::Notes', provenance: 'manual', created_at: 1 },
  };
  await connectome.storage.writeEngram(enrolled);

  // A zero-salience engram — must be excluded by the WHERE clause.
  await connectome.storage.writeEngram(semantic('zero', 0, 50));

  anki = new MockAnkiClient();
});

afterAll(async () => {
  await connectome.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('runSuggestPass (orchestrator)', () => {
  test('selects the top candidates, ranks tagged engrams above their raw score, lands them all in the suggested deck', async () => {
    const result = await runSuggestPass(connectome, anki, { limit: 3 });
    expect(result.candidates).toHaveLength(3);
    const ids = result.candidates.map((c) => c.engram_id);
    expect(ids).toEqual(['hi-1', 'tagged', 'hi-2']);
    for (const c of result.candidates) {
      expect(c.deck).toBe(DECK_SUGGESTED);
    }
    expect(anki.decks.has(DECK_SUGGESTED)).toBe(true);
    expect(anki.notes.length).toBe(3);
  });

  test('annotates each chosen engram with provenance: auto-suggested', async () => {
    const engram = connectome.storage.sqlite.get('hi-1');
    const card = (engram?.metadata as Record<string, unknown>)?.myelin_card as Record<string, unknown>;
    expect(card).toBeDefined();
    expect(card.deck).toBe(DECK_SUGGESTED);
    expect(card.provenance).toBe('auto-suggested');
    expect(typeof card.score).toBe('number');
  });

  test('excludes already-carded and zero-salience engrams', async () => {
    // Already-carded `already-carded` and zero-salience `zero` are NOT in the result.
    const fresh = new MockAnkiClient();
    const result = await runSuggestPass(connectome, fresh, { limit: 10 });
    const ids = result.candidates.map((c) => c.engram_id);
    expect(ids).not.toContain('already-carded');
    expect(ids).not.toContain('zero');
    // hi-1 / hi-2 / tagged are now annotated; lo-1 and lo-2 remain
    // (both have salience > 0). Order is by score descending.
    expect(ids).toEqual(['lo-1', 'lo-2']);
  });
});

describe('runSuggestPass source filter', () => {
  const withMeta = (id: string, salience: number, metadata: Record<string, unknown>): Engram => {
    const e = semantic(id, salience, 1000);
    e.metadata = metadata;
    return e;
  };

  test('include keeps only matching paths and sources; exclude removes; LIKE wildcards are literal', async () => {
    await connectome.storage.writeEngram(withMeta('f-wiki', 0.8, { source: 'vault', source_file: 'wiki/neuro/a.md' }));
    await connectome.storage.writeEngram(withMeta('f-legacy', 0.7, { migrated_from: 'wiki/b.md' }));
    await connectome.storage.writeEngram(withMeta('f-log', 0.99, { source: 'vault', source_file: '4-archives/conversations/x.md' }));
    await connectome.storage.writeEngram(withMeta('f-paper', 0.6, { source: 'papers' }));
    await connectome.storage.writeEngram(withMeta('f-draft', 0.95, { source: 'vault', source_file: 'wiki/_drafts/c.md' }));
    await connectome.storage.writeEngram(withMeta('f-underscore', 0.97, { source: 'vault', source_file: 'wikiXnot/d.md' }));

    const result = await runSuggestPass(connectome, anki, {
      limit: 10,
      include: ['wiki/', 'source:papers'],
      exclude: ['wiki/_drafts/'],
    });
    const ids = result.candidates.map((c) => c.engram_id).sort();
    expect(ids).toEqual(['f-legacy', 'f-paper', 'f-wiki']);
  });

  test('parseSuggestFilter splits and trims', () => {
    expect(parseSuggestFilter(' wiki/ , zettelkasten/,, source:papers ')).toEqual(['wiki/', 'zettelkasten/', 'source:papers']);
    expect(parseSuggestFilter(undefined)).toEqual([]);
  });
});
