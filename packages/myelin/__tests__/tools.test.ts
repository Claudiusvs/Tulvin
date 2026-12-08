/**
 * Myelin tool-provider tests — integration with an in-memory Connectome + a
 * mocked AnkiClient (no live AnkiConnect required).
 *
 * Run with: bun test packages/myelin/__tests__/tools.test.ts
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome, createBaseEngram } from '@connectome';
import { AnkiClient, type CreateNoteFields } from '../anki-client';
import { createMyelinToolProvider } from '../tools';
import { decksUnder } from '../card';

const DECKS = decksUnder();
import type { Engram, SourceProvenance } from '@connectome';
import type { EmbeddingAdapter } from '@connectome/storage/embedding';

const PROV: SourceProvenance = { kind: 'document', ref: 'test', time: Date.now(), method: 'test' };

/** Mock embedding — every call returns the same constant vector. */
class MockEmbedding implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock';
  async embed(): Promise<Float32Array> { return new Float32Array(1024).fill(0.01); }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return texts.map(() => new Float32Array(1024).fill(0.01));
  }
}

/** Mock AnkiConnect — in-memory record of created notes + decks. */
class MockAnkiClient extends AnkiClient {
  notes: Array<{ id: number; deck: string; fields: CreateNoteFields; tags: string[] }> = [];
  decks = new Set<string>();
  available = true;
  private nextId = 100_000;

  constructor() { super({ url: 'http://mock' }); }

  override async version(): Promise<number> {
    if (!this.available) throw new Error('connect refused');
    return 6;
  }
  override async deckNames(): Promise<string[]> { return Array.from(this.decks); }
  override async ensureDeck(name: string): Promise<number> {
    this.decks.add(name);
    return this.nextId++;
  }
  override async createNote(deck: string, fields: CreateNoteFields, tags: string[]): Promise<number> {
    if (!this.decks.has(deck)) throw new Error(`unknown deck ${deck}`);
    const id = this.nextId++;
    this.notes.push({ id, deck, fields, tags });
    return id;
  }
  override async findNotes(query: string): Promise<number[]> {
    const m = query.match(/deck:"([^"]+)"/);
    if (!m) return [];
    return this.notes.filter((n) => n.deck === m[1]).map((n) => n.id);
  }
  // One card per note; the card id is the note id plus one million.
  override async notesInfo(ids: number[]): Promise<Array<{ noteId: number; cards: number[] }>> {
    return ids.map((noteId) => ({ noteId, cards: this.notes.some((n) => n.id === noteId) ? [noteId + 1_000_000] : [] }));
  }
  override async changeDeck(cards: number[], deck: string): Promise<null> {
    for (const c of cards) {
      const note = this.notes.find((n) => n.id === c - 1_000_000);
      if (note) note.deck = deck;
    }
    return null;
  }
  override async getReviewsOfCards(): Promise<Record<string, never[]>> {
    return {};
  }
}

/** Mock McpServer that captures registered tool handlers for invocation. */
class MockMcpServer {
  handlers = new Map<string, (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>>();
  registerTool(name: string, _spec: unknown, handler: (args: Record<string, unknown>) => Promise<any>): void {
    this.handlers.set(name, handler);
  }
  async call(name: string, args: Record<string, unknown> = {}): Promise<any> {
    const handler = this.handlers.get(name);
    if (!handler) throw new Error(`tool not registered: ${name}`);
    const result = await handler(args);
    return JSON.parse(result.content[0].text);
  }
}

function vaultSemantic(id: string, predicate: string, object: string): Engram {
  return {
    ...createBaseEngram('semantic', PROV, { id, metadata: { source: 'vault' } }),
    type: 'semantic',
    content: {
      subtype: 'general',
      subject: id,
      predicate,
      object,
      valid_from: 0,
      assertion_confidence: 0.8,
      sources: [id],
    },
  };
}

let dir: string;
let connectome: Connectome;
let server: MockMcpServer;
let anki: MockAnkiClient;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'myelin-tools-test-'));
  connectome = new Connectome({
    sqlite: { path: ':memory:' },
    kuzu: { path: join(dir, 'kuzu') },
    embeddingAdapterOverride: new MockEmbedding(),
    embeddingMode: 'lazy',
  });
  connectome.init();

  // Seed two engrams to enrol against.
  await connectome.storage.writeEngram(vaultSemantic('eng-vault-1', 'is a', 'test fact'));
  await connectome.storage.writeEngram({
    ...createBaseEngram('semantic', PROV, { id: 'eng-paper-1', metadata: { source: 'papers' } }),
    type: 'semantic',
    content: {
      subtype: 'general',
      subject: 'Example et al. 2020',
      predicate: 'reported',
      object: 'a small effect',
      valid_from: 0,
      assertion_confidence: 0.9,
      sources: ['eng-paper-1'],
    },
  });
  await connectome.storage.writeEngram({
    ...vaultSemantic('eng-suggest-1', 'is a', 'candidate'),
    salience_score: 0.9,
    retrieval_count: 5,
  });

  anki = new MockAnkiClient();
  server = new MockMcpServer();
  const provider = createMyelinToolProvider({ anki });
  provider(server as unknown as Parameters<typeof provider>[0], connectome);
});

afterAll(async () => {
  await connectome.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Myelin tool provider', () => {
  test('registers all five myelin_* tools', () => {
    for (const name of ['myelin_status', 'myelin_enrol', 'myelin_suggest', 'myelin_promote', 'myelin_sync']) {
      expect(server.handlers.has(name)).toBe(true);
    }
  });

  test('myelin_status reports AnkiConnect availability + per-deck counts (zero before any enrollment)', async () => {
    const status = await server.call('myelin_status');
    expect(status.enabled).toBe(true);
    expect(status.ankiAvailable).toBe(true);
    expect(status.decks[DECKS.notes]).toBe(0);
    expect(status.decks[DECKS.papers]).toBe(0);
    expect(status.decks[DECKS.suggested]).toBe(0);
  });

  test('myelin_enrol on a vault engram creates a Connectome::Notes card + annotates the source', async () => {
    const out = await server.call('myelin_enrol', { engram_id: 'eng-vault-1' });
    expect(out.deck).toBe(DECKS.notes);
    expect(typeof out.anki_note_id).toBe('number');
    expect(out.fields.Front).toContain('eng-vault-1');

    // The AnkiConnect mock recorded the note.
    expect(anki.notes.find((n) => n.deck === DECKS.notes)?.tags).toContain('myelin');

    // The source engram now carries the annotation.
    const engram = connectome.storage.sqlite.get('eng-vault-1');
    const card = (engram?.metadata as Record<string, unknown>)?.myelin_card as Record<string, unknown>;
    expect(card).toBeDefined();
    expect(card.deck).toBe(DECKS.notes);
    expect(card.anki_note_id).toBe(out.anki_note_id);
    expect(card.provenance).toBe('manual');
  });

  test('myelin_enrol on a papers engram routes to the papers deck', async () => {
    const out = await server.call('myelin_enrol', { engram_id: 'eng-paper-1' });
    expect(out.deck).toBe(DECKS.papers);
    expect(out.fields.Front).toBe('Example et al. 2020 — reported?');
    expect(out.fields.Back).toBe('a small effect');
  });

  test('myelin_enrol is idempotent — re-enrolling reports the existing card, no second Anki call', async () => {
    const before = anki.notes.length;
    const out = await server.call('myelin_enrol', { engram_id: 'eng-vault-1' });
    expect(out.error).toBe('engram already enrolled');
    expect(anki.notes.length).toBe(before);
  });

  test('myelin_enrol on a missing engram returns a clean error', async () => {
    const out = await server.call('myelin_enrol', { engram_id: 'NO-SUCH-ID' });
    expect(out.error).toBe('engram not found');
  });

  test('myelin_status reflects deck counts after enrollment', async () => {
    const status = await server.call('myelin_status');
    expect(status.decks[DECKS.notes]).toBeGreaterThanOrEqual(1);
    expect(status.decks[DECKS.papers]).toBeGreaterThanOrEqual(1);
  });

  test('myelin_suggest puts the un-carded engram into the suggested deck', async () => {
    const out = await server.call('myelin_suggest', { limit: 5 });
    expect(out.candidates.map((c: { engram_id: string }) => c.engram_id)).toEqual(['eng-suggest-1']);
    expect(out.candidates[0].deck).toBe(DECKS.suggested);
  });

  test('myelin_promote moves a suggested card into its main deck', async () => {
    const out = await server.call('myelin_promote', { engram_id: 'eng-suggest-1' });
    expect(out.from).toBe(DECKS.suggested);
    expect(out.to).toBe(DECKS.notes);
    expect(out.cards_moved).toBe(1);
    const card = (connectome.storage.sqlite.get('eng-suggest-1')?.metadata as Record<string, unknown>)
      .myelin_card as Record<string, unknown>;
    expect(card.deck).toBe(DECKS.notes);
    expect(card.provenance).toBe('manual');
  });

  test('myelin_promote refuses a card that is not in the suggested deck', async () => {
    const out = await server.call('myelin_promote', { engram_id: 'eng-vault-1' });
    expect(out.error).toContain('not in the suggested deck');
  });

  test('myelin_promote needs an identifier', async () => {
    const out = await server.call('myelin_promote', {});
    expect(out.error).toBe('either anki_note_id or engram_id is required');
  });

  test('myelin_sync scans enrolled engrams and applies nothing when Anki has no reviews', async () => {
    const out = await server.call('myelin_sync');
    expect(out.scanned).toBeGreaterThanOrEqual(3);
    expect(out.applied).toBe(0);
  });

  test('myelin_status reports ankiAvailable=false when AnkiConnect is unreachable', async () => {
    anki.available = false;
    const status = await server.call('myelin_status');
    expect(status.ankiAvailable).toBe(false);
    expect(status.decks).toBeNull();
    anki.available = true;
  });
});
