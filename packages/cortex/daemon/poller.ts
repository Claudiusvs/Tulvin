/**
 * Cortex ingest daemon: Zotero poller.
 *
 * Periodically asks the Zotero library for new or modified items, using the
 * `since` (library-version) parameter so each poll only returns what changed,
 * with exponential backoff on errors.
 *
 * The Zotero client is injected via the `ZoteroClient` interface, so the
 * poller is testable against a mock and works with either reader (Web API or
 * local SQLite).
 */

import type { UpdateQueue } from './queue';
import { cortexPollTimeoutMs, isPollTimeoutError, withTimeout } from './poll-timeout';

/** One item from the Zotero API — only the field the poller needs. */
export interface ZoteroItem {
  data?: { key?: string };
}

/** Result of a Zotero `items` query. */
export interface ZoteroItemsResult {
  items: ZoteroItem[];
  /** Library version from the `Last-Modified-Version` response header. */
  libraryVersion: number;
}

/** The minimal Zotero API surface the poller depends on. */
export interface ZoteroClient {
  items(params: { limit?: number; since?: number }): Promise<ZoteroItemsResult>;
}

export interface APIPollerConfig {
  queue: UpdateQueue;
  client: ZoteroClient;
  /** Poll interval in seconds (default 60). */
  pollIntervalSeconds?: number;
  /** Use the `since` library-version parameter for incremental polls (default true). */
  useSinceParam?: boolean;
  /**
   * Backoff unit in ms — the wait after N consecutive errors is
   * `backoffSteps × unit`. Default 60_000 (one minute); lowered in tests.
   */
  backoffUnitMs?: number;
  /**
   * Hard wall-clock timeout for a whole poll cycle, in ms. The per-request
   * timeout in the Web API client does not cover the body read, the
   * Backoff/Retry-After sleeps, or the two requests a cycle makes, so a
   * stalled response could otherwise hang the loop inside the server process.
   * On timeout the cycle is logged and skipped (treated as an error, so the
   * backoff applies). When omitted it reads CORTEX_POLL_TIMEOUT_MS (default
   * 0 = disabled). 0 disables the guard.
   */
  pollCycleTimeoutMs?: number;
}

export interface APIPollerStatus {
  running: boolean;
  pollIntervalSeconds: number;
  lastLibraryVersion: number;
  lastPoll: string | null;
  consecutiveErrors: number;
  backoffSteps: number;
  /** Hard per-cycle timeout in ms; 0 = disabled (the default). */
  pollCycleTimeoutMs: number;
}

const MAX_BACKOFF_STEPS = 60;

export class APIPoller {
  private readonly queue: UpdateQueue;
  private readonly client: ZoteroClient;
  private readonly pollIntervalMs: number;
  private readonly useSinceParam: boolean;
  private readonly backoffUnitMs: number;
  /** Hard per-cycle timeout in ms; 0 = disabled (default). */
  private readonly pollCycleTimeoutMs: number;

  private running = false;
  private loopPromise: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  private lastLibraryVersion = 0;
  private lastPollTime: number | null = null;
  private backoffSteps = 1;
  private consecutiveErrors = 0;

  constructor(config: APIPollerConfig) {
    this.queue = config.queue;
    this.client = config.client;
    this.pollIntervalMs = (config.pollIntervalSeconds ?? 60) * 1000;
    this.useSinceParam = config.useSinceParam ?? true;
    this.backoffUnitMs = config.backoffUnitMs ?? 60_000;
    // Explicit config wins; otherwise the env flag (0 when unset = no guard).
    this.pollCycleTimeoutMs = config.pollCycleTimeoutMs ?? cortexPollTimeoutMs();
  }

  /** Start polling — initialize the library version, then loop. Idempotent. */
  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    await this.initLibraryVersion();
    this.loopPromise = this.pollLoop();
  }

  /** Stop polling and wait for the loop to unwind. Idempotent. */
  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.wake?.();
    await this.loopPromise;
    this.loopPromise = null;
  }

  private async initLibraryVersion(): Promise<void> {
    try {
      const result = await this.client.items({ limit: 1 });
      this.lastLibraryVersion = result.libraryVersion ?? 0;
    } catch {
      this.lastLibraryVersion = 0; // unknown — the first poll fetches everything
    }
  }

  /** Interruptible sleep — `stop()` wakes it early. */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wake = null;
        resolve();
      }, ms);
      this.wake = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
    });
  }

  private async pollLoop(): Promise<void> {
    while (this.running) {
      await this.sleep(this.pollIntervalMs);
      if (!this.running) break;
      // Log every cycle so a daemon that is not ingesting is easy to diagnose.
      const cycleStart = Date.now();
      try {
        // Bound the whole cycle on a wall clock so a stalled read or stacked
        // Backoff sleep cannot hang the daemon. With a 0 timeout this simply
        // awaits checkForUpdates().
        await withTimeout(
          this.checkForUpdates(),
          this.pollCycleTimeoutMs,
          // The cycle is abandoned on timeout; observe its late settlement so a
          // stuck read never surfaces as an unhandled rejection.
          (r) => {
            if (r.error !== undefined) {
              console.error(JSON.stringify({
                ts: Date.now(),
                level: 'warn',
                msg: 'cortex.poll.cycle_abandoned_settled',
                error: (r.error as Error)?.message ?? String(r.error),
              }));
            }
          },
        );
        console.log(JSON.stringify({
          ts: Date.now(),
          level: 'info',
          msg: 'cortex.poll.cycle_done',
          duration_ms: Date.now() - cycleStart,
          last_library_version: this.lastLibraryVersion,
        }));
        if (this.consecutiveErrors > 0) {
          this.consecutiveErrors = 0;
          this.backoffSteps = 1;
        }
      } catch (e) {
        const timedOut = isPollTimeoutError(e);
        console.error(JSON.stringify({
          ts: Date.now(),
          level: 'error',
          // Distinct message for the timeout/skip path so a hung cycle is
          // diagnosable apart from a normal API error.
          msg: timedOut ? 'cortex.poll.cycle_timeout' : 'cortex.poll.cycle_failed',
          error: (e as Error).message,
          ...(timedOut ? { timeout_ms: this.pollCycleTimeoutMs, skipped: true } : {}),
          consecutive_errors: this.consecutiveErrors + 1,
          duration_ms: Date.now() - cycleStart,
        }));
        this.consecutiveErrors++;
        this.backoffSteps = Math.min(this.backoffSteps * 2, MAX_BACKOFF_STEPS);
        await this.sleep(this.backoffSteps * this.backoffUnitMs);
      }
    }
  }

  /** Query the API once and enqueue any new/modified items. */
  private async checkForUpdates(): Promise<void> {
    const params: { limit: number; since?: number } = { limit: 100 };
    if (this.useSinceParam && this.lastLibraryVersion) {
      params.since = this.lastLibraryVersion;
    }
    const result = await this.client.items(params);
    this.lastPollTime = Date.now();

    const keys = result.items
      .map((it) => it.data?.key)
      .filter((k): k is string => typeof k === 'string' && k.length > 0);
    if (keys.length > 0) {
      this.queue.enqueue(keys, 'api_polling', true);
    }
    if (result.libraryVersion > this.lastLibraryVersion) {
      this.lastLibraryVersion = result.libraryVersion;
    }
  }

  /**
   * Run one poll cycle immediately, bypassing the interval. Used by tests and
   * by a manual "poll now" trigger. Errors propagate to the caller.
   */
  async pollOnce(): Promise<void> {
    await this.checkForUpdates();
  }

  getStatus(): APIPollerStatus {
    return {
      running: this.running,
      pollIntervalSeconds: this.pollIntervalMs / 1000,
      lastLibraryVersion: this.lastLibraryVersion,
      lastPoll: this.lastPollTime ? new Date(this.lastPollTime).toISOString() : null,
      consecutiveErrors: this.consecutiveErrors,
      backoffSteps: this.consecutiveErrors > 0 ? this.backoffSteps : 0,
      pollCycleTimeoutMs: this.pollCycleTimeoutMs,
    };
  }
}
