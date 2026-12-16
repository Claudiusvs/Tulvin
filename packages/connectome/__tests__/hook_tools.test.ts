/**
 * hook_context and hook_capture: the tools Claude plugin hooks call (type
 * "mcp_tool") so the Claude apps get identity on the first prompt, related
 * memories before each prompt, and periodic conversation checkpoints.
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome } from '../engram';
import { createIdentityToolProvider, engramGist } from '../mcp/identity-tools';
import { scopeForTool } from '../mcp/oauth/scopes';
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
const auth = (scopes: string[]) => ({ http: { authInfo: { token: 't', clientId: 'c', scopes, extra: { subject: 'pat', groupId: 'g1', clientName: 'Claude' } } } });
const parse = (r: any) => JSON.parse(r.content[0].text);

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'hook-tools-test-'));
  const soma = join(dir, 'soma');
  mkdirSync(soma);
  writeFileSync(join(soma, 'MISSION.md'), '# Mission\nBuild a portable self.\n');
  connectome = new Connectome({ sqlite: { path: ':memory:' }, kuzu: { path: join(dir, 'kuzu') }, embeddingAdapterOverride: new MockEmbeddingAdapter(), embeddingMode: 'eager' });
  connectome.init();
  const identity = { principalName: 'Pat', principalDir: soma };
  const fake = {
    registerTool: (name: string, _cfg: unknown, h: any) => { handlers.set(name, h); return {}; },
    registerResource: () => ({}),
    registerPrompt: () => ({}),
  } as any;
  createIdentityToolProvider({ resolve: () => identity as any })(fake, connectome);
});

afterAll(async () => {
  await connectome.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('hook_context', () => {
  test('first prompt of a session carries the identity bundle as hook output', async () => {
    const out = parse(await handlers.get('hook_context')!({ session_id: 's1', prompt: 'hi' }, auth(['identity:read', 'memory:read'])));
    expect(out.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
    expect(out.hookSpecificOutput.additionalContext).toContain('<identity source="hook_context">');
    expect(out.hookSpecificOutput.additionalContext).toContain('portable self');
  });
  test('later prompts in the same session do not repeat the identity', async () => {
    const out = parse(await handlers.get('hook_context')!({ session_id: 's1', prompt: 'ok' }, auth(['identity:read', 'memory:read'])));
    expect(JSON.stringify(out)).not.toContain('<identity');
  });
  test('without identity:read the hook gets an empty object', async () => {
    expect(parse(await handlers.get('hook_context')!({ session_id: 's2' }, auth(['memory:read'])))).toEqual({});
  });
  test('the answer stays within max_chars', async () => {
    const out = parse(await handlers.get('hook_context')!({ session_id: 's3', prompt: 'x', max_chars: 1000 }, auth(['identity:read'])));
    expect(out.hookSpecificOutput.additionalContext.length).toBeLessThanOrEqual(1000);
  });
});

describe('hook_capture', () => {
  test('stores a quarantined checkpoint every N turns and otherwise does nothing', async () => {
    const h = handlers.get('hook_capture')!;
    const reply = 'We agreed to test the plugin on the web first, then on the iPhone tomorrow.';
    for (let i = 1; i <= 3; i++) expect(parse(await h({ session_id: 'cap', last_message: reply, every: 3 }, auth(['memory:write'])))).toEqual({});
    const stored = connectome.storage.sqlite.listTagged('hook_capture', 10, 'episodic');
    expect(stored.length).toBe(1);
    expect(stored[0].tags).toContain('quarantine');
    expect(engramGist(stored[0])).toContain('test the plugin on the web');
  });
  test('without memory:write nothing is stored', async () => {
    const h = handlers.get('hook_capture')!;
    await h({ session_id: 'nocap', last_message: 'x'.repeat(100), every: 1 }, auth(['memory:read']));
    expect(connectome.storage.sqlite.listTagged('hook_capture', 10, 'episodic').length).toBe(1);
  });
});

describe('scopes', () => {
  test('hook tools map to the least scope they need', () => {
    expect(scopeForTool('hook_context')).toBe('identity:read');
    expect(scopeForTool('hook_capture')).toBe('memory:write');
  });
});
