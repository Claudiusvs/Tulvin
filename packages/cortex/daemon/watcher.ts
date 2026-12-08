/**
 * Cortex ingest daemon: watcher for a local `zotero.sqlite`.
 *
 * Watches the directory holding the database and, after a debounce window
 * (so a burst of writes collapses into one trigger), enqueues a
 * `_file_watcher_scan` sentinel job. A file change carries no item keys, so
 * the orchestrator turns the sentinel into an incremental scan for new or
 * changed items. Only used when ingest reads a local Zotero database.
 */

import { watch, existsSync, type FSWatcher } from 'node:fs';
import { dirname, basename } from 'node:path';
import type { UpdateQueue } from './queue';

/** The sentinel item key a file-watcher trigger enqueues. */
export const FILE_WATCHER_SCAN = '_file_watcher_scan';

export interface FileWatcherConfig {
  /** Absolute path to `zotero.sqlite`. */
  dbPath: string;
  /** Queue to enqueue scan triggers into. */
  queue: UpdateQueue;
  /** Debounce window in seconds (default 30). */
  debounceSeconds?: number;
}

export interface FileWatcherStatus {
  running: boolean;
  watching: string;
  debounceSeconds: number;
  lastTrigger: string | null;
  pendingTrigger: boolean;
}

export class FileWatcher {
  private readonly dbPath: string;
  private readonly dbFile: string;
  private readonly watchDir: string;
  private readonly queue: UpdateQueue;
  private readonly debounceMs: number;
  private watcher: FSWatcher | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTriggerTime: number | null = null;
  private running = false;

  constructor(config: FileWatcherConfig) {
    if (!existsSync(config.dbPath)) {
      throw new Error(`Zotero database not found: ${config.dbPath}`);
    }
    this.dbPath = config.dbPath;
    this.dbFile = basename(config.dbPath);
    this.watchDir = dirname(config.dbPath);
    this.queue = config.queue;
    this.debounceMs = (config.debounceSeconds ?? 30) * 1000;
  }

  /** Start watching the database file. Idempotent. */
  start(): void {
    if (this.running) return;
    // Watch the parent directory (non-recursive) and react only to the
    // database file itself — SQLite's -wal/-shm siblings churn constantly and
    // a checkpoint is what touches the main file; the debounce batches anyway.
    this.watcher = watch(this.watchDir, (_event, filename) => {
      if (filename === this.dbFile) this.scheduleTrigger();
    });
    this.running = true;
  }

  /** (Re)arm the debounced trigger — a fresh event cancels the prior wait. */
  private scheduleTrigger(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.lastTriggerTime = Date.now();
      this.queue.enqueue([FILE_WATCHER_SCAN], 'file_watcher', true);
    }, this.debounceMs);
  }

  /** Stop watching and cancel any pending trigger. Idempotent. */
  stop(): void {
    if (!this.running) return;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.watcher?.close();
    this.watcher = null;
    this.running = false;
  }

  getStatus(): FileWatcherStatus {
    return {
      running: this.running,
      watching: this.dbPath,
      debounceSeconds: this.debounceMs / 1000,
      lastTrigger: this.lastTriggerTime ? new Date(this.lastTriggerTime).toISOString() : null,
      pendingTrigger: this.debounceTimer !== null,
    };
  }
}
