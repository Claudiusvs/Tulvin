/**
 * stations.test.ts — starter stations: memory-health, daily-brief,
 * weekly-report and inbox-poll.
 *
 * Run with: bun test packages/harness/__tests__/stations.test.ts
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

import { createFindingStore, type FindingStoreHandle } from '../finding-store.js';
import { createRequest, readRequest, transitionRequest, claimRequest, releaseClaim, listRequests } from '../inbox.js';
import { parseFrontmatter } from '../frontmatter.js';
import { checkMemoryHealth, runMemoryHealthStation } from '../examples/memory-health-station.js';
import { runDailyBriefStation } from '../examples/daily-brief-station.js';
import { runWeeklyReportStation, readRepoActivity } from '../examples/weekly-report-station.js';
import { runInboxPollStation, createCommandHandler } from '../examples/inbox-poll-station.js';

let base: string;
let store: FindingStoreHandle;
let dirs: { staging: string; findings: string; quarantine: string; inbox: string; out: string };
const quiet = () => {};

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-stations-'));
  dirs = {
    staging: path.join(base, 'staging'),
    findings: path.join(base, 'findings'),
    quarantine: path.join(base, 'quarantine'),
    inbox: path.join(base, 'inbox'),
    out: path.join(base, 'out'),
  };
  store = createFindingStore({ stagingDir: dirs.staging, findingsDir: dirs.findings, quarantineDir: dirs.quarantine, log: quiet });
});
afterEach(() => { fs.rmSync(base, { recursive: true, force: true }); });

function writeFinding(name: string, fm: Record<string, string>, body: string) {
  fs.mkdirSync(dirs.findings, { recursive: true });
  const lines = ['---', ...Object.entries(fm).map(([k, v]) => `${k}: ${v}`), '---', '', body];
  fs.writeFileSync(path.join(dirs.findings, name), lines.join('\n'));
}

const staged = () => (fs.existsSync(dirs.staging) ? fs.readdirSync(dirs.staging) : []);

// ─── memory-health ────────────────────────────────────────────────────────────

describe('memory-health station', () => {
  const ok = (status: number, delayMs = 0) =>
    (async () => { await new Promise(r => setTimeout(r, delayMs)); return new Response('x', { status }); }) as unknown as typeof fetch;
  const down = (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;

  test('401 counts as reachable; 5xx does not', async () => {
    expect((await checkMemoryHealth({ url: 'http://mem.test/', fetchImpl: ok(401) })).reachable).toBe(true);
    const bad = await checkMemoryHealth({ url: 'http://mem.test', fetchImpl: ok(503) });
    expect(bad.reachable).toBe(false);
    expect(bad.error).toBe('HTTP 503');
  });

  test('probes the configured path', async () => {
    let seen = '';
    const spy = (async (u: string) => { seen = u; return new Response('', { status: 200 }); }) as unknown as typeof fetch;
    await checkMemoryHealth({ url: 'http://mem.test/', probePath: 'health', fetchImpl: spy });
    expect(seen).toBe('http://mem.test/health');
  });

  test('stages a WARNING when down, then RESOLVED once on recovery', async () => {
    const recoveryFile = path.join(base, 'state', 'mh.json');
    await runMemoryHealthStation(store, { url: 'http://mem.test', fetchImpl: down, recoveryFile });
    expect(staged().some(f => f.endsWith('memory-health-failure.md'))).toBe(true);
    await runMemoryHealthStation(store, { url: 'http://mem.test', fetchImpl: ok(200), recoveryFile });
    expect(staged().some(f => f.endsWith('memory-health-recovered.md'))).toBe(true);
    fs.rmSync(dirs.staging, { recursive: true });
    await runMemoryHealthStation(store, { url: 'http://mem.test', fetchImpl: ok(200), recoveryFile });
    expect(staged()).toEqual([]);
  });

  test('slowMs stages a WARNING for a slow but healthy probe', async () => {
    await runMemoryHealthStation(store, { url: 'http://mem.test', fetchImpl: ok(200, 30), slowMs: 5 });
    expect(staged().some(f => f.endsWith('memory-health-slow.md'))).toBe(true);
    const { promoted, quarantined } = await store.flush();
    expect([promoted, quarantined]).toEqual([1, 0]);
  });
});

// ─── daily-brief ──────────────────────────────────────────────────────────────

describe('daily-brief station', () => {
  const now = new Date('2026-12-16T06:30:00Z');

  test('puts attention first, groups the rest, includes background work and skips old findings', async () => {
    writeFinding('a.md', { category: 'WARNING', source: 's1', confidence: 'high', timestamp: '2026-12-16T01:00:00Z' }, '# Disk almost full\n\n92% used on the data volume.');
    writeFinding('b.md', { category: 'NEWS', source: 's2', confidence: 'low', timestamp: '2026-12-15T20:00:00Z' }, '# Release notes\n\nA new version shipped.');
    writeFinding('c.md', { category: 'NEWS', source: 's2', confidence: 'high', timestamp: '2026-12-15T21:00:00Z' }, 'Important item.');
    writeFinding('old.md', { category: 'NEWS', source: 's2', confidence: 'high', timestamp: '2026-12-10T00:00:00Z' }, '# Old');
    const r = createRequest(dirs.inbox, { title: 'Survey tools', description: 'd' }, new Date('2026-12-15T22:00:00Z'));
    claimRequest(r.file, new Date('2026-12-15T22:00:00Z'));
    transitionRequest(r.file, 'done', { result: 'res.md', finished_at: '2026-12-16T02:00:00Z' }, new Date('2026-12-16T02:00:00Z'));
    releaseClaim(r.file);

    const res = await runDailyBriefStation({ findingsDir: dirs.findings, briefsDir: dirs.out, inboxDir: dirs.inbox, now });
    expect(res).toMatchObject({ total: 3, attention: 1, background: 1 });
    const text = fs.readFileSync(res.briefFile!, 'utf8');
    expect(path.basename(res.briefFile!)).toBe('brief-2026-12-16.md');
    expect(parseFrontmatter(text)!.data.type).toBe('daily-brief');
    expect(text.indexOf('## Needs attention')).toBeLessThan(text.indexOf('## Background work'));
    expect(text).toContain('**Disk almost full** — 92% used on the data volume.');
    expect(text).toContain('**Survey tools** (done) — result in res.md');
    expect(text).toContain('### News (2)');
    expect(text.indexOf('Important item.')).toBeLessThan(text.indexOf('Release notes'));
    expect(text).not.toContain('Old');
  });

  test('caps the list and still reports a quiet day', async () => {
    for (let i = 0; i < 5; i++) {
      writeFinding(`n${i}.md`, { category: 'NEWS', source: 's', confidence: 'medium', timestamp: '2026-12-16T00:00:00Z' }, `# Item ${i}`);
    }
    const capped = await runDailyBriefStation({ findingsDir: dirs.findings, briefsDir: dirs.out, now, maxItems: 2 });
    expect(fs.readFileSync(capped.briefFile!, 'utf8')).toContain('3 more finding(s) not listed');

    fs.rmSync(dirs.findings, { recursive: true });
    const quietDay = await runDailyBriefStation({ findingsDir: dirs.findings, briefsDir: dirs.out, now });
    expect(fs.readFileSync(quietDay.briefFile!, 'utf8')).toContain('A quiet 24 hours');
    expect((await runDailyBriefStation({ findingsDir: dirs.findings, briefsDir: dirs.out, now, skipWhenEmpty: true })).briefFile).toBeNull();
  });

  test('returns without writing when folders are not configured', async () => {
    const res = await runDailyBriefStation({ findingsDir: '', briefsDir: '' });
    expect(res.briefFile).toBeNull();
  });
});

// ─── weekly-report ────────────────────────────────────────────────────────────

describe('weekly-report station', () => {
  function makeRepo(): string {
    const repo = path.join(base, 'repo');
    fs.mkdirSync(repo);
    const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { stdio: 'pipe', env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
    } });
    git('init', '-q');
    fs.writeFileSync(path.join(repo, 'a.txt'), '1');
    git('add', '.');
    git('commit', '-q', '-m', 'first change');
    fs.writeFileSync(path.join(repo, 'a.txt'), '2');
    git('commit', '-q', '-am', 'second change');
    return repo;
  }

  test('summarises git, findings, inbox and scheduled tasks, and flags problems', async () => {
    const repo = makeRepo();
    const now = new Date(Date.now() + 60_000);
    writeFinding('e.md', { category: 'ERROR', source: 's', confidence: 'high', timestamp: new Date().toISOString() }, '# Broke');
    fs.mkdirSync(dirs.quarantine, { recursive: true });
    fs.writeFileSync(path.join(dirs.quarantine, 'bad.md'), 'x');
    const r = createRequest(dirs.inbox, { title: 'Will fail', description: 'd' });
    transitionRequest(r.file, 'failed', { error: 'no handler' });
    createRequest(dirs.inbox, { title: 'Old queued', description: 'd' }, new Date(Date.now() - 3 * 86400_000));
    const stateFile = path.join(base, 'task-runs.json');
    fs.writeFileSync(stateFile, JSON.stringify({ 'daily-brief': new Date().toISOString(), 'stale-task': '2026-01-01T00:00:00Z' }));

    const res = await runWeeklyReportStation({
      reportsDir: dirs.out, repos: [repo, path.join(base, 'not-a-repo')],
      findingsDir: dirs.findings, quarantineDir: dirs.quarantine, inboxDir: dirs.inbox, stateFile, now,
    });
    expect(res.commits).toBe(2);
    expect(res.findings).toBe(1);
    const text = fs.readFileSync(res.reportFile!, 'utf8');
    expect(text).toContain('### repo — 2 commit(s)');
    expect(text).toContain('`a.txt` (2)');
    expect(text).toContain('second change');
    expect(text).toContain('Could not read git history for not-a-repo');
    expect(text).toContain('1 ERROR/WARNING finding(s) this week.');
    expect(text).toContain('1 finding(s) quarantined');
    expect(text).toContain('1 background request(s) failed.');
    expect(text).toContain('queued for over a day');
    expect(text).toContain('Not run recently: stale-task.');
    expect(text).toContain('| daily-brief |');
    expect(text).not.toContain(base); // no absolute paths in the report
  });

  test('works with nothing configured but the output folder', async () => {
    const res = await runWeeklyReportStation({ reportsDir: dirs.out, repos: [], findingsDir: '', quarantineDir: '', inboxDir: '', stateFile: '' });
    expect(fs.readFileSync(res.reportFile!, 'utf8')).toContain('- Nothing flagged.');
  });

  test('readRepoActivity never throws', () => {
    const a = readRepoActivity(path.join(base, 'nope'), new Date(0), new Date());
    expect(a.error).toContain('git log failed');
  });
});

// ─── inbox-poll ───────────────────────────────────────────────────────────────

describe('inbox-poll station', () => {
  test('runs queued requests by priority and writes RESOLVED findings with the request_id', async () => {
    const low = createRequest(dirs.inbox, { title: 'low one', description: 'L', priority: 'low' });
    const high = createRequest(dirs.inbox, { title: 'high one', description: 'H', priority: 'high' });
    const order: string[] = [];
    const res = await runInboxPollStation({
      inboxDir: dirs.inbox, store, log: quiet, maxPerRun: 1,
      handlers: { default: async (r) => { order.push(r.title); return { body: `did ${r.title}`, confidence: 'high' }; } },
    });
    expect(res).toMatchObject({ started: 1, done: 1, failed: 0 });
    expect(order).toEqual(['high one']);
    const done = readRequest(high.file);
    expect(done.status).toBe('done');
    expect(done.attempts).toBe(1);
    expect(readRequest(low.file).status).toBe('queued');
    const finding = fs.readFileSync(path.join(dirs.staging, done.result!), 'utf8');
    const fm = parseFrontmatter(finding)!.data;
    expect(fm).toMatchObject({ category: 'RESOLVED', source: 'inbox-poll', confidence: 'high', request_id: high.request_id });
    expect(finding).toContain('did high one');
    expect(await store.flush()).toEqual({ promoted: 1, quarantined: 0 });
  });

  test('failures, timeouts, missed deadlines and unknown tasks all leave a finding', async () => {
    const boom = createRequest(dirs.inbox, { title: 'boom', description: 'd', task: 'boom' });
    const slow = createRequest(dirs.inbox, { title: 'slow', description: 'd', task: 'slow' });
    const late = createRequest(dirs.inbox, { title: 'late', description: 'd', deadline: '2020-01-01T00:00:00Z' });
    const odd = createRequest(dirs.inbox, { title: 'odd', description: 'd', task: 'unknown-task' });
    const res = await runInboxPollStation({
      inboxDir: dirs.inbox, store, log: quiet, timeoutMs: 50,
      handlers: {
        boom: async () => { throw new Error('exploded'); },
        slow: (_r, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
      },
    });
    expect(res).toMatchObject({ failed: 2, expired: 1, unhandled: 1, done: 0 });
    for (const r of [boom, slow, late, odd]) {
      const back = readRequest(r.file);
      expect(back.status).toBe('failed');
      expect(back.result).toBeTruthy();
      expect(fs.existsSync(path.join(dirs.staging, back.result!))).toBe(true);
    }
    expect(readRequest(boom.file).error).toBe('exploded');
    expect(readRequest(slow.file).error).toContain('timed out');
    expect(readRequest(odd.file).error).toContain('no handler for task "unknown-task"');
    expect(fs.readdirSync(dirs.inbox).filter(f => f.endsWith('.lock'))).toEqual([]);
    expect(await store.flush()).toEqual({ promoted: 4, quarantined: 0 });
  });

  test('fallbackToDefault routes unknown tasks to the default handler', async () => {
    const r = createRequest(dirs.inbox, { title: 'odd', description: 'd', task: 'whatever' });
    await runInboxPollStation({ inboxDir: dirs.inbox, store, log: quiet, fallbackToDefault: true, handlers: { default: async () => ({ body: 'ok' }) } });
    expect(readRequest(r.file).status).toBe('done');
  });

  test('recovers abandoned in_progress requests, then fails them after maxAttempts', async () => {
    const t0 = new Date('2026-12-16T00:00:00Z');
    const r = createRequest(dirs.inbox, { title: 'crashy', description: 'd' }, t0);
    claimRequest(r.file, t0); // lock left behind, as after a crash
    const later = () => new Date('2026-12-16T05:00:00Z');
    const res1 = await runInboxPollStation({ inboxDir: dirs.inbox, store, log: quiet, now: later, maxPerRun: 0, handlers: {} });
    expect(res1.recovered).toBe(1);
    expect(readRequest(r.file).status).toBe('queued');
    claimRequest(r.file, t0);
    const res2 = await runInboxPollStation({ inboxDir: dirs.inbox, store, log: quiet, now: later, handlers: {}, maxAttempts: 2 });
    expect(res2).toMatchObject({ recovered: 1, failed: 1 });
    expect(readRequest(r.file).error).toContain('abandoned after 2 attempt(s)');
  });

  test('skips cancelled requests and counts invalid files', async () => {
    const r = createRequest(dirs.inbox, { title: 'nope', description: 'd' });
    transitionRequest(r.file, 'cancelled');
    fs.writeFileSync(path.join(dirs.inbox, 'junk.md'), 'junk');
    const res = await runInboxPollStation({ inboxDir: dirs.inbox, store, log: quiet, handlers: { default: async () => ({ body: 'x' }) } });
    expect(res).toMatchObject({ started: 0, invalid: 1 });
    expect(listRequests(dirs.inbox, { status: 'cancelled' })).toHaveLength(1);
  });

  test('createCommandHandler pipes the request to a command and captures stdout', async () => {
    const r = createRequest(dirs.inbox, { title: 'echo me', description: 'hello from stdin' });
    const handler = createCommandHandler({ command: ['cat'] });
    const out = await handler(readRequest(r.file), { signal: new AbortController().signal });
    expect(out.body).toContain('hello from stdin');
    const failing = createCommandHandler({ command: ['sh', '-c', 'echo nope >&2; exit 3'] });
    await expect(failing(readRequest(r.file), { signal: new AbortController().signal })).rejects.toThrow('exited 3: nope');
  });
});
