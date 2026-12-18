/**
 * hookExtras and onChatTurn: an instance's own start-of-session and per-prompt
 * context in hook_context, and each chat turn handed back for session-end work.
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome } from '../engram';
import { createIdentityToolProvider, cleanCwd, type HookTurn } from '../mcp/identity-tools';
import type { EmbeddingAdapter } from '../storage/embedding';

class MockEmbeddingAdapter implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock';
  async embed(): Promise<Float32Array> { return new Float32Array(1024).fill(0.01); }
  async embedBatch(texts: string[]): Promise<Float32Array[]> { return texts.map(() => new Float32Array(1024).fill(0.01)); }
}

let dir: string;
let connectome: Connectome;
const handlers = new Map<string, (args: any, extra: any) => Promise<any>>();
const auth = (scopes: string[]) => ({ http: { authInfo: { token: 't', clientId: 'c', scopes, extra: { subject: 'pat', clientName: 'Claude' } } } });
const parse = (r: any) => JSON.parse(r.content[0].text);
const extrasCalls: Array<HookTurn & { first: boolean }> = [];
const turns: Array<HookTurn & { role: string }> = [];
let slow = false;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'hook-extras-test-'));
  const soma = join(dir, 'soma');
  mkdirSync(soma);
  writeFileSync(join(soma, 'MISSION.md'), '# Mission\nBuild a portable self.\n');
  connectome = new Connectome({ sqlite: { path: ':memory:' }, kuzu: { path: join(dir, 'kuzu') }, embeddingAdapterOverride: new MockEmbeddingAdapter(), embeddingMode: 'eager' });
  connectome.init();
  const fake = { registerTool: (n: string, _c: unknown, h: any) => { handlers.set(n, h); return {}; }, registerResource: () => ({}), registerPrompt: () => ({}) } as any;
  createIdentityToolProvider({
    resolve: () => ({ principalName: 'Pat', principalDir: soma }) as any,
    hookExtras: async (a) => {
      extrasCalls.push(a);
      if (slow) return new Promise(() => {});
      return a.first ? '<session-brief>hot cache here</session-brief>' : '<reminder>be concise</reminder>';
    },
    onChatTurn: (a) => { turns.push(a); },
  })(fake, connectome);
});

afterAll(async () => {
  await connectome.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('hookExtras', () => {
  test('the first prompt gets the brief after the identity; later prompts get the per-prompt text', async () => {
    const one = parse(await handlers.get('hook_context')!({ session_id: 'x1', prompt: 'hello there', cwd: '/home/claude' }, auth(['identity:read', 'memory:read', 'memory:write'])));
    const ctx = one.hookSpecificOutput.additionalContext as string;
    expect(ctx.indexOf('<identity')).toBeLessThan(ctx.indexOf('<session-brief>'));
    const two = parse(await handlers.get('hook_context')!({ session_id: 'x1', prompt: 'and again' }, auth(['identity:read', 'memory:read'])));
    expect(two.hookSpecificOutput.additionalContext).toContain('<reminder>be concise</reminder>');
    expect(extrasCalls.map((c) => c.first)).toEqual([true, false]);
    expect(extrasCalls[0].cwd).toBe('/home/claude');
    expect(extrasCalls[0].subject).toBe('pat');
  });
  test('without memory:read no extras are asked for', async () => {
    const before = extrasCalls.length;
    await handlers.get('hook_context')!({ session_id: 'x2', prompt: 'hi' }, auth(['identity:read']));
    expect(extrasCalls.length).toBe(before);
  });
  test('a hung extras call does not hang the hook', async () => {
    process.env.CONNECTOME_HOOK_EXTRAS_TIMEOUT_MS = '50';
    slow = true;
    const t0 = Date.now();
    const out = parse(await handlers.get('hook_context')!({ session_id: 'x3', prompt: 'hello there' }, auth(['identity:read', 'memory:read'])));
    slow = false;
    expect(out.hookSpecificOutput.additionalContext).toContain('<identity');
    expect(Date.now() - t0).toBeLessThan(5_000);
  }, 20_000);
});

describe('hook_context parts', () => {
  test('core leaves the extras out, extras carries only them, and each knows its own first prompt', async () => {
    const before = extrasCalls.length;
    const core = parse(await handlers.get('hook_context')!({ session_id: 'p1', prompt: 'hello there', part: 'core' }, auth(['identity:read', 'memory:read'])));
    expect(core.hookSpecificOutput.additionalContext).toContain('<identity');
    expect(core.hookSpecificOutput.additionalContext).not.toContain('session-brief');
    expect(extrasCalls.length).toBe(before);
    const ex = parse(await handlers.get('hook_context')!({ session_id: 'p1', prompt: 'hello there', part: 'extras' }, auth(['identity:read', 'memory:read'])));
    expect(ex.hookSpecificOutput.additionalContext).toBe('<session-brief>hot cache here</session-brief>');
    const ex2 = parse(await handlers.get('hook_context')!({ session_id: 'p1', prompt: 'next', part: 'extras' }, auth(['identity:read', 'memory:read'])));
    expect(ex2.hookSpecificOutput.additionalContext).toBe('<reminder>be concise</reminder>');
  });
  test('only the core call hands the prompt over', async () => {
    turns.length = 0;
    await handlers.get('hook_context')!({ session_id: 'p2', prompt: 'one prompt', part: 'extras' }, auth(['identity:read', 'memory:read', 'memory:write']));
    await handlers.get('hook_context')!({ session_id: 'p2', prompt: 'one prompt', part: 'core' }, auth(['identity:read', 'memory:read', 'memory:write']));
    expect(turns.length).toBe(1);
  });
});

describe('onChatTurn', () => {
  test('prompts and replies are handed over with their role; unfilled cwd placeholders are dropped', async () => {
    turns.length = 0;
    await handlers.get('hook_context')!({ session_id: 'y1', prompt: 'what is a zettel?', cwd: '${cwd}' }, auth(['identity:read', 'memory:read', 'memory:write']));
    await handlers.get('hook_capture')!({ session_id: 'y1', last_message: 'A slip of paper with one idea.', cwd: '/tmp/x' }, auth(['memory:write']));
    expect(turns.map((t) => [t.role, t.text])).toEqual([['user', 'what is a zettel?'], ['assistant', 'A slip of paper with one idea.']]);
    expect(turns[0].cwd).toBeUndefined();
    expect(turns[1].cwd).toBe('/tmp/x');
  });
  test('without memory:write no turn is handed over', async () => {
    turns.length = 0;
    await handlers.get('hook_context')!({ session_id: 'y2', prompt: 'hello' }, auth(['identity:read', 'memory:read']));
    await handlers.get('hook_capture')!({ session_id: 'y2', last_message: 'hi there, a reply' }, auth(['memory:read']));
    expect(turns).toEqual([]);
  });
  test('cleanCwd', () => {
    expect(cleanCwd('${cwd}')).toBeUndefined();
    expect(cleanCwd('')).toBeUndefined();
    expect(cleanCwd('/a')).toBe('/a');
  });
});
