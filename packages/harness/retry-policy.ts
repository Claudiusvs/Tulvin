/**
 * retry-policy.ts — exponential backoff + jitter + circuit breaker.
 *
 * Purpose: scheduled tasks that call external services (APIs, databases,
 * local daemons) fail transiently — network blips, rate limits, timeouts.
 * Tight respawn loops (a process supervisor retrying immediately on any
 * exit) burn quota and amplify outages. This module provides:
 *
 *   - `isTransientError` — heuristic classifier (network/5xx/rate-limit =
 *     transient; TypeError/4xx/NotFound = terminal)
 *   - `computeBackoffMs` — exponential backoff with configurable jitter
 *   - `CircuitBreaker` — per-task persistent state: open after N consecutive
 *     failures, half-open after cooldown, closed on success
 *   - `runWithRetry` — composes the above into a single entry point
 *
 * Design notes:
 *   - Pure functions where possible (timing injectable for deterministic tests).
 *   - Breaker state is persisted to a file so a process restart during an
 *     outage does not reset the consecutive-failure count.
 *   - When uncertain whether an error is transient, treat it as terminal.
 *     Retrying real bugs wastes quota and delays the alert.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

// ─── types ────────────────────────────────────────────────────────────────────

export interface RetryPolicy {
  /** Maximum number of attempts (1 = no retry). */
  maxAttempts: number;
  /** Initial backoff delay in milliseconds. */
  initialDelayMs: number;
  /** Backoff cap in milliseconds. */
  maxDelayMs: number;
  /** Backoff multiplier (typically 2). */
  multiplier: number;
  /** "full" = uniform random in [0, computed]; "none" = exact. */
  jitter: 'full' | 'none';
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 4,
  initialDelayMs: 30_000,
  maxDelayMs: 600_000,
  multiplier: 2,
  jitter: 'full',
};

export interface RetryResult<T> {
  ok: true;
  value: T;
  attempts: number;
}

export interface RetryFailure {
  ok: false;
  attempts: number;
  lastError: unknown;
  reason: 'exhausted' | 'terminal' | 'circuit-open';
}

export type RetryOutcome<T> = RetryResult<T> | RetryFailure;

// ─── transient-error classification ───────────────────────────────────────────

/**
 * Heuristic: should this error trigger a retry?
 *
 * Transient: network errors, rate limits, timeouts, 5xx HTTP, process
 * killed (SIGTERM/SIGKILL), "unable to connect", certificate errors.
 *
 * Terminal: TypeError, SyntaxError, 4xx HTTP (not 429), "command not
 * found", "no such file", permission denied. When uncertain, return false
 * — surfacing real bugs immediately beats swallowing them.
 */
export function isTransientError(err: unknown): boolean {
  if (err instanceof TypeError) return false;
  if (err instanceof SyntaxError) return false;
  if (err instanceof RangeError) return false;
  if (err instanceof ReferenceError) return false;

  const msg = errorMessageOf(err).toLowerCase();
  if (!msg) return false;

  if (msg.includes('command not found')) return false;
  if (msg.includes('no such file or directory')) return false;
  if (msg.includes('permission denied')) return false;
  if (msg.includes('module not found')) return false;
  if (msg.includes('no module named')) return false;

  // 4xx (except 429 / 408) → terminal
  if (/\b4\d\d\b/.test(msg) && !msg.includes('429') && !msg.includes('408')) return false;

  // 5xx → transient
  if (/\b5\d\d\b/.test(msg)) return true;

  const transient = [
    'econnreset', 'econnrefused', 'etimedout', 'enetunreach', 'enotfound',
    'socket hang up', 'timeout', 'rate limit', 'rate_limit', '429', '5xx',
    'unable to connect', 'unable to reach', 'certificate_verification',
    'unknown_certificate_verification', 'cert',
    'session expired', 'sessionexpired', 'unavailable',
    'temporarily unavailable', 'eagain', 'overloaded',
    'service_unavailable', 'bad gateway', 'gateway timeout',
    'context deadline exceeded',
    'hook cancelled', 'exited 143', 'exited 137', 'sigterm', 'sigkill', 'killed',
  ];
  return transient.some(p => msg.includes(p));
}

function errorMessageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object') {
    const m = (err as { message?: unknown }).message;
    if (typeof m === 'string') return m;
    try { return JSON.stringify(err); } catch { return String(err); }
  }
  return String(err);
}

// ─── backoff ──────────────────────────────────────────────────────────────────

/**
 * Compute backoff delay for the n-th attempt (1-indexed).
 * Pure — accepts an injected RNG so tests are deterministic.
 */
export function computeBackoffMs(
  attempt: number,
  policy: RetryPolicy,
  rng: () => number = Math.random,
): number {
  if (attempt < 1) return 0;
  const exp = policy.initialDelayMs * Math.pow(policy.multiplier, attempt - 1);
  const capped = Math.min(exp, policy.maxDelayMs);
  return policy.jitter === 'none' ? capped : Math.floor(rng() * capped);
}

// ─── circuit breaker ──────────────────────────────────────────────────────────

export type BreakerState =
  | { status: 'closed'; consecutiveFailures: number }
  | { status: 'open'; openedAtMs: number; consecutiveFailures: number }
  | { status: 'half-open'; openedAtMs: number; consecutiveFailures: number };

export interface CircuitBreakerConfig {
  /** Open after this many consecutive failures. */
  threshold: number;
  /** Stay open for this long before allowing a trial attempt. */
  cooldownMs: number;
}

export const DEFAULT_BREAKER_CONFIG: CircuitBreakerConfig = {
  threshold: 5,
  cooldownMs: 60 * 60 * 1000, // 1 hour
};

export function decideBreakerAdmission(
  state: BreakerState,
  config: CircuitBreakerConfig,
  nowMs: number,
): { decision: { allow: boolean; reason?: 'open' }; nextState: BreakerState } {
  if (state.status === 'closed') return { decision: { allow: true }, nextState: state };
  if (state.status === 'open') {
    if (nowMs - state.openedAtMs >= config.cooldownMs) {
      return {
        decision: { allow: true },
        nextState: { status: 'half-open', openedAtMs: state.openedAtMs, consecutiveFailures: state.consecutiveFailures },
      };
    }
    return { decision: { allow: false, reason: 'open' }, nextState: state };
  }
  return { decision: { allow: true }, nextState: state };
}

export function recordBreakerSuccess(_state: BreakerState): BreakerState {
  return { status: 'closed', consecutiveFailures: 0 };
}

export function recordBreakerFailure(
  state: BreakerState,
  config: CircuitBreakerConfig,
  nowMs: number,
): BreakerState {
  const consecutive = state.consecutiveFailures + 1;
  if (consecutive >= config.threshold) {
    return { status: 'open', openedAtMs: nowMs, consecutiveFailures: consecutive };
  }
  return { status: 'closed', consecutiveFailures: consecutive };
}

export function loadBreakerState(stateFile: string): BreakerState {
  if (!fs.existsSync(stateFile)) return { status: 'closed', consecutiveFailures: 0 };
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (raw && typeof raw === 'object' && 'status' in raw) return raw as BreakerState;
  } catch { /* fall through */ }
  return { status: 'closed', consecutiveFailures: 0 };
}

export function saveBreakerState(stateFile: string, state: BreakerState): void {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
}

// ─── runWithRetry ─────────────────────────────────────────────────────────────

export interface RunWithRetryOptions<T> {
  name: string;
  fn: () => Promise<T>;
  policy?: RetryPolicy;
  breaker?: CircuitBreakerConfig;
  breakerStateFile?: string;
  log?: (level: 'info' | 'warn' | 'error', msg: string, extra?: object) => void;
  sleep?: (ms: number) => Promise<void>;
  rng?: () => number;
  now?: () => number;
  classifyTransient?: (err: unknown) => boolean;
}

const defaultSleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export async function runWithRetry<T>(opts: RunWithRetryOptions<T>): Promise<RetryOutcome<T>> {
  const {
    name, fn,
    policy = DEFAULT_RETRY_POLICY,
    breaker = DEFAULT_BREAKER_CONFIG,
    breakerStateFile,
    log = (level, msg, extra) => {
      const tag = level === 'error' ? '[ERROR]' : level === 'warn' ? '[WARN]' : '[INFO]';
      console.error(`[${name}] ${tag} ${msg}${extra ? ' ' + JSON.stringify(extra) : ''}`);
    },
    sleep = defaultSleep,
    rng = Math.random,
    now = Date.now,
    classifyTransient = isTransientError,
  } = opts;

  let breakerState: BreakerState = breakerStateFile
    ? loadBreakerState(breakerStateFile)
    : { status: 'closed', consecutiveFailures: 0 };

  const { decision, nextState } = decideBreakerAdmission(breakerState, breaker, now());
  breakerState = nextState;
  if (breakerStateFile) saveBreakerState(breakerStateFile, breakerState);

  if (!decision.allow) {
    log('warn', 'circuit breaker OPEN — skipping', {
      consecutiveFailures: breakerState.status !== 'closed' ? breakerState.consecutiveFailures : 0,
    });
    return { ok: false, attempts: 0, lastError: new Error('circuit-open'), reason: 'circuit-open' };
  }

  let lastError: unknown;
  for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
    try {
      const value = await fn();
      breakerState = recordBreakerSuccess(breakerState);
      if (breakerStateFile) saveBreakerState(breakerStateFile, breakerState);
      return { ok: true, value, attempts: attempt };
    } catch (err) {
      lastError = err;
      const transient = classifyTransient(err);
      const errMsg = errorMessageOf(err);
      log(transient ? 'warn' : 'error',
        `attempt ${attempt}/${policy.maxAttempts} failed (transient=${transient}): ${errMsg.slice(0, 200)}`);
      if (!transient) {
        breakerState = recordBreakerFailure(breakerState, breaker, now());
        if (breakerStateFile) saveBreakerState(breakerStateFile, breakerState);
        return { ok: false, attempts: attempt, lastError: err, reason: 'terminal' };
      }
      if (attempt < policy.maxAttempts) {
        const delay = computeBackoffMs(attempt, policy, rng);
        log('info', `backing off ${Math.round(delay / 1000)}s before retry`);
        await sleep(delay);
      }
    }
  }

  breakerState = recordBreakerFailure(breakerState, breaker, now());
  if (breakerStateFile) saveBreakerState(breakerStateFile, breakerState);
  return { ok: false, attempts: policy.maxAttempts, lastError, reason: 'exhausted' };
}
