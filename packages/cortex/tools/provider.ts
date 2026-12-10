/**
 * Cortex MCP tool provider.
 *
 * Registers the `cortex_*` tools onto the Connectome MCP server through the
 * plugin API's `ToolProvider` seam. Each operation has ONE core
 * implementation; the sync tool and its async start/status/results triplet
 * are thin wrappers over it, so search, summarize and graph logic is never
 * duplicated.
 *
 * Async triplets exist for the three heavy operations (search, summarize,
 * explore_graph); the fast tools (export, manage_database, manage_*) are
 * sync only. 17 tools in total.
 */

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Connectome, ToolProvider } from '@connectome';
import { AsyncTaskManager, type AsyncTaskType } from './async-tasks';
import { searchCore, CollectionResolver, type CortexNamingOpts } from './search';
import { summarizeCore } from './summarize';
import { exploreGraphCore } from './explore-graph';
import { exportCore } from './export';
import { manageDatabaseCore } from './manage-database';
import { RerankerBridge, type Reranker } from './reranker-bridge';
import { ZoteroWebClient } from '../clients/zotero-web-client';
import { manageCollectionsCore, manageTagsCore, manageNotesCore } from './manage';

/** Wrap a payload as an MCP `CallToolResult`. */
function ok(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

/**
 * How often a running async task refreshes its elapsed-time heartbeat.
 * 5s is frequent enough that a poll never sees a stale figure, and cheap —
 * one indexed UPDATE on a local SQLite row.
 */
const HEARTBEAT_MS = 5_000;

/** Reports real stage progress from inside a `*Core` function. */
export type ProgressReporter = (pct: number, message: string) => void;

/**
 * Register an operation's async triplet: `<op>_async_start` / `_status` /
 * `_results`. `_start` creates a task, kicks `run` off in the background, and
 * returns the task id immediately; `_status` polls; `_results` fetches the
 * payload once complete.
 */
function registerAsyncTriplet(
  server: McpServer,
  tasks: AsyncTaskManager,
  op: string,
  taskType: AsyncTaskType,
  inputSchema: z.ZodRawShape,
  run: (args: Record<string, unknown>, onProgress?: ProgressReporter) => Promise<unknown>,
): void {
  // Cast: Zod v4 ($ZodType) differs from the Zod v3 ZodRawShape the SDK overload expects;
  // the runtime shape is compatible, only the TS types diverge.
  server.registerTool(
    `${op}_async_start`,
    { description: `Start ${op} as a background task; returns a taskId to poll.`, inputSchema: inputSchema as any },
    async (args: Record<string, unknown>) => {
      const taskId = tasks.createTask({
        query:
          typeof args.query === 'string'
            ? args.query
            : typeof args.itemKey === 'string'
              ? args.itemKey
              : JSON.stringify(args),
        taskType,
        limit: typeof args.limit === 'number' ? args.limit : undefined,
        extraParams: args,
      });
      tasks.startTask(taskId);

      // Progress has two layers, because either alone is insufficient:
      //  1. A heartbeat here, so every task type shows it is alive without
      //     each core opting in. Without it a healthy long task and a wedged
      //     one look identical ("5% Starting…" until done). Elapsed seconds
      //     are honest; a made-up percentage would not be.
      //  2. A `ProgressReporter` handed to `run`, so a core that knows its own
      //     stages can report them. The heartbeat keeps appending elapsed time
      //     to whatever stage was last reported, so the two compose.
      const startedMs = Date.now();
      let stagePct = 5;
      let stageMsg = 'Starting…';
      const elapsedS = () => Math.round((Date.now() - startedMs) / 1000);
      const beat = () => tasks.updateProgress(taskId, stagePct, `${stageMsg} (${elapsedS()}s)`);
      const onProgress: ProgressReporter = (pct, msg) => {
        stagePct = pct;
        stageMsg = msg;
        beat();
      };
      const heartbeat = setInterval(beat, HEARTBEAT_MS);
      // Never let the heartbeat hold the process open (matters for tests and
      // for a clean shutdown); Bun/Node both support unref on a Timer.
      (heartbeat as unknown as { unref?: () => void }).unref?.();

      // Fire-and-poll: the core runs in the background; the result lands in
      // the task store. A failure is recorded, never thrown at the caller.
      void run(args, onProgress)
        .then((result) => tasks.completeTask(taskId, result))
        .catch((err) => tasks.failTask(taskId, err instanceof Error ? err.message : String(err)))
        .finally(() => clearInterval(heartbeat));
      return ok({ taskId, status: 'pending' });
    },
  );
  server.registerTool(
    `${op}_async_status`,
    { description: `Poll the status + progress of a ${op} background task.`, inputSchema: { taskId: z.string() } },
    async ({ taskId }: { taskId: string }) => ok(tasks.getTask(taskId) ?? { error: 'task not found', taskId }),
  );
  server.registerTool(
    `${op}_async_results`,
    { description: `Fetch the results of a completed ${op} background task.`, inputSchema: { taskId: z.string() } },
    async ({ taskId }: { taskId: string }) =>
      ok(tasks.getTaskResults(taskId) ?? { error: 'no results — task is pending, running, or failed', taskId }),
  );
}

const searchSchema = {
  query: z.string(),
  limit: z.number().int().min(1).max(50).optional(),
  /**
   * Optional Zotero collection key. When provided, only hits whose Zotero
   * item key belongs to that collection are returned. Membership is resolved
   * via the Zotero Web API and cached for 5 minutes. Omit to search the whole
   * library.
   */
  collection: z.string().optional(),
};

/** Register `cortex_search` (sync) + its async triplet — all over one `searchCore`. */
function registerSearchTools(
  server: McpServer,
  connectome: Connectome,
  tasks: AsyncTaskManager,
  reranker: Reranker,
  resolver: CollectionResolver,
  naming: CortexNamingOpts = {},
): void {
  server.registerTool(
    'cortex_search',
    {
      description:
        'Search the academic library — a Connectome retrieval scoped to Cortex (Zotero) content. ' +
        'Pass `collection` (a Zotero collection key) to restrict results to that collection\'s members.',
      inputSchema: searchSchema,
    },
    async (args: { query: string; limit?: number; collection?: string }) =>
      ok(await searchCore(connectome, args, reranker, resolver, undefined, naming)),
  );
  registerAsyncTriplet(server, tasks, 'cortex_search', 'search', searchSchema, (args, onProgress) =>
    searchCore(
      connectome,
      args as { query: string; limit?: number; collection?: string },
      reranker,
      resolver,
      onProgress,
      naming,
    ),
  );
}

const summarizeSchema = {
  itemKey: z.string(),
  depth: z.enum(['brief', 'standard', 'full']).optional(),
};

/** Register `cortex_summarize` (sync) + its async triplet — all over one `summarizeCore`. */
function registerSummarizeTools(
  server: McpServer,
  connectome: Connectome,
  tasks: AsyncTaskManager,
  naming: CortexNamingOpts = {},
): void {
  server.registerTool(
    'cortex_summarize',
    {
      description: 'Summarize an academic paper by its Zotero item key (depth: brief | standard | full).',
      inputSchema: summarizeSchema,
    },
    async (args: { itemKey: string; depth?: 'brief' | 'standard' | 'full' }) =>
      ok(await summarizeCore(connectome, args, naming)),
  );
  registerAsyncTriplet(server, tasks, 'cortex_summarize', 'summarize', summarizeSchema, (args) =>
    summarizeCore(connectome, args as { itemKey: string; depth?: 'brief' | 'standard' | 'full' }, naming),
  );
}

const exploreGraphSchema = {
  itemKey: z.string(),
  hops: z.number().int().min(1).max(3).optional(),
  limit: z.number().int().min(1).max(100).optional(),
};

/** Register `cortex_explore_graph` (sync) + its async triplet — all over one `exploreGraphCore`. */
function registerExploreGraphTools(
  server: McpServer,
  connectome: Connectome,
  tasks: AsyncTaskManager,
  naming: CortexNamingOpts = {},
): void {
  server.registerTool(
    'cortex_explore_graph',
    {
      description:
        "Explore the academic knowledge graph — papers related to a seed paper, via Connectome's graph (spreading activation).",
      inputSchema: exploreGraphSchema,
    },
    async (args: { itemKey: string; hops?: number; limit?: number }) => ok(exploreGraphCore(connectome, args, naming)),
  );
  registerAsyncTriplet(server, tasks, 'cortex_explore_graph', 'explore_graph', exploreGraphSchema, async (args) =>
    exploreGraphCore(connectome, args as { itemKey: string; hops?: number; limit?: number }, naming),
  );
}

const exportSchema = {
  itemKey: z.string(),
  format: z.enum(['markdown', 'bibtex']).optional(),
};

/** Register `cortex_export` — sync only (export is a fast local operation). */
function registerExportTools(
  server: McpServer,
  connectome: Connectome,
  naming: CortexNamingOpts = {},
): void {
  server.registerTool(
    'cortex_export',
    {
      description: 'Export an academic paper as Markdown (reconstructed full text) or BibTeX (a citation entry).',
      inputSchema: exportSchema,
    },
    async (args: { itemKey: string; format?: 'markdown' | 'bibtex' }) => ok(exportCore(connectome, args, naming)),
  );
}

/** Register `cortex_manage_database` — sync only (a read-only status report). */
function registerManageDatabaseTools(server: McpServer, connectome: Connectome): void {
  server.registerTool(
    'cortex_manage_database',
    {
      description: 'Report Cortex academic-layer status — the Connectome store engram count + vector-index health.',
      inputSchema: { op: z.literal('status').optional() },
    },
    async (args: { op?: 'status' }) => ok(manageDatabaseCore(connectome, args)),
  );
}

/** Register the 3 `cortex_manage_*` Zotero-write tools — sync only. */
function registerManageTools(server: McpServer, getZotero: () => ZoteroWebClient): void {
  // A getter, not a client: the client is only built when a manage_* tool is
  // called, so the server boots (and the read-only tools work) without
  // Zotero Web API credentials.
  server.registerTool(
    'cortex_manage_collections',
    {
      description: 'List or create Zotero collections (op: list | create).',
      inputSchema: {
        op: z.enum(['list', 'create']),
        name: z.string().optional(),
        parentKey: z.string().optional(),
      },
    },
    async (args: { op: 'list' | 'create'; name?: string; parentKey?: string }) =>
      ok(await manageCollectionsCore(getZotero(), args)),
  );
  server.registerTool(
    'cortex_manage_tags',
    {
      description: 'List Zotero tags, or add tags to an item (op: list | add).',
      inputSchema: {
        op: z.enum(['list', 'add']),
        itemKey: z.string().optional(),
        tags: z.array(z.string()).optional(),
      },
    },
    async (args: { op: 'list' | 'add'; itemKey?: string; tags?: string[] }) =>
      ok(await manageTagsCore(getZotero(), args)),
  );
  server.registerTool(
    'cortex_manage_notes',
    {
      description: "List an item's child notes, or add a note to an item (op: list | add).",
      inputSchema: {
        op: z.enum(['list', 'add']),
        itemKey: z.string(),
        note: z.string().optional(),
      },
    },
    async (args: { op: 'list' | 'add'; itemKey: string; note?: string }) =>
      ok(await manageNotesCore(getZotero(), args)),
  );
}

export interface CortexToolProviderConfig {
  /** AsyncTaskManager SQLite path. Default in-memory. */
  taskDbPath?: string;
  /**
   * Reranker for `cortex_search`. Default: a `RerankerBridge` (bge-reranker-v2-m3).
   * Injectable so tests can supply a mock / disabled reranker.
   */
  reranker?: Reranker;
  /**
   * Zotero client for the `cortex_manage_*` tools and the collection-scoped
   * search `CollectionResolver`. Default: a `ZoteroWebClient` (api.zotero.org;
   * bearer auth). Injectable for tests.
   */
  zoteroClient?: ZoteroWebClient;
  /**
   * `CollectionResolver` for collection-scoped `cortex_search`. Defaults to
   * a resolver backed by `zoteroClient` with a 5-minute TTL. Injectable so
   * tests can supply a mock membership source without hitting api.zotero.org.
   */
  collectionResolver?: CollectionResolver;
  /**
   * The `source` name used to scope search results to Cortex paper engrams.
   * Defaults to `"papers"`. Override to match `CORTEX_SOURCE_NAME` when that
   * env var is set (e.g. `"cortex"` for a legacy store).
   */
  sourceName?: string;
  /**
   * The id prefix used to look up paper chunks by deterministic id (`<prefix>-<itemKey>-<n>`).
   * Defaults to `"papers"`. Override to match `CORTEX_ID_PREFIX` when that
   * env var is set (e.g. `"cortex"` for a legacy store).
   */
  idPrefix?: string;
}

/**
 * Build the Cortex `ToolProvider`. The `AsyncTaskManager` is created once
 * here and shared across every MCP session the provider is invoked for.
 */
export function createCortexToolProvider(config: CortexToolProviderConfig = {}): ToolProvider {
  if (config.taskDbPath) mkdirSync(dirname(config.taskDbPath), { recursive: true });
  const tasks = new AsyncTaskManager(config.taskDbPath);
  tasks.failInterruptedTasks(); // recover crash-leftover running tasks on load
  // Shared reranker — lazily spawns its sidecar on first search; when the
  // python/sidecar is absent, isAvailable() is false and search skips it.
  const reranker = config.reranker ?? new RerankerBridge();
  // Zotero web client, built on first use. Its constructor throws when the
  // API key or library id is missing; only the manage_* tools and
  // collection-scoped search need it, so everything else keeps working.
  let zoteroCached: ZoteroWebClient | null = config.zoteroClient ?? null;
  const getZotero = (): ZoteroWebClient => {
    if (!zoteroCached) zoteroCached = new ZoteroWebClient();
    return zoteroCached;
  };
  // Shared across all searches. Wraps the lazy client getter, so the client
  // is only built when a collection-scoped search actually runs. Tests inject
  // their own resolver.
  const resolver: CollectionResolver =
    config.collectionResolver ??
    new CollectionResolver({
      listCollectionItemKeys: (key) => getZotero().listCollectionItemKeys(key),
    });
  // Naming opts derived from config — empty object when both are absent, so
  // each core function falls back to its own PAPERS_SOURCE_ID defaults.
  const naming: CortexNamingOpts = {};
  if (config.sourceName !== undefined) naming.sourceName = config.sourceName;
  if (config.idPrefix !== undefined) naming.idPrefix = config.idPrefix;
  return (server, connectome) => {
    registerSearchTools(server, connectome, tasks, reranker, resolver, naming);
    registerSummarizeTools(server, connectome, tasks, naming);
    registerExploreGraphTools(server, connectome, tasks, naming);
    registerExportTools(server, connectome, naming);
    registerManageDatabaseTools(server, connectome);
    registerManageTools(server, getZotero);
  };
}
