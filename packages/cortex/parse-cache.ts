/**
 * Cortex parse cache: a SQLite cache of parsed PDF documents (Docling output)
 * keyed by Zotero item key, so re-chunking or re-embedding never has to parse
 * the PDF again. A cached parse is invalidated by the PDF's content hash.
 */

import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

/** One chunk of a parsed document (Docling HybridChunker output). */
export interface ParsedChunk {
  chunk_id: number;
  text: string;
  meta: { doc_items?: string[]; headings?: string[] };
}

/** A cached parse, as returned by {@link ParseCache.getCachedParse}. */
export interface CachedParse {
  full_text: string;
  structure: unknown | null;
  chunks: ParsedChunk[];
  chunk_config: unknown | null;
  parse_timestamp: string;
  docling_version: string | null;
}

/** Input to {@link ParseCache.cacheParse}. */
export interface CacheParseInput {
  itemKey: string;
  fullText: string;
  chunks: ParsedChunk[];
  structure?: unknown;
  chunkConfig?: unknown;
  pdfMd5?: string;
  doclingVersion?: string;
  parseDurationSec?: number;
}

/** Aggregate cache statistics. */
export interface CacheStats {
  cachedDocuments: number;
  totalChars: number;
  totalMb: number;
  oldestParse: string | null;
  newestParse: string | null;
  avgParseDurationSec: number | null;
}

export class ParseCache {
  private readonly db: Database;

  /**
   * @param dbPath SQLite file path. Defaults to in-memory (`:memory:`); the
   *   daemon passes `<CORTEX_CACHE_DIR>/parsed_docs.db`.
   */
  constructor(dbPath = ':memory:') {
    this.db = new Database(dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS parsed_documents (
        item_key           TEXT PRIMARY KEY,
        parse_timestamp    TEXT NOT NULL,
        docling_version    TEXT,
        pdf_md5            TEXT,
        full_text          TEXT NOT NULL,
        structure          TEXT,
        chunks             TEXT NOT NULL,
        chunk_config       TEXT,
        parse_duration_sec REAL,
        created_at         TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `);
    this.db.run('CREATE INDEX IF NOT EXISTS idx_parse_timestamp ON parsed_documents(parse_timestamp)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_created_at ON parsed_documents(created_at)');
  }

  /**
   * True when a cached parse exists for `itemKey`. When `pdfMd5` is supplied,
   * the cached parse must also match that hash (content-based invalidation).
   */
  hasCachedParse(itemKey: string, pdfMd5?: string): boolean {
    const row =
      pdfMd5 !== undefined
        ? this.db
            .query('SELECT 1 FROM parsed_documents WHERE item_key = ? AND pdf_md5 = ?')
            .get(itemKey, pdfMd5)
        : this.db.query('SELECT 1 FROM parsed_documents WHERE item_key = ?').get(itemKey);
    return row != null;
  }

  /** Retrieve the cached parse for `itemKey`, or null. */
  getCachedParse(itemKey: string): CachedParse | null {
    const row = this.db
      .query(
        `SELECT full_text, structure, chunks, chunk_config, parse_timestamp, docling_version
         FROM parsed_documents WHERE item_key = ?`,
      )
      .get(itemKey) as Record<string, unknown> | undefined | null;
    if (row == null) return null;
    return {
      full_text: row.full_text as string,
      structure: row.structure ? JSON.parse(row.structure as string) : null,
      chunks: JSON.parse(row.chunks as string) as ParsedChunk[],
      chunk_config: row.chunk_config ? JSON.parse(row.chunk_config as string) : null,
      parse_timestamp: row.parse_timestamp as string,
      docling_version: (row.docling_version as string | null) ?? null,
    };
  }

  /** Insert or replace the cached parse for an item. */
  cacheParse(input: CacheParseInput): void {
    this.db
      .query(
        `INSERT OR REPLACE INTO parsed_documents
          (item_key, parse_timestamp, docling_version, pdf_md5, full_text,
           structure, chunks, chunk_config, parse_duration_sec)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.itemKey,
        new Date().toISOString(),
        input.doclingVersion ?? '2.0',
        input.pdfMd5 ?? null,
        input.fullText,
        input.structure !== undefined ? JSON.stringify(input.structure) : null,
        JSON.stringify(input.chunks),
        input.chunkConfig !== undefined ? JSON.stringify(input.chunkConfig) : null,
        input.parseDurationSec ?? null,
      );
  }

  /** Aggregate statistics over all cached documents. */
  getCacheStats(): CacheStats {
    const row = this.db
      .query(
        `SELECT COUNT(*) AS count,
                SUM(LENGTH(full_text)) AS total_chars,
                MIN(parse_timestamp) AS oldest,
                MAX(parse_timestamp) AS newest,
                AVG(parse_duration_sec) AS avg_sec
         FROM parsed_documents`,
      )
      .get() as Record<string, unknown>;
    const count = Number(row.count ?? 0);
    const totalChars = Number(row.total_chars ?? 0);
    return {
      cachedDocuments: count,
      totalChars,
      totalMb: count > 0 ? Math.round((totalChars / 1024 / 1024) * 100) / 100 : 0,
      oldestParse: (row.oldest as string | null) ?? null,
      newestParse: (row.newest as string | null) ?? null,
      avgParseDurationSec:
        row.avg_sec != null ? Math.round(Number(row.avg_sec) * 100) / 100 : null,
    };
  }

  /** Clear cache entries; with `olderThanDays`, only entries older than that. */
  clearCache(olderThanDays?: number): void {
    if (olderThanDays !== undefined) {
      const cutoff = new Date(Date.now() - olderThanDays * 86_400_000).toISOString();
      this.db.query('DELETE FROM parsed_documents WHERE parse_timestamp < ?').run(cutoff);
    } else {
      this.db.run('DELETE FROM parsed_documents');
    }
  }

  /** Remove the cached parse for a specific item. */
  invalidateItem(itemKey: string): void {
    this.db.query('DELETE FROM parsed_documents WHERE item_key = ?').run(itemKey);
  }

  close(): void {
    this.db.close();
  }
}

/** MD5 of a PDF file's bytes — the cache-invalidation key. */
export function computePdfMd5(pdfPath: string): string {
  return createHash('md5').update(readFileSync(pdfPath)).digest('hex');
}
