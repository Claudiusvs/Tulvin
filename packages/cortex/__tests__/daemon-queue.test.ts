/**
 * Cortex ingest daemon: update queue.
 *
 * Run with: bun test packages/cortex/__tests__/daemon-queue.test.ts
 *
 * Covers dedup-within-window, dedup-window expiry, async dequeue (buffered +
 * waiting), timeout, stats, and clear. A clock is injected for deterministic
 * window tests.
 */

import { describe, expect, test } from 'bun:test';
import { UpdateQueue } from '../daemon/queue';

/** A mutable injectable clock. */
function clock(start = 0) {
  const c = { t: start };
  return { now: () => c.t, advance: (ms: number) => { c.t += ms; }, set: (ms: number) => { c.t = ms; } };
}

describe('UpdateQueue — enqueue / dequeue', () => {
  test('enqueues new items and dequeues them as one job', async () => {
    const q = new UpdateQueue();
    expect(q.enqueue(['A', 'B'], 'manual')).toBe(2);
    const job = await q.dequeue(50);
    expect(job?.itemKeys).toEqual(['A', 'B']);
    expect(job?.source).toBe('manual');
    expect(job?.extractFulltext).toBe(true);
  });

  test('dequeue resolves null on timeout when empty', async () => {
    const q = new UpdateQueue();
    expect(await q.dequeue(30)).toBeNull();
  });

  test('dequeue waiting before enqueue still receives the job', async () => {
    const q = new UpdateQueue();
    const pending = q.dequeue(500); // no job yet — registers a waiter
    q.enqueue(['X'], 'api_polling');
    const job = await pending;
    expect(job?.itemKeys).toEqual(['X']);
  });

  test('extractFulltext flag is carried through', async () => {
    const q = new UpdateQueue();
    q.enqueue(['A'], 'manual', false);
    expect((await q.dequeue(50))?.extractFulltext).toBe(false);
  });
});

describe('UpdateQueue — deduplication', () => {
  test('a key seen again within the window is deduped', () => {
    const c = clock();
    const q = new UpdateQueue({ dedupWindowSeconds: 60, now: c.now });
    expect(q.enqueue(['A', 'B'], 'file_watcher')).toBe(2);
    c.advance(1000); // 1s later — within the 60s window
    expect(q.enqueue(['B', 'C'], 'api_polling')).toBe(1); // B deduped, C new
  });

  test('a key re-seen after the window expires is NOT deduped', () => {
    const c = clock();
    const q = new UpdateQueue({ dedupWindowSeconds: 60, now: c.now });
    expect(q.enqueue(['A'], 'file_watcher')).toBe(1);
    c.advance(61_000); // past the 60s window
    expect(q.enqueue(['A'], 'file_watcher')).toBe(1); // re-enqueued
  });

  test('an all-duplicate enqueue produces no additional job', async () => {
    const c = clock();
    const q = new UpdateQueue({ dedupWindowSeconds: 60, now: c.now });
    q.enqueue(['A'], 'manual'); // job 1
    c.advance(500);
    expect(q.enqueue(['A'], 'manual')).toBe(0); // A deduped — no job 2
    expect(q.getStats().queueSize).toBe(1); // only the first job is buffered
    await q.dequeue(50);
    expect(q.isEmpty()).toBe(true); // and it was the only one
  });
});

describe('UpdateQueue — stats + clear', () => {
  test('stats track enqueued / deduped / by-source', () => {
    const c = clock();
    const q = new UpdateQueue({ dedupWindowSeconds: 60, now: c.now });
    q.enqueue(['A', 'B'], 'file_watcher');
    c.advance(1000);
    q.enqueue(['B', 'C'], 'api_polling'); // B deduped
    const s = q.getStats();
    expect(s.totalEnqueued).toBe(3); // A, B, C
    expect(s.totalDeduped).toBe(1); // B
    expect(s.bySource.file_watcher).toBe(2);
    expect(s.bySource.api_polling).toBe(1);
    expect(s.queueSize).toBe(2);
  });

  test('stats track processed items on dequeue', async () => {
    const q = new UpdateQueue();
    q.enqueue(['A', 'B', 'C'], 'manual');
    await q.dequeue(50);
    expect(q.getStats().totalProcessed).toBe(3);
  });

  test('clear empties the queue and resets dedup memory', async () => {
    const c = clock();
    const q = new UpdateQueue({ dedupWindowSeconds: 60, now: c.now });
    q.enqueue(['A'], 'manual');
    q.clear();
    expect(q.isEmpty()).toBe(true);
    // A is forgotten — re-enqueue succeeds within what was the window
    c.advance(500);
    expect(q.enqueue(['A'], 'manual')).toBe(1);
  });

  test('clear releases a pending waiter with null', async () => {
    const q = new UpdateQueue();
    const pending = q.dequeue(5000);
    q.clear();
    expect(await pending).toBeNull();
  });
});
