/**
 * Cortex ingest daemon: orchestrator.
 *
 * Run with: bun test packages/cortex/__tests__/daemon-orchestrator.test.ts
 *
 * Exercises the ingest keystone end-to-end against mock I/O (resolver,
 * parser, writer) + a real in-memory ParseCache: resolve → parse → cache →
 * engram-write, parse-cache hit/miss, per-item error isolation, the
 * `_file_watcher_scan` sentinel, and the chunk→engram mapping.
 */

import { describe, expect, test } from 'bun:test';
import {
  IngestOrchestrator,
  chunkToEngram,
  type ItemResolver,
  type PdfParser,
  type ResolvedItem,
} from '../daemon/orchestrator';
import type { UpdateJob } from '../daemon/queue';
import { FILE_WATCHER_SCAN } from '../daemon/watcher';
import { ParseCache } from '../parse-cache';
import type { PdfCache } from '../pdf-cache';
import type { ZoteroWebClient } from '../clients/zotero-web-client';
import type { DoclingParseResult } from '../docling-bridge';
import type { Engram, EngramWriter, WriteResult } from '@connectome';

// ─── mocks ───────────────────────────────────────────────────────────────────

class MockResolver implements ItemResolver {
  items = new Map<string, ResolvedItem>();
  throwOn = new Set<string>();
  add(itemKey: string, opts: Partial<ResolvedItem> = {}): void {
    this.items.set(itemKey, {
      itemKey,
      pdfPath: `/fake/${itemKey}.pdf`,
      pdfMd5: `md5-${itemKey}`,
      title: `Title ${itemKey}`,
      authors: ['Author One'],
      ...opts,
    });
  }
  async resolve(itemKey: string): Promise<ResolvedItem | null> {
    if (this.throwOn.has(itemKey)) throw new Error(`resolver failure: ${itemKey}`);
    return this.items.get(itemKey) ?? null;
  }
}

class MockParser implements PdfParser {
  parseCalls: string[] = [];
  chunkTexts: string[] = ['first chunk text', 'second chunk text'];
  async parse(pdfPath: string): Promise<DoclingParseResult> {
    this.parseCalls.push(pdfPath);
    return {
      text: this.chunkTexts.join('\n'),
      chunks: this.chunkTexts.map((t, i) => ({ chunk_id: i, text: t, meta: { headings: ['Methods'] } })),
      tables: [],
      figures: [],
      metadata: { backend_used: 'v2', num_chunks: this.chunkTexts.length },
    };
  }
}

class MockWriter implements EngramWriter {
  written: Engram[] = [];
  async writeEngram(engram: Engram): Promise<WriteResult> {
    this.written.push(engram);
    return { id: engram.id, patternSeparated: false, kuzuSynced: true };
  }
}

/**
 * Minimal PdfCache mock — satisfies the interface consumed by IngestOrchestrator.
 * `getOrFetch` resolves immediately to a synthetic path by calling the downloader
 * callback with that path (simulating a cache miss → download → return).
 */
class MockPdfCache implements Pick<PdfCache, 'getOrFetch' | 'pathFor' | 'has'> {
  getOrFetchCalls: Array<{ itemKey: string; destPath: string }> = [];
  /** When true, skips calling the downloader (simulates a cache hit). */
  simulateCacheHit = false;

  pathFor(itemKey: string): string {
    return `/mock-cache/${itemKey}.pdf`;
  }

  has(itemKey: string): boolean {
    return this.simulateCacheHit;
  }

  async getOrFetch(itemKey: string, downloader: (destPath: string) => Promise<void>): Promise<string> {
    const destPath = this.pathFor(itemKey);
    this.getOrFetchCalls.push({ itemKey, destPath });
    if (!this.simulateCacheHit) {
      await downloader(destPath);
    }
    return destPath;
  }
}

/** Minimal ZoteroWebClient mock — records downloadAttachment calls; does not write files. */
class MockWebClient implements Pick<ZoteroWebClient, 'downloadAttachment'> {
  downloadCalls: Array<{ attachmentKey: string; destPath: string }> = [];

  async downloadAttachment(attachmentKey: string, destPath: string): Promise<void> {
    this.downloadCalls.push({ attachmentKey, destPath });
    // No-op: MockPdfCache.getOrFetch invokes this to populate destPath, but
    // since the parser mock never reads the file, we don't need to write anything.
  }
}

function job(itemKeys: string[]): UpdateJob {
  return { itemKeys, source: 'manual', timestamp: Date.now(), extractFulltext: true };
}

function makeOrchestrator(
  extra: {
    discoverChangedItems?: () => Promise<string[]>;
    pdfCache?: MockPdfCache;
    webClient?: MockWebClient;
  } = {},
) {
  const resolver = new MockResolver();
  const parser = new MockParser();
  const writer = new MockWriter();
  const parseCache = new ParseCache(); // real, in-memory
  const pdfCache = extra.pdfCache ?? new MockPdfCache();
  const webClient = extra.webClient ?? new MockWebClient();
  const orch = new IngestOrchestrator({
    resolver,
    parser,
    parseCache,
    writer,
    discoverChangedItems: extra.discoverChangedItems,
    pdfCache: pdfCache as unknown as PdfCache,
    webClient: webClient as unknown as ZoteroWebClient,
  });
  return { orch, resolver, parser, writer, parseCache, pdfCache, webClient };
}

// ─── tests ───────────────────────────────────────────────────────────────────

describe('IngestOrchestrator — happy path', () => {
  test('resolves, parses, and writes one engram per chunk', async () => {
    const { orch, resolver, parser, writer } = makeOrchestrator();
    resolver.add('ITEM1');
    const result = await orch.processJob(job(['ITEM1']));
    expect(parser.parseCalls).toEqual(['/fake/ITEM1.pdf']);
    expect(writer.written).toHaveLength(2);
    expect(result.itemsAdded).toBe(1);
    expect(result.chunksWritten).toBe(2);
    expect(result.fromCache).toBe(0);
  });

  test('written engrams declare source=papers with deterministic ids', async () => {
    const { orch, resolver, writer } = makeOrchestrator();
    resolver.add('ITEM1');
    await orch.processJob(job(['ITEM1']));
    expect(writer.written.map((e) => e.id)).toEqual(['papers-ITEM1-0', 'papers-ITEM1-1']);
    for (const e of writer.written) {
      expect(e.metadata?.source).toBe('papers');
      expect(e.metadata?.facet).toBe('primary');
      expect(e.type).toBe('semantic');
    }
  });

  test('processes multiple items in one job', async () => {
    const { orch, resolver } = makeOrchestrator();
    resolver.add('A');
    resolver.add('B');
    const result = await orch.processJob(job(['A', 'B']));
    expect(result.itemsProcessed).toBe(2);
    expect(result.chunksWritten).toBe(4);
  });
});

describe('IngestOrchestrator — parse cache (dedup layer 2)', () => {
  test('a second ingest of an unchanged item is served from cache (no re-parse)', async () => {
    const { orch, resolver, parser } = makeOrchestrator();
    resolver.add('ITEM1');
    await orch.processJob(job(['ITEM1']));
    const second = await orch.processJob(job(['ITEM1']));
    expect(parser.parseCalls).toHaveLength(1); // parsed once, then cached
    expect(second.fromCache).toBe(1);
    expect(second.chunksWritten).toBe(2); // engrams still re-written (upsert)
  });

  test('a changed PDF (new md5) invalidates the cache and re-parses', async () => {
    const { orch, resolver, parser } = makeOrchestrator();
    resolver.add('ITEM1', { pdfMd5: 'md5-v1' });
    await orch.processJob(job(['ITEM1']));
    resolver.add('ITEM1', { pdfMd5: 'md5-v2' }); // PDF content changed
    await orch.processJob(job(['ITEM1']));
    expect(parser.parseCalls).toHaveLength(2); // re-parsed
  });
});

describe('IngestOrchestrator — skips + error isolation', () => {
  test('an unknown item (no PDF) is skipped, not errored', async () => {
    const { orch, writer } = makeOrchestrator();
    const result = await orch.processJob(job(['MISSING']));
    expect(result.itemsSkipped).toBe(1);
    expect(result.errors).toBe(0);
    expect(writer.written).toHaveLength(0);
  });

  test('an item with zero chunks is skipped', async () => {
    const { orch, resolver, parser } = makeOrchestrator();
    parser.chunkTexts = [];
    resolver.add('EMPTY');
    const result = await orch.processJob(job(['EMPTY']));
    expect(result.itemsSkipped).toBe(1);
    expect(result.chunksWritten).toBe(0);
  });

  test('a failing item is isolated — the rest of the job still processes', async () => {
    const { orch, resolver } = makeOrchestrator();
    resolver.add('GOOD');
    resolver.throwOn.add('BAD');
    const result = await orch.processJob(job(['BAD', 'GOOD']));
    expect(result.errors).toBe(1);
    expect(result.itemsAdded).toBe(1); // GOOD still ingested
  });
});

describe('IngestOrchestrator — file-watcher scan sentinel', () => {
  test('expands the sentinel via discoverChangedItems', async () => {
    const { orch, resolver } = makeOrchestrator({
      discoverChangedItems: async () => ['D1', 'D2'],
    });
    resolver.add('D1');
    resolver.add('D2');
    const result = await orch.processJob(job([FILE_WATCHER_SCAN]));
    expect(result.itemsProcessed).toBe(2);
  });

  test('a scan sentinel with no discoverer is a no-op', async () => {
    const { orch } = makeOrchestrator(); // no discoverChangedItems
    const result = await orch.processJob(job([FILE_WATCHER_SCAN]));
    expect(result.itemsProcessed).toBe(0);
  });
});

describe('chunkToEngram', () => {
  test('maps a chunk to a Semantic engram with the expected shape', () => {
    const item: ResolvedItem = {
      itemKey: 'KEY',
      pdfPath: '/x.pdf',
      pdfMd5: 'm',
      title: 'A Study of Things',
      authors: ['Ada L.'],
    };
    const longText = 'x'.repeat(500);
    const engram = chunkToEngram(item, { chunk_id: 3, text: longText, meta: { headings: ['Intro', 'Aim'] } }, 3);
    expect(engram.id).toBe('papers-KEY-3');
    expect(engram.type).toBe('semantic');
    expect((engram as { content: { subject: string } }).content.subject).toBe('A Study of Things');
    expect((engram as { content: { predicate: string } }).content.predicate).toBe('Intro › Aim');
    expect((engram as { content: { object: string } }).content.object).toHaveLength(240); // preview
    expect(engram.metadata?.chunk_content).toBe(longText); // full text preserved
    expect(engram.metadata?.source).toBe('papers');
    expect(engram.namespace).toBe('papers');
  });

  test('falls back to (body) when a chunk has no headings', () => {
    const item: ResolvedItem = { itemKey: 'K', pdfPath: '/p', pdfMd5: 'm', title: 'T', authors: [] };
    const engram = chunkToEngram(item, { chunk_id: 0, text: 'plain', meta: {} }, 0);
    expect((engram as { content: { predicate: string } }).content.predicate).toBe('(body)');
  });
});

describe('IngestOrchestrator — stats', () => {
  test('cumulative stats accumulate across jobs', async () => {
    const { orch, resolver } = makeOrchestrator();
    resolver.add('A');
    resolver.add('B');
    await orch.processJob(job(['A']));
    await orch.processJob(job(['B']));
    const s = orch.getStats();
    expect(s.totalJobs).toBe(2);
    expect(s.totalItemsProcessed).toBe(2);
    expect(s.totalChunksWritten).toBe(4);
    expect(s.lastUpdate).not.toBeNull();
  });
});

describe('IngestOrchestrator — Web API path (attachmentKey + PdfCache)', () => {
  test('calls pdfCache.getOrFetch then parser.parse for an attachmentKey item', async () => {
    const pdfCache = new MockPdfCache();
    const webClient = new MockWebClient();
    const { orch, resolver, parser, writer } = makeOrchestrator({ pdfCache, webClient });

    // Item resolved with attachmentKey only (no local pdfPath)
    resolver.add('ITEM_WEB', { pdfPath: undefined, pdfMd5: undefined, attachmentKey: 'ATT_KEY_1' });

    const result = await orch.processJob(job(['ITEM_WEB']));

    // pdfCache.getOrFetch was called with the correct attachmentKey
    expect(pdfCache.getOrFetchCalls).toHaveLength(1);
    expect(pdfCache.getOrFetchCalls[0].itemKey).toBe('ATT_KEY_1');

    // webClient.downloadAttachment was called via the downloader callback
    expect(webClient.downloadCalls).toHaveLength(1);
    expect(webClient.downloadCalls[0].attachmentKey).toBe('ATT_KEY_1');

    // parser received the cache path returned by getOrFetch
    expect(parser.parseCalls).toHaveLength(1);
    expect(parser.parseCalls[0]).toBe('/mock-cache/ATT_KEY_1.pdf');

    // engrams written as normal
    expect(result.itemsAdded).toBe(1);
    expect(result.chunksWritten).toBe(2);
    expect(writer.written).toHaveLength(2);
  });

  test('skips download when pdfCache already has the file (cache hit)', async () => {
    const pdfCache = new MockPdfCache();
    pdfCache.simulateCacheHit = true;
    const webClient = new MockWebClient();
    const { orch, resolver, parser } = makeOrchestrator({ pdfCache, webClient });

    resolver.add('ITEM_CACHED', { pdfPath: undefined, pdfMd5: undefined, attachmentKey: 'ATT_KEY_2' });

    await orch.processJob(job(['ITEM_CACHED']));

    // getOrFetch still called (it is the cache interface), but download skipped
    expect(pdfCache.getOrFetchCalls).toHaveLength(1);
    expect(webClient.downloadCalls).toHaveLength(0);

    // parser still called with the cache path
    expect(parser.parseCalls).toHaveLength(1);
    expect(parser.parseCalls[0]).toBe('/mock-cache/ATT_KEY_2.pdf');
  });

  test('an item with neither pdfPath nor attachmentKey is skipped cleanly', async () => {
    const { orch, resolver, writer } = makeOrchestrator();
    resolver.add('NO_PDF', { pdfPath: undefined, pdfMd5: undefined, attachmentKey: undefined });
    const result = await orch.processJob(job(['NO_PDF']));
    expect(result.itemsSkipped).toBe(1);
    expect(result.errors).toBe(0);
    expect(writer.written).toHaveLength(0);
  });

  test('a download failure is isolated as an item error', async () => {
    const pdfCache = new MockPdfCache();
    // Make getOrFetch throw, simulating a failed download
    pdfCache.getOrFetch = async () => { throw new Error('download failed'); };
    const { orch, resolver } = makeOrchestrator({ pdfCache });

    resolver.add('ITEM_FAIL', { pdfPath: undefined, pdfMd5: undefined, attachmentKey: 'ATT_FAIL' });
    resolver.add('ITEM_GOOD');

    const result = await orch.processJob(job(['ITEM_FAIL', 'ITEM_GOOD']));
    expect(result.errors).toBe(1);
    expect(result.itemsAdded).toBe(1); // ITEM_GOOD still processed
  });
});
