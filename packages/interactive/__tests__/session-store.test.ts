/**
 * session-store.test.ts — session ids, resume gating and transcripts.
 *
 * Run with: bun test packages/interactive/__tests__/session-store.test.ts
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

import { createSessionStore, safeKey } from '../session-store.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'interactive-store-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('session ids', () => {
  test('resumes within the same process only, by default', () => {
    const a = createSessionStore({ stateDir: dir, bootId: 'boot-a' });
    a.save('c1', 'sess-1');
    expect(a.resumable('c1')).toBe('sess-1');
    const b = createSessionStore({ stateDir: dir, bootId: 'boot-b' });
    expect(b.resumable('c1')).toBeUndefined();
  });

  test('resumeAcrossRestarts resumes a session from an earlier process', () => {
    createSessionStore({ stateDir: dir, bootId: 'boot-a' }).save('c1', 'sess-1');
    const b = createSessionStore({ stateDir: dir, bootId: 'boot-b', resumeAcrossRestarts: true });
    expect(b.resumable('c1')).toBe('sess-1');
  });

  test('forget drops the session', () => {
    const s = createSessionStore({ stateDir: dir, bootId: 'x' });
    s.save('c1', 'sess-1');
    s.forget('c1');
    expect(s.resumable('c1')).toBeUndefined();
  });

  test('a corrupt state file is treated as empty', () => {
    fs.writeFileSync(path.join(dir, 'sessions.json'), '{not json');
    const logs: string[] = [];
    const s = createSessionStore({ stateDir: dir, bootId: 'x', log: (m) => logs.push(m) });
    expect(s.resumable('c1')).toBeUndefined();
    expect(logs[0]).toContain('unreadable');
  });

  test('state file is written private', () => {
    createSessionStore({ stateDir: dir, bootId: 'x' }).save('c1', 's');
    expect(fs.statSync(path.join(dir, 'sessions.json')).mode & 0o777).toBe(0o600);
  });
});

describe('transcripts', () => {
  test('append, recent and trim by turns', () => {
    const s = createSessionStore({ stateDir: dir, maxTurns: 3 });
    for (let i = 0; i < 5; i++) s.append('c1', i % 2 ? 'assistant' : 'user', `m${i}`);
    expect(s.recent('c1', 10).map((e) => e.text)).toEqual(['m2', 'm3', 'm4']);
  });

  test('trim by characters keeps at least one entry', () => {
    const s = createSessionStore({ stateDir: dir, maxChars: 50 });
    s.append('c1', 'user', 'x'.repeat(100));
    s.append('c1', 'user', 'y'.repeat(100));
    expect(s.recent('c1').map((e) => e.text[0])).toEqual(['y']);
  });

  test('ignores blank text and malformed lines', () => {
    const s = createSessionStore({ stateDir: dir });
    s.append('c1', 'user', '   ');
    expect(s.recent('c1')).toEqual([]);
    s.append('c1', 'user', 'ok');
    fs.appendFileSync(path.join(dir, 'transcripts', 'c1.jsonl'), 'garbage\n{"role":"user"}\n');
    expect(s.recent('c1').map((e) => e.text)).toEqual(['ok']);
  });

  test('replayBlock names the speakers and is empty without history', () => {
    const s = createSessionStore({ stateDir: dir });
    expect(s.replayBlock('c1')).toBe('');
    s.append('c1', 'user', 'hello');
    s.append('c1', 'assistant', 'hi');
    const block = s.replayBlock('c1', 8, { assistant: 'Ada' });
    expect(block).toContain('<recent-conversation>');
    expect(block).toContain('User: hello');
    expect(block).toContain('Ada: hi');
  });

  test('conversation keys are made file-safe', () => {
    expect(safeKey('../../etc/passwd')).toBe('.._.._etc_passwd');
    const s = createSessionStore({ stateDir: dir });
    s.append('a/b', 'user', 'x');
    expect(fs.existsSync(path.join(dir, 'transcripts', 'a_b.jsonl'))).toBe(true);
  });
});
