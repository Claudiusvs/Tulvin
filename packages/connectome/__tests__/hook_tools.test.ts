/**
 * hook_context and hook_capture: the tools Claude plugin hooks call (type
 * "mcp_tool") so the Claude apps get identity on the first prompt, related
 * memories before each prompt, and periodic conversation checkpoints.
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome } from '../engram';
import { createIdentityToolProvider, engramGist } from '../mcp/identity-tools';
import { scopeForTool } from '../mcp/oauth/scopes';
import type { EmbeddingAdapter } from '../storage/embedding';
import { loopsConfig, type LoopsConfig } from '../../loops/config';

class MockEmbeddingAdapter implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock';
  async embed(): Promise<Float32Array> { return new Float32Array(1024).fill(0.01); }
  async embedBatch(texts: string[]): Promise<Float32Array[]> { return texts.map(() => new Float32Array(1024).fill(0.01)); }
}

let dir: string;
let connectome: Connectome;
let loops: LoopsConfig;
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
  loops = loopsConfig(join(dir, 'loops'));
  createIdentityToolProvider({ resolve: () => identity as any, loops: (subject) => (subject === 'pat' ? loops : null) })(fake, connectome);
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
    expect(scopeForTool('hook_tool_event')).toBe('memory:write');
  });
});

describe('hook_tool_event (self-improvement loops)', () => {
  const h = () => handlers.get('hook_tool_event')!;
  test('a Skill call is logged with the connector surface; the same call twice counts once', async () => {
    const ev = { session_id: 'loop1', tool_name: 'Skill', tool_use_id: 'tu1', skill: 'recall' };
    expect(parse(await h()(ev, auth(['memory:write'])))).toEqual({});
    await h()(ev, auth(['memory:write']));
    const lines = readFileSync(loops.skillLog, 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.length).toBe(1);
    expect(lines[0]).toMatchObject({ skill: 'recall', outcome: 'success', surface: 'connector:claude' });
  });
  test('an unfilled ${...} placeholder is ignored, and a failure is recorded as one', async () => {
    await h()({ session_id: 'loop1', tool_name: 'Skill', tool_use_id: 'tu2', skill: 'cite', error: '${error}', failed: 'true' }, auth(['memory:write']));
    await h()({ session_id: 'loop1', tool_name: 'Read', tool_use_id: 'tu3', skill: '${tool_input.skill}' }, auth(['memory:write']));
    const lines = readFileSync(loops.skillLog, 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.skill, l.outcome])).toEqual([['recall', 'success'], ['cite', 'failure']]);
  });
  test('fifteen calls in a session write a retrospective', async () => {
    for (let i = 0; i < 15; i++) await h()({ session_id: 'loop2', tool_name: 'Read', tool_use_id: `r${i}` }, auth(['memory:write']));
    expect(readdirSync(loops.retrosDir).some((f) => f.endsWith('-loop2.md'))).toBe(true);
  });
  test('a correcting prompt reaches the mistakes ledger through hook_context', async () => {
    await handlers.get('hook_capture')!({ session_id: 'loop3', last_message: 'I renamed the folder to drafts/.', every: 100 }, auth(['memory:write']));
    await handlers.get('hook_context')!({ session_id: 'loop3', prompt: "No, that's wrong, I said archive/" }, auth(['identity:read', 'memory:read', 'memory:write']));
    expect(readFileSync(loops.mistakesFile, 'utf-8')).toContain('I renamed the folder');
  });
  test('without memory:write, or with loops off for the subject, nothing is written', async () => {
    const before = readFileSync(loops.skillLog, 'utf-8');
    await h()({ session_id: 'loop4', tool_name: 'Skill', tool_use_id: 'x1', skill: 'recall' }, auth(['memory:read']));
    const other = { http: { authInfo: { token: 't', clientId: 'c', scopes: ['memory:write'], extra: { subject: 'sam', groupId: 'g1', clientName: 'Claude' } } } };
    await h()({ session_id: 'loop4', tool_name: 'Skill', tool_use_id: 'x2', skill: 'recall' }, other);
    expect(readFileSync(loops.skillLog, 'utf-8')).toBe(before);
    expect(existsSync(join(dir, 'loops', 'sam'))).toBe(false);
  });
});
