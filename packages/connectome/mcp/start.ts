#!/usr/bin/env bun
/**
 * Connectome MCP server — standalone entry point.
 *
 * Boots the memory substrate (SQLite + sqlite-vec + Kuzu) and serves the
 * `connectome_*` tools over MCP streamable HTTP, so any MCP client (Claude
 * Code, Claude Desktop, your own agent) can store and recall engrams.
 *
 * Run:  bun run connectome:start
 *
 * Environment (see .env.example for the full list):
 *   CONNECTOME_MCP_PORT            default 8766
 *   CONNECTOME_MCP_HOST            default 127.0.0.1
 *   CONNECTOME_MCP_TOKEN           bearer token clients must send (recommended)
 *   CONNECTOME_MCP_AUTH_DISABLED   "true" to skip auth (local experiments only)
 *   CONNECTOME_SQLITE_PATH         default ./data/connectome.db
 *   CONNECTOME_KUZU_PATH           default ./data/connectome-kuzu
 *   CONNECTOME_EMBEDDING_HOST      Ollama URL, default http://localhost:11434
 *   CONNECTOME_VAULT_WATCH         "true" to keep CONNECTOME_VAULT_PATH (a markdown folder) ingested live
 *   CONNECTOME_EXTRACT_SCHEDULE    "on" to register the example extraction schema
 *   CORTEX_ENABLED                 "on" to add the Cortex academic-library tools (packages/cortex)
 *   CORTEX_INGEST                  "on" to also run the Cortex Zotero ingest daemon in this process
 */

import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Connectome } from '../engram';
import { createConnectomeMcpServer } from './server';
import { SourceRegistry, loadPlugins, type ToolProvider } from '../plugin';
import { createCortexPlugin, buildCortexDaemon, readCortexConfig, type DaemonManager } from '../../cortex';
import { VaultWatcher, vaultWatchEnabled } from '../ingest/vault_watcher';
import { registerResearchSchema, RESEARCH_SCHEMA_DDL } from '../extraction/research-schema';

const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ ts: Date.now(), level: 'info', msg, ...extra }));

async function main(): Promise<void> {
  const port = Number(process.env.CONNECTOME_MCP_PORT ?? 8766);
  const hostname = process.env.CONNECTOME_MCP_HOST ?? '127.0.0.1';
  const sqlitePath = process.env.CONNECTOME_SQLITE_PATH ?? './data/connectome.db';
  const kuzuPath = process.env.CONNECTOME_KUZU_PATH ?? './data/connectome-kuzu';

  for (const p of [sqlitePath, kuzuPath]) {
    if (p !== ':memory:') mkdirSync(dirname(p), { recursive: true });
  }

  const token = process.env.CONNECTOME_MCP_TOKEN;
  const authDisabled = process.env.CONNECTOME_MCP_AUTH_DISABLED === 'true';
  if (token === 'change-me') {
    throw new Error('CONNECTOME_MCP_TOKEN is still the placeholder from .env.example. Generate one: openssl rand -hex 32');
  }
  if (!token && !authDisabled) {
    throw new Error(
      'Set CONNECTOME_MCP_TOKEN (recommended) or CONNECTOME_MCP_AUTH_DISABLED=true for local experiments.',
    );
  }

  // Optional: the Cortex academic-library plugin (CORTEX_ENABLED=on). It adds
  // the `papers` source and the cortex_* tools. A source registry is built only
  // when a plugin is loaded, so the default path is unchanged.
  const cortex = readCortexConfig();
  let sourceRegistry: SourceRegistry | undefined;
  let toolProviders: ToolProvider[] = [];
  if (cortex.enabled) {
    mkdirSync(cortex.cacheDir, { recursive: true });
    sourceRegistry = new SourceRegistry();
    toolProviders = loadPlugins(
      [createCortexPlugin({ taskDbPath: join(cortex.cacheDir, 'async_tasks.db') })],
      sourceRegistry,
    );
    log('connectome.plugin_loaded', { plugin: 'cortex' });
  }

  const connectome = new Connectome({
    sqlite: { path: sqlitePath },
    kuzu: { path: kuzuPath },
    sourceRegistry,
  });
  connectome.init();
  log('connectome.substrate_ready', { sqlitePath, kuzuPath });

  // Graph extraction needs an ontology. The bundled example is a research
  // schema (extraction/research-schema.ts); replace it with your own kinds.
  if (process.env.CONNECTOME_EXTRACT_SCHEDULE === 'on') {
    registerResearchSchema(connectome.schemaRegistry);
    connectome.storage.kuzu.applySchema(RESEARCH_SCHEMA_DDL);
    log('connectome.extraction_schema_ready', { schema: 'research-schema' });
  }

  const mcp = await createConnectomeMcpServer(connectome, {
    auth: { token, disabled: authDisabled },
    toolProviders,
  });

  const server = Bun.serve({ port, hostname, fetch: mcp.handler, idleTimeout: 255 });
  log('connectome.listening', { url: `http://${hostname}:${server.port}/mcp` });

  // Optional: keep a markdown folder in sync (CONNECTOME_VAULT_WATCH=true + CONNECTOME_VAULT_PATH).
  const vaultPath = process.env.CONNECTOME_VAULT_PATH;
  const watcher = vaultWatchEnabled() && vaultPath ? new VaultWatcher({ vaultPath, connectome }) : null;
  watcher?.start();

  // Optional: run the Cortex ingest daemon in this process (CORTEX_INGEST=on),
  // sharing this Storage so there is a single database writer.
  let cortexDaemon: DaemonManager | null = null;
  if (cortex.ingest) {
    cortexDaemon = buildCortexDaemon({ writer: connectome.storage, config: cortex });
    await cortexDaemon.start();
    log('connectome.cortex_ingest_started', { mode: cortexDaemon.mode });
  }

  const shutdown = async () => {
    log('connectome.shutdown');
    watcher?.stop();
    await cortexDaemon?.stop();
    server.stop();
    await mcp.close();
    await connectome.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(JSON.stringify({
    ts: Date.now(),
    level: 'fatal',
    msg: 'connectome.start_failed',
    error: (err as Error).message,
  }));
  process.exit(1);
});
