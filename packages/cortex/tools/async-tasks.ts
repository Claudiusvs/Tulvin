/**
 * Cortex async-task manager.
 *
 * A SQLite-backed store of long-running task state, behind the
 * `cortex_*_async_start / _status / _results` tool triplets: a heavy search,
 * summarize or graph call runs in the background and is polled. Keeping the
 * state in SQLite means a finished task's result survives a server restart.
 */

import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';

export type AsyncTaskStatus = 'pending' | 'running' | 'completed' | 'failed';
export type AsyncTaskType = 'search' | 'summarize' | 'explore_graph';

/** A long-running task record. */
export interface AsyncTask {
  taskId: string;
  status: AsyncTaskStatus;
  taskType: AsyncTaskType;
  query: string;
  limit: number;
  forceMode: string | null;
  extraParams: Record<string, unknown> | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  progress: number;
  progressMessage: string;
  results: unknown | null;
  error: string | null;
}

export interface CreateTaskInput {
  query: string;
  taskType?: AsyncTaskType;
  limit?: number;
  forceMode?: string;
  extraParams?: Record<string, unknown>;
}

export interface AsyncTaskStats {
  total: number;
  pending: number;
  running: number;
  completed: number;
  failed: number;
  oldest: string | null;
  newest: string | null;
}

export class AsyncTaskManager {
  private readonly db: Database;

  /** @param dbPath SQLite file (default in-memory). The server uses `<CORTEX_CACHE_DIR>/async_tasks.db`. */
  constructor(dbPath = ':memory:') {
    this.db = new Database(dbPath);
    this.db.run('PRAGMA journal_mode = WAL');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS async_tasks (
        task_id          TEXT PRIMARY KEY,
        status           TEXT NOT NULL CHECK(status IN ('pending','running','completed','failed')),
        task_type        TEXT NOT NULL DEFAULT 'search',
        query            TEXT NOT NULL,
        limit_count      INTEGER NOT NULL,
        force_mode       TEXT,
        extra_params     TEXT,
        created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        started_at       TEXT,
        completed_at     TEXT,
        progress         INTEGER NOT NULL DEFAULT 0 CHECK(progress >= 0 AND progress <= 100),
        progress_message TEXT,
        results          TEXT,
        error            TEXT
      )
    `);
    this.db.run('CREATE INDEX IF NOT EXISTS idx_async_tasks_status ON async_tasks(status)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_async_tasks_created_at ON async_tasks(created_at)');
  }

  /** Create a pending task; returns its id. */
  createTask(input: CreateTaskInput): string {
    const taskId = randomUUID();
    this.db
      .query(
        `INSERT INTO async_tasks
          (task_id, status, task_type, query, limit_count, force_mode, extra_params,
           created_at, progress, progress_message)
         VALUES (?, 'pending', ?, ?, ?, ?, ?, ?, 0, 'Task created, waiting to start…')`,
      )
      .run(
        taskId,
        input.taskType ?? 'search',
        input.query,
        input.limit ?? 10,
        input.forceMode ?? null,
        input.extraParams !== undefined ? JSON.stringify(input.extraParams) : null,
        new Date().toISOString(),
      );
    return taskId;
  }

  /** Mark a pending task running. Returns false if it is not found / not pending. */
  startTask(taskId: string): boolean {
    const r = this.db
      .query(
        `UPDATE async_tasks SET status='running', started_at=?, progress=5,
          progress_message='Starting…' WHERE task_id=? AND status='pending'`,
      )
      .run(new Date().toISOString(), taskId);
    return r.changes > 0;
  }

  /** Update a running task's progress (0–100) + message. */
  updateProgress(taskId: string, progress: number, message: string): void {
    this.db
      .query(
        `UPDATE async_tasks SET progress=?, progress_message=?
         WHERE task_id=? AND status='running'`,
      )
      .run(Math.min(Math.max(Math.trunc(progress), 0), 100), message, taskId);
  }

  /** Mark a task completed with its results payload. */
  completeTask(taskId: string, results: unknown): void {
    this.db
      .query(
        `UPDATE async_tasks SET status='completed', completed_at=?, progress=100,
          progress_message='Complete', results=? WHERE task_id=?`,
      )
      .run(new Date().toISOString(), JSON.stringify(results ?? null), taskId);
  }

  /** Mark a task failed with an error message. */
  failTask(taskId: string, error: string): void {
    this.db
      .query(
        `UPDATE async_tasks SET status='failed', completed_at=?,
          progress_message='Task failed', error=? WHERE task_id=?`,
      )
      .run(new Date().toISOString(), error, taskId);
  }

  getTask(taskId: string): AsyncTask | null {
    const row = this.db.query('SELECT * FROM async_tasks WHERE task_id=?').get(taskId) as
      | Record<string, unknown>
      | undefined
      | null;
    return row ? hydrate(row) : null;
  }

  /** The results payload of a completed task, else null. */
  getTaskResults(taskId: string): unknown | null {
    const task = this.getTask(taskId);
    return task && task.status === 'completed' ? task.results : null;
  }

  getRunningTasks(): AsyncTask[] {
    return (
      this.db.query("SELECT * FROM async_tasks WHERE status='running'").all() as Record<string, unknown>[]
    ).map(hydrate);
  }

  getPendingTasks(): AsyncTask[] {
    return (
      this.db
        .query("SELECT * FROM async_tasks WHERE status='pending' ORDER BY created_at ASC")
        .all() as Record<string, unknown>[]
    ).map(hydrate);
  }

  /**
   * Fail any task still marked `running` — on startup these are
   * crash-interrupted leftovers. Returns how many were failed.
   */
  failInterruptedTasks(): number {
    const running = this.getRunningTasks();
    for (const t of running) this.failTask(t.taskId, 'interrupted by a server restart');
    return running.length;
  }

  /** Delete tasks older than `maxAgeHours`. Returns the number deleted. */
  cleanupOldTasks(maxAgeHours = 1): number {
    const cutoff = new Date(Date.now() - maxAgeHours * 3_600_000).toISOString();
    return this.db.query('DELETE FROM async_tasks WHERE created_at < ?').run(cutoff).changes;
  }

  getStats(): AsyncTaskStats {
    const r = this.db
      .query(
        `SELECT COUNT(*) AS total,
                SUM(status='pending')   AS pending,
                SUM(status='running')   AS running,
                SUM(status='completed') AS completed,
                SUM(status='failed')    AS failed,
                MIN(created_at) AS oldest, MAX(created_at) AS newest
         FROM async_tasks`,
      )
      .get() as Record<string, unknown>;
    return {
      total: Number(r.total ?? 0),
      pending: Number(r.pending ?? 0),
      running: Number(r.running ?? 0),
      completed: Number(r.completed ?? 0),
      failed: Number(r.failed ?? 0),
      oldest: (r.oldest as string | null) ?? null,
      newest: (r.newest as string | null) ?? null,
    };
  }

  close(): void {
    this.db.close();
  }
}

function hydrate(row: Record<string, unknown>): AsyncTask {
  return {
    taskId: row.task_id as string,
    status: row.status as AsyncTaskStatus,
    taskType: ((row.task_type as AsyncTaskType) ?? 'search'),
    query: row.query as string,
    limit: Number(row.limit_count),
    forceMode: (row.force_mode as string | null) ?? null,
    extraParams: row.extra_params ? (JSON.parse(row.extra_params as string) as Record<string, unknown>) : null,
    createdAt: row.created_at as string,
    startedAt: (row.started_at as string | null) ?? null,
    completedAt: (row.completed_at as string | null) ?? null,
    progress: Number(row.progress),
    progressMessage: (row.progress_message as string) ?? '',
    results: row.results ? JSON.parse(row.results as string) : null,
    error: (row.error as string | null) ?? null,
  };
}
