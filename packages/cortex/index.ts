/**
 * Cortex: the academic-library plugin for the Connectome memory substrate.
 *
 * Cortex ingests a Zotero library, parses each paper's PDF (Docling, via an
 * optional Python sidecar), and writes the chunks as Semantic engrams into
 * the shared Connectome store under the `papers` source, so papers are
 * retrievable alongside everything else. It contributes the `cortex_*` MCP
 * tools (search, summarize, explore the graph, export, manage Zotero) through
 * the plugin API in `packages/connectome/plugin`.
 *
 * Off by default. `packages/connectome/mcp/start.ts` loads it when
 * CORTEX_ENABLED=on; see packages/cortex/README.md.
 */

import type { ConnectomePlugin, SourceDescriptor } from '@connectome';
import { createCortexToolProvider, type CortexToolProviderConfig } from './tools/provider';
import { PAPERS_SOURCE_ID } from './engram-ids';
import { readCortexConfig } from './config';

export { PAPERS_SOURCE_ID, chunkEngramId, makeChunkEngramId } from './engram-ids';
export { readCortexConfig } from './config';
export type { CortexEnvConfig, ZoteroLibraryType } from './config';

export { ParseCache, computePdfMd5 } from './parse-cache';
export type { ParsedChunk, CachedParse, CacheParseInput, CacheStats } from './parse-cache';
export { PdfCache } from './pdf-cache';

export { DoclingBridge } from './docling-bridge';
export type { DoclingParseResult, DoclingBridgeConfig } from './docling-bridge';

export { buildCortexDaemon } from './cortex-daemon';
export type { CortexDaemonConfig } from './cortex-daemon';
export type { DaemonManager, DaemonMode, DaemonStatus } from './daemon/manager';

export { ZoteroWebClient } from './clients/zotero-web-client';
export type { ZoteroWebClientConfig } from './clients/zotero-web-client';

export { createCortexToolProvider } from './tools/provider';
export type { CortexToolProviderConfig } from './tools/provider';

/** The default `source` Cortex registers in the Connectome source registry. */
export const PAPERS_SOURCE: SourceDescriptor = {
  id: PAPERS_SOURCE_ID,
  label: 'Academic papers (Zotero)',
  facets: ['primary', 'annotations'],
};

/**
 * Build the Cortex plugin: the configured source plus the `cortex_*` tool
 * provider. Pass it to `loadPlugins` at startup.
 *
 * When `config.sourceName` is set, the source registered in the Connectome
 * source registry uses that name instead of the default `"papers"` — this
 * is required when pointing at a legacy store that used a different name
 * (e.g. `"cortex"`).
 */
export function createCortexPlugin(config: CortexToolProviderConfig = {}): ConnectomePlugin {
  const sourceId = config.sourceName ?? PAPERS_SOURCE_ID;
  const source: SourceDescriptor =
    sourceId === PAPERS_SOURCE_ID
      ? PAPERS_SOURCE
      : { id: sourceId, label: 'Academic papers (Zotero)', facets: ['primary', 'annotations'] };
  return {
    name: 'cortex',
    sources: [source],
    toolProvider: createCortexToolProvider(config),
  };
}

/**
 * Pre-built singleton that reads `CORTEX_SOURCE_NAME` / `CORTEX_ID_PREFIX`
 * from the environment at module-load time. Provided for backward
 * compatibility with consumers (e.g. the private thalamus) that import
 * `cortexPlugin` directly rather than calling `createCortexPlugin`.
 */
const _envCfg = readCortexConfig();
export const cortexPlugin: ConnectomePlugin = createCortexPlugin({
  sourceName: _envCfg.sourceName,
  idPrefix: _envCfg.idPrefix,
});
