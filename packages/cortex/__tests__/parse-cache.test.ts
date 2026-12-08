/**
 * Cortex parse cache and plugin descriptor.
 *
 * Run with: bun test packages/cortex/__tests__/parse-cache.test.ts
 *
 * Covers the SQLite parse cache (round-trip, pdf_md5 invalidation, stats,
 * clear/invalidate), `computePdfMd5`, and the Cortex plugin descriptor +
 * its registration through the Connectome plugin API.
 */

import { describe, expect, test, afterAll } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ParseCache, computePdfMd5, createCortexPlugin, PAPERS_SOURCE, type ParsedChunk } from '../index';
import { SourceRegistry, loadPlugins } from '@connectome';

const tmpDirs: string[] = [];
function tmpFile(name: string, contents: string | Buffer): string {
  const d = mkdtempSync(join(tmpdir(), 'cortex-test-'));
  tmpDirs.push(d);
  const p = join(d, name);
  writeFileSync(p, contents);
  return p;
}
afterAll(() => {
  for (const d of tmpDirs) {
    try { rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

const CHUNKS: ParsedChunk[] = [
  { chunk_id: 0, text: 'first chunk', meta: { headings: ['Intro'] } },
  { chunk_id: 1, text: 'second chunk', meta: { headings: ['Method'] } },
];

describe('ParseCache', () => {
  test('cacheParse → hasCachedParse → getCachedParse round-trip', () => {
    const c = new ParseCache();
    expect(c.hasCachedParse('ITEM1')).toBe(false);
    c.cacheParse({ itemKey: 'ITEM1', fullText: 'the full paper text', chunks: CHUNKS });
    expect(c.hasCachedParse('ITEM1')).toBe(true);
    const got = c.getCachedParse('ITEM1');
    expect(got?.full_text).toBe('the full paper text');
    expect(got?.chunks).toEqual(CHUNKS);
    expect(got?.docling_version).toBe('2.0');
    c.close();
  });

  test('getCachedParse returns null for an unknown item', () => {
    const c = new ParseCache();
    expect(c.getCachedParse('NOPE')).toBeNull();
    c.close();
  });

  test('pdf_md5 content-invalidation', () => {
    const c = new ParseCache();
    c.cacheParse({ itemKey: 'ITEM2', fullText: 'x', chunks: CHUNKS, pdfMd5: 'hash-A' });
    expect(c.hasCachedParse('ITEM2', 'hash-A')).toBe(true);
    expect(c.hasCachedParse('ITEM2', 'hash-B')).toBe(false); // PDF changed → cache miss
    expect(c.hasCachedParse('ITEM2')).toBe(true); // hash-agnostic check still hits
    c.close();
  });

  test('cacheParse upserts (re-cache replaces)', () => {
    const c = new ParseCache();
    c.cacheParse({ itemKey: 'ITEM3', fullText: 'v1', chunks: CHUNKS });
    c.cacheParse({ itemKey: 'ITEM3', fullText: 'v2', chunks: [] });
    expect(c.getCachedParse('ITEM3')?.full_text).toBe('v2');
    expect(c.getCacheStats().cachedDocuments).toBe(1);
    c.close();
  });

  test('round-trips structure + chunk_config JSON', () => {
    const c = new ParseCache();
    c.cacheParse({
      itemKey: 'ITEM4',
      fullText: 'text',
      chunks: CHUNKS,
      structure: { headings: ['A', 'B'] },
      chunkConfig: { tokenizer: 'BAAI/bge-m3', max_tokens: 512 },
    });
    const got = c.getCachedParse('ITEM4');
    expect(got?.structure).toEqual({ headings: ['A', 'B'] });
    expect(got?.chunk_config).toEqual({ tokenizer: 'BAAI/bge-m3', max_tokens: 512 });
    c.close();
  });

  test('getCacheStats aggregates', () => {
    const c = new ParseCache();
    c.cacheParse({ itemKey: 'A', fullText: 'aaaa', chunks: [], parseDurationSec: 2 });
    c.cacheParse({ itemKey: 'B', fullText: 'bbbbbb', chunks: [], parseDurationSec: 4 });
    const stats = c.getCacheStats();
    expect(stats.cachedDocuments).toBe(2);
    expect(stats.totalChars).toBe(10);
    expect(stats.avgParseDurationSec).toBe(3);
    c.close();
  });

  test('invalidateItem + clearCache', () => {
    const c = new ParseCache();
    c.cacheParse({ itemKey: 'A', fullText: 'a', chunks: [] });
    c.cacheParse({ itemKey: 'B', fullText: 'b', chunks: [] });
    c.invalidateItem('A');
    expect(c.hasCachedParse('A')).toBe(false);
    expect(c.hasCachedParse('B')).toBe(true);
    c.clearCache();
    expect(c.getCacheStats().cachedDocuments).toBe(0);
    c.close();
  });

  test('persists across instances on a real file', () => {
    const dbPath = tmpFile('parse-cache.db', '');
    const c1 = new ParseCache(dbPath);
    c1.cacheParse({ itemKey: 'PERSIST', fullText: 'durable', chunks: CHUNKS });
    c1.close();
    const c2 = new ParseCache(dbPath);
    expect(c2.getCachedParse('PERSIST')?.full_text).toBe('durable');
    c2.close();
  });
});

describe('computePdfMd5', () => {
  test('is a stable 32-char hex hash of file bytes', () => {
    const p = tmpFile('paper.pdf', Buffer.from('%PDF-1.7 fake pdf bytes'));
    const h1 = computePdfMd5(p);
    expect(h1).toMatch(/^[0-9a-f]{32}$/);
    expect(computePdfMd5(p)).toBe(h1); // deterministic
  });

  test('differs when content differs', () => {
    const a = tmpFile('a.pdf', Buffer.from('content A'));
    const b = tmpFile('b.pdf', Buffer.from('content B'));
    expect(computePdfMd5(a)).not.toBe(computePdfMd5(b));
  });
});

describe('Cortex plugin descriptor', () => {
  const plugin = createCortexPlugin({ reranker: { isAvailable: () => false, rerank: async () => [] } });

  test('is a well-formed ConnectomePlugin declaring the papers source', () => {
    expect(plugin.name).toBe('cortex');
    expect(plugin.sources).toContain(PAPERS_SOURCE);
    expect(PAPERS_SOURCE.id).toBe('papers');
    expect(PAPERS_SOURCE.facets).toEqual(['primary', 'annotations']);
  });

  test('registers cleanly through the Connectome plugin API', () => {
    const registry = new SourceRegistry();
    const providers = loadPlugins([plugin], registry);
    expect(registry.has('papers')).toBe(true);
    expect(registry.get('papers')?.facets).toEqual(['primary', 'annotations']);
    expect(providers).toHaveLength(1); // the cortex_* tool provider
  });
});
