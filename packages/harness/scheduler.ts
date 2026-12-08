/**
 * scheduler.ts — autonomous runner scheduler engine.
 *
 * Provides three task cadences:
 *   - Interval tasks: fire every N minutes starting at process boot.
 *   - Daily tasks: fire once per day at a specific hour:minute (local time).
 *   - Weekly tasks: fire once per week at a specific weekday + hour:minute.
 *
 * Key properties:
 *   - Failure isolation: an unhandled exception in one task never crashes
 *     the scheduler; other tasks continue on their schedules.
 *   - Boot-time catch-up: on start(), daily/weekly tasks whose most recent
 *     expected fire time was missed are fired once (in parallel, each bounded
 *     by a per-task wall-clock ceiling). Interval tasks fire immediately.
 *   - Persistent run tracking: each successful run is timestamped to a JSON
 *     state file, so catch-up survives process restarts.
 *   - Same-calendar-period deduplication: catch-up won't re-fire a task that
 *     already ran earlier in the same calendar day / week.
 *
 * Usage:
 * ```ts
 * const scheduler = createScheduler({
 *   stateFile: '/path/to/state/task-runs.json',
 *   logPrefix: '[myapp]',
 * });
 *
 * scheduler.registerIntervalTask('health-check', 5, async () => { ... });
 * scheduler.registerDailyTask('morning-digest', 7, 0, async () => { ... });
 * scheduler.registerWeeklyTask('weekly-report', 1, 9, 0, async () => { ... });
 *
 * scheduler.start();
 * // On shutdown:
 * scheduler.stop();
 * ```
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  matchesDailyTrigger,
  matchesWeeklyTrigger,
  nextWeeklyFireTime,
  lastDailyFireTime,
  lastWeeklyFireTime,
  sameCalendarDay,
  sameCalendarWeek,
  formatLocalTime,
} from './scheduler-utils.js';

// ─── public types ─────────────────────────────────────────────────────────────

/** Options for a single task registration. */
export interface TaskRegistrationOptions {
  /**
   * Wall-clock ceiling for a boot-time catch-up firing of this task (ms).
   * Defaults to `defaultCatchupMaxDurationMs` from SchedulerOptions.
   * Has no effect on scheduled firings (they run on their own setInterval).
   */
  maxDurationMs?: number;
  /**
   * Whether boot-time catch-up should fire this task when it appears stale.
   * Default: true for daily tasks, false for weekly tasks.
   *
   * Rationale: a missed daily run is a missed *today* and should be caught up.
   * A missed weekly run can safely wait for the next scheduled window —
   * aggressive retries of weekly maintenance jobs can cause runaway behavior.
   */
  catchUpOnBoot?: boolean;
}

/** Options for createScheduler(). */
export interface SchedulerOptions {
  /**
   * Absolute path to the JSON file where last-successful-run timestamps are
   * persisted. The file is created if it does not exist; its parent directory
   * must already exist. Example: '/data/state/task-runs.json'.
   */
  stateFile: string;
  /**
   * Prefix for all log lines emitted to stderr. Example: '[myapp]'.
   * Defaults to '[scheduler]'.
   */
  logPrefix?: string;
  /**
   * Default wall-clock ceiling for a single catch-up firing (ms).
   * On timeout, the catch-up loop moves on but the task continues in
   * the background. Per-task overrides via TaskRegistrationOptions.maxDurationMs.
   * Defaults to 10 minutes.
   */
  defaultCatchupMaxDurationMs?: number;
}

/** Handle returned by createScheduler(). */
export interface SchedulerHandle {
  /**
   * Register a task that fires every `cadenceMinutes` minutes.
   * Also fires immediately when start() is called.
   */
  registerIntervalTask(
    name: string,
    cadenceMinutes: number,
    runner: () => Promise<void>,
  ): void;

  /**
   * Register a task that fires once per day at hour:minute (local time).
   * Weekday is ignored. Boot-time catch-up: true by default.
   */
  registerDailyTask(
    name: string,
    hour: number,
    minute: number,
    runner: () => Promise<void>,
    opts?: TaskRegistrationOptions,
  ): void;

  /**
   * Register a task that fires once per week at weekday + hour:minute (local time).
   * weekday: 0 = Sunday, …, 6 = Saturday (matches Date.getDay()).
   * Boot-time catch-up: false by default.
   */
  registerWeeklyTask(
    name: string,
    weekday: number,
    hour: number,
    minute: number,
    runner: () => Promise<void>,
    opts?: TaskRegistrationOptions,
  ): void;

  /**
   * Start the scheduler. Loads persisted run state, fires catch-up tasks in
   * the background, then starts all setInterval handles.
   * Must be called after all tasks are registered.
   */
  start(): void;

  /**
   * Stop the scheduler. Clears all setInterval handles. In-flight tasks
   * continue to their natural completion but no new fires occur.
   */
  stop(): void;
}

// ─── private types ────────────────────────────────────────────────────────────

interface ScheduledTask {
  name: string;
  cadenceMinutes: number;
  runner: () => Promise<void>;
  intervalHandle?: ReturnType<typeof setInterval>;
}

interface DailyTask {
  name: string;
  hour: number;
  minute: number;
  runner: () => Promise<void>;
  maxDurationMs: number;
  catchUpOnBoot: boolean;
}

interface WeeklyTask {
  name: string;
  weekday: number;
  hour: number;
  minute: number;
  runner: () => Promise<void>;
  maxDurationMs: number;
  catchUpOnBoot: boolean;
}

// ─── factory ──────────────────────────────────────────────────────────────────

/** Create and return a new scheduler instance. */
export function createScheduler(options: SchedulerOptions): SchedulerHandle {
  const {
    stateFile,
    logPrefix = '[scheduler]',
    defaultCatchupMaxDurationMs = 10 * 60 * 1000,
  } = options;

  const intervalTasks: ScheduledTask[] = [];
  const dailyTasks: DailyTask[] = [];
  const weeklyTasks: WeeklyTask[] = [];

  let taskRuns: Record<string, string> = {};
  let dailyTickHandle: ReturnType<typeof setInterval> | undefined;

  // ── persistence ─────────────────────────────────────────────────────────────

  function loadTaskRuns(): void {
    try {
      if (fs.existsSync(stateFile)) {
        taskRuns = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      }
    } catch (err) {
      console.error(`${logPrefix} WARN: failed to load ${stateFile}:`, err);
      taskRuns = {};
    }
  }

  function markTaskRun(taskName: string): void {
    taskRuns[taskName] = new Date().toISOString();
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.writeFileSync(stateFile, JSON.stringify(taskRuns, null, 2), 'utf8');
    } catch (err) {
      console.error(`${logPrefix} WARN: failed to persist ${stateFile}:`, err);
    }
  }

  function lastRunDate(taskName: string): Date | null {
    const iso = taskRuns[taskName];
    return iso ? new Date(iso) : null;
  }

  // ── task execution ──────────────────────────────────────────────────────────

  async function runTaskSafely(taskName: string, runner: () => Promise<void>): Promise<void> {
    try {
      console.error(`${logPrefix} [${taskName}] starting...`);
      await runner();
      console.error(`${logPrefix} [${taskName}] completed`);
      markTaskRun(taskName);
    } catch (err) {
      console.error(`${logPrefix} [${taskName}] ERROR:`, err);
      // Failure is logged but does not propagate — other tasks continue.
    }
  }

  /**
   * Race a catch-up runner against a wall-clock timeout.
   * On timeout, resolve so the catch-up loop can proceed; the runner continues
   * in the background under its own retry policy.
   */
  function withCatchUpTimeout(
    taskName: string,
    runner: () => Promise<void>,
    maxDurationMs: number,
  ): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        console.error(
          `${logPrefix} catch-up: ${taskName} exceeded ${Math.round(maxDurationMs / 1000)}s` +
          ` — moving on; task continues in background`,
        );
        resolve();
      }, maxDurationMs);

      runTaskSafely(taskName, runner).finally(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /**
   * Fire any daily/weekly tasks whose most recent expected fire time has
   * passed and that have no successful-run record on the same calendar period.
   * Runs tasks in parallel (Promise.allSettled); each is bounded by its
   * maxDurationMs ceiling.
   */
  async function runCatchUp(): Promise<void> {
    const now = new Date();
    console.error(`${logPrefix} checking for missed daily/weekly tasks...`);

    const firings: Array<Promise<void>> = [];

    for (const task of dailyTasks) {
      const expected = lastDailyFireTime(now, { hour: task.hour, minute: task.minute });
      const last = lastRunDate(task.name);
      const stale = !last || (last.getTime() < expected.getTime() && !sameCalendarDay(last, expected));
      if (!stale) continue;
      if (!task.catchUpOnBoot) {
        console.error(`${logPrefix} catch-up: ${task.name} is stale but catchUpOnBoot=false — skipping`);
        continue;
      }
      console.error(
        `${logPrefix} catch-up: ${task.name} missed expected run at ${formatLocalTime(expected)}` +
        ` (last: ${last ? formatLocalTime(last) : 'never'}) — firing now`,
      );
      firings.push(withCatchUpTimeout(task.name, task.runner, task.maxDurationMs));
    }

    for (const task of weeklyTasks) {
      const expected = lastWeeklyFireTime(now, { weekday: task.weekday, hour: task.hour, minute: task.minute });
      const last = lastRunDate(task.name);
      const stale = !last || (last.getTime() < expected.getTime() && !sameCalendarWeek(last, expected));
      if (!stale) continue;
      if (!task.catchUpOnBoot) {
        console.error(`${logPrefix} catch-up: ${task.name} is stale but catchUpOnBoot=false — skipping`);
        continue;
      }
      console.error(
        `${logPrefix} catch-up: ${task.name} missed expected run at ${formatLocalTime(expected)}` +
        ` (last: ${last ? formatLocalTime(last) : 'never'}) — firing now`,
      );
      firings.push(withCatchUpTimeout(task.name, task.runner, task.maxDurationMs));
    }

    if (firings.length === 0) {
      console.error(`${logPrefix} catch-up pass complete (no missed tasks)`);
      return;
    }

    await Promise.allSettled(firings);
    console.error(`${logPrefix} catch-up pass complete (${firings.length} task(s) fired)`);
  }

  // ── public API ──────────────────────────────────────────────────────────────

  return {
    registerIntervalTask(name, cadenceMinutes, runner) {
      intervalTasks.push({ name, cadenceMinutes, runner });
      console.error(`${logPrefix} registered interval task: ${name} (every ${cadenceMinutes} min)`);
    },

    registerDailyTask(name, hour, minute, runner, opts = {}) {
      dailyTasks.push({
        name, hour, minute, runner,
        maxDurationMs: opts.maxDurationMs ?? defaultCatchupMaxDurationMs,
        catchUpOnBoot: opts.catchUpOnBoot ?? true,
      });
      console.error(`${logPrefix} registered daily task: ${name} (at ${hour}:${minute.toString().padStart(2, '0')})`);
    },

    registerWeeklyTask(name, weekday, hour, minute, runner, opts = {}) {
      weeklyTasks.push({
        name, weekday, hour, minute, runner,
        maxDurationMs: opts.maxDurationMs ?? defaultCatchupMaxDurationMs,
        catchUpOnBoot: opts.catchUpOnBoot ?? false,
      });
      const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      console.error(
        `${logPrefix} registered weekly task: ${name}` +
        ` (${days[weekday]} ${hour}:${minute.toString().padStart(2, '0')}` +
        `; next: ${formatLocalTime(nextWeeklyFireTime(new Date(), { weekday, hour, minute }))})`,
      );
    },

    start() {
      console.error(`${logPrefix} starting scheduler...`);
      loadTaskRuns();

      // Catch-up runs in the background so the scheduler comes up immediately.
      runCatchUp().catch(err => console.error(`${logPrefix} catch-up pass error:`, err));

      // Start interval tasks — fire immediately on boot, then on cadence.
      for (const task of intervalTasks) {
        const intervalMs = task.cadenceMinutes * 60 * 1000;
        runTaskSafely(task.name, task.runner);
        task.intervalHandle = setInterval(() => runTaskSafely(task.name, task.runner), intervalMs);
      }

      // Check daily + weekly triggers once per minute.
      dailyTickHandle = setInterval(() => {
        const now = new Date();
        for (const task of dailyTasks) {
          if (matchesDailyTrigger(now, { hour: task.hour, minute: task.minute })) {
            runTaskSafely(task.name, task.runner);
          }
        }
        for (const task of weeklyTasks) {
          if (matchesWeeklyTrigger(now, { weekday: task.weekday, hour: task.hour, minute: task.minute })) {
            runTaskSafely(task.name, task.runner);
          }
        }
      }, 60 * 1000);

      console.error(`${logPrefix} scheduler started`);
    },

    stop() {
      console.error(`${logPrefix} stopping scheduler...`);
      for (const task of intervalTasks) {
        if (task.intervalHandle) {
          clearInterval(task.intervalHandle);
          task.intervalHandle = undefined;
        }
      }
      if (dailyTickHandle) {
        clearInterval(dailyTickHandle);
        dailyTickHandle = undefined;
      }
      console.error(`${logPrefix} scheduler stopped`);
    },
  };
}
