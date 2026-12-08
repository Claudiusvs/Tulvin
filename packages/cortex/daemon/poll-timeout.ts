/**
 * Wall-clock bound for one Cortex poll cycle.
 *
 * The Web API client wraps each `fetch()` in `AbortSignal.timeout`, but that
 * only bounds the connection and headers. It does not cover the body read
 * (`res.json()`), the `Backoff` / `Retry-After` sleeps, or the sequence of
 * requests one cycle makes. A response body that stops streaming would
 * therefore hang the whole cycle, and because the poller runs inside the
 * Connectome server process, a hung cycle stalls ingest indefinitely.
 *
 * `withTimeout` races the cycle against a timer and rejects with a
 * `PollTimeoutError` instead of hanging. The caller logs and skips the cycle
 * (the normal error/backoff path). The abandoned work is not awaited; its late
 * settlement is observed and ignored.
 *
 * Off by default: `cortexPollTimeoutMs()` returns 0 (disabled) unless
 * `CORTEX_POLL_TIMEOUT_MS` is set. No native dependencies, so it is
 * unit-testable on a stock runtime.
 */

/** Thrown when a poll cycle exceeds its wall-clock budget. */
export class PollTimeoutError extends Error {
  readonly timeoutMs: number;
  constructor(timeoutMs: number) {
    super(`cortex poll cycle exceeded ${timeoutMs}ms hard timeout`);
    this.name = 'PollTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

/** True iff `e` is the timeout (vs. a genuine network/parse error). */
export function isPollTimeoutError(e: unknown): e is PollTimeoutError {
  return e instanceof PollTimeoutError || (e as { name?: string })?.name === 'PollTimeoutError';
}

/**
 * Bounds for the cycle timeout (60–120 s). `cortexPollTimeoutMs()` clamps
 * into this band so a mistyped env value (e.g. `5` ms, or `9_999_999` ms)
 * cannot silently defeat the guard
 * or wedge the loop. A value below the floor is raised to the floor; a value
 * above the ceiling is capped to the ceiling. Zero / unset / non-finite =
 * DISABLED (no clamp; the feature is off).
 */
export const POLL_TIMEOUT_FLOOR_MS = 60_000;
export const POLL_TIMEOUT_CEILING_MS = 120_000;
/** Default applied when the flag is truthy-but-non-numeric (e.g. "on"/"true"). */
export const POLL_TIMEOUT_DEFAULT_MS = 90_000;

/**
 * Resolve the configured cycle timeout in ms (0 = disabled), pure over an env
 * bag (defaults to `process.env`). Parsing rules:
 *   - unset / empty / "0" / "off" / "false" / "no"  → 0 (DISABLED — default)
 *   - "on" / "true" / "yes"                          → POLL_TIMEOUT_DEFAULT_MS
 *   - a positive number                              → clamped to [floor, ceiling]
 *   - anything else (garbage / negative / NaN)       → 0 (DISABLED, fail-safe)
 */
export function cortexPollTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  const raw = (env.CORTEX_POLL_TIMEOUT_MS ?? '').trim();
  if (raw === '') return 0;

  const lowered = raw.toLowerCase();
  if (lowered === 'off' || lowered === 'false' || lowered === 'no' || lowered === '0') return 0;
  if (lowered === 'on' || lowered === 'true' || lowered === 'yes') return POLL_TIMEOUT_DEFAULT_MS;

  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0; // garbage / negative → fail safe to OFF
  return clampPollTimeout(n);
}

/** Clamp a positive ms value into the advisory [floor, ceiling] band. */
export function clampPollTimeout(ms: number): number {
  if (ms < POLL_TIMEOUT_FLOOR_MS) return POLL_TIMEOUT_FLOOR_MS;
  if (ms > POLL_TIMEOUT_CEILING_MS) return POLL_TIMEOUT_CEILING_MS;
  return ms;
}

/**
 * A timer pair injectable for tests — defaults to real timers. Lets a test
 * fire the timeout deterministically without wall-clock sleeps.
 */
export interface TimeoutTimers {
  setTimeout: (cb: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

const REAL_TIMERS: TimeoutTimers = {
  setTimeout: (cb, ms) => setTimeout(cb, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/**
 * Race `work` against a `timeoutMs` wall-clock bound.
 *
 * - `timeoutMs <= 0` → the guard is DISABLED: `work` is awaited unchanged
 *   (the default, no-behaviour-change path).
 * - On success → resolves with `work`'s value and clears the timer.
 * - On `work` rejecting first → that rejection propagates (timer cleared).
 * - On the timer firing first → rejects with `PollTimeoutError`. `work` is
 *   ABANDONED, not awaited: a `.catch(onAbandoned)` swallows its eventual
 *   settlement so a stuck read can't pin the loop or surface as an unhandled
 *   rejection.
 *
 * Pure w.r.t. side effects beyond the injected timers; no native deps.
 *
 * @param work          the in-flight cycle (e.g. `checkForUpdates()`)
 * @param timeoutMs     wall-clock budget; <=0 disables
 * @param onAbandoned   optional sink for a late settlement of an abandoned work
 * @param timers        injectable timer pair (tests)
 */
export async function withTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  onAbandoned?: (result: { value?: T; error?: unknown }) => void,
  timers: TimeoutTimers = REAL_TIMERS,
): Promise<T> {
  if (!(timeoutMs > 0)) return work;

  let handle: unknown;
  let settled = false;

  const timeout = new Promise<never>((_resolve, reject) => {
    handle = timers.setTimeout(() => {
      if (settled) return;
      settled = true;
      // Attach a sink to the abandoned work so its eventual settlement is
      // observed (never an unhandled rejection) but does NOT delay us.
      work.then(
        (value) => onAbandoned?.({ value }),
        (error) => onAbandoned?.({ error }),
      );
      reject(new PollTimeoutError(timeoutMs));
    }, timeoutMs);
  });

  try {
    const value = await Promise.race([work, timeout]);
    if (!settled) {
      settled = true;
      timers.clearTimeout(handle);
    }
    return value;
  } catch (e) {
    if (!settled) {
      settled = true;
      timers.clearTimeout(handle);
    }
    throw e;
  }
}
