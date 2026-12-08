/**
 * Local-database Zotero reader.
 *
 * Run with: bun test packages/cortex/__tests__/daemon-zotero-reader.test.ts
 *
 * Runs against a small fake `zotero.sqlite` built in a temp directory (see
 * fixtures/fake-zotero.ts), so it needs no Zotero install.
 */

import { describe, expect, test, afterAll } from 'bun:test';
import { existsSync, rmSync } from 'node:fs';
import { ZoteroLibraryReader } from '../daemon/zotero-reader';
import type { ItemResolver } from '../daemon/orchestrator';
import type { ZoteroClient } from '../daemon/poller';
import { createFakeZotero } from './fixtures/fake-zotero';

const fake = createFakeZotero();
const reader = new ZoteroLibraryReader({ dbPath: fake.dbPath });
afterAll(() => {
  reader.close();
  rmSync(fake.dir, { recursive: true, force: true });
});

describe('ZoteroLibraryReader (fake local library)', () => {
  test('satisfies both the ItemResolver and ZoteroClient interfaces', () => {
    const r: ItemResolver = reader;
    const z: ZoteroClient = reader;
    expect(typeof r.resolve).toBe('function');
    expect(typeof z.items).toBe('function');
  });

  test('reports the highest item version as the library version', () => {
    expect(reader.libraryVersion()).toBe(30);
  });

  test('items() lists paper keys only (no attachments) with the library version', async () => {
    const result = await reader.items({ limit: 10 });
    expect(result.items.map((i) => i.data?.key)).toEqual(['AAAA1111', 'BBBB2222', 'CCCC3333']);
    expect(result.libraryVersion).toBe(30);
  });

  test('items({ since }) returns only newer items', async () => {
    const result = await reader.items({ since: 15 });
    expect(result.items.map((i) => i.data?.key)).toEqual(['BBBB2222', 'CCCC3333']);
    expect((await reader.items({ since: 30 })).items).toHaveLength(0);
  });

  test('discoverChangedItems() is empty immediately after construction', async () => {
    const fresh = new ZoteroLibraryReader({ dbPath: fake.dbPath });
    expect(await fresh.discoverChangedItems()).toEqual([]);
    fresh.close();
  });

  test('resolve() returns the PDF path, hash, title and ordered authors', async () => {
    const res = await reader.resolve('AAAA1111');
    expect(res).not.toBeNull();
    expect(existsSync(res!.pdfPath!)).toBe(true);
    expect(res!.pdfPath!).toEndWith('hart-2021.pdf');
    expect(res!.pdfMd5).toMatch(/^[0-9a-f]{32}$/);
    expect(res!.title).toBe('Spacing Effects in Long-Term Retention');
    expect(res!.authors).toEqual(['Alice Hart', 'Ben Okafor']);
  });

  test('resolve() returns null for a paper without a PDF', async () => {
    expect(await reader.resolve('CCCC3333')).toBeNull();
  });

  test('resolve() returns null for an unknown item key or an attachment key', async () => {
    expect(await reader.resolve('ZZZZ9999')).toBeNull();
    expect(await reader.resolve('PDFA1111')).toBeNull();
  });
});
