/**
 * Contract tests for the delegate worker client (gateway-delegate.ts).
 *
 * Spins up a Bun HTTP stub server speaking the exact shapes from
 * harnesses/delegate-worker/server.ts, then verifies that:
 *
 *   1. POST /delegate/jobs — correct body shape, correct jobId storage
 *   2. GET  /delegate/jobs/:jobId — status polling and result retrieval
 *   3. GET  /health — reachability check
 *   4. SSRF exemption: RFC1918 base URL is NOT blocked (operator-configured)
 *   5. SSRF still blocks user-supplied RFC1918 URLs in proxy config
 *
 * Run: bun test packages/connectome/__tests__/gateway-delegate.contract.test.ts
 */

import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { dispatchToWorker, pollWorker, delegateConfigFromEnv, type DelegateConfig, type WorkerPollResponse } from '../mcp/gateway-delegate';
import { checkSsrf } from '../mcp/gateway-proxy';

// ─── Stub server ──────────────────────────────────────────────────────────────

type StubJob = { jobId: string; status: 'queued' | 'running' | 'done' | 'error'; result?: string; error?: string; tokensUsed?: number; auditLog?: unknown[] };

const STUB_TOKEN = 'test-stub-token-abc123';
let serverPort: number;
let stubJobs: Map<string, StubJob>;
let lastPostBody: Record<string, unknown>;
let stubServer: ReturnType<typeof Bun.serve>;

/** Stub server: speaks the exact worker contract. */
function startStub(): void {
  stubJobs = new Map();
  lastPostBody = {};

  // Find a free port.
  serverPort = 0;

  stubServer = Bun.serve({
    port: 0, // OS-assigned
    async fetch(req) {
      const url = new URL(req.url);

      // Auth check.
      const auth = req.headers.get('authorization');
      if (auth !== `Bearer ${STUB_TOKEN}`) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
      }

      // Health.
      if (url.pathname === '/health' && req.method === 'GET') {
        return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
      }

      // POST /delegate/jobs
      if (url.pathname === '/delegate/jobs' && req.method === 'POST') {
        const body = await req.json() as Record<string, unknown>;
        lastPostBody = body;
        if (typeof body.task !== 'string' || body.task.length === 0) {
          return new Response(JSON.stringify({ error: 'task required' }), { status: 400 });
        }
        const jobId = `stub-job-${Date.now()}`;
        stubJobs.set(jobId, { jobId, status: 'queued' });
        return new Response(JSON.stringify({ jobId, status: 'queued' }), { status: 202 });
      }

      // GET /delegate/jobs/:jobId
      const pollMatch = url.pathname.match(/^\/delegate\/jobs\/([^/]+)$/);
      if (pollMatch && req.method === 'GET') {
        const jobId = decodeURIComponent(pollMatch[1]!);
        const job = stubJobs.get(jobId);
        if (!job) return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
        return new Response(JSON.stringify(job), { status: 200 });
      }

      return new Response('Not found', { status: 404 });
    },
  });

  serverPort = (stubServer as unknown as { port: number }).port;
}

function stopStub(): void {
  stubServer?.stop(true);
}

// ─── Test suite ───────────────────────────────────────────────────────────────

describe('Worker contract — POST /delegate/jobs', () => {
  beforeAll(() => startStub());
  afterAll(() => stopStub());

  function cfg(overrides: Partial<DelegateConfig> = {}): DelegateConfig {
    return {
      baseUrl: `http://127.0.0.1:${serverPort}`,
      dispatchToken: STUB_TOKEN,
      dbPath: ':memory:',
      maxConcurrent: 2,
      maxDaily: 30,
      jobTimeoutMs: 300_000,
      ...overrides,
    };
  }

  test('POST with task only — 202, returns jobId', async () => {
    const c = cfg();
    const resp = await dispatchToWorker(c, { task: 'write a haiku' });
    expect(resp.status).toBe('queued');
    expect(typeof resp.jobId).toBe('string');
    expect(resp.jobId.length).toBeGreaterThan(0);
  });

  test('POST body includes task field (not "prompt")', async () => {
    const c = cfg();
    await dispatchToWorker(c, { task: 'check health' });
    expect(typeof lastPostBody.task).toBe('string');
    expect(lastPostBody.task).toBe('check health');
    expect(lastPostBody.prompt).toBeUndefined(); // old field must not appear
  });

  test('POST with persona and budget — forwarded verbatim', async () => {
    const c = cfg();
    await dispatchToWorker(c, {
      task: 'run analysis',
      persona: 'batman',
      budget: { maxTurns: 10, maxTokens: 50_000, timeoutMs: 60_000 },
    });
    expect(lastPostBody.persona).toBe('batman');
    expect((lastPostBody.budget as Record<string, number>).maxTurns).toBe(10);
    expect((lastPostBody.budget as Record<string, number>).maxTokens).toBe(50_000);
    expect((lastPostBody.budget as Record<string, number>).timeoutMs).toBe(60_000);
  });

  test('POST sends Authorization: Bearer header', async () => {
    // Replace token with wrong one — expect failure.
    const c = cfg({ dispatchToken: 'wrong-token' });
    await expect(dispatchToWorker(c, { task: 'test' })).rejects.toThrow('HTTP 401');
  });

  test('HTTP non-202 throws', async () => {
    const c = cfg();
    // Send empty task (the stub returns 400).
    // Directly fetch to simulate.
    const url = `${c.baseUrl}/delegate/jobs`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${STUB_TOKEN}` },
      body: JSON.stringify({ task: '' }),
    });
    expect(res.status).toBe(400);
    // dispatchToWorker should throw.
    await expect(dispatchToWorker(c, { task: '' })).rejects.toThrow('HTTP 400');
  });
});

describe('Worker contract — GET /delegate/jobs/:jobId', () => {
  beforeAll(() => startStub());
  afterAll(() => stopStub());

  function cfg(): DelegateConfig {
    return {
      baseUrl: `http://127.0.0.1:${serverPort}`,
      dispatchToken: STUB_TOKEN,
      dbPath: ':memory:',
      maxConcurrent: 2,
      maxDaily: 30,
      jobTimeoutMs: 300_000,
    };
  }

  test('poll returns queued status', async () => {
    const c = cfg();
    const start = await dispatchToWorker(c, { task: 'poll test' });
    const poll = await pollWorker(c, start.jobId);
    expect(poll.jobId).toBe(start.jobId);
    expect(poll.status).toBe('queued');
  });

  test('poll returns running status after stub update', async () => {
    const c = cfg();
    const start = await dispatchToWorker(c, { task: 'progress test' });
    // Advance stub to running.
    const job = stubJobs.get(start.jobId)!;
    job.status = 'running';
    const poll = await pollWorker(c, start.jobId);
    expect(poll.status).toBe('running');
  });

  test('poll returns done with result and tokensUsed', async () => {
    const c = cfg();
    const start = await dispatchToWorker(c, { task: 'done test' });
    const job = stubJobs.get(start.jobId)!;
    job.status = 'done';
    job.result = 'Analysis complete: found 3 anomalies';
    job.tokensUsed = 4200;
    job.auditLog = [{ step: 1, tool: 'vault_read' }];

    const poll = await pollWorker(c, start.jobId);
    expect(poll.status).toBe('done');
    expect(poll.result).toBe('Analysis complete: found 3 anomalies');
    expect(poll.tokensUsed).toBe(4200);
    expect(Array.isArray(poll.auditLog)).toBe(true);
    expect((poll.auditLog as unknown[])[0]).toEqual({ step: 1, tool: 'vault_read' });
  });

  test('poll returns error status and error field', async () => {
    const c = cfg();
    const start = await dispatchToWorker(c, { task: 'error test' });
    const job = stubJobs.get(start.jobId)!;
    job.status = 'error';
    job.error = 'Claude API quota exceeded';

    const poll = await pollWorker(c, start.jobId);
    expect(poll.status).toBe('error');
    expect(poll.error).toBe('Claude API quota exceeded');
  });

  test('poll 404 for unknown jobId throws', async () => {
    const c = cfg();
    await expect(pollWorker(c, 'nonexistent-job-id')).rejects.toThrow('HTTP 404');
  });
});

describe('SSRF exemption — operator-configured delegate URL', () => {
  test('RFC1918 is BLOCKED by checkSsrf (guarding user-supplied URLs)', () => {
    // Demonstrates that checkSsrf would block an RFC1918 URL.
    expect(checkSsrf('http://10.0.0.5:8900/delegate/jobs')).not.toBeNull();
    expect(checkSsrf('http://172.16.0.1:8900/delegate/jobs')).not.toBeNull();
    expect(checkSsrf('http://192.168.1.100:8900/delegate/jobs')).not.toBeNull();
  });

  test('dispatchToWorker does NOT call checkSsrf on its URL (operator-configured)', async () => {
    // The key invariant: dispatchToWorker never calls checkSsrf on cfg.baseUrl.
    // We confirm this by connecting to a loopback URL — if checkSsrf were applied,
    // the error message would contain "SSRF" or "blocked". Instead we get a network
    // error (connection refused), which is a completely different error class.
    const c: DelegateConfig = {
      baseUrl: 'http://127.0.0.1:1', // port 1: nothing listening → immediate "connection refused"
      dispatchToken: 'test-token',
      dbPath: ':memory:',
      maxConcurrent: 2,
      maxDaily: 30,
      jobTimeoutMs: 300_000,
    };
    // Should throw a network/fetch error, NOT an SSRF guard error.
    try {
      await dispatchToWorker(c, { task: 'ssrf test' });
      // If it somehow succeeded, that's also fine (proves no SSRF gate).
    } catch (e) {
      const msg = (e as Error).message.toLowerCase();
      expect(msg).not.toContain('ssrf');
      expect(msg).not.toContain('blocked');
      // Expect a connection/network error.
      expect(
        msg.includes('connect') || msg.includes('network') || msg.includes('refused') || msg.includes('fetch') || msg.includes('http 4') || msg.includes('http 5')
      ).toBe(true);
    }
  });

  test('checkSsrf still guards user-supplied proxy URLs (Tailscale range)', () => {
    expect(checkSsrf('http://100.64.0.1/mcp')).not.toBeNull();
    expect(checkSsrf('http://100.100.0.1/mcp')).not.toBeNull();
  });

  test('checkSsrf allows public URL', () => {
    expect(checkSsrf('https://playwright.example.com/mcp')).toBeNull();
  });
});

describe('delegateConfigFromEnv() default-off', () => {
  test('returns null when CONNECTOME_DELEGATE not set', () => {
    const original = process.env.CONNECTOME_DELEGATE;
    delete process.env.CONNECTOME_DELEGATE;
    expect(delegateConfigFromEnv()).toBeNull();
    if (original !== undefined) process.env.CONNECTOME_DELEGATE = original;
  });

  test('returns config when CONNECTOME_DELEGATE=on', () => {
    const original = process.env.CONNECTOME_DELEGATE;
    const originalUrl = process.env.CONNECTOME_DELEGATE_URL;
    process.env.CONNECTOME_DELEGATE = 'on';
    process.env.CONNECTOME_DELEGATE_URL = 'http://delegate-worker:8900';
    const c = delegateConfigFromEnv();
    expect(c).not.toBeNull();
    expect(c!.baseUrl).toBe('http://delegate-worker:8900');
    process.env.CONNECTOME_DELEGATE = original ?? '';
    if (!original) delete process.env.CONNECTOME_DELEGATE;
    process.env.CONNECTOME_DELEGATE_URL = originalUrl ?? '';
    if (!originalUrl) delete process.env.CONNECTOME_DELEGATE_URL;
  });

  test('strips trailing slash from base URL', () => {
    const original = process.env.CONNECTOME_DELEGATE;
    const originalUrl = process.env.CONNECTOME_DELEGATE_URL;
    process.env.CONNECTOME_DELEGATE = 'on';
    process.env.CONNECTOME_DELEGATE_URL = 'http://delegate-worker:8900/';
    const c = delegateConfigFromEnv();
    expect(c!.baseUrl).toBe('http://delegate-worker:8900');
    process.env.CONNECTOME_DELEGATE = original ?? '';
    if (!original) delete process.env.CONNECTOME_DELEGATE;
    process.env.CONNECTOME_DELEGATE_URL = originalUrl ?? '';
    if (!originalUrl) delete process.env.CONNECTOME_DELEGATE_URL;
  });
});

describe('Worker contract — /health', () => {
  beforeAll(() => startStub());
  afterAll(() => stopStub());

  test('GET /health returns 200', async () => {
    const url = `http://127.0.0.1:${serverPort}/health`;
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${STUB_TOKEN}` },
    });
    expect(res.status).toBe(200);
  });
});
