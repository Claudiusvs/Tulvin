/**
 * harness.test.ts — the message pipeline with a fake runner and adapter.
 *
 * Run with: bun test packages/interactive/__tests__/harness.test.ts
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

import { createInteractiveHarness, buildSystemAppend, buildTurnContent } from '../harness.js';
import { createSessionStore } from '../session-store.js';
import { defaultConfig } from '../config.js';
import { parseRoster } from '../roster.js';
import { chunkText, type ChatAdapter } from '../chat/adapter.js';
import { claudeAgentSdkRunner, type AgentRunner, type TurnRequest } from '../runner.js';

const roster = parseRoster({
  table_name: 'Test Table',
  seats: [
    { id: 'host', role: 'orchestrator', name: 'Ada', voice: 'brief' },
    { id: 'research', role: 'researcher', name: 'Nova', specialists: ['reviewer'] },
  ],
});

let dir: string;
let calls: TurnRequest[];
let sent: Array<[string, string]>;

function fakeRunner(reply = 'ok'): AgentRunner {
  let n = 0;
  return {
    async runTurn(req) {
      calls.push(req);
      return { text: reply, sessionId: `sess-${++n}` };
    },
  };
}

function fakeAdapter(max?: number): ChatAdapter {
  return {
    name: 'fake',
    maxMessageChars: max,
    async start() {},
    async send(id, text) { sent.push([id, text]); },
    async stop() {},
  };
}

function make(over: Partial<Parameters<typeof createInteractiveHarness>[0]> = {}) {
  const config = defaultConfig(dir);
  return createInteractiveHarness({
    config,
    roster,
    runner: fakeRunner(),
    store: createSessionStore({ stateDir: path.join(dir, 'state'), bootId: 'boot' }),
    adapter: fakeAdapter(),
    ...over,
  });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'interactive-harness-'));
  calls = [];
  sent = [];
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('createInteractiveHarness', () => {
  test('first turn is fresh with context, second resumes without it', async () => {
    const h = make();
    const a = await h.handleMessage({ conversationId: 'c1', userId: 'u', text: 'hello' });
    expect(a).toMatchObject({ kind: 'turn', reply: 'ok', seat: 'host', resumed: false, model: 'opus' });
    expect(calls[0]!.resume).toBeUndefined();
    expect(calls[0]!.systemAppend).toContain('You are Ada');
    expect(calls[0]!.systemAppend).toContain('Round Table "Test Table"');
    expect(calls[0]!.systemAppend).toContain('load_identity');

    const b = await h.handleMessage({ conversationId: 'c1', userId: 'u', text: 'again' });
    expect(b.resumed).toBe(true);
    expect(calls[1]!.resume).toBe('sess-1');
    expect(calls[1]!.systemAppend).toBeUndefined();
    expect(sent).toEqual([['c1', 'ok'], ['c1', 'ok']]);
  });

  test('a new process replays the transcript instead of resuming', async () => {
    await make().handleMessage({ conversationId: 'c1', userId: 'u', text: 'remember the codeword' });
    const h2 = make({ store: createSessionStore({ stateDir: path.join(dir, 'state'), bootId: 'boot-2' }) });
    await h2.handleMessage({ conversationId: 'c1', userId: 'u', text: 'what was it?' });
    expect(calls[1]!.resume).toBeUndefined();
    expect(calls[1]!.systemAppend).toContain('User: remember the codeword');
    expect(calls[1]!.systemAppend).toContain('Ada: ok');
  });

  test('bot messages and senders outside the allowlist are ignored', async () => {
    const config = { ...defaultConfig(dir), allowedUserIds: ['me'] };
    const h = make({ config });
    expect((await h.handleMessage({ conversationId: 'c', userId: 'me', text: 'x', fromBot: true })).kind).toBe('ignored');
    expect((await h.handleMessage({ conversationId: 'c', userId: 'other', text: 'x' })).kind).toBe('ignored');
    expect((await h.handleMessage({ conversationId: 'c', userId: 'me', text: 'x' })).kind).toBe('turn');
    expect(calls).toHaveLength(1);
  });

  test('/reset forgets the session', async () => {
    const h = make();
    await h.handleMessage({ conversationId: 'c', userId: 'u', text: 'one' });
    expect((await h.handleMessage({ conversationId: 'c', userId: 'u', text: '/reset' })).kind).toBe('control');
    await h.handleMessage({ conversationId: 'c', userId: 'u', text: 'two' });
    expect(calls[1]!.resume).toBeUndefined();
  });

  test('named seats become a routing hint for the orchestrator', async () => {
    const h = make();
    await h.handleMessage({ conversationId: 'c', userId: 'u', text: '@research find papers on sleep' });
    expect(calls[0]!.content).toContain('<routing-hint>');
    expect(calls[0]!.content).toContain('Nova (seat "research"');
  });

  test('trivial triage answers without running a turn', async () => {
    const h = make({ classifier: async () => 'CLASSIFICATION: TRIVIAL\nANSWER: Hi there.' });
    const r = await h.handleMessage({ conversationId: 'c', userId: 'u', text: 'hello' });
    expect(r).toMatchObject({ kind: 'trivial', reply: 'Hi there.' });
    expect(calls).toHaveLength(0);
  });

  test('live-state questions reach the runner even if the classifier says trivial', async () => {
    const h = make({ classifier: async () => 'CLASSIFICATION: TRIVIAL\nANSWER: 94% done' });
    const r = await h.handleMessage({ conversationId: 'c', userId: 'u', text: 'is the import done yet?' });
    expect(r.kind).toBe('turn');
    expect(r.reply).toBe('ok');
  });

  test('triage band picks the model, with hysteresis on downgrades', async () => {
    let band = 'deep';
    const h = make({ classifier: async () => `CLASSIFICATION: ROUTE\nBAND: ${band}` });
    const config = defaultConfig(dir);
    await h.handleMessage({ conversationId: 'c', userId: 'u', text: 'a' });
    expect(calls[0]!.model).toBe(config.bands.deep);
    band = 'fast';
    await h.handleMessage({ conversationId: 'c', userId: 'u', text: 'b' });
    expect(calls[1]!.model).toBe(config.bands.deep);
    await h.handleMessage({ conversationId: 'c', userId: 'u', text: 'c' });
    expect(calls[2]!.model).toBe(config.bands.fast);
  });

  test('runner errors become a reply, not a crash', async () => {
    const h = make({ runner: { async runTurn() { throw new Error('boom'); } } });
    const r = await h.handleMessage({ conversationId: 'c', userId: 'u', text: 'x' });
    expect(r.kind).toBe('error');
    expect(sent[0]![1]).toContain('boom');
  });

  test('turns in one conversation run in order', async () => {
    const order: string[] = [];
    const runner: AgentRunner = {
      async runTurn(req) {
        const t = req.content;
        await new Promise((r) => setTimeout(r, t === 'first' ? 30 : 1));
        order.push(t);
        return { text: t };
      },
    };
    const h = make({ runner });
    await Promise.all([
      h.handleMessage({ conversationId: 'c', userId: 'u', text: 'first' }),
      h.handleMessage({ conversationId: 'c', userId: 'u', text: 'second' }),
    ]);
    expect(order).toEqual(['first', 'second']);
  });

  test('long replies are split to the adapter limit', async () => {
    const h = make({ runner: fakeRunner('a'.repeat(25)), adapter: fakeAdapter(10) });
    await h.handleMessage({ conversationId: 'c', userId: 'u', text: 'x' });
    expect(sent.map(([, t]) => t.length)).toEqual([10, 10, 5]);
  });

  test('persona file is included on fresh sessions', async () => {
    const personaDir = path.join(dir, 'personas');
    fs.mkdirSync(personaDir);
    fs.writeFileSync(path.join(personaDir, 'host.md'), 'Likes tidy lists.');
    const h = make({ personaDir, identityText: '<identity>who</identity>' });
    await h.handleMessage({ conversationId: 'c', userId: 'u', text: 'x' });
    expect(calls[0]!.systemAppend).toContain('Likes tidy lists.');
    expect(calls[0]!.systemAppend).toContain('<identity>who</identity>');
    expect(calls[0]!.systemAppend).not.toContain('call load_identity');
  });
});

describe('helpers', () => {
  test('buildTurnContent leaves plain text alone', () => {
    expect(buildTurnContent('hi', [])).toBe('hi');
  });
  test('buildSystemAppend includes replay when given', () => {
    expect(buildSystemAppend({ roster, seat: roster.seats[0]!, replay: '<recent-conversation>x</recent-conversation>' }))
      .toContain('<recent-conversation>');
  });
  test('chunkText prefers paragraph breaks', () => {
    const text = `${'a'.repeat(8)}\n\n${'b'.repeat(8)}`;
    expect(chunkText(text, 12)).toEqual(['a'.repeat(8), 'b'.repeat(8)]);
    expect(chunkText('short', 0)).toEqual(['short']);
  });
});

describe('claudeAgentSdkRunner', () => {
  test('passes options to the SDK and collects text and session id', async () => {
    const mod = path.join(dir, 'fake-sdk.ts');
    fs.writeFileSync(mod, `
      export const seen: any[] = [];
      export async function* query(args: any) {
        seen.push(args);
        yield { type: 'system', subtype: 'init', session_id: 'S1' };
        yield { type: 'assistant', message: { content: [{ type: 'text', text: 'part' }] } };
        yield { type: 'result', subtype: 'success', result: 'final answer', session_id: 'S1' };
      }`);
    const runner = claudeAgentSdkRunner({ cwd: dir, memoryUrl: 'http://localhost:8766/', memoryToken: 't', sdkModule: mod });
    const streamed: string[] = [];
    const r = await runner.runTurn({ content: 'hi', model: 'opus', resume: 'S0', systemAppend: 'ctx', onText: (t) => streamed.push(t) });
    expect(r).toEqual({ text: 'final answer', sessionId: 'S1' });
    expect(streamed).toEqual(['part']);
    const { seen } = await import(mod);
    const opts = seen[0].options;
    expect(seen[0].prompt).toBe('hi');
    expect(opts.resume).toBe('S0');
    expect(opts.model).toBe('opus');
    expect(opts.systemPrompt.append).toBe('ctx');
    expect(opts.mcpServers.tulvin).toEqual({ type: 'http', url: 'http://localhost:8766/', headers: { Authorization: 'Bearer t' } });
    expect(opts.canUseTool).toBeUndefined();
  });

  test('a missing SDK gives an install hint', async () => {
    const runner = claudeAgentSdkRunner({ cwd: dir, sdkModule: '/nonexistent/sdk-module.js' });
    await expect(runner.runTurn({ content: 'x', model: 'm' })).rejects.toThrow(/bun add @anthropic-ai\/claude-agent-sdk/);
  });
});
