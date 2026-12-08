/**
 * scheduler.test.ts — Tests for the harness scheduler engine.
 *
 * Run with: bun test packages/harness/__tests__/scheduler.test.ts
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

import { createScheduler } from '../scheduler.js';
import {
  matchesDailyTrigger,
  matchesWeeklyTrigger,
  sameCalendarDay,
  sameCalendarWeek,
  nextWeeklyFireTime,
  lastDailyFireTime,
  lastWeeklyFireTime,
  formatLocalTime,
} from '../scheduler-utils.js';

const TEST_DIR = path.join(os.tmpdir(), `harness-scheduler-test-${Date.now()}`);
const STATE_FILE = path.join(TEST_DIR, 'task-runs.json');

function setup() {
  fs.mkdirSync(TEST_DIR, { recursive: true });
}

function teardown() {
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
}

beforeEach(setup);
afterEach(teardown);

// ── scheduler-utils ──────────────────────────────────────────────────────────

describe('matchesDailyTrigger', () => {
  test('returns true at the exact trigger time', () => {
    const now = new Date('2026-01-15T07:00:00');
    expect(matchesDailyTrigger(now, { hour: 7, minute: 0 })).toBe(true);
  });

  test('returns false one minute after trigger time', () => {
    const now = new Date('2026-01-15T07:01:00');
    expect(matchesDailyTrigger(now, { hour: 7, minute: 0 })).toBe(false);
  });

  test('returns false one hour before trigger time', () => {
    const now = new Date('2026-01-15T06:00:00');
    expect(matchesDailyTrigger(now, { hour: 7, minute: 0 })).toBe(false);
  });

  test('matches at minute level (not seconds)', () => {
    const now = new Date('2026-01-15T07:00:45');
    expect(matchesDailyTrigger(now, { hour: 7, minute: 0 })).toBe(true);
  });
});

describe('matchesWeeklyTrigger', () => {
  test('returns true on the correct weekday and time', () => {
    // 2026-01-11 is a Sunday (weekday 0)
    const now = new Date('2026-01-11T04:00:00');
    expect(matchesWeeklyTrigger(now, { weekday: 0, hour: 4, minute: 0 })).toBe(true);
  });

  test('returns false on wrong weekday', () => {
    // 2026-01-12 is Monday (weekday 1)
    const now = new Date('2026-01-12T04:00:00');
    expect(matchesWeeklyTrigger(now, { weekday: 0, hour: 4, minute: 0 })).toBe(false);
  });

  test('returns false at wrong time on correct weekday', () => {
    const now = new Date('2026-01-11T04:01:00');
    expect(matchesWeeklyTrigger(now, { weekday: 0, hour: 4, minute: 0 })).toBe(false);
  });
});

describe('sameCalendarDay', () => {
  test('true for same calendar day', () => {
    const a = new Date('2026-05-10T08:00:00');
    const b = new Date('2026-05-10T23:59:59');
    expect(sameCalendarDay(a, b)).toBe(true);
  });

  test('false for different days', () => {
    const a = new Date('2026-05-10T23:59:59');
    const b = new Date('2026-05-11T00:00:01');
    expect(sameCalendarDay(a, b)).toBe(false);
  });
});

describe('sameCalendarWeek', () => {
  test('true for dates in the same Sun–Sat week', () => {
    // Week of 2026-01-11 (Sunday) to 2026-01-17 (Saturday)
    const a = new Date('2026-01-11T00:00:00'); // Sunday
    const b = new Date('2026-01-17T23:59:59'); // Saturday
    expect(sameCalendarWeek(a, b)).toBe(true);
  });

  test('false for dates in adjacent weeks', () => {
    const a = new Date('2026-01-10T23:59:59'); // Saturday of prev week
    const b = new Date('2026-01-11T00:00:01'); // Sunday of next week
    expect(sameCalendarWeek(a, b)).toBe(false);
  });
});

describe('nextWeeklyFireTime', () => {
  test('returns next Sunday 04:00 when today is Monday', () => {
    // 2026-01-12 is Monday
    const now = new Date('2026-01-12T10:00:00');
    const next = nextWeeklyFireTime(now, { weekday: 0, hour: 4, minute: 0 });
    // Next Sunday is 2026-01-18
    expect(next.getDate()).toBe(18);
    expect(next.getHours()).toBe(4);
    expect(next.getMinutes()).toBe(0);
  });

  test('returns next week when today is the trigger day but time has passed', () => {
    // 2026-01-11 is Sunday, trigger at 04:00, now is 10:00
    const now = new Date('2026-01-11T10:00:00');
    const next = nextWeeklyFireTime(now, { weekday: 0, hour: 4, minute: 0 });
    // Next Sunday is 2026-01-18
    expect(next.getDate()).toBe(18);
  });
});

describe('lastDailyFireTime', () => {
  test('returns today if trigger has passed', () => {
    const now = new Date('2026-01-15T10:00:00');
    const last = lastDailyFireTime(now, { hour: 7, minute: 0 });
    expect(last.getDate()).toBe(15);
    expect(last.getHours()).toBe(7);
  });

  test('returns yesterday if trigger has not yet passed today', () => {
    const now = new Date('2026-01-15T06:00:00');
    const last = lastDailyFireTime(now, { hour: 7, minute: 0 });
    expect(last.getDate()).toBe(14);
    expect(last.getHours()).toBe(7);
  });
});

describe('lastWeeklyFireTime', () => {
  test('returns last Sunday if today is Monday', () => {
    const now = new Date('2026-01-12T10:00:00'); // Monday
    const last = lastWeeklyFireTime(now, { weekday: 0, hour: 4, minute: 0 });
    expect(last.getDate()).toBe(11); // Last Sunday
  });
});

describe('formatLocalTime', () => {
  test('returns a formatted string with day name', () => {
    const d = new Date('2026-01-11T04:30:00'); // Sunday
    const s = formatLocalTime(d);
    expect(s).toContain('2026-01-11');
    expect(s).toContain('04:30');
    expect(s).toContain('Sun');
  });
});

// ── createScheduler ──────────────────────────────────────────────────────────

describe('createScheduler — registration', () => {
  test('registerIntervalTask does not throw', () => {
    const s = createScheduler({ stateFile: STATE_FILE });
    expect(() => s.registerIntervalTask('test', 5, async () => {})).not.toThrow();
  });

  test('registerDailyTask does not throw', () => {
    const s = createScheduler({ stateFile: STATE_FILE });
    expect(() => s.registerDailyTask('test', 7, 0, async () => {})).not.toThrow();
  });

  test('registerWeeklyTask does not throw', () => {
    const s = createScheduler({ stateFile: STATE_FILE });
    expect(() => s.registerWeeklyTask('test', 0, 4, 0, async () => {})).not.toThrow();
  });
});

describe('createScheduler — start/stop', () => {
  test('stop() after start() does not throw', () => {
    const s = createScheduler({ stateFile: STATE_FILE });
    s.start();
    expect(() => s.stop()).not.toThrow();
  });

  test('interval task fires on start', async () => {
    let count = 0;
    const s = createScheduler({ stateFile: STATE_FILE });
    s.registerIntervalTask('counter', 999, async () => { count++; });
    s.start();
    // Give the synchronous kick a tick to run
    await new Promise(r => setTimeout(r, 50));
    s.stop();
    expect(count).toBeGreaterThanOrEqual(1);
  });

  test('stop() prevents further interval firings', async () => {
    let count = 0;
    const s = createScheduler({ stateFile: STATE_FILE, logPrefix: '[test]' });
    s.registerIntervalTask('counter', 0.01, async () => { count++; }); // 600ms
    s.start();
    await new Promise(r => setTimeout(r, 300));
    s.stop();
    const countAtStop = count;
    await new Promise(r => setTimeout(r, 700));
    // No new fires after stop
    expect(count).toBe(countAtStop);
  });
});

describe('createScheduler — run state persistence', () => {
  test('markTaskRun persists to stateFile', async () => {
    let count = 0;
    const s = createScheduler({ stateFile: STATE_FILE });
    s.registerIntervalTask('persist-test', 999, async () => { count++; });
    s.start();
    await new Promise(r => setTimeout(r, 100));
    s.stop();

    expect(fs.existsSync(STATE_FILE)).toBe(true);
    const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    expect(data['persist-test']).toBeDefined();
    expect(new Date(data['persist-test']).getTime()).toBeGreaterThan(0);
  });
});

describe('createScheduler — task failure isolation', () => {
  test('a throwing task does not prevent other tasks from running', async () => {
    let goodCount = 0;
    const s = createScheduler({ stateFile: STATE_FILE });
    s.registerIntervalTask('bad-task', 999, async () => {
      throw new Error('intentional error in test');
    });
    s.registerIntervalTask('good-task', 999, async () => { goodCount++; });
    s.start();
    await new Promise(r => setTimeout(r, 100));
    s.stop();
    expect(goodCount).toBeGreaterThanOrEqual(1);
  });
});
