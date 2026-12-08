/**
 * @tulvin/harness — autonomous runner + interactive session engine.
 *
 * Public exports:
 *
 * ## Scheduler
 * - `createScheduler(options)` — builds a scheduler with interval, daily, and
 *   weekly task support, failure isolation, boot-time catch-up, and persistent
 *   run tracking.
 *
 * ## Scheduler utilities (pure time matchers)
 * - `matchesDailyTrigger`, `matchesWeeklyTrigger`, `nextWeeklyFireTime`,
 *   `lastDailyFireTime`, `lastWeeklyFireTime`, `sameCalendarDay`,
 *   `sameCalendarWeek`, `formatLocalTime`
 *
 * ## Retry policy
 * - `runWithRetry(opts)` — exponential backoff + jitter + circuit breaker.
 * - `isTransientError`, `computeBackoffMs`, `DEFAULT_RETRY_POLICY`,
 *   `DEFAULT_BREAKER_CONFIG`, breaker state helpers.
 *
 * ## Finding store
 * - `createFindingStore(options)` — staging → findings / quarantine pipeline
 *   for structured Markdown findings with YAML frontmatter.
 * - `defaultValidator` — the built-in category/source/confidence/timestamp validator.
 *
 * ## Env loader
 * - `loadEnvFile(path, opts?)` — idempotent KEY=VALUE file loader for
 *   environments that don't source shell files (launchd, systemd, container entrypoints).
 */

// ── Scheduler ─────────────────────────────────────────────────────────────────

export { createScheduler } from './scheduler.js';
export type {
  SchedulerOptions,
  SchedulerHandle,
  TaskRegistrationOptions,
} from './scheduler.js';

// ── Scheduler utilities ───────────────────────────────────────────────────────

export {
  matchesDailyTrigger,
  matchesWeeklyTrigger,
  nextWeeklyFireTime,
  lastDailyFireTime,
  lastWeeklyFireTime,
  sameCalendarDay,
  sameCalendarWeek,
  formatLocalTime,
} from './scheduler-utils.js';
export type { DailyTrigger, WeeklyTrigger } from './scheduler-utils.js';

// ── Retry policy ──────────────────────────────────────────────────────────────

export {
  isTransientError,
  computeBackoffMs,
  runWithRetry,
  loadBreakerState,
  saveBreakerState,
  decideBreakerAdmission,
  recordBreakerSuccess,
  recordBreakerFailure,
  DEFAULT_RETRY_POLICY,
  DEFAULT_BREAKER_CONFIG,
} from './retry-policy.js';
export type {
  RetryPolicy,
  RetryOutcome,
  RetryResult,
  RetryFailure,
  RunWithRetryOptions,
  BreakerState,
  CircuitBreakerConfig,
} from './retry-policy.js';

// ── Finding store ─────────────────────────────────────────────────────────────

export { createFindingStore, defaultValidator } from './finding-store.js';
export type {
  FindingStoreOptions,
  FindingStoreHandle,
  WriteFindingOptions,
  FindingFrontmatter,
  ValidationResult,
} from './finding-store.js';

// ── Env loader ────────────────────────────────────────────────────────────────

export { loadEnvFile } from './env-loader.js';
export type { LoadEnvFileOptions } from './env-loader.js';
