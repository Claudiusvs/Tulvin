/**
 * Embedding warm-up must not stall requests.
 *
 * On a CPU-only host the first embed after a restart loads the model, and
 * Ollama queues every other embed behind that load. Before this fix a
 * connectome_retrieve sent during the load waited for all of it (56 s against
 * a 60 s simulated load); the listeners and the event loop were never blocked,
 * only embedding-dependent requests.
 *
 * Part 1 exercises WarmupAwareEmbeddingAdapter against a gated fake adapter.
 * Part 2 boots the real stack — Ollama adapter, MCP server, OAuth public
 * listener — against a stub HTTP embedding server that holds every /api/embed
 * until the test releases it (a cold model load), and checks that every kind
 * of request is answered promptly meanwhile.
 *
 * Run: bun test packages/connectome/__tests__/embedding_warmup.test.ts
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'bun';
import { Connectome } from '../engram';
import { createConnectomeMcpServer, type ConnectomeMcpHandle } from '../mcp/server';
import { createPublicListener, type PublicListener } from '../mcp/oauth/public';
import { buildOAuthConfig } from '../mcp/oauth/config';
import type { EmbeddingAdapter } from '../storage/embedding';
import {
  EmbeddingNotReadyError,
  WarmupAwareEmbeddingAdapter,
  isEmbeddingNotReady,
} from '../storage/embedding-warmup';

const DIM = 1024;
const vec = () => new Float32Array(DIM).fill(0.01);

/** Fake adapter whose embeds stay pending until release() (or fail via fail()). */
class GatedAdapter implements EmbeddingAdapter {
  readonly dimension = DIM;
  readonly model = 'gated';
  calls = 0;
  private waiters: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];
  private open = false;
  private async gate(): Promise<void> {
    this.calls += 1;
    if (this.open) return;
    await new Promise<void>((resolve, reject) => this.waiters.push({ resolve, reject }));
  }
  async embed(): Promise<Float32Array> { await this.gate(); return vec(); }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    await this.gate();
    return texts.map(vec);
  }
  release(): void { this.open = true; for (const w of this.waiters.splice(0)) w.resolve(); }
  fail(msg: string): void { for (const w of this.waiters.splice(0)) w.reject(new Error(msg)); }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

// ─── Part 1: the adapter ─────────────────────────────────────────────────────

describe('WarmupAwareEmbeddingAdapter', () => {
  test('a request-time embed is bounded while the model warms up, and adds no load', async () => {
    const inner = new GatedAdapter();
    const a = new WarmupAwareEmbeddingAdapter(inner, { coldWaitMs: 50 });
    void a.startWarmup({ attempts: 1 });
    expect(a.state().status).toBe('warming');

    const t0 = performance.now();
    const results = await Promise.allSettled([a.embedForRequest('q1'), a.embedForRequest('q2'), a.embedForRequest('q3')]);
    const elapsed = performance.now() - t0;

    expect(elapsed).toBeLessThan(1000);
    for (const r of results) {
      expect(r.status).toBe('rejected');
      expect(isEmbeddingNotReady((r as PromiseRejectedResult).reason)).toBe(true);
    }
    // Only the warm-up reached the backend: the requests waited on it.
    expect(inner.calls).toBe(1);
    expect(a.state().degraded_requests).toBe(3);

    inner.release();
    await a.startWarmup();
    expect(a.state().status).toBe('ready');
    expect(a.state().warmup_duration_ms).not.toBeNull();
    // Ready: request-time embeds are plain embeds again.
    expect((await a.embedForRequest('q4')).length).toBe(DIM);
  });

  test('without a warm-up, the first request becomes the probe and later requests wait on it', async () => {
    const inner = new GatedAdapter();
    const a = new WarmupAwareEmbeddingAdapter(inner, { coldWaitMs: 30 });
    expect(a.state().status).toBe('cold');
    await expect(a.embedForRequest('first')).rejects.toBeInstanceOf(EmbeddingNotReadyError);
    expect(a.state().status).toBe('warming');
    await expect(a.embedForRequest('second')).rejects.toBeInstanceOf(EmbeddingNotReadyError);
    expect(inner.calls).toBe(1);
    // The orphaned probe finishing marks the model ready.
    inner.release();
    await tick();
    await tick();
    expect(a.isReady()).toBe(true);
  });

  test('a fast backend is never degraded', async () => {
    const inner = new GatedAdapter();
    inner.release();
    const a = new WarmupAwareEmbeddingAdapter(inner, { coldWaitMs: 1000 });
    expect((await a.embedForRequest('x')).length).toBe(DIM);
    expect(a.state()).toMatchObject({ status: 'ready', degraded_requests: 0 });
  });

  test('warm-up retries, then reports failed; a later request probes afresh', async () => {
    const inner = new GatedAdapter();
    const a = new WarmupAwareEmbeddingAdapter(inner, { coldWaitMs: 1000 });
    const logs: string[] = [];
    const done = a.startWarmup({ attempts: 2, retryDelayMs: 1, log: (m) => logs.push(m) });
    await tick();
    inner.fail('connection refused');
    await new Promise((r) => setTimeout(r, 20));
    inner.fail('connection refused');
    const final = await done;
    expect(final.status).toBe('failed');
    expect(final.attempts).toBe(2);
    expect(final.last_error).toBe('connection refused');
    expect(logs).toEqual(['embedding_warmup_retry', 'embedding_warmup_failed']);

    // Backend back: the next request probes, succeeds, and the model is ready.
    inner.release();
    expect((await a.embedForRequest('again')).length).toBe(DIM);
    expect(a.state().status).toBe('ready');
  });

  test('an empty batch never reaches the backend and does not count as warm', async () => {
    const inner = new GatedAdapter();
    const a = new WarmupAwareEmbeddingAdapter(inner);
    expect(await a.embedBatch([])).toEqual([]);
    expect(a.state().status).toBe('cold');
  });
});

// ─── Part 2: the served stack against a slow embedding server ────────────────

interface Stub {
  url: string;
  server: Server<undefined>;
  calls: number;
  release: () => void;
}

/** Ollama stand-in: holds every /api/embed until release() (60 s at most). */
function startSlowEmbeddingStub(): Stub {
  let open = false;
  let releaseAll: () => void = () => {};
  const released = new Promise<void>((r) => { releaseAll = r; });
  const stub: Stub = {
    url: '',
    calls: 0,
    server: undefined as unknown as Server<undefined>,
    release: () => { open = true; releaseAll(); },
  };
  stub.server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    idleTimeout: 120,
    async fetch(req) {
      if (new URL(req.url).pathname !== '/api/embed') return new Response('not found', { status: 404 });
      stub.calls += 1;
      const body = (await req.json()) as { model: string; input: string | string[] };
      if (!open) await Promise.race([released, Bun.sleep(60_000)]);
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      return Response.json({ model: body.model, embeddings: inputs.map(() => Array.from(vec())) });
    },
  });
  stub.url = `http://127.0.0.1:${stub.server.port}`;
  return stub;
}

const RPC_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };

async function rpc(url: string, method: string, params: unknown, token?: string) {
  const t0 = performance.now();
  const res = await fetch(url, {
    method: 'POST',
    headers: { ...RPC_HEADERS, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const raw = await res.text();
  const ms = performance.now() - t0;
  const line = raw.split('\n').find((l) => l.startsWith('data:'));
  let json: any = null;
  try { json = line ? JSON.parse(line.slice(5).trim()) : JSON.parse(raw); } catch { /* non-JSON */ }
  return { status: res.status, json, ms };
}

const callTool = (url: string, name: string, args: unknown, token: string) =>
  rpc(url, 'tools/call', { name, arguments: args }, token);

const toolData = (r: { json: any }) => JSON.parse(r.json.result.content[0].text);
const retrievalMeta = (r: { json: any }) => r.json.result._meta?.['connectome/retrieval'];

const COLD_WAIT_MS = 300;
// Generous ceiling for a bounded request (cold wait + one HTTP round trip on a busy CI box).
const BOUNDED_MS = COLD_WAIT_MS + 1500;
// Requests that never touch the embedding model.
const IMMEDIATE_MS = 1000;
const TOKEN = 'warmup-test-token';
const PROV = { kind: 'agent', ref: 'embedding-warmup-test', time: 1_700_000_000_000, method: 'bun-test' };

describe('served stack while the embedding model warms up', () => {
  let dir: string;
  let stub: Stub;
  let connectome: Connectome;
  let mcp: ConnectomeMcpHandle;
  let internal: Server<undefined>;
  let pub: PublicListener;
  let publicServer: Server<undefined>;
  let internalUrl: string;
  let publicBase: string;
  let seededId: string;
  let deferredId: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'connectome-warmup-test-'));
    stub = startSlowEmbeddingStub();
    connectome = new Connectome({
      sqlite: { path: ':memory:' },
      kuzu: { path: join(dir, 'kuzu') },
      embedding: { host: stub.url, model: 'bge-m3' },
      embeddingColdWaitMs: COLD_WAIT_MS,
      walMaintenance: false,
    });
    connectome.init();
    const seeded = await connectome.semantic.add(
      { subject: 'nightshift', predicate: 'reads', object: 'the warmup ledger', subtype: 'general', source_provenance: PROV as any },
      { skipEmbedding: true },
    );
    seededId = seeded.id;

    mcp = await createConnectomeMcpServer(connectome, { auth: { token: TOKEN }, log: () => {} });
    internal = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: mcp.handler, idleTimeout: 120 });
    internalUrl = `http://127.0.0.1:${internal.port}/mcp`;
    const oauth = buildOAuthConfig({
      publicUrl: 'https://connectome.example.test',
      dbPath: join(dir, 'oauth.sqlite'),
      subjects: [{ id: 'owner', groupId: 'g' }],
    });
    pub = createPublicListener({ config: oauth, mcp, staticToken: TOKEN, audit: () => {} });
    publicServer = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (r, s) => pub.fetch(r, s as any), idleTimeout: 120 });
    publicBase = `http://127.0.0.1:${publicServer.port}`;

    // Boot order as in mcp/start.ts: listeners up, then the warm-up, not awaited.
    void connectome.storage.startEmbeddingWarmup({ attempts: 1 });
    // Let the warm-up's embed reach the stub.
    for (let i = 0; i < 100 && stub.calls === 0; i++) await Bun.sleep(10);
  });

  afterAll(async () => {
    stub?.release();
    internal?.stop(true);
    publicServer?.stop(true);
    pub?.close();
    await mcp?.close();
    await connectome?.close();
    stub?.server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });

  test('the warm-up is in flight and held by the stub', () => {
    expect(stub.calls).toBe(1);
    expect(connectome.storage.embeddingWarmupStatus().status).toBe('warming');
  });

  test('unauthenticated requests get 401 at once on both listeners', async () => {
    const a = await rpc(internalUrl, 'tools/list', {});
    expect(a.status).toBe(401);
    expect(a.ms).toBeLessThan(IMMEDIATE_MS);
    const b = await rpc(`${publicBase}/mcp`, 'tools/list', {});
    expect(b.status).toBe(401);
    expect(b.ms).toBeLessThan(IMMEDIATE_MS);
  });

  test('OAuth resource metadata is served at once', async () => {
    const t0 = performance.now();
    const res = await fetch(`${publicBase}/.well-known/oauth-protected-resource`);
    expect(res.status).toBe(200);
    expect((await res.json()).resource).toBe('https://connectome.example.test/mcp');
    expect(performance.now() - t0).toBeLessThan(IMMEDIATE_MS);
  });

  test('connectome_status answers at once and reports the warm-up', async () => {
    const r = await callTool(internalUrl, 'connectome_status', {}, TOKEN);
    expect(r.status).toBe(200);
    expect(r.ms).toBeLessThan(IMMEDIATE_MS);
    const warm = toolData(r).embedding_warmup;
    expect(warm.status).toBe('warming');
    expect(warm.cold_wait_ms).toBe(COLD_WAIT_MS);
    expect(warm.ready_at).toBeNull();
  });

  test('connectome_retrieve degrades to lexical-only within the bound, marked in _meta', async () => {
    const r = await callTool(internalUrl, 'connectome_retrieve', { text: 'warmup ledger' }, TOKEN);
    expect(r.status).toBe(200);
    expect(r.ms).toBeLessThan(BOUNDED_MS);
    const meta = retrievalMeta(r);
    expect(meta.mode).toBe('lexical_only');
    expect(meta.reason).toBe('embedding_not_ready');
    expect(meta.embedding_warmup.status).toBe('warming');
    expect(toolData(r).map((x: any) => x.engram.id)).toContain(seededId);
  });

  test('connectome_semantic_search falls back to BM25 within the bound', async () => {
    const r = await callTool(internalUrl, 'connectome_semantic_search', { query: 'warmup ledger' }, TOKEN);
    expect(r.status).toBe(200);
    expect(r.ms).toBeLessThan(BOUNDED_MS);
    expect(retrievalMeta(r).mode).toBe('lexical_only');
    const hits = toolData(r);
    expect(hits[0].engram.id).toBe(seededId);
    expect(hits[0].distance).toBeNull();
  });

  test('a write is stored within the bound with its embedding deferred', async () => {
    const r = await callTool(
      internalUrl,
      'connectome_semantic_add',
      { subject: 'deploy', predicate: 'restarts', object: 'the memory service', subtype: 'general', source_provenance: PROV },
      TOKEN,
    );
    expect(r.status).toBe(200);
    expect(r.ms).toBeLessThan(BOUNDED_MS);
    const written = toolData(r);
    expect(written.embeddingDeferred).toBe(true);
    deferredId = written.id;
    expect(connectome.storage.sqlite.get(deferredId)).not.toBeNull();
    expect(connectome.storage.sqlite.getEmbedding(deferredId)).toBeNull();
    expect(connectome.storage.embeddingWarmupStatus().deferred_embeddings).toBe(1);
  });

  test('no request added an embed to the backend queue during the warm-up', () => {
    expect(stub.calls).toBe(1);
    expect(connectome.storage.embeddingWarmupStatus().degraded_requests).toBe(3);
  });

  test('once the model is ready: full retrieval, and the deferred embedding is written', async () => {
    stub.release();
    const final = await connectome.storage.startEmbeddingWarmup();
    expect(final.status).toBe('ready');

    for (let i = 0; i < 200 && !connectome.storage.sqlite.getEmbedding(deferredId); i++) await Bun.sleep(10);
    expect(connectome.storage.sqlite.getEmbedding(deferredId)).not.toBeNull();
    expect(connectome.storage.embeddingWarmupStatus().deferred_embeddings).toBe(0);

    const r = await callTool(internalUrl, 'connectome_retrieve', { text: 'warmup ledger' }, TOKEN);
    expect(r.status).toBe(200);
    expect(retrievalMeta(r)).toBeUndefined();
    const s = await callTool(internalUrl, 'connectome_status', {}, TOKEN);
    expect(toolData(s).embedding_warmup.status).toBe('ready');
  });
});
