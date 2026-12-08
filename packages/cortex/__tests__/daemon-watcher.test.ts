/**
 * Cortex ingest daemon: file watcher.
 *
 * Run with: bun test packages/cortex/__tests__/daemon-watcher.test.ts
 *
 * Exercises the real `fs.watch`: a modification to zotero.sqlite enqueues a
 * `_file_watcher_scan` job after the debounce; rapid modifications collapse
 * into a single trigger.
 */

import { describe, expect, test, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileWatcher, FILE_WATCHER_SCAN } from '../daemon/watcher';
import { UpdateQueue } from '../daemon/queue';

const watchers: FileWatcher[] = [];
const dirs: string[] = [];

function setup(debounceSeconds = 0.05) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-watcher-'));
  dirs.push(dir);
  const dbPath = join(dir, 'zotero.sqlite');
  writeFileSync(dbPath, 'initial');
  const queue = new UpdateQueue();
  const watcher = new FileWatcher({ dbPath, queue, debounceSeconds });
  watchers.push(watcher);
  return { dir, dbPath, queue, watcher };
}

afterEach(() => {
  for (const w of watchers.splice(0)) w.stop();
  for (const d of dirs.splice(0)) {
    try { rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

describe('FileWatcher', () => {
  test('throws if the database file does not exist', () => {
    expect(
      () => new FileWatcher({ dbPath: '/no/such/dir/zotero.sqlite', queue: new UpdateQueue() }),
    ).toThrow(/not found/);
  });

  test('a modification enqueues a _file_watcher_scan job after the debounce', async () => {
    const { dbPath, queue, watcher } = setup(0.05);
    watcher.start();
    writeFileSync(dbPath, `modified-${Date.now()}`);
    // Generous budget: fs.watch (FSEvents) delivery latency on macOS can
    // spike under full-suite CPU load — a tight 2s budget flakes.
    const job = await queue.dequeue(5000);
    expect(job?.itemKeys).toEqual([FILE_WATCHER_SCAN]);
    expect(job?.source).toBe('file_watcher');
  });

  test('rapid modifications collapse into a single trigger (debounce)', async () => {
    const { dbPath, queue, watcher } = setup(0.1);
    watcher.start();
    for (let i = 0; i < 5; i++) {
      writeFileSync(dbPath, `m${i}-${Date.now()}`);
      await Bun.sleep(10);
    }
    await Bun.sleep(350); // well past the 100ms debounce
    const s = queue.getStats();
    expect(s.totalEnqueued).toBe(1); // exactly one trigger…
    expect(s.totalDeduped).toBe(0); // …not several separate ones
  });

  test('getStatus reflects running state + last trigger', async () => {
    const { dbPath, queue, watcher } = setup(0.05);
    expect(watcher.getStatus().running).toBe(false);
    watcher.start();
    expect(watcher.getStatus().running).toBe(true);
    writeFileSync(dbPath, `x-${Date.now()}`);
    await queue.dequeue(5000); // generous — see note above re: fs.watch latency
    expect(watcher.getStatus().lastTrigger).not.toBeNull();
  });

  test('stop cancels a pending (debouncing) trigger', async () => {
    const { dbPath, queue, watcher } = setup(0.2);
    watcher.start();
    writeFileSync(dbPath, `pending-${Date.now()}`);
    await Bun.sleep(40); // within the 200ms debounce window
    watcher.stop();
    await Bun.sleep(350); // past when the trigger would have fired
    expect(queue.isEmpty()).toBe(true);
  });
});
