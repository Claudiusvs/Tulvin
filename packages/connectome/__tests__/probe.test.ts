/**
 * Plugin probe (diagnostic, CONNECTOME_PROBE=on): plugin_probe tool, POST /probe,
 * and the instructions marker. Run: bun test packages/connectome/__tests__/probe.test.ts
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome } from '../engram';
import { createConnectomeMcpServer, type ConnectomeMcpHandle } from '../mcp/server';
import { buildOAuthConfig } from '../mcp/oauth/config';
import { createPublicListener, type PublicListener } from '../mcp/oauth/public';
import { OAuthStore } from '../mcp/oauth/store';
import { appendProbe, createProbeToolProvider, probeConfigFromEnv, type ProbeConfig } from '../mcp/probe';
import type { EmbeddingAdapter } from '../storage/embedding';

const ISSUER = 'https://assistant.example.ts.net';
const KEY = 'probe-key-0123456789abcdef';
class Mock implements EmbeddingAdapter {
  readonly dimension = 1024; readonly model = 'mock';
  async embed() { return new Float32Array(1024).fill(0.01); }
  async embedBatch(t: string[]) { return t.map(() => new Float32Array(1024).fill(0.01)); }
}

let dir: string, connectome: Connectome, mcp: ConnectomeMcpHandle, pub: PublicListener, store: OAuthStore, probe: ProbeConfig, token: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'probe-test-'));
  connectome = new Connectome({ sqlite: { path: ':memory:' }, kuzu: { path: join(dir, 'kuzu') }, embeddingAdapterOverride: new Mock(), embeddingMode: 'eager' });
  connectome.init();
  probe = { logPath: join(dir, 'probe.jsonl'), key: KEY, marker: 'Probe marker: reply TULVIN-INSTR-7Q4.' };
  mcp = await createConnectomeMcpServer(connectome, { auth: { token: 'static-token-xyz' }, stateless: true, log: () => {}, toolProviders: [createProbeToolProvider(probe)], instructions: probe.marker });
  store = new OAuthStore(':memory:');
  const config = buildOAuthConfig({ publicUrl: ISSUER, dbPath: ':memory:', subjects: [{ id: 'bruce', groupId: 'g' }] });
  pub = createPublicListener({ config, mcp, store, audit: () => {}, probe });
  token = store.issueToken({ kind: 'access', client_id: 'c', subject: 'bruce', scopes: ['identity:read'], resource: `${ISSUER}/mcp`, family_id: 'f', expires_at: Date.now() + 60_000 });
  store.putClient({ client_id: 'c', kind: 'dcr', client_name: 'Claude', redirect_uris: ['https://claude.ai/cb'], secret_hash: null, token_endpoint_auth_method: 'none', metadata: {}, created_at: 0, fetched_at: 0, expires_at: null });
});
afterAll(async () => { pub.close(); await mcp.close(); await connectome.close(); rmSync(dir, { recursive: true, force: true }); });

const rpc = async (body: unknown) => {
  const r = await pub.fetch(new Request(`${ISSUER}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) }));
  const line = (await r.text()).split('\n').find((l) => l.startsWith('data: '))!;
  return JSON.parse(line.slice(6));
};
const lines = () => readFileSync(probe.logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

describe('plugin probe', () => {
  test('instructions carry the marker', async () => {
    const r = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } });
    expect(r.result.instructions).toBe('Probe marker: reply TULVIN-INSTR-7Q4.');
  });

  test('plugin_probe over OAuth with identity:read logs the client and returns PROBE-OK', async () => {
    const r = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'plugin_probe', arguments: { event: 'SessionStart', handler: 'command', detail: 'hi' } } });
    expect(r.result.content[0].text).toMatch(/^PROBE-OK SessionStart [0-9a-f]{6}$/);
    const last = lines().at(-1);
    expect(last).toMatchObject({ via: 'mcp', client: 'Claude', event: 'SessionStart', handler: 'command', detail: 'hi' });
  });

  test('POST /probe needs the key; everything else is 404', async () => {
    const post = (q: string, init: RequestInit = {}) => pub.fetch(new Request(`${ISSUER}/probe${q}`, { method: 'POST', body: '{"hook_event_name":"UserPromptSubmit"}', ...init }));
    expect((await post('')).status).toBe(404);
    expect((await post('?k=wrong')).status).toBe(404);
    expect((await pub.fetch(new Request(`${ISSUER}/probe?k=${KEY}`))).status).toBe(404);
    const ok = await post(`?k=${KEY}`);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ hookSpecificOutput: { additionalContext: 'PROBE-HTTP-OK' } });
    expect(lines().at(-1)).toMatchObject({ via: 'http', handler: 'http', body: { hook_event_name: 'UserPromptSubmit' } });
    expect((await post('', { headers: { 'x-probe-key': KEY } })).status).toBe(200);
  });

  test('without a key POST /probe stays 404; without the flag nothing is configured', async () => {
    const config = buildOAuthConfig({ publicUrl: ISSUER, dbPath: ':memory:', subjects: [{ id: 'bruce', groupId: 'g' }] });
    const p2 = createPublicListener({ config, mcp, store: new OAuthStore(':memory:'), audit: () => {}, probe: { logPath: probe.logPath } });
    expect((await p2.fetch(new Request(`${ISSUER}/probe?k=${KEY}`, { method: 'POST', body: '{}' }))).status).toBe(404);
    p2.close();
    expect(probeConfigFromEnv({})).toBeNull();
    expect(probeConfigFromEnv({ CONNECTOME_PROBE: 'on', CONNECTOME_PROBE_KEY: 'short' })!.key).toBeUndefined();
  });

  test('the log rotates past its cap', () => {
    const cfg = { logPath: join(dir, 'rot.jsonl'), maxBytes: 10 };
    writeFileSync(cfg.logPath, 'x'.repeat(20));
    appendProbe(cfg, { a: 1 });
    expect(existsSync(cfg.logPath + '.1')).toBe(true);
    expect(readFileSync(cfg.logPath, 'utf8')).toContain('"a":1');
  });
});
