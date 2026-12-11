/**
 * Wayne Manor job dispatch — phase 5.3
 *
 * Implements alfred_start, alfred_status, alfred_result — shaped to match the
 * MCP Tasks extension (so a later swap to the native Tasks extension is
 * mechanical) — backed by a SQLite job table.
 *
 * Shape mirrors the MCP Tasks extension:
 *   alfred_start(prompt)   → { task_id, status: 'queued' }
 *   alfred_status(task_id) → { task_id, status, submitted_at, started_at?, completed_at? }
 *   alfred_result(task_id) → { task_id, status, result?, error? }
 *
 * Dispatch: when alfred_start is called, the job is written to the SQLite table
 * and a POST is made to CONNECTOME_DELEGATE_URL (docker-network only) with
 * CONNECTOME_DELEGATE_TOKEN. Only the VPS docker-network should be reachable via
 * that URL; the SSRF guard from gateway-proxy is re-applied before every dispatch.
 *
 * Budgets (all enforced server-side):
 *   CONNECTOME_DELEGATE_MAX_CONCURRENT  max simultaneous running jobs (default 2)
 *   CONNECTOME_DELEGATE_MAX_DAILY       max jobs per day (default 30)
 *   CONNECTOME_DELEGATE_JOB_TIMEOUT_MS  per-job wall-clock timeout in ms (default 300_000 = 5 min)
 *
 * Env:
 *   CONNECTOME_DELEGATE=on              Enable these tools (default off)
 *   CONNECTOME_DELEGATE_URL            Dispatch URL (required when enabled; docker-network only)
 *   CONNECTOME_DELEGATE_TOKEN          Static token to send to the dispatch URL
 *   CONNECTOME_DELEGATE_DB             SQLite file for the job table (default ./data/delegate.db)
 *   … budget vars above …
 *
 * Security:
 *   - Scope: delegate. Tokens without this scope cannot call these tools.
 *   - Dispatch URL: SSRF guard applied — private ranges blocked. Only docker-
 *     network names (non-routable from the internet) should be used.
 *   - No auto-approve: the dispatch payload is the raw prompt; the Wayne Manor
 *     side is responsible for its own sandboxing. These tools only queue; they
 *     do not control process execution.
 *   - Daily budget: once CONNECTOME_DELEGATE_MAX_DAILY jobs/day are submitted,
 *     further alfred_start calls fail with a quota error until the next day.
 *   - Concurrency budget: if CONNECTOME_DELEGATE_MAX_CONCURRENT jobs are running,
 *     alfred_start fails rather than queueing more.
 */

import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/server';
import type { AuthInfo } from '@modelcontextprotocol/server';
import type { ToolProvider } from '../plugin';
import type { Connectome } from '../engram';
import { checkSsrf } from './gateway-proxy';

// ─── Config ───────────────────────────────────────────────────────────────────

export interface DelegateConfig {
  dispatchUrl: string;
  dispatchToken?: string;
  dbPath: string;
  maxConcurrent: number;
  maxDaily: number;
  jobTimeoutMs: number;
}

export function delegateConfigFromEnv(): DelegateConfig | null {
  if (process.env.CONNECTOME_DELEGATE !== 'on') return null;
  const dispatchUrl = process.env.CONNECTOME_DELEGATE_URL;
  if (!dispatchUrl) throw new Error('CONNECTOME_DELEGATE=on but CONNECTOME_DELEGATE_URL is not set');
  return {
    dispatchUrl,
    dispatchToken: process.env.CONNECTOME_DELEGATE_TOKEN,
    dbPath: process.env.CONNECTOME_DELEGATE_DB ?? './data/delegate.db',
    maxConcurrent: Number(process.env.CONNECTOME_DELEGATE_MAX_CONCURRENT ?? 2),
    maxDaily: Number(process.env.CONNECTOME_DELEGATE_MAX_DAILY ?? 30),
    jobTimeoutMs: Number(process.env.CONNECTOME_DELEGATE_JOB_TIMEOUT_MS ?? 300_000),
  };
}

// ─── Job store (in-memory + SQLite-compatible interface) ──────────────────────

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'timeout';

export interface Job {
  task_id: string;
  status: JobStatus;
  prompt: string;
  submitted_at: string;
  started_at?: string;
  completed_at?: string;
  result?: string;
  error?: string;
  subject?: string;
  client_id?: string;
}

/**
 * In-memory job store — good enough for the VPS (single process, restart-safe
 * via the SQLite file, which is written synchronously on each transition).
 *
 * On startup, completed/failed jobs older than 24 h are pruned to keep the
 * in-memory store bounded.
 */
export class JobStore {
  private jobs = new Map<string, Job>();
  /** SQLite write path — null in test mode (in-memory only). */
  private db: import('bun:sqlite').Database | null = null;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      try {
        mkdirSync(dirname(dbPath), { recursive: true });
        // Lazy import of bun:sqlite; in test environments, bun:sqlite is always available.
        const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
        this.db = new Database(dbPath, { create: true });
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS delegate_jobs (
            task_id TEXT PRIMARY KEY,
            status TEXT NOT NULL,
            prompt TEXT NOT NULL,
            submitted_at TEXT NOT NULL,
            started_at TEXT,
            completed_at TEXT,
            result TEXT,
            error TEXT,
            subject TEXT,
            client_id TEXT
          )
        `);
        // Load existing active jobs into memory.
        const rows = this.db.query<Job, []>('SELECT * FROM delegate_jobs WHERE status IN (\'queued\',\'running\')').all();
        for (const row of rows) this.jobs.set(row.task_id, row);
        // Prune old completed/failed from SQLite (keep 48 h).
        const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
        this.db.exec(`DELETE FROM delegate_jobs WHERE status IN ('completed','failed','timeout') AND submitted_at < '${cutoff}'`);
      } catch (e) {
        console.warn(`[gateway-delegate] SQLite init failed: ${(e as Error).message}. Using in-memory only.`);
        this.db = null;
      }
    }
  }

  add(job: Job): void {
    this.jobs.set(job.task_id, job);
    this.persist(job);
  }

  get(taskId: string): Job | undefined {
    if (!this.jobs.has(taskId) && this.db) {
      // Load from SQLite if not in memory.
      const row = this.db.query<Job, [string]>('SELECT * FROM delegate_jobs WHERE task_id = ?').get(taskId);
      if (row) this.jobs.set(row.task_id, row);
    }
    return this.jobs.get(taskId);
  }

  update(taskId: string, patch: Partial<Job>): void {
    const job = this.jobs.get(taskId);
    if (!job) return;
    Object.assign(job, patch);
    this.persist(job);
  }

  countRunning(): number {
    let n = 0;
    for (const j of this.jobs.values()) if (j.status === 'running') n++;
    return n;
  }

  countTodayTotal(): number {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const iso = startOfDay.toISOString();
    if (this.db) {
      const row = this.db.query<{ n: number }, [string]>('SELECT COUNT(*) as n FROM delegate_jobs WHERE submitted_at >= ?').get(iso);
      return row?.n ?? 0;
    }
    let n = 0;
    for (const j of this.jobs.values()) if (j.submitted_at >= iso) n++;
    return n;
  }

  private persist(job: Job): void {
    if (!this.db) return;
    try {
      this.db.exec(`
        INSERT OR REPLACE INTO delegate_jobs
        (task_id, status, prompt, submitted_at, started_at, completed_at, result, error, subject, client_id)
        VALUES (
          '${esc(job.task_id)}', '${esc(job.status)}', '${esc(job.prompt)}', '${esc(job.submitted_at)}',
          ${job.started_at ? `'${esc(job.started_at)}'` : 'NULL'},
          ${job.completed_at ? `'${esc(job.completed_at)}'` : 'NULL'},
          ${job.result ? `'${esc(job.result)}'` : 'NULL'},
          ${job.error ? `'${esc(job.error)}'` : 'NULL'},
          ${job.subject ? `'${esc(job.subject)}'` : 'NULL'},
          ${job.client_id ? `'${esc(job.client_id)}'` : 'NULL'}
        )
      `);
    } catch { /* log but don't throw */ }
  }

  close(): void {
    this.db?.close();
  }
}

function esc(s: string): string {
  return s.replace(/'/g, "''");
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function lacks(authInfo: AuthInfo | undefined, scope: string): boolean {
  return !!authInfo && !authInfo.scopes.includes(scope);
}

const text = (t: string, isError = false) => ({
  content: [{ type: 'text' as const, text: t }],
  ...(isError ? { isError: true } : {}),
});

// ─── Dispatch ─────────────────────────────────────────────────────────────────

async function dispatchJob(
  cfg: DelegateConfig,
  job: Job,
): Promise<void> {
  const ssrfErr = checkSsrf(cfg.dispatchUrl);
  if (ssrfErr) throw new Error(`Dispatch URL blocked by SSRF guard: ${ssrfErr}`);

  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (cfg.dispatchToken) headers.authorization = `Bearer ${cfg.dispatchToken}`;

  const res = await fetch(cfg.dispatchUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      task_id: job.task_id,
      prompt: job.prompt,
      subject: job.subject,
      client_id: job.client_id,
      submitted_at: job.submitted_at,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Dispatch failed: HTTP ${res.status}`);
}

// ─── Tool provider ────────────────────────────────────────────────────────────

export function createGatewayDelegateProvider(cfg: DelegateConfig, store?: JobStore): ToolProvider {
  // Allow the store to be injected (for tests). Otherwise create a fresh one.
  const jobStore = store ?? new JobStore(cfg.dbPath);

  return (server: McpServer, _connectome: Connectome) => {

    // ── alfred_start ─────────────────────────────────────────────────────────

    server.registerTool(
      'alfred_start',
      {
        title: 'Start Alfred job',
        description:
          'Start an asynchronous Wayne Manor job. The job is dispatched to the internal Alfred harness, which runs it in the background. Returns a task_id. Poll with alfred_status; retrieve the result with alfred_result.',
        inputSchema: {
          prompt: z.string().min(1).max(2000).describe('The task prompt for Alfred'),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      async ({ prompt }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'delegate')) return text('This tool requires the delegate scope.', true);

        // Budget checks.
        const running = jobStore.countRunning();
        if (running >= cfg.maxConcurrent) {
          return text(`Too many concurrent jobs (${running}/${cfg.maxConcurrent}). Wait for a running job to finish.`, true);
        }
        const todayTotal = jobStore.countTodayTotal();
        if (todayTotal >= cfg.maxDaily) {
          return text(`Daily job quota reached (${todayTotal}/${cfg.maxDaily}). Try again tomorrow.`, true);
        }

        const extraInfo = (authInfo?.extra ?? {}) as Record<string, unknown>;
        const job: Job = {
          task_id: randomUUID(),
          status: 'queued',
          prompt,
          submitted_at: new Date().toISOString(),
          subject: typeof extraInfo.subject === 'string' ? extraInfo.subject : undefined,
          client_id: authInfo?.clientId,
        };
        jobStore.add(job);

        // Dispatch to Wayne Manor.
        try {
          jobStore.update(job.task_id, { status: 'running', started_at: new Date().toISOString() });
          await dispatchJob(cfg, job);
        } catch (err) {
          jobStore.update(job.task_id, { status: 'failed', completed_at: new Date().toISOString(), error: (err as Error).message });
          return text(JSON.stringify({ task_id: job.task_id, status: 'failed', error: (err as Error).message }), true);
        }

        // Job timeout — fire and forget.
        setTimeout(() => {
          const j = jobStore.get(job.task_id);
          if (j && (j.status === 'running' || j.status === 'queued')) {
            jobStore.update(job.task_id, { status: 'timeout', completed_at: new Date().toISOString(), error: 'Job exceeded time limit' });
          }
        }, cfg.jobTimeoutMs).unref?.();

        return text(JSON.stringify({ task_id: job.task_id, status: 'running', submitted_at: job.submitted_at }));
      },
    );

    // ── alfred_status ────────────────────────────────────────────────────────

    server.registerTool(
      'alfred_status',
      {
        title: 'Alfred job status',
        description: 'Check the status of an Alfred job started with alfred_start.',
        inputSchema: {
          task_id: z.string().uuid().describe('The task_id returned by alfred_start'),
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async ({ task_id }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'delegate')) return text('This tool requires the delegate scope.', true);
        const job = jobStore.get(task_id);
        if (!job) return text(`No job found with task_id: ${task_id}`, true);
        return text(JSON.stringify({
          task_id: job.task_id,
          status: job.status,
          submitted_at: job.submitted_at,
          started_at: job.started_at ?? null,
          completed_at: job.completed_at ?? null,
        }));
      },
    );

    // ── alfred_result ────────────────────────────────────────────────────────

    server.registerTool(
      'alfred_result',
      {
        title: 'Alfred job result',
        description: 'Retrieve the result of a completed Alfred job. Only available when status is "completed" or "failed".',
        inputSchema: {
          task_id: z.string().uuid().describe('The task_id returned by alfred_start'),
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async ({ task_id }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'delegate')) return text('This tool requires the delegate scope.', true);
        const job = jobStore.get(task_id);
        if (!job) return text(`No job found with task_id: ${task_id}`, true);
        return text(JSON.stringify({
          task_id: job.task_id,
          status: job.status,
          submitted_at: job.submitted_at,
          completed_at: job.completed_at ?? null,
          result: job.result ?? null,
          error: job.error ?? null,
        }));
      },
    );
  };
}
