/**
 * Cortex async-task manager.
 *
 * Run with: bun test packages/cortex/__tests__/async-tasks.test.ts
 *
 * Covers the task lifecycle (pending → running → completed/failed), progress
 * updates, results retrieval, interrupted-task recovery, cleanup, and stats.
 */

import { describe, expect, test } from 'bun:test';
import { AsyncTaskManager } from '../tools/async-tasks';

describe('AsyncTaskManager — lifecycle', () => {
  test('createTask yields a pending task', () => {
    const m = new AsyncTaskManager();
    const id = m.createTask({ query: 'memory consolidation', taskType: 'search', limit: 5 });
    const t = m.getTask(id);
    expect(t?.status).toBe('pending');
    expect(t?.taskType).toBe('search');
    expect(t?.query).toBe('memory consolidation');
    expect(t?.limit).toBe(5);
    expect(t?.progress).toBe(0);
    m.close();
  });

  test('startTask moves pending → running, and only once', () => {
    const m = new AsyncTaskManager();
    const id = m.createTask({ query: 'q' });
    expect(m.startTask(id)).toBe(true);
    expect(m.getTask(id)?.status).toBe('running');
    expect(m.startTask(id)).toBe(false); // already running
    expect(m.startTask('no-such-task')).toBe(false);
    m.close();
  });

  test('updateProgress updates a running task', () => {
    const m = new AsyncTaskManager();
    const id = m.createTask({ query: 'q' });
    m.startTask(id);
    m.updateProgress(id, 42, 'halfway');
    const t = m.getTask(id);
    expect(t?.progress).toBe(42);
    expect(t?.progressMessage).toBe('halfway');
    m.close();
  });

  test('updateProgress clamps to 0–100', () => {
    const m = new AsyncTaskManager();
    const id = m.createTask({ query: 'q' });
    m.startTask(id);
    m.updateProgress(id, 999, 'over');
    expect(m.getTask(id)?.progress).toBe(100);
    m.close();
  });

  test('completeTask stores results, retrievable via getTaskResults', () => {
    const m = new AsyncTaskManager();
    const id = m.createTask({ query: 'q' });
    m.startTask(id);
    m.completeTask(id, { hits: ['a', 'b'], count: 2 });
    const t = m.getTask(id);
    expect(t?.status).toBe('completed');
    expect(t?.progress).toBe(100);
    expect(m.getTaskResults(id)).toEqual({ hits: ['a', 'b'], count: 2 });
    m.close();
  });

  test('getTaskResults is null until the task is completed', () => {
    const m = new AsyncTaskManager();
    const id = m.createTask({ query: 'q' });
    expect(m.getTaskResults(id)).toBeNull(); // pending
    m.startTask(id);
    expect(m.getTaskResults(id)).toBeNull(); // running
    m.completeTask(id, { ok: true });
    expect(m.getTaskResults(id)).toEqual({ ok: true });
    m.close();
  });

  test('failTask records the error', () => {
    const m = new AsyncTaskManager();
    const id = m.createTask({ query: 'q' });
    m.startTask(id);
    m.failTask(id, 'embedding service unreachable');
    const t = m.getTask(id);
    expect(t?.status).toBe('failed');
    expect(t?.error).toBe('embedding service unreachable');
    m.close();
  });

  test('getTask returns null for an unknown id', () => {
    const m = new AsyncTaskManager();
    expect(m.getTask('nope')).toBeNull();
    m.close();
  });

  test('extraParams round-trip as JSON', () => {
    const m = new AsyncTaskManager();
    const id = m.createTask({ query: 'q', extraParams: { mode: 'comprehensive', depth: 3 } });
    expect(m.getTask(id)?.extraParams).toEqual({ mode: 'comprehensive', depth: 3 });
    m.close();
  });
});

describe('AsyncTaskManager — queries + maintenance', () => {
  test('getRunningTasks / getPendingTasks', () => {
    const m = new AsyncTaskManager();
    const a = m.createTask({ query: 'a' });
    m.createTask({ query: 'b' });
    m.startTask(a);
    expect(m.getRunningTasks().map((t) => t.taskId)).toEqual([a]);
    expect(m.getPendingTasks()).toHaveLength(1);
    m.close();
  });

  test('failInterruptedTasks fails any leftover running task', () => {
    const m = new AsyncTaskManager();
    const a = m.createTask({ query: 'a' });
    const b = m.createTask({ query: 'b' });
    m.startTask(a);
    m.startTask(b);
    expect(m.failInterruptedTasks()).toBe(2);
    expect(m.getTask(a)?.status).toBe('failed');
    expect(m.getTask(a)?.error).toMatch(/interrupted/);
    expect(m.getRunningTasks()).toHaveLength(0);
    m.close();
  });

  test('getStats counts tasks by status', () => {
    const m = new AsyncTaskManager();
    const a = m.createTask({ query: 'a' });
    const b = m.createTask({ query: 'b' });
    m.createTask({ query: 'c' });
    m.startTask(a);
    m.startTask(b);
    m.completeTask(b, {});
    const s = m.getStats();
    expect(s.total).toBe(3);
    expect(s.pending).toBe(1);
    expect(s.running).toBe(1);
    expect(s.completed).toBe(1);
    expect(s.failed).toBe(0);
    m.close();
  });

  test('getStats on an empty store', () => {
    const m = new AsyncTaskManager();
    expect(m.getStats().total).toBe(0);
    m.close();
  });

  test('cleanupOldTasks deletes nothing when all tasks are fresh', () => {
    const m = new AsyncTaskManager();
    m.createTask({ query: 'fresh' });
    expect(m.cleanupOldTasks(1)).toBe(0);
    expect(m.cleanupOldTasks(-1)).toBe(1); // negative age → cutoff in the future → all match
    m.close();
  });
});
