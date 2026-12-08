/**
 * Web API Zotero reader.
 *
 * Run with: bun test packages/cortex/__tests__/daemon-zotero-api-reader.test.ts
 *
 * The reader delegates all I/O to `ZoteroWebClient`; these tests inject a
 * mock client, so no network or Zotero install is needed.
 */

import { describe, expect, test, mock, beforeEach } from 'bun:test';
import { ZoteroApiReader } from '../daemon/zotero-api-reader';
import type { ZoteroWebClient, ZoteroItem } from '../clients/zotero-web-client';
import type { ItemResolver } from '../daemon/orchestrator';
import type { ZoteroClient } from '../daemon/poller';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeItem(overrides: Partial<ZoteroItem['data']> & { key?: string; version?: number } = {}): ZoteroItem {
  const key = overrides.key ?? 'TESTKEY1';
  return {
    key,
    version: overrides.version ?? 42,
    library: { id: 12345, name: 'Test Library' },
    data: {
      key,
      version: overrides.version ?? 42,
      itemType: overrides.itemType ?? 'journalArticle',
      title: overrides.title ?? 'Test Paper',
      creators: overrides.creators ?? [
        { creatorType: 'author', firstName: 'Alice', lastName: 'Smith' },
      ],
      tags: overrides.tags ?? [],
      collections: [],
      ...overrides,
    },
  };
}

function makeAttachment(key: string, parentKey: string): ZoteroItem {
  return {
    key,
    version: 1,
    library: { id: 12345, name: 'Test Library' },
    data: {
      key,
      version: 1,
      itemType: 'attachment',
      contentType: 'application/pdf',
      linkMode: 'imported_file',
      parentItem: parentKey,
      filename: 'test.pdf',
      tags: [],
      collections: [],
    },
  };
}

/** Build a minimal mock that satisfies the ZoteroWebClient interface. */
function makeMockClient(overrides: Partial<ZoteroWebClient> = {}): ZoteroWebClient {
  return {
    isReachable: mock(async () => true),
    listItems: mock(async () => []),
    getItem: mock(async (key: string) => makeItem({ key })),
    listChildren: mock(async () => []),
    libraryVersion: mock(async () => 100),
    addTagsToItem: mock(async () => {}),
    listTags: mock(async () => []),
    listCollections: mock(async () => []),
    createCollection: mock(async () => ({ key: 'COLL1' })),
    listChildNotes: mock(async () => []),
    createNote: mock(async () => ({ key: 'NOTE1' })),
    downloadAttachment: mock(async () => {}),
    ...overrides,
  } as unknown as ZoteroWebClient;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('ZoteroApiReader — interface satisfaction', () => {
  test('satisfies ItemResolver and ZoteroClient interfaces', () => {
    const reader = new ZoteroApiReader({ webClient: makeMockClient() });
    const r: ItemResolver = reader;
    const z: ZoteroClient = reader;
    expect(typeof r.resolve).toBe('function');
    expect(typeof z.items).toBe('function');
  });
});

describe('ZoteroApiReader.libraryVersion()', () => {
  test('delegates to client.libraryVersion()', async () => {
    const client = makeMockClient({ libraryVersion: mock(async () => 999) });
    const reader = new ZoteroApiReader({ webClient: client });
    expect(await reader.libraryVersion()).toBe(999);
    expect((client.libraryVersion as ReturnType<typeof mock>).mock.calls.length).toBe(1);
  });

  test('returns 0 when the client throws', async () => {
    const client = makeMockClient({
      libraryVersion: mock(async () => { throw new Error('network error'); }),
    });
    const reader = new ZoteroApiReader({ webClient: client });
    expect(await reader.libraryVersion()).toBe(0);
  });
});

describe('ZoteroApiReader.items()', () => {
  test('returns paper keys + library version', async () => {
    const client = makeMockClient({
      listItems: mock(async () => [makeItem({ key: 'ABC123' }), makeItem({ key: 'DEF456' })]),
      libraryVersion: mock(async () => 77),
    });
    const reader = new ZoteroApiReader({ webClient: client });
    const result = await reader.items({ limit: 5, since: 10 });
    expect(result.items.map((i) => i.data?.key)).toEqual(['ABC123', 'DEF456']);
    expect(result.libraryVersion).toBe(77);
  });

  test('passes limit and since to listItems', async () => {
    const listItems = mock(async () => []);
    const client = makeMockClient({ listItems });
    const reader = new ZoteroApiReader({ webClient: client });
    await reader.items({ limit: 25, since: 50 });
    const calls = (listItems as ReturnType<typeof mock>).mock.calls;
    expect(calls.length).toBe(1);
    expect(calls[0][0]).toMatchObject({ limit: 25, since: 50 });
  });

  test('uses default limit 100 when not specified', async () => {
    const listItems = mock(async () => []);
    const client = makeMockClient({ listItems });
    const reader = new ZoteroApiReader({ webClient: client });
    await reader.items();
    const call = (listItems as ReturnType<typeof mock>).mock.calls[0][0];
    expect(call.limit).toBe(100);
  });

  test('does not pass since=0 to listItems (zero means no filter)', async () => {
    const listItems = mock(async () => []);
    const client = makeMockClient({ listItems });
    const reader = new ZoteroApiReader({ webClient: client });
    await reader.items({ since: 0 });
    const call = (listItems as ReturnType<typeof mock>).mock.calls[0][0];
    expect(call.since).toBeUndefined();
  });
});

describe('ZoteroApiReader.discoverChangedItems()', () => {
  test('first call anchors version baseline and returns []', async () => {
    const client = makeMockClient({ libraryVersion: mock(async () => 55) });
    const reader = new ZoteroApiReader({ webClient: client });
    const result = await reader.discoverChangedItems();
    expect(result).toEqual([]);
    // Should have called libraryVersion to anchor
    expect((client.libraryVersion as ReturnType<typeof mock>).mock.calls.length).toBeGreaterThan(0);
  });

  test('second call returns keys changed since anchored version', async () => {
    let callCount = 0;
    const client = makeMockClient({
      libraryVersion: mock(async () => 55),
      listItems: mock(async () => {
        callCount++;
        if (callCount === 1) return [makeItem({ key: 'NEWKEY1' }), makeItem({ key: 'NEWKEY2' })];
        return [];
      }),
    });
    const reader = new ZoteroApiReader({ webClient: client });
    // First call anchors
    await reader.discoverChangedItems();
    // Second call returns changed keys
    const changed = await reader.discoverChangedItems();
    expect(changed).toContain('NEWKEY1');
    expect(changed).toContain('NEWKEY2');
  });

  test('returns [] when client throws on subsequent calls', async () => {
    const client = makeMockClient({ libraryVersion: mock(async () => 10) });
    const reader = new ZoteroApiReader({ webClient: client });
    // Anchor
    await reader.discoverChangedItems();
    // Now make listItems throw
    (client.listItems as ReturnType<typeof mock>) = mock(async () => { throw new Error('oops'); });
    const result = await reader.discoverChangedItems();
    expect(result).toEqual([]);
  });
});

describe('ZoteroApiReader.resolve()', () => {
  test('returns null for an unknown item (getItem throws)', async () => {
    const client = makeMockClient({
      getItem: mock(async () => { throw new Error('HTTP 404'); }),
    });
    const reader = new ZoteroApiReader({ webClient: client });
    expect(await reader.resolve('NO-SUCH-KEY')).toBeNull();
  });

  test('returns null when item is an attachment', async () => {
    const client = makeMockClient({
      getItem: mock(async (key: string) => makeItem({ key, itemType: 'attachment' })),
    });
    const reader = new ZoteroApiReader({ webClient: client });
    expect(await reader.resolve('ATTKEY')).toBeNull();
  });

  test('returns null when item is a note', async () => {
    const client = makeMockClient({
      getItem: mock(async (key: string) => makeItem({ key, itemType: 'note' })),
    });
    const reader = new ZoteroApiReader({ webClient: client });
    expect(await reader.resolve('NOTEKEY')).toBeNull();
  });

  test('returns null when item has no PDF children', async () => {
    const client = makeMockClient({
      getItem: mock(async (key: string) => makeItem({ key })),
      listChildren: mock(async () => []),
    });
    const reader = new ZoteroApiReader({ webClient: client });
    expect(await reader.resolve('ITEM1')).toBeNull();
  });

  test('returns null when PDF child has wrong linkMode (linked_file is skipped)', async () => {
    const attachment = makeAttachment('ATTKEY', 'ITEM1');
    attachment.data.linkMode = 'linked_file'; // not imported — skip
    const client = makeMockClient({
      getItem: mock(async (key: string) => makeItem({ key: 'ITEM1' })),
      listChildren: mock(async () => [attachment]),
    });
    const reader = new ZoteroApiReader({ webClient: client });
    expect(await reader.resolve('ITEM1')).toBeNull();
  });

  test('returns ResolvedItem with attachmentKey (not pdfPath) for imported_file PDF', async () => {
    const att = makeAttachment('PDF_KEY_1', 'PAPER1');
    const client = makeMockClient({
      getItem: mock(async () => makeItem({
        key: 'PAPER1',
        title: 'Great Paper',
        creators: [{ creatorType: 'author', firstName: 'Bob', lastName: 'Jones' }],
      })),
      listChildren: mock(async () => [att]),
    });
    const reader = new ZoteroApiReader({ webClient: client });
    const resolved = await reader.resolve('PAPER1');
    expect(resolved).not.toBeNull();
    expect(resolved!.itemKey).toBe('PAPER1');
    expect(resolved!.attachmentKey).toBe('PDF_KEY_1');
    expect(resolved!.title).toBe('Great Paper');
    expect(resolved!.authors).toEqual(['Bob Jones']);
    // pdfPath and pdfMd5 should NOT be set (Web API path)
    expect(resolved!.pdfPath).toBeUndefined();
    expect(resolved!.pdfMd5).toBeUndefined();
  });

  test('returns ResolvedItem for imported_url PDF', async () => {
    const att = makeAttachment('PDF_KEY_2', 'PAPER2');
    att.data.linkMode = 'imported_url';
    const client = makeMockClient({
      getItem: mock(async () => makeItem({ key: 'PAPER2' })),
      listChildren: mock(async () => [att]),
    });
    const reader = new ZoteroApiReader({ webClient: client });
    const resolved = await reader.resolve('PAPER2');
    expect(resolved).not.toBeNull();
    expect(resolved!.attachmentKey).toBe('PDF_KEY_2');
  });

  test('handles creators with only name field (corporate authors)', async () => {
    const client = makeMockClient({
      getItem: mock(async () => makeItem({
        key: 'CORP1',
        title: 'Corp Report',
        creators: [{ creatorType: 'author', name: 'ACME Corporation' }],
      })),
      listChildren: mock(async () => [makeAttachment('ATT1', 'CORP1')]),
    });
    const reader = new ZoteroApiReader({ webClient: client });
    const resolved = await reader.resolve('CORP1');
    expect(resolved!.authors).toEqual(['ACME Corporation']);
  });

  test('handles items with no creators', async () => {
    const client = makeMockClient({
      getItem: mock(async () => makeItem({ key: 'NOCR', creators: [] })),
      listChildren: mock(async () => [makeAttachment('ATT2', 'NOCR')]),
    });
    const reader = new ZoteroApiReader({ webClient: client });
    const resolved = await reader.resolve('NOCR');
    expect(resolved!.authors).toEqual([]);
  });

  test('falls back to itemKey as title when title is absent', async () => {
    const item = makeItem({ key: 'NOTITLE' });
    delete (item.data as Record<string, unknown>).title;
    const client = makeMockClient({
      getItem: mock(async () => item),
      listChildren: mock(async () => [makeAttachment('ATT3', 'NOTITLE')]),
    });
    const reader = new ZoteroApiReader({ webClient: client });
    const resolved = await reader.resolve('NOTITLE');
    expect(resolved!.title).toBe('NOTITLE');
  });

  test('returns null when listChildren throws', async () => {
    const client = makeMockClient({
      getItem: mock(async (key: string) => makeItem({ key })),
      listChildren: mock(async () => { throw new Error('network'); }),
    });
    const reader = new ZoteroApiReader({ webClient: client });
    expect(await reader.resolve('ITEM2')).toBeNull();
  });
});

describe('ZoteroApiReader.close()', () => {
  test('is a no-op (no resources to release)', () => {
    const reader = new ZoteroApiReader({ webClient: makeMockClient() });
    expect(() => reader.close()).not.toThrow();
  });
});
