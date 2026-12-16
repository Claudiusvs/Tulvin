/**
 * serve.test.ts — configuration and wiring of the long-running harness.
 *
 * Run with: bun test packages/harness/__tests__/serve.test.ts
 */

import { describe, test, expect } from 'bun:test';
import * as path from 'node:path';

import { loadServeConfig, registerStarterStations, ALL_STATIONS } from '../serve.js';
import type { SchedulerHandle } from '../scheduler.js';
import type { FindingStoreHandle } from '../finding-store.js';

function fakeScheduler() {
  const calls: string[] = [];
  const s: SchedulerHandle = {
    registerIntervalTask: (name, every) => { calls.push(`interval:${name}:${every}`); },
    registerDailyTask: (name, h, m) => { calls.push(`daily:${name}:${h}:${m}`); },
    registerWeeklyTask: (name, d, h, m) => { calls.push(`weekly:${name}:${d}:${h}:${m}`); },
    start: () => {},
    stop: () => {},
  };
  return { s, calls };
}

const store: FindingStoreHandle = { flush: async () => ({ promoted: 0, quarantined: 0 }), write: () => 'x.md' };

describe('loadServeConfig', () => {
  test('derives every folder from HARNESS_DATA_DIR', () => {
    const c = loadServeConfig({ HARNESS_DATA_DIR: '/srv/harness' });
    expect(c.dirs).toEqual({
      staging: '/srv/harness/findings-staging',
      findings: '/srv/harness/findings',
      quarantine: '/srv/harness/findings-quarantine',
      inbox: '/srv/harness/inbox',
      briefs: '/srv/harness/briefs',
      reports: '/srv/harness/reports',
    });
    expect(c.stateFile).toBe('/srv/harness/state/task-runs.json');
    expect(c.stations).toEqual([...ALL_STATIONS]);
    expect(c.brief).toEqual({ hour: 6, minute: 30 });
    expect(c.report).toEqual({ weekday: 0, hour: 8, minute: 0 });
    expect(c.inboxCommand).toEqual([]);
  });

  test('specific folder variables and schedules override defaults', () => {
    const c = loadServeConfig({
      HARNESS_DATA_DIR: '/srv/h',
      HARNESS_INBOX_DIR: '/shared/inbox',
      HARNESS_STATIONS: 'daily-brief, weekly-report',
      HARNESS_BRIEF_TIME: '7:05',
      HARNESS_REPORT_DAY: '1',
      HARNESS_REPORT_TIME: '09:15',
      HARNESS_REPORT_REPOS: '/repos/a, /repos/b',
      HARNESS_INBOX_COMMAND: 'claude  -p',
    });
    expect(c.dirs.inbox).toBe('/shared/inbox');
    expect(c.dirs.findings).toBe('/srv/h/findings');
    expect(c.stations).toEqual(['daily-brief', 'weekly-report']);
    expect(c.brief).toEqual({ hour: 7, minute: 5 });
    expect(c.report).toEqual({ weekday: 1, hour: 9, minute: 15 });
    expect(c.reportRepos).toEqual(['/repos/a', '/repos/b']);
    expect(c.inboxCommand).toEqual(['claude', '-p']);
  });

  test('defaults to ./data/harness relative to the working directory', () => {
    expect(loadServeConfig({}).dirs.findings).toBe(path.resolve('data/harness/findings'));
  });

  test('rejects invalid values loudly', () => {
    expect(() => loadServeConfig({ HARNESS_STATIONS: 'nope' })).toThrow('unknown station');
    expect(() => loadServeConfig({ HARNESS_BRIEF_TIME: '25:00' })).toThrow('HH:MM');
    expect(() => loadServeConfig({ HARNESS_REPORT_DAY: '7' })).toThrow('HARNESS_REPORT_DAY');
    expect(() => loadServeConfig({ HARNESS_FLUSH_EVERY_MIN: '0' })).toThrow('HARNESS_FLUSH_EVERY_MIN');
  });
});

describe('registerStarterStations', () => {
  test('registers all stations when an inbox command is set', () => {
    const { s, calls } = fakeScheduler();
    const c = loadServeConfig({ HARNESS_DATA_DIR: '/srv/h', HARNESS_INBOX_COMMAND: 'cat' });
    expect(registerStarterStations(s, c, store, () => {})).toEqual([...ALL_STATIONS]);
    expect(calls).toEqual([
      'interval:findings-flush:5',
      'interval:memory-health:15',
      'interval:inbox-poll:10',
      'daily:daily-brief:6:30',
      'weekly:weekly-report:0:8:0',
    ]);
  });

  test('skips inbox-poll without a command, and says so', () => {
    const { s, calls } = fakeScheduler();
    const logs: string[] = [];
    const reg = registerStarterStations(s, loadServeConfig({ HARNESS_DATA_DIR: '/srv/h' }), store, m => logs.push(m));
    expect(reg).not.toContain('inbox-poll');
    expect(calls.some(c => c.includes('inbox-poll'))).toBe(false);
    expect(logs.join('\n')).toContain('HARNESS_INBOX_COMMAND');
  });
});
