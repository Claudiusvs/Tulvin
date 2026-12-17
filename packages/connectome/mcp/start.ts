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
 *   CONNECTOME_EMBED_WARMUP        "off" to skip the background embedding-model warm-up
 *   CONNECTOME_EMBED_COLD_WAIT_MS  while the model warms up, how long a request waits for it
 *                                  before degrading (lexical-only retrieval, deferred write
 *                                  embedding); default 2000
 *   CONNECTOME_VAULT_WATCH         "true" to keep CONNECTOME_VAULT_PATH (a markdown folder) ingested live
 *   CONNECTOME_EXTRACT_SCHEDULE    "on" to register the example extraction schema
 *   MYELIN_ENABLED                 "on" to add the myelin_* Anki spaced-repetition tools
 *   CONNECTOME_CODE_ENABLED        "on" to add the code graph and its code_* tools
 *   CORTEX_ENABLED                 "on" to add the Cortex academic-library tools (packages/cortex)
 *   CORTEX_INGEST                  "on" to also run the Cortex Zotero ingest daemon in this process
 *   CONNECTOME_IDENTITY_SOMA_DIR   a Soma folder, served by load_identity and identity://
 *   TULVIN_LOOPS_DIR               folder for the self-improvement loops; the hook tools then
 *                                  record tool/skill use and corrections there (packages/loops/config.ts)
 *   CONNECTOME_OAUTH_ENABLED       "on" to serve the public OAuth listener (see mcp/oauth/config.ts)
 *   CONNECTOME_OAUTH_OPS_ENABLED   "on" to also expose /ops/mcp with the 'tulvin-ops' scope profile
 *                                  (admin scope, writes not quarantined). Requires CONNECTOME_OAUTH_ENABLED.
 *   CONNECTOME_IDENTITY_FRAMING  "directive" (default) — "You are <persona>. Adopt its name, voice…"
 *                                  byte-identical to the production text confirmed working in Claude desktop.
 *                                "factual" — labelled-data preamble per Anthropic secure-MCP guidelines.
 *                                  Use for A/B testing against directive before promoting to default.
 *
 * Setup (#113, both off by default):
 *   CONNECTOME_SETUP_PAGE=on      Serve /setup (sign-in, per-surface cards, QR, live doctor status)
 *                                 on the private, token-protected listener only — never on the
 *                                 public OAuth listener. The page never renders the token.
 *   CONNECTOME_SETUP_MCP_URL      Private MCP URL the page shows (default: the URL the browser used)
 *   CONNECTOME_SETUP_TOOLS=on     Register the setup_status tool and `setup` prompt (read-only).
 *                                 On the public listener they need the identity:read scope.
 *
 * Phase 5 — gateway (all off by default):
 *   CONNECTOME_GATEWAY_READS=on   Enable vault and findings read tools (phase 5.1)
 *   CONNECTOME_VAULT_ROOT=<path>  Vault root (required for gateway reads/ops); legacy alias: GOTHAM_VAULT
 *   CONNECTOME_FINDINGS_DIR       Findings dir (default $CONNECTOME_VAULT_ROOT/findings); legacy alias: CONNECTOME_BATCAVE_FINDINGS_DIR
 *   CONNECTOME_GATEWAY_OPS=on     Enable vault write and job-queue tools (phase 5.2)
 *   CONNECTOME_JOBS_DIR           Jobs dir (default $CONNECTOME_VAULT_ROOT/jobs); legacy alias: CONNECTOME_BATCAVE_REQUESTS_DIR
 *   CONNECTOME_OPS_AUDIT_LOG      JSON-lines audit log for ops writes
 *   CONNECTOME_PROXY_CONFIG       Path to proxy config JSON or inline JSON (phase 5.2b)
 *   CONNECTOME_DELEGATE=on        Enable delegate job dispatch (phase 5.3)
 *   CONNECTOME_DELEGATE_URL       Dispatch URL (docker-network only; required when delegate enabled)
 *   CONNECTOME_DELEGATE_TOKEN     Static token for the dispatch URL
 *   CONNECTOME_DELEGATE_DB        SQLite job table (default ./data/delegate.db)
 *   CONNECTOME_DELEGATE_MAX_CONCURRENT  Max concurrent jobs (default 2)
 *   CONNECTOME_DELEGATE_MAX_DAILY  Max jobs per day (default 30)
 *   CONNECTOME_DELEGATE_JOB_TIMEOUT_MS  Per-job timeout in ms (default 300000)
 */

import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Connectome } from '../engram';
import { createConnectomeMcpServer } from './server';
import { SourceRegistry, loadPlugins, type ToolProvider } from '../plugin';
import { createCortexPlugin, buildCortexDaemon, readCortexConfig, type DaemonManager } from '../../cortex';
import { VaultWatcher, vaultWatchEnabled } from '../ingest/vault_watcher';
import { registerResearchSchema } from '../extraction/research-schema';
import { resolveEntityTables } from '../extraction/table-resolution';
import { identityFromEnv } from '../../soma/identity';
import { createIdentityToolProvider } from './identity-tools';
import { oauthConfigFromEnv, SCOPE_PROFILE, type OAuthConfig } from './oauth/config';
import { createPublicListener } from './oauth/public';
import { createProbeToolProvider, probeConfigFromEnv } from './probe';
import { createGatewayReadsProvider, gatewayReadsConfigFromEnv } from './gateway-reads';
import { createGatewayOpsProvider, gatewayOpsConfigFromEnv } from './gateway-ops';
import { createGatewayDelegateProvider, delegateConfigFromEnv } from './gateway-delegate';
import { createGatewayProxyProviders, gatewayProxyConfigFromEnv } from './gateway-proxy';
import { makeSetupHandler, setupPageEnabled } from './setup-page';
import { createSetupToolProvider, setupToolsEnabled } from './setup-tools';
import { loopsConfigFromEnv } from '../../loops/config';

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
  const toolProviders: ToolProvider[] = [];
  if (cortex.enabled) {
    mkdirSync(cortex.cacheDir, { recursive: true });
    sourceRegistry = new SourceRegistry();
    toolProviders.push(
      ...loadPlugins(
        [createCortexPlugin({
          taskDbPath: join(cortex.cacheDir, 'async_tasks.db'),
          sourceName: cortex.sourceName,
          idPrefix: cortex.idPrefix,
        })],
        sourceRegistry,
      ),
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
    // A kind whose table name is taken by another table (the imported academic
    // graph's Paper, keyed on item_key) gets a table of its own first.
    const remaps = resolveEntityTables(connectome.storage.kuzu, connectome.schemaRegistry);
    for (const r of remaps) log('connectome.extraction_table_remapped', { ...r });
    connectome.storage.kuzu.applySchema(connectome.schemaRegistry.toDDL());
    log('connectome.extraction_schema_ready', { schema: 'research-schema', remapped: remaps.length });
  }

  // Further optional plugins. Each is off unless its flag is exactly "on", and
  // each is imported only when enabled, so a disabled plugin's dependencies
  // (native parsers for the code graph) are never loaded. They add to the tool
  // providers Cortex may already have contributed.

  if (process.env.MYELIN_ENABLED === 'on') {
    const { createMyelinToolProvider, DEFAULT_ANKICONNECT_URL, parseTopicDecks, parseSuggestFilter } = await import('../../myelin');
    const ankiUrl = process.env.MYELIN_ANKICONNECT_URL || DEFAULT_ANKICONNECT_URL;
    toolProviders.push(
      createMyelinToolProvider({
        ankiUrl,
        deckParent: process.env.MYELIN_DECK_PARENT || undefined,
        papersSource: process.env.MYELIN_PAPERS_SOURCE || undefined,
        topicDecks: parseTopicDecks(process.env.MYELIN_TOPIC_DECKS),
        suggestInclude: parseSuggestFilter(process.env.MYELIN_SUGGEST_INCLUDE),
        suggestExclude: parseSuggestFilter(process.env.MYELIN_SUGGEST_EXCLUDE),
      }),
    );
    log('connectome.plugin_ready', { plugin: 'myelin', ankiUrl });
  }

  if (process.env.CONNECTOME_CODE_ENABLED === 'on') {
    const { CODE_GRAPH_SCHEMA, codeGraphConfigFromEnv, createCodeToolProvider, ingestRepo, isRepoIndexed } =
      await import('../../connectome-code');
    const codeConfig = codeGraphConfigFromEnv();
    connectome.storage.kuzu.applySchema(CODE_GRAPH_SCHEMA);
    // Index each configured repo once, on the first start that sees it, before
    // the server takes connections (Kuzu allows one writer). Later changes
    // arrive through code_ingest_changed.
    for (const repo of codeConfig.repos) {
      if (isRepoIndexed(connectome.storage.kuzu.conn, repo.id)) continue;
      const result = await ingestRepo({
        kuzu: { conn: connectome.storage.kuzu.conn },
        repoRoot: repo.root,
        repoId: repo.id,
        langs: codeConfig.langs,
      });
      log('connectome.code_repo_indexed', {
        repo: repo.id,
        files: result.files,
        symbols: result.symbols,
        errors: result.errors.length,
        elapsedMs: result.elapsedMs,
      });
    }
    toolProviders.push(createCodeToolProvider(codeConfig));
    log('connectome.plugin_ready', { plugin: 'connectome-code', repos: codeConfig.repos.map((r) => r.id) });
  }

  // Identity over MCP (load_identity, identity://, remember, start-as-<persona-slug>) when a Soma folder is configured.
  const oauth = oauthConfigFromEnv();
  const identity = identityFromEnv();
  const owner = process.env.CONNECTOME_IDENTITY_SUBJECT ?? oauth?.subjects[0]?.id;
  // Self-improvement loops (packages/loops; TULVIN_LOOPS_DIR): the owner's hook
  // calls feed them from every surface, the Claude apps included.
  const loops = loopsConfigFromEnv();
  toolProviders.push(
    createIdentityToolProvider({
      resolve: (subject) => (identity && (subject === undefined || subject === owner) ? identity : null),
      loops: (subject) => (loops && (subject === undefined || subject === owner) ? loops : null),
    }),
  );
  if (loops) log('connectome.plugin_ready', { plugin: 'loops', root: loops.root });
  log('connectome.plugin_ready', { plugin: 'identity', principal: identity?.principalName ?? null });

  // Optional (#113): in-chat setup guidance — setup_status tool + `setup` prompt
  // (CONNECTOME_SETUP_TOOLS=on). Read-only; never sees the token itself.
  const setupPage = setupPageEnabled();
  if (setupToolsEnabled()) {
    toolProviders.push(
      createSetupToolProvider({
        mcpUrl: process.env.CONNECTOME_SETUP_MCP_URL || `http://${hostname}:${port}/mcp`,
        publicMcpUrl: oauth?.resource,
        tokenConfigured: !!token,
        somaConfigured: !!identity,
        setupPageEnabled: setupPage,
      }),
    );
    log('connectome.plugin_ready', { plugin: 'setup-tools' });
  }

  // Optional diagnostic: the plugin probe (CONNECTOME_PROBE=on).
  const probe = probeConfigFromEnv();
  if (probe) {
    toolProviders.push(createProbeToolProvider(probe));
    log('connectome.plugin_ready', { plugin: 'probe', http: !!probe.key, marker: !!probe.marker });
  }

  // Phase 5.1 — gateway vault + findings reads (CONNECTOME_GATEWAY_READS=on).
  const gatewayReadsCfg = gatewayReadsConfigFromEnv();
  if (gatewayReadsCfg) {
    toolProviders.push(createGatewayReadsProvider(gatewayReadsCfg));
    log('connectome.plugin_ready', { plugin: 'gateway-reads', vaultRoot: gatewayReadsCfg.vaultRoot, findingsDir: gatewayReadsCfg.findingsDir });
  }

  // Phase 5.2 — gateway ops: vault writes + job queue (CONNECTOME_GATEWAY_OPS=on).
  const gatewayOpsCfg = gatewayOpsConfigFromEnv();
  if (gatewayOpsCfg) {
    toolProviders.push(createGatewayOpsProvider(gatewayOpsCfg));
    log('connectome.plugin_ready', { plugin: 'gateway-ops', vaultRoot: gatewayOpsCfg.vaultRoot, jobsDir: gatewayOpsCfg.jobsDir });
  }

  // Phase 5.2b — upstream MCP proxy (CONNECTOME_PROXY_CONFIG set).
  const proxyConfig = gatewayProxyConfigFromEnv();
  if (proxyConfig) {
    const proxyProviders = await createGatewayProxyProviders(proxyConfig);
    toolProviders.push(...proxyProviders);
    log('connectome.plugin_ready', { plugin: 'gateway-proxy', upstreams: proxyConfig.upstreams.map((u) => u.name) });
  }

  // Phase 5.3 — Delegate job dispatch (CONNECTOME_DELEGATE=on).
  const delegateCfg = delegateConfigFromEnv();
  if (delegateCfg) {
    toolProviders.push(createGatewayDelegateProvider(delegateCfg));
    log('connectome.plugin_ready', { plugin: 'gateway-delegate', baseUrl: delegateCfg.baseUrl, maxConcurrent: delegateCfg.maxConcurrent, maxDaily: delegateCfg.maxDaily });
  }

  // allowedHosts: an optional explicit Host allowlist for the tailnet listener.
  // Without this list, Host validation is skipped for bearer-authenticated
  // requests (Origin is always checked when present — primary DNS-rebinding
  // defence). Docker callers like connectome:8766 and tailnet IPs work without
  // any configuration because they never send an Origin header.
  //
  // Set CONNECTOME_ALLOWED_HOSTS=connectome,connectome:8766 to enable strict
  // Host validation. Only hosts in this list (plus localhost-class and publicHost)
  // will be accepted.
  //
  // === Thalamus migration note (private instance — do NOT edit tulvin-bruce) ===
  // After the pin moves from tulvin-bruce to this package, thalamus/index.ts
  // (line 310) constructs the server as:
  //   createConnectomeMcpServer(connectome, { toolProviders, stateless, instructions })
  // No `auth` option is needed: authorize() (./auth.ts) falls back to
  // CONNECTOME_MCP_TOKEN / CONNECTOME_MCP_AUTH_DISABLED from the environment
  // when config.auth is omitted, so the tailnet listener stays token-protected.
  // Optionally, if strict Host validation is desired on the VPS, add:
  //   allowedHosts: (process.env.CONNECTOME_ALLOWED_HOSTS ?? '').split(',').filter(Boolean)
  // Without allowedHosts, Docker/tailnet callers still work (host validation is
  // opt-in for bearer-authenticated requests; Origin is always checked).
  const allowedHosts = (process.env.CONNECTOME_ALLOWED_HOSTS ?? '').split(',').filter(Boolean);

  // Build identity-aware instructions. The first 512 characters must be fully
  // self-contained (ChatGPT uses only that prefix). Longer content is for
  // clients that expose the full instructions string.
  const principalName = identity?.principalName ?? 'the user';
  const personaName = identity?.personaName ?? 'Assistant';
  const { personaSlug } = await import('./identity-tools');
  const promptSlug = personaSlug(identity?.personaName);
  const instructionsBrief = `Connectome MCP — memory and identity for ${personaName} (${principalName}'s assistant on Tulvin). To start: call load_identity or the start-as-${promptSlug} prompt. Memory: connectome_retrieve, connectome_episodic_search, connectome_semantic_search, remember. Quarantine review: connectome_quarantine_* (admin scope).`.slice(0, 512);
  const instructionsFull = probe?.marker
    ? `${instructionsBrief}\n\nProbe marker: ${probe.marker}`
    : instructionsBrief;

  const mcp = await createConnectomeMcpServer(connectome, {
    instructions: instructionsFull,
    auth: { token, disabled: authDisabled },
    toolProviders,
    ...(allowedHosts.length > 0 ? { allowedHosts } : {}),
  });

  // Optional (#113): the /setup page (CONNECTOME_SETUP_PAGE=on), mounted on this
  // private, token-protected listener only. The public listener below is built
  // without it and 404s every path it does not own.
  let fetchPrivate: (req: Request) => Promise<Response> = mcp.handler;
  if (setupPage) {
    const setup = makeSetupHandler({
      mcpUrl: process.env.CONNECTOME_SETUP_MCP_URL || undefined,
      publicMcpUrl: oauth?.resource,
      auth: { token, disabled: authDisabled },
      status: async () => {
        // `tulvin doctor`, minus the checks that shell out to the claude CLI
        // (they describe the machine running Claude Code, not this server).
        const { runDoctor } = await import('../../../scripts/doctor');
        return runDoctor({ skipCli: true });
      },
    });
    // DNS-rebinding guard for the browser page: a hostile site that rebinds its own
    // name to this address sends a matching Origin, so check Host as well. Accept
    // IP literals, localhost names, CONNECTOME_ALLOWED_HOSTS and the configured setup URL.
    const setupHosts = new Set(allowedHosts.map((h) => h.toLowerCase()));
    try {
      if (process.env.CONNECTOME_SETUP_MCP_URL) setupHosts.add(new URL(process.env.CONNECTOME_SETUP_MCP_URL).host.toLowerCase());
    } catch { /* ignore a malformed URL; the page reports it */ }
    const setupHostOk = (req: Request): boolean => {
      const host = (req.headers.get('host') ?? '').toLowerCase();
      if (!host || setupHosts.has(host)) return true;
      const name = host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.replace(/:\d+$/, '');
      if (setupHosts.has(name)) return true;
      if (name === 'localhost' || name.endsWith('.localhost')) return true;
      return /^\d{1,3}(\.\d{1,3}){3}$/.test(name) || name.includes(':');
    };
    fetchPrivate = async (req) => {
      if (new URL(req.url).pathname.startsWith('/setup') && !setupHostOk(req)) {
        return new Response('Host not allowed for /setup. Add it to CONNECTOME_ALLOWED_HOSTS.\n', { status: 403 });
      }
      return (await setup(req)) ?? mcp.handler(req);
    };
    log('connectome.setup_page_enabled', { path: '/setup' });
  }

  const server = Bun.serve({ port, hostname, fetch: fetchPrivate, idleTimeout: 255 });
  log('connectome.listening', { url: `http://${hostname}:${server.port}/mcp` });

  // Optional: the public, OAuth-protected listener (CONNECTOME_OAUTH_ENABLED=on).
  // A separate port, so the static token's listener is never the one exposed.
  //
  // Also mounts /ops/mcp when CONNECTOME_OAUTH_OPS_ENABLED=on — a second scope
  // profile with admin access and no quarantine. Off by default.
  let publicServer: ReturnType<typeof Bun.serve> | null = null;
  let publicListener: ReturnType<typeof createPublicListener> | null = null;
  if (oauth) {
    // Build an ops config from the standard config when ops endpoint is enabled.
    let opsConfig: OAuthConfig | undefined;
    if (process.env.CONNECTOME_OAUTH_OPS_ENABLED === 'on') {
      opsConfig = {
        ...oauth,
        resource: `${oauth.issuer}/ops/mcp`,
        grantableScopes: SCOPE_PROFILE['tulvin-ops'],
        // The Ops endpoint exists for admin work; every state-changing admin
        // call still asks through the YES prompt (confirm.ts).
        defaultScopes: SCOPE_PROFILE['tulvin-ops'],
        connectorProfile: 'tulvin-ops',
      };
      log('connectome.ops_endpoint_enabled', { resource: opsConfig.resource });
    }
    publicListener = createPublicListener({ config: oauth, mcp, staticToken: token, probe, opsConfig });
    const pub = publicListener;
    publicServer = Bun.serve({
      port: Number(process.env.CONNECTOME_PUBLIC_PORT ?? 8767),
      hostname: process.env.CONNECTOME_PUBLIC_HOST ?? '127.0.0.1',
      fetch: (req, srv) => pub.fetch(req, srv),
      idleTimeout: 255,
    });
    log('connectome.public_listening', {
      bind: `${publicServer.hostname}:${publicServer.port}`,
      resource: oauth.resource,
      dcr: oauth.dcrEnabled,
      cimd: oauth.cimdEnabled,
      scopes: oauth.grantableScopes,
      opsEnabled: !!opsConfig,
    });
  }

  // Load the embedding model in the background, after the listeners are up.
  // On a CPU-only host the first embed can take minutes; requests are served
  // meanwhile — those that need a query vector wait at most
  // CONNECTOME_EMBED_COLD_WAIT_MS, then degrade (see storage/embedding-warmup.ts).
  // connectome_status reports the warm-up state. Never awaited here.
  if (process.env.CONNECTOME_EMBED_WARMUP !== 'off') {
    void connectome.storage.startEmbeddingWarmup({
      log: (msg, extra) => log(`connectome.${msg}`, extra),
    });
    log('connectome.embedding_warmup_started', { model: connectome.storage.embedding.model });
  }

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
    publicServer?.stop();
    publicListener?.close();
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
