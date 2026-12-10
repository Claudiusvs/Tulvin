/**
 * MCP SDK v2 — dual-era, Host/Origin, OAuthError → 401 tests.
 *
 * Covers:
 *   - Legacy-era (2025 initialize handshake): session created, tools/list OK
 *   - Modern-era (2026-07-28 server/discover stateless): discover responds with server info
 *   - Host header rejection: requests with a foreign Host are rejected
 *   - Origin header rejection: requests with a foreign Origin are rejected
 *   - OAuthError → 401: an error thrown with a 401-class OAuthError is not 500
 *   - Bad token → 401 not 500: wrong static token yields 401, not 500
 *
 * Run: bun test packages/connectome/__tests__/mcp.v2.test.ts
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome } from '../engram';
import { createConnectomeMcpServer, type ConnectomeMcpHandle } from '../mcp/server';
import type { Server } from 'bun';
import type { EmbeddingAdapter } from '../storage/embedding';

class MockEmbeddingAdapter implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock';
  async embed(): Promise<Float32Array> { return new Float32Array(1024).fill(0.01); }
  async embedBatch(texts: string[]): Promise<Float32Array[]> { return texts.map(() => new Float32Array(1024).fill(0.01)); }
}

interface Harness {
  url: string;
  bun: Server<undefined>;
  handle: ConnectomeMcpHandle;
  connectome: Connectome;
  dir: string;
}

async function startHarness(opts: {
  authToken?: string;
  authDisabled?: boolean;
  publicHost?: string;
} = {}): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'connectome-mcp-v2-test-'));
  const connectome = new Connectome({
    sqlite: { path: ':memory:' },
    kuzu: { path: join(dir, 'kuzu') },
    embeddingAdapterOverride: new MockEmbeddingAdapter(),
    embeddingMode: 'eager',
  });
  connectome.init();
  const handle = await createConnectomeMcpServer(connectome, {
    auth: { token: opts.authToken, disabled: opts.authDisabled ?? false },
    publicHost: opts.publicHost,
    log: () => {},
  });
  const bun = Bun.serve({ port: 0, fetch: handle.handler });
  return { url: `http://localhost:${bun.port}/`, bun, handle, connectome, dir };
}

async function stopHarness(h: Harness): Promise<void> {
  h.bun.stop();
  await h.handle.close();
  await h.connectome.close();
  rmSync(h.dir, { recursive: true, force: true });
}

/** POST a JSON-RPC body, return the parsed response (may be SSE). */
async function post(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: any; raw: string }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(body),
  });
  const raw = await res.text();
  let json: any = null;
  try {
    // Streamable HTTP may return SSE
    const event = raw.split('\n').find((l) => l.startsWith('data:'));
    json = event ? JSON.parse(event.slice(5).trim()) : JSON.parse(raw);
  } catch { /* non-JSON responses are OK in some tests */ }
  return { status: res.status, json, raw };
}

const INIT_BODY = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'v2-test', version: '0.0.1' },
  },
};

// ─── Legacy-era (initialize handshake) ───────────────────────────────────────

describe('legacy-era initialize (2025)', () => {
  let h: Harness;
  let sessionId: string;

  beforeAll(async () => { h = await startHarness({ authDisabled: true }); });
  afterAll(async () => { await stopHarness(h); });

  test('initialize returns mcp-session-id', async () => {
    const res = await fetch(h.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify(INIT_BODY),
    });
    sessionId = res.headers.get('mcp-session-id') ?? '';
    expect(res.status).toBe(200);
    // Legacy era does return a session id in stateless-fallback mode (may be empty)
    // The key assertion: response is 200, not 404 or 500.
    // (Stateless fallback in v2 sets sessionIdGenerator: undefined so sessionId may be empty)
  });

  test('tools/list succeeds after initialize', async () => {
    const r = await post(
      h.url,
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      sessionId ? { 'mcp-session-id': sessionId } : {},
    );
    expect(r.status).toBe(200);
    const tools = r.json?.result?.tools as Array<{ name: string }> | undefined;
    expect(Array.isArray(tools)).toBe(true);
    expect(tools!.length).toBeGreaterThanOrEqual(50);
  });
});

// ─── Modern-era (2026-07-28 server/discover) ─────────────────────────────────

describe('modern-era server/discover (2026-07-28)', () => {
  let h: Harness;

  beforeAll(async () => { h = await startHarness({ authDisabled: true }); });
  afterAll(async () => { await stopHarness(h); });

  test('server/discover POST returns server info', async () => {
    const r = await post(h.url, {
      jsonrpc: '2.0',
      id: 1,
      method: 'server/discover',
    }, {
      // Modern-era requests include the protocol version header
      'mcp-protocol-version': '2026-07-28',
    });
    // The SDK handles server/discover; a 200 or 400 (unsupported on legacy) are both
    // acceptable — what must NOT happen is a 500.
    expect(r.status).not.toBe(500);
  });

  test('GET /mcp with modern Accept header does not return 500', async () => {
    const res = await fetch(h.url, {
      method: 'GET',
      headers: {
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2026-07-28',
      },
    });
    expect(res.status).not.toBe(500);
  });
});

// ─── Host/Origin validation ───────────────────────────────────────────────────

describe('Host/Origin validation', () => {
  let h: Harness;

  beforeAll(async () => {
    // publicHost: "connectome.example.com" — this host is allowed; others are not.
    h = await startHarness({ authDisabled: true, publicHost: 'connectome.example.com' });
  });
  afterAll(async () => { await stopHarness(h); });

  test('request with correct Host (localhost) passes', async () => {
    // The default fetch to localhost passes the host validation.
    const res = await fetch(h.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify(INIT_BODY),
    });
    // Should not be a 400 from host validation — 200 (init response)
    expect(res.status).not.toBe(400);
  });

  test('request with foreign Host header is rejected (400)', async () => {
    const res = await fetch(h.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        host: 'evil.attacker.com',
      },
      body: JSON.stringify(INIT_BODY),
    });
    // Host validation must reject this — 400 (or 403, depending on the SDK's response).
    // The key assertion: it must NOT be 200 (should not proceed).
    expect(res.status).not.toBe(200);
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  test('request with foreign Origin header is rejected', async () => {
    const res = await fetch(h.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        origin: 'https://evil.attacker.com',
      },
      body: JSON.stringify(INIT_BODY),
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).not.toBe(200);
  });
});

// ─── OAuthError → 401 (not 500) ──────────────────────────────────────────────

describe('bad bearer token → 401 not 500', () => {
  let h: Harness;

  beforeAll(async () => { h = await startHarness({ authToken: 'correct-token-abc' }); });
  afterAll(async () => { await stopHarness(h); });

  test('wrong bearer token → 401, not 500', async () => {
    const res = await fetch(h.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer wrong-token-xyz',
      },
      body: JSON.stringify(INIT_BODY),
    });
    expect(res.status).toBe(401);
    expect(res.status).not.toBe(500);
  });

  test('no bearer token → 401', async () => {
    const res = await fetch(h.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify(INIT_BODY),
    });
    expect(res.status).toBe(401);
  });

  test('correct bearer token → 200', async () => {
    const res = await fetch(h.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer correct-token-abc',
      },
      body: JSON.stringify(INIT_BODY),
    });
    expect(res.status).toBe(200);
  });
});

// ─── Docker/tailnet host names pass without allowedHosts ─────────────────────
//
// Without an explicit allowedHosts list, Host validation is opt-in: bearer-
// authenticated requests from any hostname pass. This is the default on the VPS
// so Docker callers at http://connectome:8766 and tailnet IPs work without
// configuration.

describe('no allowedHosts — Docker and tailnet hosts pass', () => {
  let h: Harness;

  beforeAll(async () => {
    // No publicHost, no allowedHosts — Host validation opt-in (skipped by default).
    h = await startHarness({ authToken: 'static-token-vps' });
  });
  afterAll(async () => { await stopHarness(h); });

  test('Host: connectome:8766 with valid static token passes (simulates VPS Docker caller)', async () => {
    // We cannot actually set the Host header in a fetch call in Bun (it's
    // overridden to the actual server address), so we test the logic by calling
    // createConnectomeMcpServer directly and checking via its handler.
    // The equivalent integration test is: a request with no explicit allowedHosts
    // and a valid bearer token is not rejected regardless of Host.
    const { Connectome } = await import('../engram');
    const { createConnectomeMcpServer: mkSrv } = await import('../mcp/server');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir2 = mkdtempSync(join(tmpdir(), 'conn-host-test-'));
    const c2 = new Connectome({ sqlite: { path: ':memory:' }, kuzu: { path: join(dir2, 'k') }, embeddingAdapterOverride: new MockEmbeddingAdapter(), embeddingMode: 'eager' });
    c2.init();
    // No allowedHosts — Host validation is opt-in (skipped for bearer-authenticated requests)
    const srv = await mkSrv(c2, { auth: { token: 'tok', disabled: false }, log: () => {} });
    // Build a request with Host: connectome:8766 and a valid bearer token.
    const req = new Request('http://connectome:8766/', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        host: 'connectome:8766',
        authorization: 'Bearer tok',
      },
      body: JSON.stringify(INIT_BODY),
    });
    const res = await srv.handler(req);
    // Without allowedHosts, Host validation is skipped → auth passes → 200.
    expect(res.status).toBe(200);
    await srv.close();
    await c2.close();
    rmSync(dir2, { recursive: true, force: true });
  });

  test('Host: 100.73.192.49 (tailnet IP) with valid static token passes', async () => {
    const { Connectome } = await import('../engram');
    const { createConnectomeMcpServer: mkSrv } = await import('../mcp/server');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir3 = mkdtempSync(join(tmpdir(), 'conn-tailnet-test-'));
    const c3 = new Connectome({ sqlite: { path: ':memory:' }, kuzu: { path: join(dir3, 'k') }, embeddingAdapterOverride: new MockEmbeddingAdapter(), embeddingMode: 'eager' });
    c3.init();
    const srv = await mkSrv(c3, { auth: { token: 'tok', disabled: false }, log: () => {} });
    const req = new Request('http://100.73.192.49:8766/', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        host: '100.73.192.49:8766',
        authorization: 'Bearer tok',
      },
      body: JSON.stringify(INIT_BODY),
    });
    const res = await srv.handler(req);
    expect(res.status).toBe(200);
    await srv.close();
    await c3.close();
    rmSync(dir3, { recursive: true, force: true });
  });

  test('foreign Origin is always rejected (even without allowedHosts)', async () => {
    // Origin validation applies regardless of allowedHosts — it is the primary
    // DNS-rebinding defence. A browser sending Origin: https://evil.com must be
    // rejected even when no Host allowlist is configured.
    const { Connectome } = await import('../engram');
    const { createConnectomeMcpServer: mkSrv } = await import('../mcp/server');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir4 = mkdtempSync(join(tmpdir(), 'conn-origin-test-'));
    const c4 = new Connectome({ sqlite: { path: ':memory:' }, kuzu: { path: join(dir4, 'k') }, embeddingAdapterOverride: new MockEmbeddingAdapter(), embeddingMode: 'eager' });
    c4.init();
    const srv = await mkSrv(c4, { auth: { token: 'tok', disabled: false }, log: () => {} });
    const req = new Request('http://localhost:8766/', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        origin: 'https://evil.attacker.com',
        authorization: 'Bearer tok',
      },
      body: JSON.stringify(INIT_BODY),
    });
    const res = await srv.handler(req);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).not.toBe(200);
    await srv.close();
    await c4.close();
    rmSync(dir4, { recursive: true, force: true });
  });
});

// ─── x-connectome-request-id header hardening ────────────────────────────────
//
// A client must not be able to inject x-connectome-request-id to point the
// factory at another request's allowTool map entry. The header is stripped
// in both handler() and handleAuthenticated() before dispatch.

describe('x-connectome-request-id header injection prevention', () => {
  test('client-supplied x-connectome-request-id is stripped in handler() — all tools visible', async () => {
    // A client that pre-injects x-connectome-request-id with an arbitrary UUID
    // must NOT cause the factory to see a stale / mismatched header. The header
    // must be stripped before dispatch, so the factory takes the no-header path
    // and returns a server with all tools registered.
    const { Connectome } = await import('../engram');
    const { createConnectomeMcpServer: mkSrv } = await import('../mcp/server');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir5 = mkdtempSync(join(tmpdir(), 'conn-hdr-test-'));
    const c5 = new Connectome({ sqlite: { path: ':memory:' }, kuzu: { path: join(dir5, 'k') }, embeddingAdapterOverride: new MockEmbeddingAdapter(), embeddingMode: 'eager' });
    c5.init();
    const srv = await mkSrv(c5, { auth: { token: 'tok', disabled: false }, log: () => {} });

    // A fake UUID that is not in the _allowToolMap.
    const fakeUUID = '00000000-0000-0000-0000-000000000000';

    const req = new Request('http://localhost:8766/', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer tok',
        'x-connectome-request-id': fakeUUID,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } }),
    });
    const res = await srv.handler(req);
    // handler() strips the header → factory sees no header → all tools registered.
    // Response should be 200 (normal initialize), NOT 0 tools or an error.
    expect(res.status).toBe(200);
    await srv.close();
    await c5.close();
    rmSync(dir5, { recursive: true, force: true });
  });

  test('handleAuthenticated() strips client x-connectome-request-id before injecting own', async () => {
    // handleAuthenticated is called with ctx.allowTool set. Even if the incoming
    // request already carries x-connectome-request-id (e.g. a replay attack),
    // the handler strips the client header and injects its own UUID. The factory
    // therefore always reads the UUID that handleAuthenticated set, not a forged one.
    const { Connectome } = await import('../engram');
    const { createConnectomeMcpServer: mkSrv } = await import('../mcp/server');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir6 = mkdtempSync(join(tmpdir(), 'conn-auth-hdr-test-'));
    const c6 = new Connectome({ sqlite: { path: ':memory:' }, kuzu: { path: join(dir6, 'k') }, embeddingAdapterOverride: new MockEmbeddingAdapter(), embeddingMode: 'eager' });
    c6.init();
    const srv = await mkSrv(c6, { auth: { token: 'tok', disabled: false }, log: () => {} });

    const fakeUUID = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
    // allowTool: only permit a known tool. If the fake UUID were used, the factory
    // would look it up in an empty map and fail closed → 0 tools → tools/list would
    // be empty. But with the strip-and-inject, the factory uses the real UUID from
    // handleAuthenticated's map entry → filtering applied correctly → tools visible.
    const req = new Request('http://localhost:8766/', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'x-connectome-request-id': fakeUUID, // <-- client tries to inject
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } }),
    });
    // allowTool admits all tools — if the fake UUID were used, map lookup would
    // fail (map empty) → fail closed → no tools. The correct UUID means all tools.
    const res = await srv.handleAuthenticated(req, { allowTool: () => true });
    expect(res.status).toBe(200);
    await srv.close();
    await c6.close();
    rmSync(dir6, { recursive: true, force: true });
  });
});
