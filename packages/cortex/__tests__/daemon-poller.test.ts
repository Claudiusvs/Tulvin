/**
 * Cortex ingest daemon: poller.
 *
 * Run with: bun test packages/cortex/__tests__/daemon-poller.test.ts
 *
 * The poller is exercised against a mock ZoteroClient (dependency-injected):
 * version initialization, incremental `since`, enqueueing, the periodic loop,
 * error propagation, and exponential-backoff recovery.
 */

import { describe, expect, test } from 'bun:test';
import { APIPoller, type ZoteroClient, type ZoteroItemsResult } from '../daemon/poller';
import { UpdateQueue } from '../daemon/queue';

/** A mock Zotero client that records calls and can be made to fail. */
class MockZoteroClient implements ZoteroClient {
  calls: Array<{ limit?: number; since?: number }> = [];
  result: ZoteroItemsResult = { items: [], libraryVersion: 0 };
  /** 1-indexed call numbers on which `items()` should throw. */
  failOnCalls = new Set<number>();
  /** 1-indexed call numbers on which `items()` should hang forever (never settle). */
  hangOnCalls = new Set<number>();

  async items(params: { limit?: number; since?: number }): Promise<ZoteroItemsResult> {
    this.calls.push({ ...params });
    if (this.failOnCalls.has(this.calls.length)) throw new Error('mock API error');
    if (this.hangOnCalls.has(this.calls.length)) return new Promise<never>(() => {}); // never settles
    return this.result;
  }
}

describe('APIPoller', () => {
  test('start() initializes the library version from the API', async () => {
    const client = new MockZoteroClient();
    client.result = { items: [], libraryVersion: 100 };
    const poller = new APIPoller({ queue: new UpdateQueue(), client, pollIntervalSeconds: 60 });
    await poller.start();
    expect(poller.getStatus().lastLibraryVersion).toBe(100);
    await poller.stop();
  });

  test('pollOnce enqueues found items and advances the library version', async () => {
    const client = new MockZoteroClient();
    client.result = {
      items: [{ data: { key: 'AAA' } }, { data: { key: 'BBB' } }],
      libraryVersion: 5,
    };
    const queue = new UpdateQueue();
    const poller = new APIPoller({ queue, client });
    await poller.pollOnce();
    const job = await queue.dequeue(50);
    expect(job?.itemKeys).toEqual(['AAA', 'BBB']);
    expect(job?.source).toBe('api_polling');
    expect(poller.getStatus().lastLibraryVersion).toBe(5);
  });

  test('uses the since parameter once a library version is known', async () => {
    const client = new MockZoteroClient();
    client.result = { items: [], libraryVersion: 5 };
    const poller = new APIPoller({ queue: new UpdateQueue(), client });
    await poller.pollOnce(); // call 1 — version 0, no `since`
    await poller.pollOnce(); // call 2 — version now 5, sends since=5
    expect(client.calls[0].since).toBeUndefined();
    expect(client.calls[1].since).toBe(5);
  });

  test('an empty result enqueues nothing', async () => {
    const client = new MockZoteroClient();
    client.result = { items: [], libraryVersion: 1 };
    const queue = new UpdateQueue();
    await new APIPoller({ queue, client }).pollOnce();
    expect(queue.isEmpty()).toBe(true);
  });

  test('the poll loop runs on its interval', async () => {
    const client = new MockZoteroClient();
    const poller = new APIPoller({ queue: new UpdateQueue(), client, pollIntervalSeconds: 0.02 });
    await poller.start();
    await Bun.sleep(120);
    await poller.stop();
    // 1 init call + several poll-loop calls
    expect(client.calls.length).toBeGreaterThanOrEqual(3);
  });

  test('pollOnce propagates API errors to the caller', async () => {
    const client = new MockZoteroClient();
    client.failOnCalls = new Set([1]);
    const poller = new APIPoller({ queue: new UpdateQueue(), client });
    await expect(poller.pollOnce()).rejects.toThrow(/mock API error/);
  });

  test('the loop backs off on an error, then recovers', async () => {
    const client = new MockZoteroClient();
    client.failOnCalls = new Set([2]); // init ok (call 1), first poll fails (call 2)
    const poller = new APIPoller({
      queue: new UpdateQueue(),
      client,
      pollIntervalSeconds: 0.02,
      backoffUnitMs: 5,
    });
    await poller.start();
    await Bun.sleep(200); // enough for the failure + backoff + a successful poll
    const status = poller.getStatus();
    await poller.stop();
    expect(status.consecutiveErrors).toBe(0); // recovered after the backoff
    expect(client.calls.length).toBeGreaterThanOrEqual(3); // init + failed + recovered
  });

  test('the per-cycle timeout is OFF by default (status reports 0)', () => {
    const poller = new APIPoller({ queue: new UpdateQueue(), client: new MockZoteroClient() });
    expect(poller.getStatus().pollCycleTimeoutMs).toBe(0);
  });

  test('a hung cycle is skipped (not hung) when the timeout is enabled', async () => {
    const client = new MockZoteroClient();
    client.hangOnCalls = new Set([2]); // init ok (call 1); first poll hangs forever (call 2)
    const poller = new APIPoller({
      queue: new UpdateQueue(),
      client,
      pollIntervalSeconds: 0.02,
      backoffUnitMs: 5,
      pollCycleTimeoutMs: 40, // tiny budget so the hung cycle is aborted promptly
    });
    expect(poller.getStatus().pollCycleTimeoutMs).toBe(40);
    await poller.start();
    // Without the guard call #2 would hang forever and freeze the loop. With it,
    // the cycle is aborted + skipped → backoff → call #3 recovers (returns).
    await Bun.sleep(250);
    const status = poller.getStatus();
    await poller.stop(); // must not hang — proves the loop kept moving
    expect(client.calls.length).toBeGreaterThanOrEqual(3); // init + hung+skipped + recovered
    expect(status.consecutiveErrors).toBe(0); // recovered after skipping the hung cycle
  });

  test('explicit config overrides the env flag', () => {
    const prev = process.env.CORTEX_POLL_TIMEOUT_MS;
    try {
      process.env.CORTEX_POLL_TIMEOUT_MS = '90000';
      // explicit 0 in config wins over the truthy env → guard stays OFF
      const off = new APIPoller({
        queue: new UpdateQueue(),
        client: new MockZoteroClient(),
        pollCycleTimeoutMs: 0,
      });
      expect(off.getStatus().pollCycleTimeoutMs).toBe(0);
      // no explicit config → reads the env flag
      const on = new APIPoller({ queue: new UpdateQueue(), client: new MockZoteroClient() });
      expect(on.getStatus().pollCycleTimeoutMs).toBe(90_000);
    } finally {
      if (prev === undefined) delete process.env.CORTEX_POLL_TIMEOUT_MS;
      else process.env.CORTEX_POLL_TIMEOUT_MS = prev;
    }
  });
});
