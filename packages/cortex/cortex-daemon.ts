/**
 * Cortex ingest daemon factory.
 *
 * The daemon runs inside the Connectome MCP server process: one process, one
 * `Storage`, one Kuzu writer. That avoids two processes contending for the
 * same database, and the daemon writes engrams with a direct call instead of
 * going over MCP.
 *
 * Two ways to reach the Zotero library, chosen by configuration:
 *   - Local database (`CORTEX_ZOTERO_DB_PATH`): reads `zotero.sqlite`
 *     directly. No API key, works offline. Runs in `hybrid` mode: a file
 *     watcher reacts to Zotero saving, and a poller catches anything missed.
 *   - Zotero Web API (`CORTEX_ZOTERO_API_KEY` + `CORTEX_ZOTERO_LIBRARY_ID`):
 *     no local Zotero needed, so it suits a server. Runs in `polling` mode,
 *     downloading PDFs into the PDF cache as items appear.
 * If both are configured, the local database wins.
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { EngramWriter } from '@connectome';
import { ZoteroLibraryReader } from './daemon/zotero-reader';
import { ZoteroApiReader } from './daemon/zotero-api-reader';
import { ZoteroWebClient } from './clients/zotero-web-client';
import { DoclingBridge } from './docling-bridge';
import { ParseCache } from './parse-cache';
import { PdfCache } from './pdf-cache';
import { IngestOrchestrator, type ItemResolver, type PdfParser } from './daemon/orchestrator';
import { DaemonManager } from './daemon/manager';
import type { ZoteroClient } from './daemon/poller';
import { readCortexConfig, type CortexEnvConfig } from './config';

export interface CortexDaemonConfig {
  /**
   * The substrate's `EngramWriter`. Running in-process means this is the same
   * `Storage` the MCP server uses.
   */
  writer: EngramWriter;
  /** Settings; defaults to `readCortexConfig()` (the environment). */
  config?: CortexEnvConfig;
  /** Inject a reader (tests). Overrides the local-database / Web API choice. */
  reader?: ItemResolver & ZoteroClient & { discoverChangedItems?: () => Promise<string[]> };
  /** Inject a PDF parser (tests). Default: a `DoclingBridge`. */
  parser?: PdfParser;
  /** Poll interval in seconds. Default 60. */
  pollIntervalSeconds?: number;
}

/**
 * Build a fully wired Cortex ingest daemon. The caller owns its lifecycle
 * (`start()` / `stop()`). Throws when no Zotero library is configured.
 */
export function buildCortexDaemon(options: CortexDaemonConfig): DaemonManager {
  const cfg = options.config ?? readCortexConfig();
  mkdirSync(cfg.cacheDir, { recursive: true });
  const parseCache = new ParseCache(join(cfg.cacheDir, 'parsed_docs.db'));
  const parser = options.parser ?? new DoclingBridge();
  const poller = { pollIntervalSeconds: options.pollIntervalSeconds };

  const engramNaming = { sourceName: cfg.sourceName, idPrefix: cfg.idPrefix };

  if (options.reader) {
    const reader = options.reader;
    const orchestrator = new IngestOrchestrator({
      resolver: reader,
      parser,
      parseCache,
      writer: options.writer,
      discoverChangedItems: reader.discoverChangedItems?.bind(reader),
      ...engramNaming,
    });
    return new DaemonManager({ mode: 'polling', orchestrator, poller: { ...poller, client: reader } });
  }

  if (cfg.zoteroDbPath) {
    const reader = new ZoteroLibraryReader({ dbPath: cfg.zoteroDbPath, storageDir: cfg.zoteroStorageDir });
    const orchestrator = new IngestOrchestrator({
      resolver: reader,
      parser,
      parseCache,
      writer: options.writer,
      discoverChangedItems: () => reader.discoverChangedItems(),
      ...engramNaming,
    });
    return new DaemonManager({
      mode: 'hybrid',
      orchestrator,
      watcher: { dbPath: cfg.zoteroDbPath },
      poller: { ...poller, client: reader },
    });
  }

  if (cfg.zoteroApiKey && cfg.zoteroLibraryId) {
    const webClient = new ZoteroWebClient({
      apiKey: cfg.zoteroApiKey,
      libraryId: cfg.zoteroLibraryId,
      libraryType: cfg.zoteroLibraryType,
    });
    const reader = new ZoteroApiReader({ webClient });
    const orchestrator = new IngestOrchestrator({
      resolver: reader,
      parser,
      parseCache,
      writer: options.writer,
      pdfCache: new PdfCache({ cacheDir: join(cfg.cacheDir, 'pdfs') }),
      webClient,
      discoverChangedItems: () => reader.discoverChangedItems(),
      ...engramNaming,
    });
    return new DaemonManager({ mode: 'polling', orchestrator, poller: { ...poller, client: reader } });
  }

  throw new Error(
    'Cortex ingest needs a Zotero library: set CORTEX_ZOTERO_DB_PATH (local zotero.sqlite) ' +
      'or CORTEX_ZOTERO_API_KEY + CORTEX_ZOTERO_LIBRARY_ID (Zotero Web API).',
  );
}
