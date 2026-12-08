/**
 * Download cache for Zotero attachment PDFs fetched through the Web API.
 *
 * Without it every re-parse would download the PDF again (seconds per paper)
 * and spend Web API quota. Files live at `<cacheDir>/<first 2 chars>/<key>.pdf`;
 * the two-character shard keeps any one directory small for large libraries.
 *
 * The cache is never evicted automatically; delete the directory to reclaim
 * the space. Default location: `<CORTEX_CACHE_DIR>/pdfs` (`./data/cortex/pdfs`).
 */

import { existsSync } from 'node:fs';
import { mkdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { readCortexConfig } from './config';

export interface PdfCacheConfig {
  /** Cache root. Default: `<CORTEX_CACHE_DIR>/pdfs`. */
  cacheDir?: string;
}

export class PdfCache {
  private readonly cacheDir: string;

  constructor(config: PdfCacheConfig = {}) {
    this.cacheDir = config.cacheDir ?? join(readCortexConfig().cacheDir, 'pdfs');
  }

  /**
   * Return the cache path for an item key. Does NOT check existence.
   *
   * @param itemKey — Zotero item key (the attachment's key, not the parent paper's)
   */
  pathFor(itemKey: string): string {
    const shard = itemKey.slice(0, 2);
    return join(this.cacheDir, shard, `${itemKey}.pdf`);
  }

  /**
   * Read-through cache: if the PDF exists at `pathFor(itemKey)`, return that
   * path. Otherwise call `downloader(destPath)` to populate the cache, then
   * return the path.
   *
   * The downloader must write a valid PDF to `destPath`. If it throws, the
   * cache entry is NOT considered populated (the partial file is best-effort
   * cleaned up).
   */
  async getOrFetch(itemKey: string, downloader: (destPath: string) => Promise<void>): Promise<string> {
    const cachePath = this.pathFor(itemKey);
    if (existsSync(cachePath)) {
      const s = await stat(cachePath);
      if (s.size > 0) return cachePath;
      // Empty/partial file — treat as cache miss; let downloader retry.
    }
    const shardDir = join(this.cacheDir, itemKey.slice(0, 2));
    await mkdir(shardDir, { recursive: true });
    try {
      await downloader(cachePath);
    } catch (e) {
      // Best-effort cleanup of partial download (errors here are non-fatal)
      try {
        if (existsSync(cachePath)) await unlink(cachePath);
      } catch { /* ignore */ }
      throw e;
    }
    return cachePath;
  }

  /** True if a PDF for `itemKey` exists in cache. */
  has(itemKey: string): boolean {
    return existsSync(this.pathFor(itemKey));
  }
}
