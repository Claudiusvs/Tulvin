/**
 * Cortex ingest daemon: the orchestrator.
 *
 * Turns an `UpdateJob`'s item keys into Semantic engrams in the Connectome
 * substrate. For each item it resolves the PDF, parses it through the Docling
 * bridge (consulting the parse cache to skip a re-parse), and writes one
 * Semantic engram per chunk via the Connectome `EngramWriter`, with
 * deterministic ids so a re-ingest upserts rather than duplicates.
 *
 * Every I/O dependency is injected, so the whole pipeline is testable with
 * mocks; the concrete wiring lives in `cortex-daemon.ts`.
 */

import { existsSync } from 'node:fs';
import type { Engram, SemanticEngram, SourceProvenance, EngramWriter } from '@connectome';
import { createBaseEngram } from '@connectome';
import type { DoclingParseResult } from '../docling-bridge';
import type { ParsedChunk } from '../parse-cache';
import { ParseCache, computePdfMd5 } from '../parse-cache';
import { PdfCache } from '../pdf-cache';
import { ZoteroWebClient } from '../clients/zotero-web-client';
import type { UpdateJob } from './queue';
import { FILE_WATCHER_SCAN } from './watcher';
import { PAPERS_SOURCE_ID, makeChunkEngramId } from '../engram-ids';

/** A Zotero item resolved to its PDF + bibliographic metadata. */
export interface ResolvedItem {
  itemKey: string;
  /**
   * Filesystem path to the PDF, set by the local-database reader. Absent when
   * the item was resolved through the Web API; then `attachmentKey` is set.
   */
  pdfPath?: string;
  /**
   * MD5 of the PDF bytes, the parse-cache invalidation key. The local reader
   * sets it; for Web API items it is computed after the PDF is downloaded.
   */
  pdfMd5?: string;
  /**
   * Zotero attachment key of the PDF, set by the Web API reader. The
   * orchestrator downloads it through `PdfCache` to get a local path.
   */
  attachmentKey?: string;
  title: string;
  authors: string[];
}

/** Resolves a Zotero item key to its PDF + metadata (null when there is no PDF). */
export interface ItemResolver {
  resolve(itemKey: string): Promise<ResolvedItem | null>;
}

/** Parses a PDF into Docling chunks — the Docling bridge satisfies this. */
export interface PdfParser {
  parse(pdfPath: string): Promise<DoclingParseResult>;
}

export interface OrchestratorConfig {
  resolver: ItemResolver;
  parser: PdfParser;
  parseCache: ParseCache;
  writer: EngramWriter;
  /**
   * Expands a `_file_watcher_scan` sentinel job into concrete item keys —
   * a file change carries no keys, so the orchestrator must discover the
   * changed items. Optional: without it, scan jobs are no-ops.
   */
  discoverChangedItems?: () => Promise<string[]>;
  /** PDF cache for Web API items. Optional; defaults to `new PdfCache()`. */
  pdfCache?: PdfCache;
  /**
   * Zotero Web API client for downloading attachments. Optional; defaults to
   * `new ZoteroWebClient()`, built on first use. That constructor throws when
   * the API key or library id is missing, so the error surfaces when a Web
   * API item is actually ingested rather than at daemon startup.
   */
  webClient?: ZoteroWebClient;
  /**
   * The `source` name stamped on every paper engram. Defaults to
   * `PAPERS_SOURCE_ID` (`"papers"`). Override with `CORTEX_SOURCE_NAME` to
   * stay compatible with an existing store (e.g. `"cortex"`).
   */
  sourceName?: string;
  /**
   * The prefix used to build deterministic engram ids (`<prefix>-<itemKey>-<n>`).
   * Defaults to `PAPERS_SOURCE_ID` (`"papers"`). Override with `CORTEX_ID_PREFIX`
   * to stay compatible with an existing store (e.g. `"cortex"`).
   */
  idPrefix?: string;
}

/** Per-job ingest outcome. */
export interface JobResult {
  itemsProcessed: number;
  /** Items that produced ≥1 engram. */
  itemsAdded: number;
  /** Items with no PDF / no chunks. */
  itemsSkipped: number;
  chunksWritten: number;
  /** Items whose parse was served from the cache. */
  fromCache: number;
  errors: number;
}

export interface OrchestratorStats {
  totalJobs: number;
  totalItemsProcessed: number;
  totalChunksWritten: number;
  totalErrors: number;
  lastUpdate: string | null;
}

/**
 * Map a parsed PDF chunk to a Semantic engram. The heading path becomes the
 * predicate, `object` is a short preview, the full chunk text is kept in
 * `metadata.chunk_content`, and a deterministic id keys the upsert. The
 * engram declares the configured `sourceName` (validated by the source
 * registry) and facet `primary`. Embedding is left to `Storage.writeEngram`.
 *
 * `sourceName` and `idPrefix` both default to `PAPERS_SOURCE_ID` (`"papers"`);
 * pass alternatives when maintaining backward compatibility with an existing
 * store that used different names.
 */
export function chunkToEngram(
  item: ResolvedItem,
  chunk: ParsedChunk,
  index: number,
  opts: { sourceName?: string; idPrefix?: string } = {},
): Engram {
  const sourceName = opts.sourceName ?? PAPERS_SOURCE_ID;
  const idPrefix = opts.idPrefix ?? PAPERS_SOURCE_ID;
  const now = Date.now();
  const headingPath = chunk.meta.headings ?? [];
  const provenance: SourceProvenance = {
    kind: 'document',
    ref: `zotero:${item.itemKey}`,
    time: now,
    method: 'cortex-ingest',
  };
  const content: SemanticEngram['content'] = {
    subtype: 'general',
    subject: item.title || item.itemKey,
    predicate: headingPath.join(' › ') || '(body)',
    object: chunk.text.slice(0, 240),
    valid_from: now,
    assertion_confidence: 0.85,
    sources: [`zotero:${item.itemKey}#chunk-${index}`],
  };
  return {
    ...createBaseEngram('semantic', provenance, {
      id: makeChunkEngramId(idPrefix, item.itemKey, index),
      namespace: sourceName,
      metadata: {
        source: sourceName,
        facet: 'primary',
        item_key: item.itemKey,
        chunk_index: index,
        heading_path: headingPath,
        chunk_content: chunk.text,
        title: item.title,
        authors: item.authors,
      },
    }),
    type: 'semantic',
    content,
  };
}

export class IngestOrchestrator {
  private readonly resolver: ItemResolver;
  private readonly parser: PdfParser;
  private readonly parseCache: ParseCache;
  private readonly writer: EngramWriter;
  private readonly discoverChangedItems?: () => Promise<string[]>;
  private readonly pdfCache: PdfCache;
  private readonly sourceName: string;
  private readonly idPrefix: string;
  /**
   * Built on first use, so the orchestrator can be constructed without Web
   * API credentials (local-database ingest and tests never need them).
   */
  private readonly _webClientFactory: () => ZoteroWebClient;
  private _webClientCached: ZoteroWebClient | null = null;
  private get webClient(): ZoteroWebClient {
    if (!this._webClientCached) this._webClientCached = this._webClientFactory();
    return this._webClientCached;
  }
  private readonly stats: OrchestratorStats = {
    totalJobs: 0,
    totalItemsProcessed: 0,
    totalChunksWritten: 0,
    totalErrors: 0,
    lastUpdate: null,
  };

  constructor(config: OrchestratorConfig) {
    this.resolver = config.resolver;
    this.parser = config.parser;
    this.parseCache = config.parseCache;
    this.writer = config.writer;
    this.discoverChangedItems = config.discoverChangedItems;
    this.pdfCache = config.pdfCache ?? new PdfCache();
    this.sourceName = config.sourceName ?? PAPERS_SOURCE_ID;
    this.idPrefix = config.idPrefix ?? PAPERS_SOURCE_ID;
    if (config.webClient) {
      this._webClientCached = config.webClient;
      this._webClientFactory = () => config.webClient!;
    } else {
      this._webClientFactory = () => new ZoteroWebClient();
    }
  }

  /** Process one update job — resolve, parse, and write engrams for each item. */
  async processJob(job: UpdateJob): Promise<JobResult> {
    const result: JobResult = {
      itemsProcessed: 0,
      itemsAdded: 0,
      itemsSkipped: 0,
      chunksWritten: 0,
      fromCache: 0,
      errors: 0,
    };

    // Per-item errors are caught (one bad PDF must not stop the job), so log
    // each outcome; otherwise a failing ingest would be invisible.
    const keys = await this.resolveJobKeys(job);
    console.log(JSON.stringify({
      ts: Date.now(),
      level: 'info',
      msg: 'cortex.orchestrator.job_start',
      source: job.source,
      itemKeys: keys.slice(0, 10),
      keyCount: keys.length,
    }));
    for (const key of keys) {
      try {
        const item = await this.ingestItem(key);
        result.itemsProcessed++;
        if (item.chunksWritten > 0) result.itemsAdded++;
        else result.itemsSkipped++;
        result.chunksWritten += item.chunksWritten;
        if (item.fromCache) result.fromCache++;
        console.log(JSON.stringify({
          ts: Date.now(),
          level: 'info',
          msg: 'cortex.orchestrator.item_done',
          itemKey: key,
          chunksWritten: item.chunksWritten,
          fromCache: item.fromCache,
        }));
      } catch (e) {
        // Per-item isolation: one bad item must not abort the rest of the job.
        result.errors++;
        console.error(JSON.stringify({
          ts: Date.now(),
          level: 'error',
          msg: 'cortex.orchestrator.item_failed',
          itemKey: key,
          error: (e as Error).message,
        }));
      }
    }

    this.stats.totalJobs++;
    this.stats.totalItemsProcessed += result.itemsProcessed;
    this.stats.totalChunksWritten += result.chunksWritten;
    this.stats.totalErrors += result.errors;
    this.stats.lastUpdate = new Date().toISOString();
    console.log(JSON.stringify({
      ts: Date.now(),
      level: 'info',
      msg: 'cortex.orchestrator.job_done',
      result,
    }));
    return result;
  }

  /** Resolve a job's keys, expanding a `_file_watcher_scan` sentinel. */
  private async resolveJobKeys(job: UpdateJob): Promise<string[]> {
    const explicit = job.itemKeys.filter((k) => k !== FILE_WATCHER_SCAN);
    if (!job.itemKeys.includes(FILE_WATCHER_SCAN)) return explicit;
    const discovered = this.discoverChangedItems ? await this.discoverChangedItems() : [];
    return [...new Set([...explicit, ...discovered])];
  }

  /** Ingest one item: resolve → (cache ? cached : parse) → write engrams. */
  private async ingestItem(itemKey: string): Promise<{ chunksWritten: number; fromCache: boolean }> {
    const item = await this.resolver.resolve(itemKey);
    if (!item) return { chunksWritten: 0, fromCache: false }; // no PDF / unknown item

    // Web API path: pdfPath absent but attachmentKey set — download via cache.
    if (!item.pdfPath) {
      if (item.attachmentKey) {
        const attachmentKey = item.attachmentKey;
        item.pdfPath = await this.pdfCache.getOrFetch(attachmentKey, async (destPath) => {
          await this.webClient.downloadAttachment(attachmentKey, destPath);
        });
        // Hash the downloaded bytes so a changed PDF invalidates the parse cache.
        if (existsSync(item.pdfPath)) item.pdfMd5 = computePdfMd5(item.pdfPath);
      } else {
        return { chunksWritten: 0, fromCache: false };
      }
    }

    let chunks: ParsedChunk[];
    let fromCache = false;

    if (this.parseCache.hasCachedParse(itemKey, item.pdfMd5 ?? '')) {
      chunks = this.parseCache.getCachedParse(itemKey)?.chunks ?? [];
      fromCache = true;
    } else {
      const parsed = await this.parser.parse(item.pdfPath);
      chunks = parsed.chunks;
      this.parseCache.cacheParse({
        itemKey,
        fullText: parsed.text,
        chunks: parsed.chunks,
        pdfMd5: item.pdfMd5 ?? '',
        doclingVersion: parsed.metadata.backend_used ?? 'docling-v2',
      });
    }

    const engramOpts = { sourceName: this.sourceName, idPrefix: this.idPrefix };
    let written = 0;
    for (let i = 0; i < chunks.length; i++) {
      await this.writer.writeEngram(chunkToEngram(item, chunks[i], i, engramOpts));
      written++;
    }
    return { chunksWritten: written, fromCache };
  }

  getStats(): OrchestratorStats {
    return { ...this.stats };
  }
}
