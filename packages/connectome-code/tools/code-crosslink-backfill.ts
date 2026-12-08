/**
 * code_crosslink_backfill: link every symbol of a repo to related engrams.
 *
 * One recall per symbol is too slow for a single MCP call on a large repo, so
 * this is an async triplet:
 *   code_crosslink_backfill_async_start    kick off; returns a task_id at once
 *   code_crosslink_backfill_async_status   poll progress
 *   code_crosslink_backfill_async_results  final summary once done
 *
 * Properties:
 *   - Uses the server's own Kuzu connection (Kuzu allows one writer per database).
 *   - Works in chunks (default 25 symbols) and sleeps between chunks
 *     (CONNECTOME_CROSSLINK_THROTTLE_MS, else CONNECTOME_ENRICH_THROTTLE_MS,
 *     else 200 ms) so recall requests from other clients still get served.
 *   - Idempotent: SYMBOL_RELATES_TO edges are MERGEd, so re-running is safe.
 *   - Fail-soft: a failed recall or write skips that symbol, not the run.
 */

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Connectome } from '@connectome/engram';
import type { ToolProvider } from '@connectome/plugin';
import { cy, rowsOf, type SyncQueryable } from '../kuzu-rows';
import type { EngramRetriever } from '../ingester/index';
import { resolveRepo, type CodeRepo } from '../config';

// ─── Task state ───────────────────────────────────────────────────────────────

export interface CrosslinkTaskState {
  taskId: string;
  status: 'running' | 'completed' | 'failed';
  repoId: string;
  symbolsTotal: number;
  symbolsProcessed: number;
  /** Edges actually created or matched (the MERGE returned a row), not attempts. */
  edgesWritten: number;
  /**
   * Merges that did nothing because the recalled engram has no SemanticEngram
   * node in the graph yet (stored in SQLite but not mirrored to Kuzu).
   */
  mergesSkipped: number;
  chunkSize: number;
  throttleMs: number;
  errors: Array<{ symbolId: string; error: string }>;
  startedAt: string;
  completedAt: string | null;
  errorMessage: string | null;
}

// ─── Task store (in memory: tasks live as long as the server process) ────────

const taskStore = new Map<string, CrosslinkTaskState>();

// ─── Throttle resolution ──────────────────────────────────────────────────────

/**
 * Reads the throttle delay (ms) from environment variables, with fallback chain:
 *   CONNECTOME_CROSSLINK_THROTTLE_MS → CONNECTOME_ENRICH_THROTTLE_MS → 200
 */
export function readThrottleMs(): number {
  const crosslink = process.env.CONNECTOME_CROSSLINK_THROTTLE_MS;
  if (crosslink !== undefined && crosslink !== '') {
    const n = Number(crosslink);
    if (Number.isFinite(n) && n >= 0) return n;
  }

  const enrich = process.env.CONNECTOME_ENRICH_THROTTLE_MS;
  if (enrich !== undefined && enrich !== '') {
    const n = Number(enrich);
    if (Number.isFinite(n) && n >= 0) return n;
  }

  return 200;
}

// ─── Chunking helper (exported for testing) ───────────────────────────────────

/**
 * Slice an array into chunks of `size`. The last chunk may be smaller.
 */
export function chunkArray<T>(arr: T[], size: number): T[][] {
  if (size <= 0) throw new RangeError('chunk size must be > 0');
  const chunks: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

// ─── Progress percentage helper (exported for testing) ───────────────────────

export function progressPct(processed: number, total: number): number {
  if (total === 0) return 0;
  return Math.round((processed / total) * 100);
}

// ─── Server-side timing helper ───────────────────────────────────────────────

/**
 * Server-computed elapsed time so a consumer can derive rate/ETA WITHOUT
 * inferring its own wall clock. `now` is the server clock at response time;
 * `elapsedMs` runs from startedAt to completedAt (if done) or now (if running).
 * Exported for testing.
 */
export function timing(
  startedAt: string,
  completedAt: string | null,
  nowMs: number = Date.now(),
): { now: string; elapsed_ms: number } {
  const start = new Date(startedAt).getTime();
  const end = completedAt ? new Date(completedAt).getTime() : nowMs;
  return { now: new Date(nowMs).toISOString(), elapsed_ms: Math.max(0, end - start) };
}

// ─── Core backfill runner ─────────────────────────────────────────────────────

/**
 * Chunked, throttled SYMBOL_RELATES_TO backfill. Runs async (fire-and-forget
 * from the _start handler). Mutates `taskState` in place as it progresses.
 */
export async function runCrosslinkBackfill(
  conn: SyncQueryable,
  taskState: CrosslinkTaskState,
  connectome: EngramRetriever,
  topK: number,
  relation: string,
): Promise<void> {
  try {
    // Load all symbols for this repo
    let symbols: Array<{ id: string; name: string; signature: string; kind: string }> = [];
    try {
      const rows = rowsOf(conn.querySync(
        `MATCH (s:CodeSymbol {repo_id: ${cy(taskState.repoId)}})
         RETURN s.id AS id, s.name AS name, s.signature AS signature, s.kind AS kind`,
      )) as Array<Record<string, unknown>>;
      symbols = rows.map((r) => ({
        id: String(r.id),
        name: String(r.name),
        signature: String(r.signature ?? ''),
        kind: String(r.kind ?? ''),
      }));
    } catch (err) {
      taskState.errors.push({ symbolId: '__load', error: (err as Error).message });
      taskState.status = 'failed';
      taskState.errorMessage = `Failed to load symbols: ${(err as Error).message}`;
      taskState.completedAt = new Date().toISOString();
      return;
    }

    taskState.symbolsTotal = symbols.length;

    const chunks = chunkArray(symbols, taskState.chunkSize);

    for (const chunk of chunks) {
      // Process each symbol in the chunk
      for (const sym of chunk) {
        // Build query string from name + signature
        const query = `${sym.name} ${sym.signature}`.slice(0, 256).trim();
        if (!query) {
          taskState.symbolsProcessed++;
          continue;
        }

        // Query Connectome in-process (no HTTP round-trip)
        let engrams: Array<{ id: string; similarity?: number }> = [];
        try {
          const results = await connectome.retrieve({
            text: query,
            types: ['semantic'],
            limit: topK,
          });
          engrams = results.slice(0, topK).map((r) => ({
            id: r.engram.id,
            similarity: r.score,
          }));
        } catch (err) {
          // Connectome unavailable — fail-soft, skip this symbol
          taskState.errors.push({
            symbolId: sym.id,
            error: `connectome.retrieve failed: ${(err as Error).message}`,
          });
          taskState.symbolsProcessed++;
          continue;
        }

        // Write SYMBOL_RELATES_TO edges (MERGE, so re-runs are idempotent). A
        // MERGE whose MATCH binds nothing (the engram has no graph node) does
        // nothing without throwing; RETURN count(r) tells an edge from a no-op.
        for (const engram of engrams) {
          try {
            const rows = rowsOf(conn.querySync(`
              MATCH (s:CodeSymbol {id: ${cy(sym.id)}}), (e:SemanticEngram {id: ${cy(engram.id)}})
              MERGE (s)-[r:SYMBOL_RELATES_TO]->(e)
              SET r.relation = ${cy(relation)}
              RETURN count(r) AS n
            `)) as Array<Record<string, unknown>>;
            const created = rows.length > 0 ? Number(rows[0].n ?? 0) : 0;
            if (created > 0) taskState.edgesWritten++;
            else taskState.mergesSkipped++;
          } catch {
            // Unexpected query error — count as skipped, non-fatal
            taskState.mergesSkipped++;
          }
        }

        taskState.symbolsProcessed++;
      }

      // Yield the event loop between chunks so Bun's HTTP handler can service
      // recall requests while the backfill is running.
      await new Promise<void>((r) => setTimeout(r, taskState.throttleMs));
    }

    taskState.status = 'completed';
    taskState.completedAt = new Date().toISOString();
  } catch (err) {
    taskState.status = 'failed';
    taskState.errorMessage = (err as Error).message;
    taskState.completedAt = new Date().toISOString();
  }
}

// ─── ok() helper ─────────────────────────────────────────────────────────────

function ok(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

// ─── Schemas ──────────────────────────────────────────────────────────────────

const startSchema = {
  repo_id: z
    .string()
    .optional()
    .describe(
      'Id of a repository in CONNECTOME_CODE_REPOS. Optional when exactly one is configured.',
    ),
  chunk_size: z
    .number().int().min(1).max(500)
    .optional()
    .describe('Symbols to process per chunk before yielding the event loop. Default 25.'),
  top_k: z
    .number().int().min(1).max(10)
    .optional()
    .describe('Number of SemanticEngram matches to retrieve per symbol. Default 3.'),
  relation: z
    .string()
    .optional()
    .describe('Relation label stored on SYMBOL_RELATES_TO edges. Default "semantically-related".'),
};

const statusSchema = {
  task_id: z.string().describe('Task id returned by code_crosslink_backfill_async_start.'),
};

const resultsSchema = {
  task_id: z.string().describe('Task id returned by code_crosslink_backfill_async_start.'),
};

// ─── Factory ──────────────────────────────────────────────────────────────────

/** Registers the code_crosslink_backfill async triplet onto the MCP server. */
export function createCodeCrosslinkBackfillToolProvider(repos: readonly CodeRepo[]): ToolProvider {
  return (server: McpServer, connectome: Connectome) => {
    // ── code_crosslink_backfill_async_start ───────────────────────────────────
    server.registerTool(
      'code_crosslink_backfill_async_start',
      {
        description:
          'Start a chunked+throttled SYMBOL_RELATES_TO backfill for a repo. ' +
          'Returns a task_id immediately; poll code_crosslink_backfill_async_status for progress.',
        inputSchema: startSchema,
      },
      async (args: {
        repo_id?: string;
        chunk_size?: number;
        top_k?: number;
        relation?: string;
      }) => {
        const repo = resolveRepo(repos, { repo_id: args.repo_id });
        if ('error' in repo) return ok({ error: repo.error });
        const repoId = repo.id;

        const chunkSize = args.chunk_size ?? 25;
        const topK = args.top_k ?? 3;
        const relation = args.relation ?? 'semantically-related';
        const throttleMs = readThrottleMs();

        const taskId = randomUUID();

        const taskState: CrosslinkTaskState = {
          taskId,
          status: 'running',
          repoId,
          symbolsTotal: 0,
          symbolsProcessed: 0,
          edgesWritten: 0,
          mergesSkipped: 0,
          chunkSize,
          throttleMs,
          errors: [],
          startedAt: new Date().toISOString(),
          completedAt: null,
          errorMessage: null,
        };

        taskStore.set(taskId, taskState);

        // Fire-and-forget — non-blocking
        void runCrosslinkBackfill(
          connectome.storage.kuzu.conn,
          taskState,
          connectome,
          topK,
          relation,
        ).catch((err: unknown) => {
          taskState.status = 'failed';
          taskState.errorMessage = (err as Error).message;
          taskState.completedAt = new Date().toISOString();
        });

        return ok({
          task_id: taskId,
          status: 'running',
          message:
            `Cross-link backfill started for repo "${repoId}". ` +
            `Poll code_crosslink_backfill_async_status with task_id to check progress.`,
          repo_id: repoId,
          chunk_size: chunkSize,
          throttle_ms: throttleMs,
        });
      },
    );

    // ── code_crosslink_backfill_async_status ──────────────────────────────────
    server.registerTool(
      'code_crosslink_backfill_async_status',
      {
        description:
          'Poll the status of a running code_crosslink_backfill task. ' +
          'Returns progress counters and status ("running" | "completed" | "failed").',
        inputSchema: statusSchema,
      },
      async (args: { task_id: string }) => {
        const state = taskStore.get(args.task_id);
        if (!state) {
          return ok({ error: 'task not found', task_id: args.task_id });
        }

        return ok({
          task_id: state.taskId,
          status: state.status,
          repo_id: state.repoId,
          symbols_processed: state.symbolsProcessed,
          symbols_total: state.symbolsTotal,
          edges_written: state.edgesWritten,
          merges_skipped: state.mergesSkipped,
          chunk_size: state.chunkSize,
          throttle_ms: state.throttleMs,
          started_at: state.startedAt,
          completed_at: state.completedAt,
          ...timing(state.startedAt, state.completedAt),
          error_message: state.errorMessage,
          error_count: state.errors.length,
          progress_pct: progressPct(state.symbolsProcessed, state.symbolsTotal),
        });
      },
    );

    // ── code_crosslink_backfill_async_results ─────────────────────────────────
    server.registerTool(
      'code_crosslink_backfill_async_results',
      {
        description:
          'Retrieve the final results of a completed code_crosslink_backfill task. ' +
          'Returns the full summary including per-symbol errors. ' +
          'Returns an error object if the task is not found or not yet completed.',
        inputSchema: resultsSchema,
      },
      async (args: { task_id: string }) => {
        const state = taskStore.get(args.task_id);

        if (!state) {
          return ok({ error: 'task not found', task_id: args.task_id });
        }

        if (state.status === 'running') {
          return ok({
            error: 'task not completed',
            task_id: args.task_id,
            status: 'running',
            symbols_processed: state.symbolsProcessed,
            symbols_total: state.symbolsTotal,
            progress_pct: progressPct(state.symbolsProcessed, state.symbolsTotal),
          });
        }

        return ok({
          task_id: state.taskId,
          status: state.status,
          repo_id: state.repoId,
          symbols_processed: state.symbolsProcessed,
          symbols_total: state.symbolsTotal,
          edges_written: state.edgesWritten,
          merges_skipped: state.mergesSkipped,
          chunk_size: state.chunkSize,
          throttle_ms: state.throttleMs,
          started_at: state.startedAt,
          completed_at: state.completedAt,
          ...timing(state.startedAt, state.completedAt),
          error_message: state.errorMessage,
          error_count: state.errors.length,
          errors: state.errors,
          progress_pct: progressPct(state.symbolsProcessed, state.symbolsTotal),
        });
      },
    );
  };
}
