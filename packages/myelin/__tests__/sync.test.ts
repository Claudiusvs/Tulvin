/**
 * Tests for Myelin's Anki → Connectome sync.
 *
 * Two suites:
 *   - `difficultyFromEase` — pure mapping (1..4 → again/hard/good/easy).
 *   - `runSyncPass` — integration with in-memory Connectome + mocked AnkiClient.
 *
 * Run with: bun test packages/myelin/__tests__/sync.test.ts
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome, createBaseEngram } from '@connectome';
import { AnkiClient, type CreateNoteFields } from '../anki-client';
import { runSyncPass, difficultyFromEase } from '../sync';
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

interface MockReview { id: number; ease: 1 | 2 | 3 | 4; ivl: number; time: number; type: number; }

class MockAnkiClient extends AnkiClient {
  // noteId → cards[]
  noteCards = new Map<number, number[]>();
  // cardId → reviews
  cardReviews = new Map<number, MockReview[]>();

  constructor() { super({ url: 'http://mock' }); }
  override async version(): Promise<number> { return 6; }
  override async ensureDeck(_name: string): Promise<number> { return 0; }
  override async createNote(_deck: string, _fields: CreateNoteFields): Promise<number> { return 0; }
  override async findNotes(_query: string): Promise<number[]> { return []; }

  override async notesInfo(notes: number[]): Promise<Array<{ noteId: number; cards: number[] }>> {
    return notes.map((noteId) => ({ noteId, cards: this.noteCards.get(noteId) ?? [] }));
  }
  override async getReviewsOfCards(cards: number[]): Promise<Record<string, MockReview[]>> {
    const out: Record<string, MockReview[]> = {};
    for (const c of cards) out[String(c)] = this.cardReviews.get(c) ?? [];
    return out;
  }

  // Helper for tests.
  seedReviews(noteId: number, cardIds: number[], reviewsByCard: Record<number, MockReview[]>): void {
    this.noteCards.set(noteId, cardIds);
    for (const c of cardIds) this.cardReviews.set(c, reviewsByCard[c] ?? []);
  }
}

function semantic(id: string, ankiNoteId: number, lastSyncedAt = 0): Engram {
  const card = {
    anki_note_id: ankiNoteId,
    deck: 'Connectome::Notes',
    provenance: 'manual' as const,
    created_at: 1000,
    ...(lastSyncedAt > 0 ? { last_synced_at: lastSyncedAt } : {}),
  };
  return {
    ...createBaseEngram('semantic', PROV, { id, metadata: { source: 'vault', myelin_card: card } }),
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

describe('difficultyFromEase', () => {
  test('1 → again, 2 → hard, 3 → good, 4 → easy', () => {
    expect(difficultyFromEase(1)).toBe('again');
    expect(difficultyFromEase(2)).toBe('hard');
    expect(difficultyFromEase(3)).toBe('good');
    expect(difficultyFromEase(4)).toBe('easy');
  });
});

let dir: string;
let connectome: Connectome;
let anki: MockAnkiClient;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'myelin-sync-test-'));
  connectome = new Connectome({
    sqlite: { path: ':memory:' },
    kuzu: { path: join(dir, 'kuzu') },
    embeddingAdapterOverride: new MockEmbedding(),
    embeddingMode: 'lazy',
  });
  connectome.init();

  // A carded engram + an un-carded one (should be excluded).
  await connectome.storage.writeEngram(semantic('carded-1', 5001));
  await connectome.storage.writeEngram({
    ...createBaseEngram('semantic', PROV, { id: 'uncarded-1', metadata: { source: 'vault' } }),
    type: 'semantic',
    content: {
      subtype: 'general',
      subject: 'uncarded-1',
      predicate: 'is',
      object: 'value-uncarded',
      valid_from: 0,
      assertion_confidence: 0.85,
      sources: ['uncarded-1'],
    },
  });

  // Initialise review_state so applyReview has somewhere to start.
  await connectome.review.enrol('carded-1');

  anki = new MockAnkiClient();
});

afterAll(async () => {
  await connectome.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('runSyncPass', () => {
  test('returns zero when no Anki reviews exist for any enrolled engram', async () => {
    // No reviews seeded yet.
    anki.seedReviews(5001, [777], { 777: [] });
    const result = await runSyncPass(connectome, anki);
    expect(result.scanned).toBe(1);
    expect(result.applied).toBe(0);
    expect(result.rows[0].reviews_applied).toBe(0);
  });

  test('translates new Anki reviews into substrate updates + advances review_count', async () => {
    const before = connectome.storage.sqlite.get('carded-1');
    const beforeCount = before?.review_state?.review_count ?? 0;

    anki.seedReviews(5001, [777], {
      777: [
        { id: 2_000_000, ease: 3, ivl: 1, time: 5000, type: 0 }, // good
        { id: 3_000_000, ease: 4, ivl: 4, time: 4000, type: 0 }, // easy
      ],
    });

    const result = await runSyncPass(connectome, anki);
    expect(result.applied).toBe(2);
    expect(result.rows[0].reviews_applied).toBe(2);
    expect(result.rows[0].last_synced_at).toBe(3_000_000);

    const after = connectome.storage.sqlite.get('carded-1');
    expect((after?.review_state?.review_count ?? 0) - beforeCount).toBe(2);
  });

  test('is idempotent — re-running with the same Anki state applies zero further updates', async () => {
    const before = connectome.storage.sqlite.get('carded-1');
    const beforeCount = before?.review_state?.review_count ?? 0;

    const result = await runSyncPass(connectome, anki);
    expect(result.applied).toBe(0);

    const after = connectome.storage.sqlite.get('carded-1');
    expect(after?.review_state?.review_count).toBe(beforeCount);
  });

  test('a NEW review with a later timestamp gets picked up + advances last_synced_at', async () => {
    anki.seedReviews(5001, [777], {
      777: [
        { id: 2_000_000, ease: 3, ivl: 1, time: 5000, type: 0 },
        { id: 3_000_000, ease: 4, ivl: 4, time: 4000, type: 0 },
        { id: 4_000_000, ease: 1, ivl: 1, time: 7000, type: 0 }, // again — the new one
      ],
    });
    const result = await runSyncPass(connectome, anki);
    expect(result.applied).toBe(1);
    expect(result.rows[0].last_synced_at).toBe(4_000_000);
  });

  test('an engram without metadata.myelin_card.anki_note_id is not scanned', async () => {
    // The seeded uncarded engram should not appear in any sync row.
    const result = await runSyncPass(connectome, anki);
    expect(result.rows.find((r) => r.engram_id === 'uncarded-1')).toBeUndefined();
  });
});
