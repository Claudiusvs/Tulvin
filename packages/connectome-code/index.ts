/**
 * connectome-code: a code graph inside Connectome.
 *
 * Indexes repositories into the shared Kuzu graph (repos, modules, files,
 * symbols, imports, calls) and serves `code_*` MCP tools over it. Because it
 * is the same graph as the engrams, a symbol can be linked to the notes and
 * facts that explain it (SYMBOL_RELATES_TO → SemanticEngram).
 *
 * The server enables it with CONNECTOME_CODE_ENABLED=on; see `config.ts`
 * for the other variables.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ConnectomePlugin } from '@connectome/plugin';
import { createCodeToolProvider } from './tools/provider';
import { codeGraphConfigFromEnv, type CodeGraphConfig } from './config';
import { cy, queryRows, type SyncQueryable } from './kuzu-rows';

export { createCodeToolProvider } from './tools/provider';
export { createCodeIngestToolProvider, codeIngestChanged, isIngestable } from './tools/code-ingest-tool';
export { createCodeCrosslinkBackfillToolProvider, runCrosslinkBackfill } from './tools/code-crosslink-backfill';
export {
  ingestRepo,
  ingestFiles,
  ingestChangedFiles,
  ingestCrossLinks,
  explainSymbol,
  extractRViaRscript,
  type IngestConfig,
  type CodeIngestResult,
  type CrossLinkConfig,
  type CrossLinkResult,
  type EngramRetriever,
} from './ingester/index';
export { isBuiltin, TS_BUILTINS, R_BUILTINS, PY_BUILTINS } from './ingester/builtins';
export {
  codeGraphConfigFromEnv,
  parseCodeRepos,
  resolveRepo,
  DEFAULT_LANGS,
  type CodeRepo,
  type CodeGraphConfig,
} from './config';

const SCHEMA_PATH = resolve(import.meta.dir, 'schema', 'code-kuzu.cypher');

/** The Kuzu DDL for the code-graph node and relation tables. */
export const CODE_GRAPH_SCHEMA = readFileSync(SCHEMA_PATH, 'utf8');

/**
 * Build the code-graph ConnectomePlugin.
 *
 * - `graphSchema`  the code-graph DDL. Apply it after the core engram schema,
 *                  because SYMBOL_RELATES_TO points at SemanticEngram.
 * - `toolProvider` the `code_*` tools.
 * - no `sources`:  code nodes live only in the graph, never as engrams.
 */
export function createCodePlugin(config: CodeGraphConfig = codeGraphConfigFromEnv()): ConnectomePlugin {
  return {
    name: 'connectome-code',
    graphSchema: CODE_GRAPH_SCHEMA,
    toolProvider: createCodeToolProvider(config),
  };
}

/** The plugin with an empty configuration: the schema and read tools, no repos. */
export const codePlugin: ConnectomePlugin = createCodePlugin({ repos: [], langs: [], crossLink: false });

/** True when the graph already holds a CodeRepo node for `repoId`. */
export function isRepoIndexed(conn: SyncQueryable, repoId: string): boolean {
  const rows = queryRows(conn, `MATCH (r:CodeRepo {id: ${cy(`repo:${repoId}`)}}) RETURN count(r) AS n`);
  return Number(rows[0]?.n ?? 0) > 0;
}
