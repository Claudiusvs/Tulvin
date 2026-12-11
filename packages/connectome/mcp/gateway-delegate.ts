/**
 * Delegated job dispatch — phase 5.3
 *
 * Implements {prefix}_start, {prefix}_status, {prefix}_result — shaped to match
 * the MCP Tasks extension (so a later swap to the native Tasks extension is
 * mechanical) — backed by a SQLite job table.
 *
 * The tool name prefix is configured via CONNECTOME_DELEGATE_TOOL_PREFIX
 * (default "delegate"), giving tools named delegate_start, delegate_status,
 * delegate_result by default.
 *
 * Shape mirrors the MCP Tasks extension:
 *   {prefix}_start(task, persona?, budget?)   → { task_id, jobId, status: 'queued' }
 *   {prefix}_status(task_id)                  → { task_id, status, submitted_at, … }
 *   {prefix}_result(task_id)                  → { task_id, status, result?, error?, tokensUsed?, auditLog? }
 *
 * Worker contract (harnesses/delegate-worker/server.ts):
 *   POST  {base}/delegate/jobs
 *         Authorization: Bearer <token>
 *         Body: { task: string, persona?: string, budget?: { maxTurns?: number, maxTokens?: number, timeoutMs?: number } }
 *         → 202  { jobId: string, status: "queued" }
 *
 *   GET   {base}/delegate/jobs/:jobId
 *         Authorization: Bearer <token>
 *         → 200  { jobId: string, status: "queued"|"running"|"done"|"error",
 *                  result?: string, error?: string, tokensUsed?: number, auditLog?: unknown[] }
 *
 *   GET   {base}/health → 200
 *
 * SSRF note: CONNECTOME_DELEGATE_URL is operator-set (env var by admin), not
 * user-supplied. It is intentionally an internal docker hostname that falls in
 * RFC1918. The SSRF guard from gateway-proxy is NOT applied to this URL.
 * User-supplied URLs (e.g. proxy upstreams in CONNECTOME_PROXY_CONFIG) remain
 * guarded. This distinction is tested in gateway-delegate.contract.test.ts.
 *
 * Budgets (all enforced server-side):
 *   CONNECTOME_DELEGATE_MAX_CONCURRENT  max simultaneous running jobs (default 2)
 *   CONNECTOME_DELEGATE_MAX_DAILY       max jobs per day (default 30)
 *   CONNECTOME_DELEGATE_JOB_TIMEOUT_MS  per-job wall-clock timeout in ms (default 300_000 = 5 min)
 *
 * Env:
 *   CONNECTOME_DELEGATE=on              Enable these tools (default off)
 *   CONNECTOME_DELEGATE_URL            Base URL (required when enabled; docker-network; RFC1918 OK)
 *   CONNECTOME_DELEGATE_TOKEN          Static token to send in Authorization header
 *   CONNECTOME_DELEGATE_DB             SQLite file for the job table (default ./data/delegate.db)
 *   CONNECTOME_DELEGATE_TOOL_PREFIX    Tool name prefix (default "delegate")
 *   … budget vars above …
 */

import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/server';
import type { AuthInfo } from '@modelcontextprotocol/server';
import type { ToolProvider } from '../plugin';
import type { Connectome } from '../engram';

// ─── Config ───────────────────────────────────────────────────────────────────

export interface DelegateConfig {
  /** Base URL for the delegate worker, e.g. http://delegate-worker:8900. */
  baseUrl: string;
  /** Static bearer token for the worker's Authorization header. */
  dispatchToken?: string;
  dbPath: string;
  maxConcurrent: number;
  maxDaily: number;
  jobTimeoutMs: number;
}

export function delegateConfigFromEnv(): DelegateConfig | null {
  if (process.env.CONNECTOME_DELEGATE !== 'on') return null;
  const baseUrl = process.env.CONNECTOME_DELEGATE_URL;
  if (!baseUrl) throw new Error('CONNECTOME_DELEGATE=on but CONNECTOME_DELEGATE_URL is not set');
  return {
    baseUrl: baseUrl.replace(/\/$/, ''), // strip trailing slash
    dispatchToken: process.env.CONNECTOME_DELEGATE_TOKEN,
    dbPath: process.env.CONNECTOME_DELEGATE_DB ?? './data/delegate.db',
    maxConcurrent: Number(process.env.CONNECTOME_DELEGATE_MAX_CONCURRENT ?? 2),
    maxDaily: Number(process.env.CONNECTOME_DELEGATE_MAX_DAILY ?? 30),
    jobTimeoutMs: Number(process.env.CONNECTOME_DELEGATE_JOB_TIMEOUT_MS ?? 300_000),
  };
}

/**
 * Returns the tool name prefix for the delegate tools.
 *
 * Reads CONNECTOME_DELEGATE_TOOL_PREFIX from the environment (default "delegate").
 * Set to any identifier (e.g. "mybot") to use "mybot_start", "mybot_status" etc.
 * Only lowercase letters, digits, and underscores are accepted; anything else is
 * replaced with the default.
 */
export function toolPrefixFromEnv(): string {
  const raw = process.env.CONNECTOME_DELEGATE_TOOL_PREFIX ?? '';
  const clean = raw.toLowerCase().replace(/[^a-z0-9_]/g, '');
  return clean || 'delegate';
}

// ─── Worker response shapes ───────────────────────────────────────────────────

/** Worker status values (from harnesses/delegate-worker/server.ts). */
export type WorkerStatus = 'queued' | 'running' | 'done' | 'error';

export interface WorkerStartResponse {
  jobId: string;
  status: 'queued';
}

export interface WorkerPollResponse {
  jobId: string;
  status: WorkerStatus;
  result?: string;
  error?: string;
  tokensUsed?: number;
  auditLog?: unknown[];
}

/** Map worker terminal statuses to our internal statuses. */
function mapWorkerStatus(ws: WorkerStatus): JobStatus {
  switch (ws) {
    case 'queued': return 'queued';
    case 'running': return 'running';
    case 'done': return 'completed';
    case 'error': return 'failed';
  }
}

// ─── Job store ────────────────────────────────────────────────────────────────

/** Our internal job statuses. */
export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'timeout';

export interface Job {
  task_id: string;
  /** The jobId returned by the worker — used for GET polling. */
  worker_job_id?: string;
  status: JobStatus;
  /** The task description sent to the worker. */
  task: string;
  submitted_at: string;
  started_at?: string;
  completed_at?: string;
  result?: string;
  error?: string;
  tokens_used?: number;
  audit_log?: string; // JSON-serialised unknown[]
  subject?: string;
  client_id?: string;
}

/**
 * In-memory job store with optional SQLite persistence.
 */
export class JobStore {
  // Expose for tests (budget enforcement tests inject running jobs directly).
  jobs = new Map<string, Job>();
  private db: import('bun:sqlite').Database | null = null;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      try {
        mkdirSync(dirname(dbPath), { recursive: true });
        const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
        this.db = new Database(dbPath, { create: true });
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS delegate_jobs (
            task_id TEXT PRIMARY KEY,
            worker_job_id TEXT,
            status TEXT NOT NULL,
            task TEXT NOT NULL,
            submitted_at TEXT NOT NULL,
            started_at TEXT,
            completed_at TEXT,
            result TEXT,
            error TEXT,
            tokens_used REAL,
            audit_log TEXT,
            subject TEXT,
            client_id TEXT
          )
        `);
        const rows = this.db.query<Job, []>(
          `SELECT * FROM delegate_jobs WHERE status IN ('queued','running')`,
        ).all();
        for (const row of rows) this.jobs.set(row.task_id, row);
        const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
        this.db.exec(
          `DELETE FROM delegate_jobs WHERE status IN ('completed','failed','timeout') AND submitted_at < '${cutoff}'`,
        );
      } catch (e) {
        console.warn(`[gateway-delegate] SQLite init failed: ${(e as Error).message}. Using in-memory only.`);
        this.db = null;
      }
    }
  }

  add(job: Job): void {
    this.jobs.set(job.task_id, job);
    this._persist(job);
  }

  get(taskId: string): Job | undefined {
    if (!this.jobs.has(taskId) && this.db) {
      const row = this.db.query<Job, [string]>('SELECT * FROM delegate_jobs WHERE task_id = ?').get(taskId);
      if (row) this.jobs.set(row.task_id, row);
    }
    return this.jobs.get(taskId);
  }

  update(taskId: string, patch: Partial<Job>): void {
    const job = this.jobs.get(taskId);
    if (!job) return;
    Object.assign(job, patch);
    this._persist(job);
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
      const row = this.db.query<{ n: number }, [string]>(
        'SELECT COUNT(*) as n FROM delegate_jobs WHERE submitted_at >= ?',
      ).get(iso);
      return row?.n ?? 0;
    }
    let n = 0;
    for (const j of this.jobs.values()) if (j.submitted_at >= iso) n++;
    return n;
  }

  private _persist(job: Job): void {
    if (!this.db) return;
    try {
      this.db.exec(`
        INSERT OR REPLACE INTO delegate_jobs
        (task_id, worker_job_id, status, task, submitted_at, started_at, completed_at,
         result, error, tokens_used, audit_log, subject, client_id)
        VALUES (
          '${esc(job.task_id)}',
          ${job.worker_job_id ? `'${esc(job.worker_job_id)}'` : 'NULL'},
          '${esc(job.status)}', '${esc(job.task)}', '${esc(job.submitted_at)}',
          ${job.started_at ? `'${esc(job.started_at)}'` : 'NULL'},
          ${job.completed_at ? `'${esc(job.completed_at)}'` : 'NULL'},
          ${job.result ? `'${esc(job.result)}'` : 'NULL'},
          ${job.error ? `'${esc(job.error)}'` : 'NULL'},
          ${job.tokens_used != null ? job.tokens_used : 'NULL'},
          ${job.audit_log ? `'${esc(job.audit_log)}'` : 'NULL'},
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

function authHeaders(token?: string): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json' };
  if (token) h.authorization = `Bearer ${token}`;
  return h;
}

// ─── Dispatch (POST /delegate/jobs) ───────────────────────────────────────────

export interface DispatchPayload {
  task: string;
  persona?: string;
  budget?: { maxTurns?: number; maxTokens?: number; timeoutMs?: number };
}

/**
 * POST {baseUrl}/delegate/jobs — returns the worker's jobId.
 *
 * NOTE: the SSRF guard is intentionally NOT applied here. CONNECTOME_DELEGATE_URL
 * is operator-configured (set by the VPS admin, not by any user), so RFC1918
 * addresses (docker hostnames) are expected and correct. The SSRF guard is for
 * user-supplied URLs in CONNECTOME_PROXY_CONFIG.
 */
export async function dispatchToWorker(
  cfg: DelegateConfig,
  payload: DispatchPayload,
): Promise<WorkerStartResponse> {
  const url = `${cfg.baseUrl}/delegate/jobs`;
  const res = await fetch(url, {
    method: 'POST',
    headers: authHeaders(cfg.dispatchToken),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status !== 202) throw new Error(`Worker dispatch failed: HTTP ${res.status}`);
  const body = await res.json() as WorkerStartResponse;
  if (!body.jobId) throw new Error('Worker response missing jobId');
  return body;
}

// ─── Poll (GET /delegate/jobs/:jobId) ─────────────────────────────────────────

export async function pollWorker(
  cfg: DelegateConfig,
  workerJobId: string,
): Promise<WorkerPollResponse> {
  const url = `${cfg.baseUrl}/delegate/jobs/${encodeURIComponent(workerJobId)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: authHeaders(cfg.dispatchToken),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Worker poll failed: HTTP ${res.status}`);
  return res.json() as Promise<WorkerPollResponse>;
}

/** Poll worker and sync the local store; returns updated local Job. */
async function syncFromWorker(cfg: DelegateConfig, job: Job, store: JobStore): Promise<Job> {
  if (!job.worker_job_id) return job;
  try {
    const wr = await pollWorker(cfg, job.worker_job_id);
    const newStatus = mapWorkerStatus(wr.status);
    const patch: Partial<Job> = { status: newStatus };
    if (wr.result != null) patch.result = wr.result;
    if (wr.error != null) patch.error = wr.error;
    if (wr.tokensUsed != null) patch.tokens_used = wr.tokensUsed;
    if (wr.auditLog != null) patch.audit_log = JSON.stringify(wr.auditLog);
    if (wr.status === 'running' && !job.started_at) patch.started_at = new Date().toISOString();
    if ((wr.status === 'done' || wr.status === 'error') && !job.completed_at) {
      patch.completed_at = new Date().toISOString();
    }
    store.update(job.task_id, patch);
    return store.get(job.task_id)!;
  } catch {
    // Worker unreachable — return cached state.
    return job;
  }
}

// ─── Tool provider ────────────────────────────────────────────────────────────

export function createGatewayDelegateProvider(cfg: DelegateConfig, store?: JobStore, prefix?: string): ToolProvider {
  const jobStore = store ?? new JobStore(cfg.dbPath);
  const p = prefix ?? toolPrefixFromEnv();

  return (server: McpServer, _connectome: Connectome) => {

    // ── {prefix}_start ───────────────────────────────────────────────────────

    server.registerTool(
      `${p}_start`,
      {
        title: 'Start delegated job',
        description:
          'Start an asynchronous delegated job. Dispatches to the internal delegate worker. ' +
          `Returns a task_id. Poll with ${p}_status; retrieve the result with ${p}_result.`,
        inputSchema: {
          task: z.string().min(1).max(2000).describe('The task description for the delegated harness'),
          persona: z.string().max(64).optional().describe('Optional persona to use (e.g. "batman", "oracle")'),
          budget: z.object({
            maxTurns: z.number().int().min(1).max(100).optional(),
            maxTokens: z.number().int().min(1000).max(200_000).optional(),
            timeoutMs: z.number().int().min(1000).max(600_000).optional(),
          }).optional().describe('Optional resource budget for this job'),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      async ({ task, persona, budget }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'delegate')) return text('This tool requires the delegate scope.', true);

        // Budget checks.
        const running = jobStore.countRunning();
        if (running >= cfg.maxConcurrent) {
          return text(
            `Too many concurrent jobs (${running}/${cfg.maxConcurrent}). Wait for a running job to finish.`,
            true,
          );
        }
        const todayTotal = jobStore.countTodayTotal();
        if (todayTotal >= cfg.maxDaily) {
          return text(`Daily job quota reached (${todayTotal}/${cfg.maxDaily}). Try again tomorrow.`, true);
        }

        const extraInfo = (authInfo?.extra ?? {}) as Record<string, unknown>;
        const job: Job = {
          task_id: randomUUID(),
          status: 'queued',
          task,
          submitted_at: new Date().toISOString(),
          subject: typeof extraInfo.subject === 'string' ? extraInfo.subject : undefined,
          client_id: authInfo?.clientId,
        };
        jobStore.add(job);

        // Dispatch to worker.
        const payload: DispatchPayload = { task };
        if (persona) payload.persona = persona;
        if (budget) payload.budget = budget;

        try {
          const workerResp = await dispatchToWorker(cfg, payload);
          jobStore.update(job.task_id, {
            worker_job_id: workerResp.jobId,
            status: 'queued',
          });
        } catch (err) {
          jobStore.update(job.task_id, {
            status: 'failed',
            completed_at: new Date().toISOString(),
            error: (err as Error).message,
          });
          return text(JSON.stringify({ task_id: job.task_id, status: 'failed', error: (err as Error).message }), true);
        }

        // Job timeout — fire and forget.
        setTimeout(() => {
          const j = jobStore.get(job.task_id);
          if (j && (j.status === 'running' || j.status === 'queued')) {
            jobStore.update(job.task_id, {
              status: 'timeout',
              completed_at: new Date().toISOString(),
              error: 'Job exceeded time limit',
            });
          }
        }, cfg.jobTimeoutMs).unref?.();

        return text(JSON.stringify({
          task_id: job.task_id,
          worker_job_id: jobStore.get(job.task_id)?.worker_job_id ?? null,
          status: 'queued',
          submitted_at: job.submitted_at,
        }));
      },
    );

    // ── {prefix}_status ──────────────────────────────────────────────────────

    server.registerTool(
      `${p}_status`,
      {
        title: 'Delegated job status',
        description:
          'Check the status of a delegated job. Polls the worker for live status; falls back to ' +
          'cached state if the worker is unreachable.',
        inputSchema: {
          task_id: z.string().uuid().describe(`The task_id returned by ${p}_start`),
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
        let job = jobStore.get(task_id);
        if (!job) return text(`No job found with task_id: ${task_id}`, true);

        // Poll worker for live state if job is not locally terminal.
        if (job.status === 'queued' || job.status === 'running') {
          job = await syncFromWorker(cfg, job, jobStore);
        }

        return text(JSON.stringify({
          task_id: job.task_id,
          worker_job_id: job.worker_job_id ?? null,
          status: job.status,
          submitted_at: job.submitted_at,
          started_at: job.started_at ?? null,
          completed_at: job.completed_at ?? null,
        }));
      },
    );

    // ── {prefix}_result ──────────────────────────────────────────────────────

    server.registerTool(
      `${p}_result`,
      {
        title: 'Delegated job result',
        description:
          'Retrieve the full result of a delegated job. Polls the worker for the latest state; ' +
          'returns null result while still running.',
        inputSchema: {
          task_id: z.string().uuid().describe(`The task_id returned by ${p}_start`),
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
        let job = jobStore.get(task_id);
        if (!job) return text(`No job found with task_id: ${task_id}`, true);

        // Poll worker for live state if job is not locally terminal.
        if (job.status === 'queued' || job.status === 'running') {
          job = await syncFromWorker(cfg, job, jobStore);
        }

        return text(JSON.stringify({
          task_id: job.task_id,
          worker_job_id: job.worker_job_id ?? null,
          status: job.status,
          submitted_at: job.submitted_at,
          completed_at: job.completed_at ?? null,
          result: job.result ?? null,
          error: job.error ?? null,
          tokens_used: job.tokens_used ?? null,
          audit_log: job.audit_log != null ? JSON.parse(job.audit_log) : null,
        }));
      },
    );
  };
}
