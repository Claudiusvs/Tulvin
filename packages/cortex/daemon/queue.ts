/**
 * Cortex ingest daemon: update queue with deduplication.
 *
 * Prevents duplicate processing when several triggers (the file watcher and
 * the poller) report the same Zotero items within a short window. It is the
 * first of the daemon's dedup layers: queue, then parse cache, then
 * deterministic engram ids (a re-ingest upserts instead of duplicating).
 *
 * A small promise-based async queue: `dequeue()` resolves with the next job,
 * or `null` after a timeout.
 */

export type JobSource = 'file_watcher' | 'api_polling' | 'manual';

/** A unit of ingest work — a set of Zotero item keys to (re)ingest. */
export interface UpdateJob {
  itemKeys: string[];
  source: JobSource;
  /** ms-epoch the job was created. */
  timestamp: number;
  extractFulltext: boolean;
}

export interface QueueStats {
  totalEnqueued: number;
  totalDeduped: number;
  totalProcessed: number;
  bySource: Record<JobSource, number>;
  lastEnqueue: string | null;
  lastProcess: string | null;
  queueSize: number;
  dedupWindowSeconds: number;
  maxBatchSize: number;
}

export interface UpdateQueueConfig {
  /** Dedup window in seconds (default 60). */
  dedupWindowSeconds?: number;
  /** Advisory max items per batch (default 50). */
  maxBatchSize?: number;
  /** Clock injection for deterministic tests. Default `Date.now`. */
  now?: () => number;
}

interface Waiter {
  resolve: (job: UpdateJob | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class UpdateQueue {
  private readonly dedupWindowMs: number;
  private readonly maxBatchSize: number;
  private readonly now: () => number;
  private readonly seen = new Map<string, number>(); // item_key → last-seen ms
  private readonly buffer: UpdateJob[] = [];
  private readonly waiters: Waiter[] = [];
  private readonly stats = {
    totalEnqueued: 0,
    totalDeduped: 0,
    totalProcessed: 0,
    bySource: { file_watcher: 0, api_polling: 0, manual: 0 } as Record<JobSource, number>,
    lastEnqueue: null as string | null,
    lastProcess: null as string | null,
  };

  constructor(config: UpdateQueueConfig = {}) {
    this.dedupWindowMs = (config.dedupWindowSeconds ?? 60) * 1000;
    this.maxBatchSize = config.maxBatchSize ?? 50;
    this.now = config.now ?? (() => Date.now());
  }

  /**
   * Add items to the queue, dropping any key already seen within the dedup
   * window. Returns the count of new (non-deduped) items enqueued.
   */
  enqueue(itemKeys: string[], source: JobSource, extractFulltext = true): number {
    const now = this.now();
    const newItems: string[] = [];
    let deduped = 0;

    for (const key of itemKeys) {
      const lastSeen = this.seen.get(key);
      if (lastSeen !== undefined && now - lastSeen < this.dedupWindowMs) {
        deduped++;
        continue;
      }
      newItems.push(key);
      this.seen.set(key, now);
    }

    // Prune `seen` entries older than the dedup window so it cannot grow
    // without bound.
    const cutoff = now - this.dedupWindowMs;
    for (const [k, t] of this.seen) {
      if (t <= cutoff) this.seen.delete(k);
    }

    this.stats.totalDeduped += deduped;

    if (newItems.length > 0) {
      this.put({ itemKeys: newItems, source, timestamp: now, extractFulltext });
      this.stats.totalEnqueued += newItems.length;
      this.stats.bySource[source] += newItems.length;
      this.stats.lastEnqueue = new Date(now).toISOString();
      // Log enqueues so it is visible whether items reach the queue at all.
      console.log(JSON.stringify({
        ts: now,
        level: 'info',
        msg: 'cortex.queue.enqueued',
        source,
        keys: newItems.slice(0, 10),
        keyCount: newItems.length,
        deduped,
      }));
    }
    return newItems.length;
  }

  /** Hand a job to a waiting consumer, or buffer it. */
  private put(job: UpdateJob): void {
    const waiter = this.waiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(job);
    } else {
      this.buffer.push(job);
    }
  }

  /**
   * Wait for the next job. Resolves `null` if none arrives within `timeoutMs`.
   */
  dequeue(timeoutMs = 1000): Promise<UpdateJob | null> {
    const buffered = this.buffer.shift();
    if (buffered) {
      this.recordProcessed(buffered);
      return Promise.resolve(buffered);
    }
    return new Promise<UpdateJob | null>((resolve) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.waiters.splice(idx, 1);
        resolve(null);
      }, timeoutMs);
      this.waiters.push({
        timer,
        resolve: (job) => {
          if (job) this.recordProcessed(job);
          resolve(job);
        },
      });
    });
  }

  private recordProcessed(job: UpdateJob): void {
    this.stats.totalProcessed += job.itemKeys.length;
    this.stats.lastProcess = new Date(this.now()).toISOString();
  }

  /** True when no jobs are buffered. */
  isEmpty(): boolean {
    return this.buffer.length === 0;
  }

  getStats(): QueueStats {
    return {
      ...this.stats,
      bySource: { ...this.stats.bySource },
      queueSize: this.buffer.length,
      dedupWindowSeconds: this.dedupWindowMs / 1000,
      maxBatchSize: this.maxBatchSize,
    };
  }

  /** Drop all buffered jobs, clear dedup memory, and release any waiters. */
  clear(): void {
    this.buffer.length = 0;
    this.seen.clear();
    for (const w of this.waiters) {
      clearTimeout(w.timer);
      w.resolve(null);
    }
    this.waiters.length = 0;
  }
}
