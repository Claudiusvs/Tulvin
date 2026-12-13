/**
 * AnkiClient wire-format tests. `fetch` is replaced with a stub, so no Anki
 * install or network is needed.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { AnkiClient, isAnkiAvailable } from '../anki-client';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Install a fetch stub that records request bodies and answers with `reply`. */
function stubFetch(reply: (body: { action: string; params?: unknown }) => unknown, status = 200) {
  const calls: Array<{ url: string; body: { action: string; version: number; params?: unknown } }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    calls.push({ url: String(input), body });
    return new Response(JSON.stringify(reply(body)), { status });
  }) as typeof fetch;
  return calls;
}

describe('AnkiClient', () => {
  test('sends AnkiConnect v6 envelopes to the configured URL', async () => {
    const calls = stubFetch(() => ({ result: 42, error: null }));
    const client = new AnkiClient({ url: 'http://anki.test:8765/' });
    const id = await client.createNote('Deck::A', { Front: 'q', Back: 'a' }, ['myelin']);
    expect(id).toBe(42);
    expect(calls[0].url).toBe('http://anki.test:8765');
    expect(calls[0].body.version).toBe(6);
    expect(calls[0].body.action).toBe('addNote');
    expect(calls[0].body.params).toEqual({
      note: {
        deckName: 'Deck::A',
        modelName: 'Basic',
        fields: { Front: 'q', Back: 'a' },
        tags: ['myelin'],
        options: { allowDuplicate: false },
      },
    });
  });

  test('syncAnkiWeb sends the AnkiConnect sync action', async () => {
    const calls = stubFetch(() => ({ result: null, error: null }));
    expect(await new AnkiClient().syncAnkiWeb()).toBeNull();
    expect(calls[0].body.action).toBe('sync');
  });

  test('createNote moves the new card into its deck', async () => {
    const calls = stubFetch((b) => ({ addNote: { result: 7, error: null }, findCards: { result: [70, 71], error: null }, changeDeck: { result: null, error: null } } as Record<string, unknown>)[b.action]);
    expect(await new AnkiClient().createNote('Workspace::Vocabulary', { Front: 'q', Back: 'a' })).toBe(7);
    expect(calls.map((c) => c.body.action)).toEqual(['addNote', 'findCards', 'changeDeck']);
    expect(calls[1].body.params).toEqual({ query: 'nid:7' });
    expect(calls[2].body.params).toEqual({ cards: [70, 71], deck: 'Workspace::Vocabulary' });
  });

  test('surfaces AnkiConnect errors as thrown Errors', async () => {
    stubFetch(() => ({ result: null, error: 'cannot create note because it is a duplicate' }));
    await expect(new AnkiClient().createNote('D', { Front: 'q', Back: 'a' })).rejects.toThrow('duplicate');
  });

  test('surfaces HTTP failures', async () => {
    stubFetch(() => ({}), 500);
    await expect(new AnkiClient().version()).rejects.toThrow('HTTP 500');
  });

  test('notesInfo drops notes that no longer exist in Anki', async () => {
    stubFetch(() => ({ result: [{}, { noteId: 7, cards: [70, 71] }], error: null }));
    expect(await new AnkiClient().notesInfo([1, 7])).toEqual([{ noteId: 7, cards: [70, 71] }]);
  });

  test('empty id lists short-circuit without a request', async () => {
    const calls = stubFetch(() => ({ result: [], error: null }));
    const client = new AnkiClient();
    expect(await client.notesInfo([])).toEqual([]);
    expect(await client.changeDeck([], 'D')).toBeNull();
    expect(await client.getReviewsOfCards([])).toEqual({});
    expect(calls).toHaveLength(0);
  });
});

describe('isAnkiAvailable', () => {
  test('true when AnkiConnect answers with a version number', async () => {
    stubFetch(() => ({ result: 6, error: null }));
    expect(await isAnkiAvailable('http://anki.test')).toBe(true);
  });

  test('false when the request fails', async () => {
    globalThis.fetch = (async () => {
      throw new Error('connection refused');
    }) as unknown as typeof fetch;
    expect(await isAnkiAvailable('http://anki.test')).toBe(false);
  });
});
