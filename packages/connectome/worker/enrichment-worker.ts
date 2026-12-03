/**
 * Enrichment worker — process-isolated enrichment pass runner.
 *
 * ## Overview
 *
 * When `CONNECTOME_ENRICH_WORKER=on`, this process is spawned alongside the
 * Connectome MCP daemon (as a separate container / process — see the deployment
 * note below). It drains the `enrichment_jobs` queue, executing the three
 * enrichment passes off the daemon's event loop.
 *
 * ## Kuzu single-writer coordination
 *
 * CRITICAL INVARIANT: Kuzu is a single-writer store. This worker MUST be the
 * ONLY process writing enrichment data to kuzu while it holds the lease.
 *
 * The coordination protocol:
 *
 *   1. Worker opens the same SQLite file as the daemon (shared DB file path,
 *      separate connection — SQLite WAL mode allows concurrent readers + one
 *      writer via sqlite-level locking; the enrichment_lease table serializes
 *      at the application level above that).
 *
 *   2. Worker acquires the enrichment lease before instantiating Connectome
 *      (and therefore before opening Kuzu). The daemon checks workerLeaseActive()
 *      before any enrichment-path kuzu write and skips if the lease is held.
 *
 *   3. Worker processes one batch of jobs, writes to Kuzu, then releases the
 *      lease and closes the Connectome instance. Kuzu is open ONLY for the
 *      duration of the batch — it is not held open between poll cycles.
 *
 *   4. If the worker crashes or is killed mid-batch, the lease expires after
 *      LEASE_TTL_MS (10 minutes) and the daemon resumes enrichment-path kuzu
 *      writes (or the next worker run picks up the stale-reclaimed jobs).
 *
 * ## Deployment model
 *
 * The worker is a standalone Bun script. Two deployment options:
 *
 *   A. **Separate Docker Compose service** (preferred on a server):
 *      Run `bun packages/connectome/worker/enrichment-worker.ts` in a service
 *      that mounts the same `db` volume as the `connectome` service.
 *      Set CONNECTOME_SQLITE_PATH, CONNECTOME_KUZU_PATH, CONNECTOME_EMBEDDING_HOST,
 *      CONNECTOME_LLM_HOST, CONNECTOME_LLM_MODEL identically to the daemon.
 *
 *   B. **Separate process on the same host**:
 *      Spawn as a long-running process alongside the daemon. The SQLite WAL
 *      file is shared at the filesystem level; the enrichment_lease table
 *      coordinates kuzu access.
 *
 * IMPORTANT: Never run TWO instances of this worker against the same SQLite DB
 * simultaneously. The lease mechanism protects against this, but running two
 * workers would still cause SQLite contention. The intended topology is exactly
 * one daemon + exactly one worker.
 *
 * ## Flag gate
 *
 * This file is the worker entrypoint. The flag `CONNECTOME_ENRICH_WORKER=on`
 * is checked by the caller that runs the enrichment pass to decide whether
 * to ENQUEUE jobs or RUN THEM INLINE. The worker itself runs regardless of
 * that flag — it is a separate process launched by the operator.
 *
 * When CONNECTOME_ENRICH_WORKER is NOT 'on', the station runs inline as today
 * and this worker is never launched. Zero behavior change when the flag is off.
 *
 * ## Run modes
 *
 *   ENRICH_WORKER_MODE=once  — drain the queue once and exit (default; good
 *                              for cron/launchd/cron-in-compose)
 *   ENRICH_WORKER_MODE=poll  — poll on ENRICH_WORKER_POLL_INTERVAL_MS interval
 *                              (default 60_000 ms = 1 min)
 */

// Bootstrap MUST precede bun:sqlite + kuzu imports.
import '../storage/_sqlite-bootstrap';
import { Database } from 'bun:sqlite';
import { JobQueue } from './job-queue';
import type { EnrichmentJob, JobType } from './job-queue';

// ── Constants ────────────────────────────────────────────────────────────────

const SQLITE_PATH = process.env.CONNECTOME_SQLITE_PATH ?? ':memory:';
const WORKER_MODE = (process.env.ENRICH_WORKER_MODE ?? 'once') as 'once' | 'poll';
const POLL_INTERVAL_MS = Number(process.env.ENRICH_WORKER_POLL_INTERVAL_MS ?? 60_000);

// ── Logging ───────────────────────────────────────────────────────────────────

function log(msg: string, data: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ ts: Date.now(), level: 'info', pid: process.pid, msg, ...data }));
}

function warn(msg: string, data: Record<string, unknown> = {}): void {
  console.error(JSON.stringify({ ts: Date.now(), level: 'warn', pid: process.pid, msg, ...data }));
}

// ── Job dispatch ──────────────────────────────────────────────────────────────

/**
 * Parse job params from the JSON string stored in the queue.
 */
function parseParams(job: EnrichmentJob): Record<string, unknown> {
  try {
    return JSON.parse(job.params) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * Execute a single enrichment job against a live Connectome instance.
 *
 * The Connectome instance is constructed by the caller (`runBatch`) after
 * acquiring the lease. This function dispatches to the correct pass.
 *
 * Returns a result summary for logging.
 */
async function dispatchJob(
  job: EnrichmentJob,
  connectome: import('../engram/index.js').Connectome,
): Promise<object> {
  const params = parseParams(job);

  switch (job.type as JobType) {
    case 'embed': {
      return connectome.batchEmbedRecent({
        lookbackHours: (params.lookbackHours as number | undefined) ?? 36,
        batchSize: (params.batchSize as number | undefined) ?? 500,
        throttleMs: 0, // worker process — no need to yield; we ARE off the live loop
      });
    }

    case 'consolidate': {
      // The consolidator is gated by CONNECTOME_CONSOLIDATE_SCHEDULE.
      // In worker mode, we bypass the station-level gate and call directly.
      // The job was enqueued BECAUSE that gate was 'on' at enqueue time.
      const result = await connectome.consolidate({
        windowDays: (params.windowDays as number | undefined) ?? 7,
        maxClusters: (params.maxClusters as number | undefined) ?? 20,
      });
      return result;
    }

    case 'extract': {
      // Force CONNECTOME_EXTRACT_SCHEDULE=on for the duration of this call.
      // We need to set the env var because extractRecent checks it internally.
      const saved = process.env.CONNECTOME_EXTRACT_SCHEDULE;
      process.env.CONNECTOME_EXTRACT_SCHEDULE = 'on';
      try {
        return connectome.extractRecent({
          lookbackHours: (params.lookbackHours as number | undefined) ?? 36,
          batchSize: (params.batchSize as number | undefined) ?? 20,
          throttleMs: 0, // off the live loop — no yielding needed
        });
      } finally {
        if (saved === undefined) delete process.env.CONNECTOME_EXTRACT_SCHEDULE;
        else process.env.CONNECTOME_EXTRACT_SCHEDULE = saved;
      }
    }

    default:
      throw new Error(`Unknown job type: ${job.type}`);
  }
}

// ── Batch runner ──────────────────────────────────────────────────────────────

/**
 * Drain a batch of jobs from the queue with full kuzu single-writer coordination.
 *
 * Protocol:
 *   1. Claim pending jobs from the queue (SQLite-level; no kuzu involvement).
 *   2. Acquire the enrichment write lease (guards against concurrent kuzu writes).
 *   3. Open Connectome (and thus Kuzu) for the batch.
 *   4. For each job: dispatch → markDone or markFailed.
 *   5. Close Connectome (releases Kuzu file lock).
 *   6. Release the enrichment write lease.
 *
 * Kuzu is held open ONLY for the duration of the batch (steps 3–5). Steps 1–2
 * and step 6 are pure SQLite — no kuzu involvement.
 *
 * Returns the number of jobs processed.
 */
async function runBatch(queue: JobQueue, batchLimit = 10): Promise<number> {
  const jobs = queue.claim(batchLimit);
  if (jobs.length === 0) {
    return 0;
  }

  log('worker.batch.start', { jobCount: jobs.length, types: jobs.map((j) => j.type) });

  // Acquire the enrichment write lease before opening Kuzu.
  const leaseAcquired = queue.acquireLease();
  if (!leaseAcquired) {
    // Another process holds the lease — very unlikely since there should be
    // exactly one worker, but handle it gracefully: unclaim and retry later.
    warn('worker.lease.refused', {
      reason: 'Another process holds the enrichment write lease.',
      jobIds: jobs.map((j) => j.id),
    });
    // Release claims back to pending so the next poll picks them up.
    for (const job of jobs) {
      queue.markFailed(job.id, 'lease-refused — another holder');
    }
    return 0;
  }

  let connectome: import('../engram/index.js').Connectome | null = null;

  try {
    // Lazy-import Connectome to keep the module importable without kuzu at
    // test time (the queue and job-dispatch logic are tested in isolation).
    const { Connectome } = await import('../engram/index.js');
    connectome = new Connectome();
    connectome.init();

    log('worker.kuzu.open');

    for (const job of jobs) {
      log('worker.job.start', { id: job.id, type: job.type });
      try {
        const result = await dispatchJob(job, connectome);
        queue.markDone(job.id);
        log('worker.job.done', { id: job.id, type: job.type, result });
      } catch (err) {
        const message = (err as Error).message ?? String(err);
        queue.markFailed(job.id, message);
        warn('worker.job.failed', { id: job.id, type: job.type, error: message });
      }

      // Renew the lease after each job to prevent expiry mid-batch.
      queue.acquireLease();
    }
  } finally {
    // Close Connectome (and thus Kuzu) before releasing the lease.
    if (connectome) {
      try {
        await connectome.close();
        log('worker.kuzu.close');
      } catch (closeErr) {
        warn('worker.kuzu.close.error', { error: (closeErr as Error).message });
      }
    }

    // Release the lease so the daemon can resume enrichment-path kuzu writes.
    queue.releaseLease();
    log('worker.lease.released');
  }

  return jobs.length;
}

// ── Main ──────────────────────────────────────────────────────────────────────

/**
 * Main entry point for the enrichment worker process.
 *
 * Exported for testability and for direct invocation:
 *   bun packages/connectome/worker/enrichment-worker.ts
 */
export async function runWorker(): Promise<void> {
  log('worker.start', {
    mode: WORKER_MODE,
    sqlitePath: SQLITE_PATH,
    pollIntervalMs: WORKER_MODE === 'poll' ? POLL_INTERVAL_MS : undefined,
  });

  // Open the shared SQLite DB (same file as the daemon) for queue operations only.
  // Kuzu is opened separately per-batch inside runBatch() → Connectome.init().
  const db = new Database(SQLITE_PATH);
  const queue = new JobQueue(db);

  if (WORKER_MODE === 'once') {
    const processed = await runBatch(queue);
    log('worker.done', { mode: 'once', processed });
    db.close();
    return;
  }

  // poll mode — run until the process is killed
  log('worker.polling', { intervalMs: POLL_INTERVAL_MS });
  while (true) {
    try {
      const processed = await runBatch(queue);
      if (processed > 0) {
        log('worker.poll.cycle', { processed });
      }
      // Prune old completed jobs on every cycle (cheap; O(old-done-rows)).
      queue.pruneCompleted();
    } catch (err) {
      warn('worker.poll.error', { error: (err as Error).message });
    }
    await new Promise<void>((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

// ── CLI entrypoint ────────────────────────────────────────────────────────────

// Run when invoked directly: `bun packages/connectome/worker/enrichment-worker.ts`
// NOT run when the module is imported by tests.
if (import.meta.main) {
  runWorker().catch((err) => {
    console.error(JSON.stringify({
      ts: Date.now(),
      level: 'fatal',
      pid: process.pid,
      msg: 'worker.fatal',
      error: (err as Error).message,
    }));
    process.exit(1);
  });
}
