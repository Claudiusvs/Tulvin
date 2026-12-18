import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChatParity, fitBlocks, hookText, isMacSession, loadChatHooksConfig, runHook, safeSessionId, type ChatHooksConfig } from '../chat-parity';

let dir: string;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'chat-parity-')); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const cfg: ChatHooksConfig = { firstPrompt: ['a.ts', 'b.ts'], everyPrompt: ['c.ts'], sessionEndSkip: [], idleMinutes: 30, hookTimeoutMs: 2000, maxChars: 9500 };

describe('config', () => {
  test('no file means chat parity is off', () => {
    expect(loadChatHooksConfig(undefined)).toBeNull();
    expect(loadChatHooksConfig(join(dir, 'missing.json'))).toBeNull();
  });
  test('names that are not plain hook files are dropped', () => {
    const p = join(dir, 'c.json');
    writeFileSync(p, JSON.stringify({ firstPrompt: ['ok.ts', '../evil.ts', 'x.sh'], everyPrompt: [], maxChars: 50000 }));
    const c = loadChatHooksConfig(p)!;
    expect(c.firstPrompt).toEqual(['ok.ts']);
    expect(c.maxChars).toBe(9800);
  });
});

describe('helpers', () => {
  test('hookText reads plain text and JSON hook output', () => {
    expect(hookText('  hello \n')).toBe('hello');
    expect(hookText(JSON.stringify({ hookSpecificOutput: { additionalContext: 'ctx' } }))).toBe('ctx');
    expect(hookText(JSON.stringify({ continue: true }))).toBe('');
  });
  test('fitBlocks keeps order and cuts at the limit', () => {
    const t = fitBlocks(['a'.repeat(500), 'b'.repeat(500), 'c'.repeat(500)], 1000);
    expect(t.length).toBeLessThanOrEqual(1000);
    expect(t.startsWith('a')).toBe(true);
    expect(t).toContain('…[cut]');
    expect(t).not.toContain('ccc');
  });
  test('Mac sessions and file names', () => {
    expect(isMacSession('/Users/ada/x')).toBe(true);
    expect(isMacSession('/home/claude')).toBe(false);
    expect(isMacSession(undefined)).toBe(false);
    expect(safeSessionId('../a b/c')).toBe('.._a_b_c');
  });
});

describe('runHook', () => {
  test('runs a hook with the input on stdin and returns what it printed', async () => {
    const hooks = mkdtempSync(join(dir, 'h-'));
    writeFileSync(join(hooks, 'echo.ts'), "const i = JSON.parse(await Bun.stdin.text()); console.log('got ' + i.prompt);");
    writeFileSync(join(hooks, 'slow.ts'), 'await new Promise((r) => setTimeout(r, 5000)); console.log("late");');
    writeFileSync(join(hooks, 'boom.ts'), 'throw new Error("x")');
    expect(await runHook('echo.ts', { prompt: 'hi' }, { hooksDir: hooks })).toBe('got hi');
    expect(await runHook('slow.ts', {}, { hooksDir: hooks, timeoutMs: 300 })).toBe('');
    expect(await runHook('boom.ts', {}, { hooksDir: hooks })).toBe('');
    expect(await runHook('missing.ts', {}, { hooksDir: hooks })).toBe('');
  }, 15000);
});

describe('createChatParity', () => {
  const fake = (calls: string[]) => async (f: string, input: Record<string, unknown>) => { calls.push(`${f}:${input.hook_event_name}`); return `[${f}]`; };
  test('first prompt: start hooks then per-prompt hooks; later prompts: per-prompt only; the brief is cached', async () => {
    const calls: string[] = [];
    const p = createChatParity({ config: cfg, owner: 'ada', run: fake(calls) as any, transcriptsDir: join(dir, 't1') });
    const one = await p.hookExtras({ subject: 'ada', sessionId: 's', text: 'hi', client: 'Claude', first: true });
    expect(one).toContain('<session-start');
    expect(one!.indexOf('[a.ts]')).toBeLessThan(one!.indexOf('[c.ts]'));
    expect(await p.hookExtras({ subject: 'ada', sessionId: 's', text: 'next', client: 'Claude', first: false })).toBe('[c.ts]');
    await p.hookExtras({ subject: 'ada', sessionId: 's2', text: 'hi', client: 'Claude', first: true });
    expect(calls.filter((c) => c.startsWith('a.ts')).length).toBe(1);
    expect(calls).toContain('a.ts:SessionStart');
    expect(calls).toContain('c.ts:UserPromptSubmit');
  });
  test('other subjects and Mac sessions get nothing and are not recorded', async () => {
    const calls: string[] = [];
    const t = join(dir, 't2');
    const p = createChatParity({ config: cfg, owner: 'ada', run: fake(calls) as any, transcriptsDir: t });
    expect(await p.hookExtras({ subject: 'eve', sessionId: 's', text: 'hi', client: 'Claude', first: true })).toBeNull();
    expect(await p.hookExtras({ subject: 'ada', sessionId: 's', text: 'hi', client: 'Claude', cwd: '/Users/b', first: true })).toBeNull();
    p.onChatTurn({ subject: 'eve', sessionId: 's', text: 'hi', client: 'Claude', role: 'user' });
    p.onChatTurn({ subject: 'ada', sessionId: 's', text: 'hi', client: 'Claude', cwd: '/Users/b', role: 'user' });
    expect(calls).toEqual([]);
    expect(existsSync(t)).toBe(false);
  });
  test('turns land in one flat transcript per chat, the Wayne Manor format', () => {
    const t = join(dir, 't3');
    const p = createChatParity({ config: cfg, owner: 'ada', transcriptsDir: t, now: () => Date.UTC(2026, 11, 18) });
    p.onChatTurn({ subject: 'ada', sessionId: 'chat/1', text: 'What is a zettel?', client: 'Claude', role: 'user' });
    p.onChatTurn({ subject: 'ada', sessionId: 'chat/1', text: 'One idea per note.', client: 'Claude', role: 'assistant' });
    const lines = readFileSync(join(t, 'chat_1.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.role, l.text])).toEqual([['user', 'What is a zettel?'], ['assistant', 'One idea per note.']]);
    expect(lines[0].ts).toBe('2026-12-18T00:00:00.000Z');
    expect(lines[0].session_id).toBe('chat/1');
  });
});

describe('pendingChats', () => {
  const { pendingChats, markChatDone, skippedForChats } = require('../chat-parity');
  const { utimesSync, writeFileSync: w, appendFileSync: ap, existsSync: ex, readFileSync: rd } = require('node:fs');
  const line = (role: string, text: string) => JSON.stringify({ ts: 't', role, text, session_id: 'sess-1' }) + '\n';
  test('only quiet chats with a new exchange are picked; a resumed chat yields only its new turns', () => {
    const d = mkdtempSync(join(dir, 'p-'));
    const f = join(d, 'sess-1.jsonl');
    w(f, line('user', 'q1') + line('assistant', 'a1'));
    const now = Date.now();
    expect(pendingChats(d, 30, now)).toEqual([]);
    utimesSync(f, new Date(now - 31 * 60_000), new Date(now - 31 * 60_000));
    const [c] = pendingChats(d, 30, now);
    expect(c.sessionId).toBe('sess-1');
    expect(rd(c.partPath, 'utf8').trim().split('\n').length).toBe(2);
    markChatDone(d, c);
    expect(ex(c.partPath)).toBe(false);
    expect(pendingChats(d, 30, now)).toEqual([]);
    ap(f, line('user', 'q2'));
    utimesSync(f, new Date(now - 31 * 60_000), new Date(now - 31 * 60_000));
    expect(pendingChats(d, 30, now)).toEqual([]);
    ap(f, line('assistant', 'a2'));
    utimesSync(f, new Date(now - 31 * 60_000), new Date(now - 31 * 60_000));
    const [c2] = pendingChats(d, 30, now);
    expect(rd(c2.partPath, 'utf8')).toContain('q2');
    expect(rd(c2.partPath, 'utf8')).not.toContain('q1');
    expect(c2.lines).toBe(4);
  });
  test('skippedForChats matches hook file names in commands', () => {
    expect(skippedForChats('bun /app/packages/thalamus/hooks/session-to-connectome.ts', ['session-to-connectome.ts'])).toBe(true);
    expect(skippedForChats('bun /app/hooks/capture-all-events.ts --event-type SessionEnd', ['capture-all-events.ts'])).toBe(true);
    expect(skippedForChats('bun /app/packages/thalamus/hooks/note-suggestions-sessionend.ts', ['session-to-connectome.ts'])).toBe(false);
  });
});
