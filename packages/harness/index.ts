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
 *
 * ## Handoff inbox
 * - `createRequest`, `listRequests`, `findRequest`, `readRequest`,
 *   `transitionRequest`, `claimRequest`, `releaseClaim`, `acknowledgeRequest`:
 *   the file contract between interactive sessions and the autonomous harness.
 *
 * ## Frontmatter
 * - `parseFrontmatter`, `serializeFrontmatter`, `frontmatterField`: flat
 *   YAML frontmatter shared by findings, inbox requests, briefs and reports.
 *
 * Starter stations live in `examples/` and the long-running entry point in
 * `serve.ts`; import them by path (`@harness/examples/...`).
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

// ── Handoff inbox ─────────────────────────────────────────────────────────────

export {
  INBOX_STATUSES,
  INBOX_PRIORITIES,
  INBOX_TRANSITIONS,
  createRequest,
  readRequest,
  listRequests,
  findRequest,
  parseRequest,
  serializeRequest,
  canTransition,
  transitionRequest,
  acknowledgeRequest,
  claimRequest,
  releaseClaim,
  compareRequests,
  slugify,
} from './inbox.js';
export type {
  InboxStatus,
  InboxPriority,
  InboxRequest,
  NewInboxRequest,
  ListRequestsOptions,
} from './inbox.js';

// ── Frontmatter ───────────────────────────────────────────────────────────────

export {
  parseFrontmatter,
  serializeFrontmatter,
  frontmatterField,
  firstHeading,
  firstSentence,
} from './frontmatter.js';
export type { FrontmatterDocument } from './frontmatter.js';
