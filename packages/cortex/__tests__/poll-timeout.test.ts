/**
 * Cortex poll-cycle hard timeout. Pure logic, no native deps: env-flag parsing + the
 * `withTimeout` race. A controllable fake timer makes the timeout fire
 * deterministically with no wall-clock sleeps.
 *
 * Run with: bun test packages/cortex/__tests__/poll-timeout.test.ts
 */

import { describe, expect, test } from 'bun:test';
import {
  PollTimeoutError,
  POLL_TIMEOUT_CEILING_MS,
  POLL_TIMEOUT_DEFAULT_MS,
  POLL_TIMEOUT_FLOOR_MS,
  clampPollTimeout,
  cortexPollTimeoutMs,
  isPollTimeoutError,
  withTimeout,
  type TimeoutTimers,
} from '../daemon/poll-timeout';

/** A timer pair whose pending callback can be fired on demand. */
function fakeTimers(): TimeoutTimers & { fire: () => void; pending: () => boolean } {
  let cb: (() => void) | null = null;
  return {
    setTimeout(fn) {
      cb = fn;
      return 1;
    },
    clearTimeout() {
      cb = null;
    },
    fire() {
      const f = cb;
      cb = null;
      f?.();
    },
    pending() {
      return cb !== null;
    },
  };
}

describe('cortexPollTimeoutMs — flag parsing (DEFAULT OFF)', () => {
  test('unset → 0 (disabled, no behaviour change)', () => {
    expect(cortexPollTimeoutMs({})).toBe(0);
    expect(cortexPollTimeoutMs({ CORTEX_POLL_TIMEOUT_MS: '' })).toBe(0);
    expect(cortexPollTimeoutMs({ CORTEX_POLL_TIMEOUT_MS: '   ' })).toBe(0);
  });

  test('explicit off-words → 0', () => {
    for (const v of ['0', 'off', 'OFF', 'false', 'No']) {
      expect(cortexPollTimeoutMs({ CORTEX_POLL_TIMEOUT_MS: v })).toBe(0);
    }
  });

  test('truthy words → the default 90s', () => {
    for (const v of ['on', 'true', 'YES']) {
      expect(cortexPollTimeoutMs({ CORTEX_POLL_TIMEOUT_MS: v })).toBe(
        POLL_TIMEOUT_DEFAULT_MS,
      );
    }
  });

  test('a positive number in band is used as-is', () => {
    expect(cortexPollTimeoutMs({ CORTEX_POLL_TIMEOUT_MS: '90000' })).toBe(90_000);
    expect(cortexPollTimeoutMs({ CORTEX_POLL_TIMEOUT_MS: '75000' })).toBe(75_000);
  });

  test('out-of-band numbers are clamped to [floor, ceiling]', () => {
    expect(cortexPollTimeoutMs({ CORTEX_POLL_TIMEOUT_MS: '5' })).toBe(
      POLL_TIMEOUT_FLOOR_MS,
    );
    expect(cortexPollTimeoutMs({ CORTEX_POLL_TIMEOUT_MS: '9999999' })).toBe(
      POLL_TIMEOUT_CEILING_MS,
    );
  });

  test('garbage / negative / NaN → 0 (fail-safe OFF)', () => {
    for (const v of ['banana', '-1', '-60000', 'NaN', '1e', '12px']) {
      expect(cortexPollTimeoutMs({ CORTEX_POLL_TIMEOUT_MS: v })).toBe(0);
    }
  });

  test('clampPollTimeout band edges', () => {
    expect(clampPollTimeout(POLL_TIMEOUT_FLOOR_MS)).toBe(POLL_TIMEOUT_FLOOR_MS);
    expect(clampPollTimeout(POLL_TIMEOUT_CEILING_MS)).toBe(POLL_TIMEOUT_CEILING_MS);
    expect(clampPollTimeout(POLL_TIMEOUT_FLOOR_MS - 1)).toBe(POLL_TIMEOUT_FLOOR_MS);
    expect(clampPollTimeout(POLL_TIMEOUT_CEILING_MS + 1)).toBe(POLL_TIMEOUT_CEILING_MS);
  });
});

describe('isPollTimeoutError', () => {
  test('true for a PollTimeoutError, false for a plain Error', () => {
    expect(isPollTimeoutError(new PollTimeoutError(90_000))).toBe(true);
    expect(isPollTimeoutError(new Error('Unexpected end of JSON input'))).toBe(false);
    expect(isPollTimeoutError(undefined)).toBe(false);
    expect(isPollTimeoutError(null)).toBe(false);
  });

  test('true for a duck-typed object with name PollTimeoutError (cross-realm)', () => {
    expect(isPollTimeoutError({ name: 'PollTimeoutError', message: 'x' })).toBe(true);
  });

  test('PollTimeoutError carries the budget', () => {
    expect(new PollTimeoutError(90_000).timeoutMs).toBe(90_000);
  });
});

describe('withTimeout — race semantics', () => {
  test('timeoutMs<=0 → DISABLED: awaits work unchanged (no timer)', async () => {
    const timers = fakeTimers();
    await expect(withTimeout(Promise.resolve('ok'), 0, undefined, timers)).resolves.toBe('ok');
    expect(timers.pending()).toBe(false);
    await expect(withTimeout(Promise.resolve('ok'), -5, undefined, timers)).resolves.toBe('ok');
  });

  test('work resolving first wins and the timer is cleared', async () => {
    const timers = fakeTimers();
    const value = await withTimeout(Promise.resolve(42), 90_000, undefined, timers);
    expect(value).toBe(42);
    expect(timers.pending()).toBe(false); // cleared, not left pending
  });

  test('work rejecting first propagates the real error (not a timeout)', async () => {
    const timers = fakeTimers();
    const boom = Promise.reject(new Error('Unexpected end of JSON input'));
    await expect(withTimeout(boom, 90_000, undefined, timers)).rejects.toThrow(
      /Unexpected end of JSON input/,
    );
  });

  test('timer firing first rejects with PollTimeoutError (the skip path)', async () => {
    const timers = fakeTimers();
    // A promise that never settles — the real-world stuck body read.
    const stuck = new Promise<string>(() => {});
    const p = withTimeout(stuck, 90_000, undefined, timers);
    expect(timers.pending()).toBe(true);
    timers.fire(); // simulate the 90s elapsing
    await expect(p).rejects.toBeInstanceOf(PollTimeoutError);
    await expect(p).rejects.toThrow(/exceeded 90000ms/);
  });

  test('a work that settles AFTER the timeout is routed to onAbandoned, not the caller', async () => {
    const timers = fakeTimers();
    let resolveWork!: (v: string) => void;
    const work = new Promise<string>((res) => {
      resolveWork = res;
    });
    const abandoned: Array<{ value?: string; error?: unknown }> = [];
    const p = withTimeout(work, 90_000, (r) => abandoned.push(r), timers);

    timers.fire(); // timeout wins
    await expect(p).rejects.toBeInstanceOf(PollTimeoutError);

    // The abandoned work later resolves — observed by the sink, never re-thrown.
    resolveWork('late');
    await Promise.resolve(); // let the .then microtask run
    await Promise.resolve();
    expect(abandoned).toEqual([{ value: 'late' }]);
  });

  test('an abandoned work that later REJECTS is observed (no unhandled rejection)', async () => {
    const timers = fakeTimers();
    let rejectWork!: (e: unknown) => void;
    const work = new Promise<string>((_res, rej) => {
      rejectWork = rej;
    });
    const abandoned: Array<{ value?: string; error?: unknown }> = [];
    const p = withTimeout(work, 90_000, (r) => abandoned.push(r), timers);

    timers.fire();
    await expect(p).rejects.toBeInstanceOf(PollTimeoutError);

    rejectWork(new Error('late failure'));
    await Promise.resolve();
    await Promise.resolve();
    expect(abandoned).toHaveLength(1);
    expect((abandoned[0].error as Error).message).toBe('late failure');
  });

  test('onAbandoned is NOT called when work wins the race', async () => {
    const timers = fakeTimers();
    const abandoned: unknown[] = [];
    await withTimeout(Promise.resolve('fast'), 90_000, (r) => abandoned.push(r), timers);
    await Promise.resolve();
    expect(abandoned).toHaveLength(0);
  });
});
