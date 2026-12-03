/**
 * Enrichment job queue — SQLite-backed, single-writer-safe.
 *
 * ## Design rationale
 *
 * The enrichment passes (batchEmbedRecent, consolidate, extractRecent) currently
 * run in-process inside the Connectome MCP daemon's event loop, sharing it with
 * live recall serving. This module is the persistence layer for the deep fix:
 * decouple enrichment into a separate worker process.
 *
 * ## Queue schema
 *
 * A single SQLite table `enrichment_jobs` lives in the existing connectome.sqlite
 * file (same DB handle — no extra file, no extra lock).  The table is created
 * idempotently via `IF NOT EXISTS`.
 *
 *   enrichment_jobs (
 *     id          TEXT PRIMARY KEY,   -- UUID v4
 *     type        TEXT NOT NULL,      -- 'embed' | 'consolidate' | 'extract'
 *     params      TEXT NOT NULL,      -- JSON, job-type-specific params
 *     run_id      TEXT NOT NULL,      -- caller-supplied idempotency key (dedup by run_id+type)
 *     status      TEXT NOT NULL,      -- 'pending' | 'claimed' | 'done' | 'failed'
 *     enqueued_at INTEGER NOT NULL,   -- unix ms
 *     claimed_at  INTEGER,            -- unix ms, set when worker claims the job
 *     done_at     INTEGER,            -- unix ms, set when worker marks done/failed
 *     error       TEXT,               -- last failure message (if status='failed')
 *     worker_pid  INTEGER             -- pid that claimed the job (for stale-claim detection)
 *   )
 *
 * ## Kuzu single-writer guarantee
 *
 * The worker is the SOLE enrichment writer. It holds a write lease while
 * processing a batch by:
 *   1. Claiming jobs atomically with `UPDATE ... WHERE status='pending'`.
 *   2. Opening the Connectome (and therefore Kuzu) only for the duration of
 *      a batch, then releasing it.
 *   3. The daemon checks `workerLeaseActive()` before any enrichment-path kuzu
 *      write and skips / defers if the worker holds the lease.
 *
 * The lease is tracked via a separate `enrichment_lease` table:
 *
 *   enrichment_lease (
 *     id          INTEGER PRIMARY KEY CHECK (id = 1),  -- singleton row
 *     holder_pid  INTEGER NOT NULL,
 *     acquired_at INTEGER NOT NULL,
 *     expires_at  INTEGER NOT NULL    -- monotonic; worker must refresh or release
 *   )
 *
 * A lease is considered stale when `expires_at < now`. The daemon NEVER acquires
 * this lease; only the worker does. If the worker dies, the stale lease expires
 * after LEASE_TTL_MS and the daemon can resume inline enrichment (or the next
 * worker run picks up unclaimed jobs).
 *
 * ## Idempotency
 *
 * Enqueue is idempotent per (run_id, type): a second enqueue with the same pair
 * is a no-op (INSERT OR IGNORE on the dedup key). This lets the station call
 * enqueue unconditionally without worrying about double-scheduling.
 *
 * ## At-least-once semantics
 *
 * Claimed-but-not-completed jobs are re-queued by `reclaimStale()` after a
 * configurable timeout (default: 30 min). This makes delivery at-least-once:
 * if the worker crashes mid-batch, the job is retried on the next worker run.
 *
 * ## No new dependencies
 *
 * Uses `bun:sqlite` exclusively — the same adapter used throughout the package.
 * Does NOT introduce better-queue, bull, or any external queue library.
 */

// Bootstrap MUST be imported before bun:sqlite Database to set the custom
// system SQLite that supports loadable extensions (sqlite-vec).
import '../storage/_sqlite-bootstrap';
import { Database } from 'bun:sqlite';

// ── Constants ────────────────────────────────────────────────────────────────

/** Default lease TTL in ms. Worker must renew or release within this window. */
export const LEASE_TTL_MS = 10 * 60 * 1000; // 10 minutes

/** Default stale-claim timeout: re-queue jobs claimed but not completed within. */
export const STALE_CLAIM_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes

// ── Types ────────────────────────────────────────────────────────────────────

/** The three enrichment pass types the worker can execute. */
export type JobType = 'embed' | 'consolidate' | 'extract';

/** Status lifecycle: pending → claimed → done | failed. */
export type JobStatus = 'pending' | 'claimed' | 'done' | 'failed';

/**
 * A persisted job row as returned by the queue.
 */
export interface EnrichmentJob {
  id: string;
  type: JobType;
  /** JSON-encoded params, job-type specific. */
  params: string;
  /** Idempotency key: enqueue is a no-op if (run_id, type) already pending/claimed. */
  run_id: string;
  status: JobStatus;
  enqueued_at: number;
  claimed_at?: number;
  done_at?: number;
  error?: string;
  worker_pid?: number;
}

/** Input to enqueue a new job. */
export interface EnqueueInput {
  type: JobType;
  /** Arbitrary JSON-serializable params. Will be stored as JSON text. */
  params: Record<string, unknown>;
  /** Idempotency key. Duplicate (run_id, type) pairs are silently ignored. */
  run_id: string;
}

// ── Schema DDL (applied idempotently) ────────────────────────────────────────

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS enrichment_jobs (
  id           TEXT PRIMARY KEY,
  type         TEXT NOT NULL CHECK (type IN ('embed','consolidate','extract')),
  params       TEXT NOT NULL DEFAULT '{}',
  run_id       TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending','claimed','done','failed')),
  enqueued_at  INTEGER NOT NULL,
  claimed_at   INTEGER,
  done_at      INTEGER,
  error        TEXT,
  worker_pid   INTEGER,
  UNIQUE (run_id, type)
);

CREATE INDEX IF NOT EXISTS idx_enrich_jobs_status
  ON enrichment_jobs(status, enqueued_at);

CREATE TABLE IF NOT EXISTS enrichment_lease (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  holder_pid   INTEGER NOT NULL,
  acquired_at  INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL
);
`;

// ── JobQueue class ────────────────────────────────────────────────────────────

/**
 * SQLite-backed enrichment job queue.
 *
 * Constructed with an existing `bun:sqlite` Database handle so it shares the
 * same file lock as the rest of the Connectome storage layer — no extra
 * connection, no extra file.
 *
 * Usage (daemon side — when CONNECTOME_ENRICH_WORKER=on):
 *
 *   const queue = new JobQueue(storage.sqlite.db);
 *   queue.enqueue({ type: 'embed', params: { batchSize: 500 }, run_id: 'r1' });
 *   queue.enqueue({ type: 'consolidate', params: {}, run_id: 'r1' });
 *   queue.enqueue({ type: 'extract', params: { batchSize: 20 }, run_id: 'r1' });
 *
 * Usage (worker side):
 *
 *   const queue = new JobQueue(db);
 *   const jobs = queue.claim(3);
 *   for (const job of jobs) {
 *     await queue.acquireLease();
 *     try {
 *       await runJob(job);
 *       queue.markDone(job.id);
 *     } catch (err) {
 *       queue.markFailed(job.id, err.message);
 *     } finally {
 *       queue.releaseLease();
 *     }
 *   }
 */
export class JobQueue {
  private readonly db: Database;
  private readonly leaseTtlMs: number;
  private readonly staleClaimTimeoutMs: number;

  constructor(
    db: Database,
    options: { leaseTtlMs?: number; staleClaimTimeoutMs?: number } = {},
  ) {
    this.db = db;
    this.leaseTtlMs = options.leaseTtlMs ?? LEASE_TTL_MS;
    this.staleClaimTimeoutMs = options.staleClaimTimeoutMs ?? STALE_CLAIM_TIMEOUT_MS;
    this.applySchema();
  }

  // ── Schema ──────────────────────────────────────────────────────────────

  private applySchema(): void {
    this.db.exec(SCHEMA_SQL);
  }

  // ── Enqueue (daemon side) ────────────────────────────────────────────────

  /**
   * Add a job to the queue.
   *
   * Idempotent: if a job with the same (run_id, type) already exists in
   * 'pending' or 'claimed' state, the INSERT is silently ignored (the UNIQUE
   * constraint on (run_id, type) with INSERT OR IGNORE).
   *
   * A completed (done/failed) job with the same (run_id, type) pair is NOT
   * re-enqueued by default — the run_id is unique per scheduling cycle, so
   * a new cycle should supply a fresh run_id.
   *
   * Returns the new job id, or null when the enqueue was a no-op duplicate.
   */
  enqueue(input: EnqueueInput): string | null {
    const id = crypto.randomUUID();
    const now = Date.now();

    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO enrichment_jobs
        (id, type, params, run_id, status, enqueued_at)
      VALUES
        ($id, $type, $params, $run_id, 'pending', $enqueued_at)
    `);

    const result = stmt.run({
      $id: id,
      $type: input.type,
      $params: JSON.stringify(input.params),
      $run_id: input.run_id,
      $enqueued_at: now,
    });

    // If no row was inserted (duplicate), return null.
    return result.changes > 0 ? id : null;
  }

  // ── Claim (worker side) ──────────────────────────────────────────────────

  /**
   * Atomically claim up to `limit` pending jobs for this worker process.
   *
   * Sets status → 'claimed', records claimed_at + worker_pid.
   * Returns the claimed jobs in enqueue order.
   *
   * Before claiming, re-queues any stale claimed jobs (claimed but not
   * completed within staleClaimTimeoutMs) so they are retried.
   */
  claim(limit = 10): EnrichmentJob[] {
    const now = Date.now();

    // Re-queue stale claimed jobs (at-least-once semantics).
    this.reclaimStale(now);

    // Collect the ids of the pending jobs we are about to claim.
    // We use a SELECT first so we can fetch exactly those rows back after
    // the UPDATE (SQLite does not support RETURNING on UPDATE in all versions).
    const pending = this.db
      .prepare(
        `SELECT id FROM enrichment_jobs
         WHERE status = 'pending'
         ORDER BY enqueued_at ASC, rowid ASC
         LIMIT $limit`,
      )
      .all({ $limit: limit }) as Array<{ id: string }>;

    if (pending.length === 0) return [];

    // Atomically claim exactly those ids.
    const placeholders = pending.map(() => '?').join(',');
    const ids = pending.map((r) => r.id);
    this.db
      .prepare(
        `UPDATE enrichment_jobs
         SET status = 'claimed', claimed_at = $now, worker_pid = $pid
         WHERE id IN (${placeholders}) AND status = 'pending'`,
      )
      .run(now, process.pid, ...ids);

    // Fetch the rows we just claimed (by id — status = 'claimed' is guaranteed
    // only for the ids in this batch, avoiding stale claimed rows from prior calls).
    const rows = this.db
      .prepare(
        `SELECT * FROM enrichment_jobs
         WHERE id IN (${placeholders})
           AND status = 'claimed'
         ORDER BY enqueued_at ASC, rowid ASC`,
      )
      .all(...ids) as Array<Record<string, unknown>>;

    return rows.map(hydrateJob);
  }

  // ── Completion (worker side) ─────────────────────────────────────────────

  /** Mark a job as successfully completed. */
  markDone(jobId: string): void {
    this.db
      .prepare(
        `UPDATE enrichment_jobs SET status = 'done', done_at = $now WHERE id = $id`,
      )
      .run({ $now: Date.now(), $id: jobId });
  }

  /** Mark a job as failed with an error message. */
  markFailed(jobId: string, errorMessage: string): void {
    this.db
      .prepare(
        `UPDATE enrichment_jobs
         SET status = 'failed', done_at = $now, error = $error
         WHERE id = $id`,
      )
      .run({ $now: Date.now(), $id: jobId, $error: errorMessage });
  }

  // ── Stale reclaim ────────────────────────────────────────────────────────

  /**
   * Reset claimed-but-not-completed jobs back to 'pending' when they
   * have been held longer than staleClaimTimeoutMs.
   *
   * Called automatically at the start of each `claim()` invocation.
   * Can also be called standalone (e.g., from a maintenance cron).
   */
  reclaimStale(now = Date.now()): number {
    const cutoff = now - this.staleClaimTimeoutMs;
    const result = this.db
      .prepare(
        `UPDATE enrichment_jobs
         SET status = 'pending', claimed_at = NULL, worker_pid = NULL, error = 'stale-reclaim'
         WHERE status = 'claimed' AND claimed_at < $cutoff`,
      )
      .run({ $cutoff: cutoff });
    return result.changes;
  }

  // ── Lease (write-coordination) ────────────────────────────────────────────

  /**
   * Acquire (or renew) the enrichment write lease for this process.
   *
   * CRITICAL: The lease guarantees no concurrent kuzu writes. The daemon checks
   * `workerLeaseActive()` before executing enrichment-path kuzu writes and skips
   * them when the lease is held. The worker acquires this lease before opening a
   * batch and releases it immediately after, so the daemon's kuzu writes are only
   * paused for the duration of each enrichment batch.
   *
   * Acquiring an already-held lease (same PID) renews its expiry.
   * Returns true on success. Returns false only if another PID holds a
   * non-expired lease (safety guard — should not happen in normal operation
   * since only the worker acquires this lease).
   */
  acquireLease(now = Date.now()): boolean {
    const expiresAt = now + this.leaseTtlMs;

    // Check for an active lease held by a different PID.
    // bun:sqlite returns null (not undefined) when no row matches.
    const existing = this.db
      .prepare(`SELECT holder_pid, expires_at FROM enrichment_lease WHERE id = 1`)
      .get() as { holder_pid: number; expires_at: number } | null | undefined;

    if (existing != null && existing.expires_at > now && existing.holder_pid !== process.pid) {
      // Another process holds a non-expired lease. Refuse acquisition.
      return false;
    }

    // Upsert — creates the singleton row or updates it.
    this.db
      .prepare(`
        INSERT INTO enrichment_lease (id, holder_pid, acquired_at, expires_at)
        VALUES (1, $pid, $now, $expires)
        ON CONFLICT(id) DO UPDATE SET
          holder_pid  = excluded.holder_pid,
          acquired_at = excluded.acquired_at,
          expires_at  = excluded.expires_at
      `)
      .run({ $pid: process.pid, $now: now, $expires: expiresAt });

    return true;
  }

  /** Release the enrichment write lease (worker side). */
  releaseLease(): void {
    this.db
      .prepare(`DELETE FROM enrichment_lease WHERE id = 1 AND holder_pid = $pid`)
      .run({ $pid: process.pid });
  }

  /**
   * Check whether the enrichment write lease is currently held (by any process).
   *
   * Daemon calls this before enrichment-path kuzu writes. When true, the daemon
   * should skip or defer the write (the worker holds exclusive enrichment rights).
   *
   * A stale (expired) lease is treated as not-active.
   */
  workerLeaseActive(now = Date.now()): boolean {
    // bun:sqlite returns null (not undefined) when no row matches.
    const row = this.db
      .prepare(`SELECT expires_at FROM enrichment_lease WHERE id = 1`)
      .get() as { expires_at: number } | null | undefined;
    return row != null && row.expires_at > now;
  }

  // ── Introspection ────────────────────────────────────────────────────────

  /** Return pending job count (useful for health checks and logging). */
  pendingCount(): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) as n FROM enrichment_jobs WHERE status = 'pending'`)
      .get() as { n: number };
    return row.n;
  }

  /** Return a summary snapshot of queue depth by status. */
  stats(): Record<JobStatus, number> {
    const rows = this.db
      .prepare(
        `SELECT status, COUNT(*) as n FROM enrichment_jobs GROUP BY status`,
      )
      .all() as Array<{ status: JobStatus; n: number }>;
    const out: Record<JobStatus, number> = { pending: 0, claimed: 0, done: 0, failed: 0 };
    for (const row of rows) {
      out[row.status] = row.n;
    }
    return out;
  }

  /**
   * Purge completed (done/failed) jobs older than `retainMs` milliseconds.
   *
   * Intended to run periodically to prevent unbounded table growth.
   * Default: retain the last 7 days of history.
   */
  pruneCompleted(retainMs = 7 * 24 * 60 * 60 * 1000, now = Date.now()): number {
    const cutoff = now - retainMs;
    const result = this.db
      .prepare(
        `DELETE FROM enrichment_jobs
         WHERE status IN ('done','failed') AND done_at < $cutoff`,
      )
      .run({ $cutoff: cutoff });
    return result.changes;
  }
}

// ── Internal helpers ──────────────────────────────────────────────────────────

function hydrateJob(row: Record<string, unknown>): EnrichmentJob {
  return {
    id: row.id as string,
    type: row.type as JobType,
    params: row.params as string,
    run_id: row.run_id as string,
    status: row.status as JobStatus,
    enqueued_at: row.enqueued_at as number,
    claimed_at: row.claimed_at as number | undefined,
    done_at: row.done_at as number | undefined,
    error: row.error as string | undefined,
    worker_pid: row.worker_pid as number | undefined,
  };
}
