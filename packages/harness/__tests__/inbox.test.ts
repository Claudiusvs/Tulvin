/**
 * inbox.test.ts — the handoff inbox contract and its CLI.
 *
 * Run with: bun test packages/harness/__tests__/inbox.test.ts
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

import {
  acknowledgeRequest,
  canTransition,
  claimRequest,
  compareRequests,
  createRequest,
  findRequest,
  listRequests,
  parseRequest,
  readRequest,
  releaseClaim,
  transitionRequest,
} from '../inbox.js';
import { parseFrontmatter, serializeFrontmatter, firstHeading, firstSentence } from '../frontmatter.js';
import { main } from '../inbox-cli.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-inbox-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const NOW = new Date('2026-12-16T09:15:00.000Z');

describe('frontmatter', () => {
  test('round-trips flat fields and body', () => {
    const s = serializeFrontmatter({ a: 'x', b: 2, c: undefined, d: 'two\nlines' }, '# Title\n\nBody text.');
    const doc = parseFrontmatter(s)!;
    expect(doc.data).toEqual({ a: 'x', b: '2', d: 'two lines' });
    expect(doc.body).toBe('# Title\n\nBody text.\n');
    expect(firstHeading(doc.body)).toBe('Title');
    expect(firstSentence(doc.body)).toBe('Body text.');
  });

  test('returns null without a frontmatter block', () => {
    expect(parseFrontmatter('# no frontmatter')).toBeNull();
  });
});

describe('inbox contract', () => {
  test('createRequest writes a queued, parseable file', () => {
    const r = createRequest(dir, { title: 'Summarise open issues!', description: 'Read the tracker.', priority: 'high' }, NOW);
    expect(path.basename(r.file)).toBe('20261216-091500-summarise-open-issues.md');
    expect(r.request_id).toMatch(/^req-20261216-091500-[0-9a-f]{4}$/);
    const back = readRequest(r.file);
    expect(back.status).toBe('queued');
    expect(back.priority).toBe('high');
    expect(back.task).toBe('default');
    expect(back.requested_by).toBe('interactive');
    expect(back.attempts).toBe(0);
    expect(back.body).toContain('# Summarise open issues!');
    expect(back.body).toContain('Read the tracker.');
  });

  test('same-second titles get distinct files', () => {
    const a = createRequest(dir, { title: 'x', description: 'y' }, NOW);
    const b = createRequest(dir, { title: 'x', description: 'y' }, NOW);
    expect(a.file).not.toBe(b.file);
    expect(listRequests(dir)).toHaveLength(2);
  });

  test('rejects missing fields, bad priority and bad deadline', () => {
    expect(() => createRequest(dir, { title: '', description: 'y' })).toThrow('title');
    expect(() => createRequest(dir, { title: 'x', description: ' ' })).toThrow('description');
    expect(() => createRequest(dir, { title: 'x', description: 'y', priority: 'urgent' as never })).toThrow('priority');
    expect(() => createRequest(dir, { title: 'x', description: 'y', deadline: 'tomorrow' })).toThrow('deadline');
  });

  test('parseRequest reports contract violations', () => {
    expect(parseRequest('f', 'no fm')).toEqual({ error: 'missing frontmatter' });
    expect(parseRequest('f', '---\ntitle: t\nstatus: queued\n---\n')).toEqual({ error: 'missing request_id' });
    expect(parseRequest('f', '---\nrequest_id: r\ntitle: t\nstatus: maybe\n---\n')).toEqual({ error: 'invalid status: maybe' });
  });

  test('listRequests filters by status, skips dotfiles and reports invalid files', () => {
    createRequest(dir, { title: 'one', description: 'd' }, NOW);
    fs.writeFileSync(path.join(dir, '.hidden.md'), 'x');
    fs.writeFileSync(path.join(dir, 'broken.md'), 'not a request');
    const invalid: string[] = [];
    expect(listRequests(dir, { onInvalid: f => invalid.push(path.basename(f)) })).toHaveLength(1);
    expect(invalid).toEqual(['broken.md']);
    expect(listRequests(dir, { status: 'done' })).toHaveLength(0);
    expect(listRequests(path.join(dir, 'missing'))).toEqual([]);
  });

  test('transitions follow the state machine and preserve unknown fields', () => {
    const r = createRequest(dir, { title: 't', description: 'd' }, NOW);
    fs.writeFileSync(r.file, fs.readFileSync(r.file, 'utf8').replace('attempts: 0', 'attempts: 0\ncustom: keep-me'));
    expect(canTransition('queued', 'done')).toBe(false);
    expect(() => transitionRequest(r.file, 'done')).toThrow('illegal transition');
    const claimed = claimRequest(r.file, NOW)!;
    expect(claimed.status).toBe('in_progress');
    expect(claimed.attempts).toBe(1);
    expect(claimRequest(r.file, NOW)).toBeNull(); // lock held
    const done = transitionRequest(r.file, 'done', { result: 'finding.md' });
    releaseClaim(r.file);
    expect(done.status).toBe('done');
    expect(readRequest(r.file).extra.custom).toBe('keep-me');
    expect(() => transitionRequest(r.file, 'queued')).toThrow('illegal transition');
    expect(fs.readdirSync(dir).filter(f => f.startsWith('.'))).toEqual([]);
  });

  test('claimRequest refuses a request that is no longer queued', () => {
    const r = createRequest(dir, { title: 't', description: 'd' }, NOW);
    transitionRequest(r.file, 'cancelled');
    expect(claimRequest(r.file)).toBeNull();
    expect(fs.existsSync(path.join(dir, `.${path.basename(r.file)}.lock`))).toBe(false);
  });

  test('acknowledge, find and ordering', () => {
    const low = createRequest(dir, { title: 'low', description: 'd', priority: 'low' }, new Date('2026-01-01T00:00:00Z'));
    const high = createRequest(dir, { title: 'high', description: 'd', priority: 'high' }, new Date('2026-01-02T00:00:00Z'));
    expect([low, high].sort(compareRequests).map(r => r.title)).toEqual(['high', 'low']);
    expect(findRequest(dir, high.request_id)?.title).toBe('high');
    expect(findRequest(dir, path.basename(low.file))?.title).toBe('low');
    expect(acknowledgeRequest(low.file, NOW).acknowledged_at).toBe(NOW.toISOString());
  });
});

describe('inbox-cli', () => {
  function run(args: string[], stdin = '') {
    const out: string[] = [];
    const err: string[] = [];
    const code = main(args, { HARNESS_INBOX_DIR: dir }, { out: s => out.push(s), err: s => err.push(s), stdin: () => stdin });
    return { code, out: out.join('\n'), err: err.join('\n') };
  }

  test('add from stdin, list, cancel', () => {
    const add = run(['add', '--title', 'Check links', '--priority', 'low'], 'Walk the docs folder.');
    expect(add.code).toBe(0);
    const id = add.out.split('\t')[0];
    expect(run(['list', '--status', 'queued']).out).toContain(id);
    expect(run(['cancel', id]).out).toContain('queued → cancelled');
    expect(run(['list', '--status', 'queued']).out).toBe('');
  });

  test('show prints the result finding; ack only finished requests; retry failed', () => {
    const findings = path.join(dir, 'findings');
    fs.mkdirSync(findings);
    const inbox = path.join(dir, 'inbox');
    const r = createRequest(inbox, { title: 't', description: 'd' });
    const out: string[] = [];
    const io = { out: (s: string) => out.push(s), err: (s: string) => out.push(s), stdin: () => '' };
    const env = { HARNESS_INBOX_DIR: inbox, HARNESS_FINDINGS_DIR: findings };
    expect(main(['ack', r.request_id], env, io)).toBe(1);
    claimRequest(r.file);
    fs.writeFileSync(path.join(findings, 'res.md'), 'RESULT BODY');
    transitionRequest(r.file, 'done', { result: 'res.md' });
    releaseClaim(r.file);
    expect(main(['list', '--unread'], env, io)).toBe(0);
    expect(out.join('\n')).toContain(r.request_id);
    expect(main(['show', r.request_id], env, io)).toBe(0);
    expect(out.join('\n')).toContain('RESULT BODY');
    expect(main(['ack', r.request_id], env, io)).toBe(0);
    out.length = 0;
    main(['list', '--unread'], env, io);
    expect(out.join('\n')).toBe('');
    expect(main(['retry', r.request_id], env, io)).toBe(1); // done is terminal
  });

  test('errors without an inbox folder or title', () => {
    const err: string[] = [];
    expect(main(['list'], {}, { out: () => {}, err: s => err.push(s), stdin: () => '' })).toBe(2);
    expect(err[0]).toContain('HARNESS_INBOX_DIR');
    expect(run(['add']).code).toBe(2);
    expect(run(['bogus']).code).toBe(2);
  });
});
