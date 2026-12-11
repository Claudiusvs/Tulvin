/**
 * WAL maintenance for the canonical Connectome SQLite store (#112).
 *
 * SQLite's built-in auto-checkpoint (every 1000 pages, PASSIVE) keeps the
 * live part of the WAL small, but it never shrinks the WAL *file*: after one
 * large transaction the file stays at its high-water mark. And when a reader
 * holds an old snapshot open, checkpoints cannot get past it and the live
 * part grows too. This module runs inside the process that owns the writer
 * connection and, on a timer:
 *
 *   1. runs `PRAGMA wal_checkpoint(PASSIVE)` — never waits on a lock; if it
 *      cannot copy every frame back, something is holding a snapshot, and
 *      that is logged as `connectome.wal.checkpoint_starved`;
 *   2. when the WAL file is above a threshold, the PASSIVE pass was
 *      complete, and nothing was written since the previous tick (a quiet
 *      moment), runs `PRAGMA wal_checkpoint(TRUNCATE)` with a short busy
 *      timeout, so it gives up instead of stalling requests. After a full
 *      PASSIVE pass TRUNCATE has nothing left to copy and only resets the file.
 *
 * If the store never goes quiet, TRUNCATE is still tried after
 * `maxDeferrals` consecutive deferrals (the short busy timeout bounds it).
 *
 * Env (read by `walMaintenanceOptionsFromEnv`):
 *   CONNECTOME_WAL_MAINTENANCE           — off/false/0 disables the timer (default on)
 *   CONNECTOME_WAL_CHECKPOINT_INTERVAL_MS — tick interval (default 300000 = 5 min; 0 disables)
 *   CONNECTOME_WAL_TRUNCATE_BYTES        — TRUNCATE threshold (default 268435456 = 256 MiB)
 *   CONNECTOME_WAL_TRUNCATE_BUSY_MS      — busy timeout for the TRUNCATE attempt (default 50)
 */

import {
  type SqliteAdapter,
  type WalCheckpointResult,
  parseByteLimit,
  DEFAULT_WAL_SIZE_LIMIT_BYTES,
} from './sqlite';

export const DEFAULT_WAL_CHECKPOINT_INTERVAL_MS = 5 * 60 * 1000;
export const DEFAULT_WAL_TRUNCATE_BYTES = DEFAULT_WAL_SIZE_LIMIT_BYTES;
export const DEFAULT_WAL_TRUNCATE_BUSY_MS = 50;
export const DEFAULT_WAL_MAX_DEFERRALS = 12;

export type WalLogFn = (level: 'info' | 'warn', msg: string, fields: Record<string, unknown>) => void;

export interface WalMaintenanceOptions {
  /** Tick interval in ms. 0 (or less) keeps the timer off; tick() still works. */
  intervalMs: number;
  /** WAL file size above which a TRUNCATE is attempted. */
  truncateThresholdBytes: number;
  /** busy_timeout for the TRUNCATE attempt, in ms. */
  truncateBusyTimeoutMs: number;
  /** After this many consecutive non-quiet deferrals, try TRUNCATE anyway. */
  maxDeferrals: number;
  log: WalLogFn;
}

export interface WalTickResult {
  at: number;
  skipped?: 'in_transaction';
  walBytesBefore: number;
  walBytesAfter: number;
  quiet: boolean;
  starved: boolean;
  passive: WalCheckpointResult | null;
  truncate: WalCheckpointResult | null;
  truncateDeferred?: 'not_quiet' | 'starved';
}

const defaultLog: WalLogFn = (level, msg, fields) => {
  const line = JSON.stringify({ ts: Date.now(), level, msg, ...fields });
  if (level === 'warn') console.warn(line);
  else console.log(line);
};

function parseNonNegInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

/** Resolve options from env. `enabled` false means: do not start a timer. */
export function walMaintenanceOptionsFromEnv(
  env: Record<string, string | undefined> = process.env,
): WalMaintenanceOptions & { enabled: boolean } {
  const flag = (env.CONNECTOME_WAL_MAINTENANCE ?? '').trim().toLowerCase();
  const intervalMs = parseNonNegInt(env.CONNECTOME_WAL_CHECKPOINT_INTERVAL_MS, DEFAULT_WAL_CHECKPOINT_INTERVAL_MS);
  const threshold = parseByteLimit(env.CONNECTOME_WAL_TRUNCATE_BYTES, DEFAULT_WAL_TRUNCATE_BYTES);
  return {
    enabled: !['off', 'false', '0', 'no'].includes(flag) && intervalMs > 0,
    intervalMs,
    truncateThresholdBytes: threshold < 0 ? DEFAULT_WAL_TRUNCATE_BYTES : threshold,
    truncateBusyTimeoutMs: parseNonNegInt(env.CONNECTOME_WAL_TRUNCATE_BUSY_MS, DEFAULT_WAL_TRUNCATE_BUSY_MS),
    maxDeferrals: DEFAULT_WAL_MAX_DEFERRALS,
    log: defaultLog,
  };
}

export class WalMaintainer {
  readonly options: WalMaintenanceOptions;
  private timer: ReturnType<typeof setInterval> | null = null;
  private prevMarker: string | null = null;
  private deferrals = 0;
  private ticks = 0;
  private starvedTicks = 0;
  private lastTick: WalTickResult | null = null;
  private lastTruncate: WalTickResult | null = null;

  constructor(
    private readonly sqlite: SqliteAdapter,
    options: Partial<WalMaintenanceOptions> = {},
  ) {
    const env = walMaintenanceOptionsFromEnv();
    this.options = {
      intervalMs: options.intervalMs ?? env.intervalMs,
      truncateThresholdBytes: options.truncateThresholdBytes ?? env.truncateThresholdBytes,
      truncateBusyTimeoutMs: options.truncateBusyTimeoutMs ?? env.truncateBusyTimeoutMs,
      maxDeferrals: options.maxDeferrals ?? env.maxDeferrals,
      log: options.log ?? env.log,
    };
  }

  /** Start the timer (unref'd, so it never keeps the process alive). */
  start(): void {
    if (this.timer || this.options.intervalMs <= 0) return;
    // Take the first activity marker now so the first tick can judge quietness.
    this.prevMarker = this.sqlite.activityMarker();
    this.timer = setInterval(() => {
      try {
        this.tick();
      } catch (err) {
        this.options.log('warn', 'connectome.wal.tick_error', { error: (err as Error).message });
      }
    }, this.options.intervalMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  get running(): boolean {
    return this.timer !== null;
  }

  /** One maintenance pass. Synchronous; public for tests and manual use. */
  tick(now = Date.now()): WalTickResult {
    this.ticks += 1;
    const walBytesBefore = this.sqlite.walFileBytes();

    // An explicit BEGIN left open across an await: a checkpoint inside it
    // would fail, and the open transaction is itself the thing to fix.
    if (this.sqlite.db.inTransaction) {
      const r: WalTickResult = {
        at: now, skipped: 'in_transaction', walBytesBefore, walBytesAfter: walBytesBefore,
        quiet: false, starved: false, passive: null, truncate: null,
      };
      this.lastTick = r;
      return r;
    }

    const marker = this.sqlite.activityMarker();
    const quiet = this.prevMarker !== null && marker !== '' && marker === this.prevMarker;

    const passive = this.sqlite.walCheckpoint('PASSIVE');
    const starved =
      passive !== null && passive.logFrames > 0 && passive.checkpointedFrames < passive.logFrames;
    if (starved) {
      this.starvedTicks += 1;
      this.options.log('warn', 'connectome.wal.checkpoint_starved', {
        log_frames: passive.logFrames,
        checkpointed_frames: passive.checkpointedFrames,
        wal_bytes: walBytesBefore,
        hint: 'a reader is holding an old snapshot (unfinished statement/iterator or a second connection)',
      });
    }

    let truncate: WalCheckpointResult | null = null;
    let truncateDeferred: WalTickResult['truncateDeferred'];
    const walBytesNow = this.sqlite.walFileBytes();
    if (walBytesNow > this.options.truncateThresholdBytes) {
      const overdue = this.deferrals >= this.options.maxDeferrals;
      if (starved && !overdue) {
        truncateDeferred = 'starved';
      } else if (!quiet && !overdue) {
        truncateDeferred = 'not_quiet';
      }
      if (truncateDeferred) {
        this.deferrals += 1;
      } else {
        truncate = this.sqlite.walCheckpoint('TRUNCATE', {
          busyTimeoutMs: this.options.truncateBusyTimeoutMs,
        });
        this.deferrals = 0;
      }
    } else {
      this.deferrals = 0;
    }

    const walBytesAfter = this.sqlite.walFileBytes();
    if (truncate) {
      this.options.log(truncate.busy ? 'warn' : 'info', 'connectome.wal.truncate', {
        busy: truncate.busy,
        log_frames: truncate.logFrames,
        checkpointed_frames: truncate.checkpointedFrames,
        duration_ms: truncate.durationMs,
        wal_bytes_before: walBytesNow,
        wal_bytes_after: walBytesAfter,
        quiet,
      });
    }

    // Our own checkpoint does not change the marker, but re-read it so the
    // next tick compares against the state we leave behind.
    this.prevMarker = this.sqlite.activityMarker();
    const r: WalTickResult = {
      at: now, walBytesBefore, walBytesAfter, quiet, starved, passive, truncate,
      ...(truncateDeferred ? { truncateDeferred } : {}),
    };
    this.lastTick = r;
    if (truncate) this.lastTruncate = r;
    return r;
  }

  /** Snapshot for connectome_status. */
  status(): Record<string, unknown> {
    return {
      running: this.running,
      interval_ms: this.options.intervalMs,
      truncate_threshold_bytes: this.options.truncateThresholdBytes,
      ticks: this.ticks,
      starved_ticks: this.starvedTicks,
      pending_deferrals: this.deferrals,
      last_tick: this.lastTick,
      last_truncate: this.lastTruncate,
    };
  }
}
