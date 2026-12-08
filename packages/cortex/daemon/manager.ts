/**
 * Cortex ingest daemon: the manager.
 *
 * Wires the daemon modules into one runnable unit: the `UpdateQueue`, the
 * `FileWatcher` and/or `APIPoller` triggers, and the `IngestOrchestrator`. A
 * processor loop drains the queue and hands each job to the orchestrator.
 *
 * Three modes:
 *   - `watcher`  file watcher only (local `zotero.sqlite`)
 *   - `polling`  poller only (Web API or local database)
 *   - `hybrid`   both (local database)
 *
 * The daemon's lifecycle belongs to whoever hosts it, which calls `start()`
 * and `stop()`; it installs no signal handlers of its own.
 */

import { UpdateQueue } from './queue';
import { FileWatcher, type FileWatcherStatus } from './watcher';
import { APIPoller, type ZoteroClient, type APIPollerStatus } from './poller';
import type { IngestOrchestrator, OrchestratorStats } from './orchestrator';
import type { QueueStats } from './queue';

export type DaemonMode = 'hybrid' | 'watcher' | 'polling';

export interface DaemonManagerConfig {
  /** Trigger mode (default `hybrid`). */
  mode?: DaemonMode;
  /** The ingest orchestrator (pre-built with its own injected dependencies). */
  orchestrator: IngestOrchestrator;
  /** File-watcher settings — required for `hybrid` / `watcher` modes. */
  watcher?: { dbPath: string; debounceSeconds?: number };
  /** API-poller settings — required for `hybrid` / `polling` modes. */
  poller?: { client: ZoteroClient; pollIntervalSeconds?: number; useSinceParam?: boolean };
  /** Update-queue settings. */
  queue?: { dedupWindowSeconds?: number; maxBatchSize?: number };
  /** Pause after an unexpected processor-loop error (ms, default 5000). */
  errorPauseMs?: number;
}

export interface DaemonStatus {
  running: boolean;
  mode: DaemonMode;
  startedAt: string | null;
  totalJobsProcessed: number;
  totalItemsProcessed: number;
  queue: QueueStats;
  orchestrator: OrchestratorStats;
  watcher: FileWatcherStatus | null;
  poller: APIPollerStatus | null;
}

export class DaemonManager {
  readonly mode: DaemonMode;
  private readonly queue: UpdateQueue;
  private readonly orchestrator: IngestOrchestrator;
  private readonly watcher: FileWatcher | null = null;
  private readonly poller: APIPoller | null = null;
  private readonly errorPauseMs: number;

  private running = false;
  private loopPromise: Promise<void> | null = null;
  private startedAt: string | null = null;
  private totalJobsProcessed = 0;
  private totalItemsProcessed = 0;

  constructor(config: DaemonManagerConfig) {
    this.mode = config.mode ?? 'hybrid';
    this.queue = new UpdateQueue(config.queue);
    this.orchestrator = config.orchestrator;
    this.errorPauseMs = config.errorPauseMs ?? 5000;

    if (this.mode === 'hybrid' || this.mode === 'watcher') {
      if (!config.watcher) throw new Error(`daemon mode '${this.mode}' requires a watcher config`);
      this.watcher = new FileWatcher({
        dbPath: config.watcher.dbPath,
        queue: this.queue,
        debounceSeconds: config.watcher.debounceSeconds,
      });
    }
    if (this.mode === 'hybrid' || this.mode === 'polling') {
      if (!config.poller) throw new Error(`daemon mode '${this.mode}' requires a poller config`);
      this.poller = new APIPoller({
        queue: this.queue,
        client: config.poller.client,
        pollIntervalSeconds: config.poller.pollIntervalSeconds,
        useSinceParam: config.poller.useSinceParam,
      });
    }
  }

  /** Start the triggers and the processor loop. Idempotent. */
  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.startedAt = new Date().toISOString();
    this.watcher?.start();
    await this.poller?.start();
    this.loopPromise = this.processLoop();
  }

  /** Stop the triggers and unwind the processor loop. Idempotent. */
  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.watcher?.stop();
    await this.poller?.stop();
    await this.loopPromise;
    this.loopPromise = null;
  }

  /** Drains the queue, handing each job to the orchestrator. */
  private async processLoop(): Promise<void> {
    while (this.running) {
      let job;
      try {
        job = await this.queue.dequeue(1000);
      } catch {
        continue;
      }
      if (!job) continue; // timeout — re-check `running` and wait again
      console.log(JSON.stringify({
        ts: Date.now(),
        level: 'info',
        msg: 'cortex.daemon.job_dequeued',
        source: job.source,
        keyCount: job.itemKeys.length,
        keys: job.itemKeys.slice(0, 5),
      }));
      try {
        const result = await this.orchestrator.processJob(job);
        this.totalJobsProcessed++;
        this.totalItemsProcessed += result.itemsProcessed;
      } catch (e) {
        console.error(JSON.stringify({
          ts: Date.now(),
          level: 'error',
          msg: 'cortex.daemon.processJob_failed',
          error: (e as Error).message,
        }));
        // A job failure must never kill the loop — pause briefly and continue.
        await new Promise((r) => setTimeout(r, this.errorPauseMs));
      }
    }
  }

  /** Manually enqueue items for ingest (the `manual` trigger source). */
  enqueue(itemKeys: string[], extractFulltext = true): number {
    return this.queue.enqueue(itemKeys, 'manual', extractFulltext);
  }

  getStatus(): DaemonStatus {
    return {
      running: this.running,
      mode: this.mode,
      startedAt: this.startedAt,
      totalJobsProcessed: this.totalJobsProcessed,
      totalItemsProcessed: this.totalItemsProcessed,
      queue: this.queue.getStats(),
      orchestrator: this.orchestrator.getStats(),
      watcher: this.watcher?.getStatus() ?? null,
      poller: this.poller?.getStatus() ?? null,
    };
  }
}
