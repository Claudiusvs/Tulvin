/**
 * Unit tests for the recall-eval --via-mcp transport.
 *
 * Covers the PURE helpers in eval/mcp-client.ts:
 *   resolveMcpClientConfig, parseSseJson, parseRetrieveResult,
 *   and retrieveViaMcp / initMcpSession against a stubbed global fetch.
 *
 * IMPORTANT: these import from `../eval/mcp-client`, which (like `../eval/metrics`)
 * pulls in NO native deps — only `import type { Engram }` (erased at runtime) and
 * the global `fetch`. So the test runs in a local/CI checkout with no Ollama,
 * no sqlite-vec, no Kuzu, and crucially NO second Kuzu connection — which is the
 * whole point of the --via-mcp mode (the daemon holds the single-writer Kuzu
 * lock; this transport opens no DB at all).
 *
 * Run with:
 *   bun test packages/connectome/__tests__/recall_eval_mcp_client.test.ts
 */

import { describe, expect, test, afterEach } from 'bun:test';
import {
  resolveMcpClientConfig,
  parseSseJson,
  parseRetrieveResult,
  initMcpSession,
  retrieveViaMcp,
  type McpClientConfig,
} from '../eval/mcp-client';

// ─── resolveMcpClientConfig ─────────────────────────────────────────────────

describe('resolveMcpClientConfig', () => {
  test('defaults url to localhost:8766 with empty env', () => {
    const cfg = resolveMcpClientConfig({}, {});
    expect(cfg.url).toBe('http://localhost:8766/');
    expect(cfg.token).toBeUndefined();
    expect(cfg.timeoutMs).toBe(30_000);
  });

  test('reads CONNECTOME_MCP_URL / CONNECTOME_MCP_TOKEN from env', () => {
    const cfg = resolveMcpClientConfig(
      {},
      { CONNECTOME_MCP_URL: 'http://memory-host:9000/', CONNECTOME_MCP_TOKEN: 'sekret' },
    );
    expect(cfg.url).toBe('http://memory-host:9000/');
    expect(cfg.token).toBe('sekret');
  });

  test('explicit overrides win over env', () => {
    const cfg = resolveMcpClientConfig(
      { url: 'http://override/', token: 'tok2', timeoutMs: 5000 },
      { CONNECTOME_MCP_URL: 'http://env/', CONNECTOME_MCP_TOKEN: 'envtok' },
    );
    expect(cfg.url).toBe('http://override/');
    expect(cfg.token).toBe('tok2');
    expect(cfg.timeoutMs).toBe(5000);
  });
});

// ─── parseSseJson ────────────────────────────────────────────────────────────

describe('parseSseJson', () => {
  test('parses the first data: line of an SSE frame', () => {
    const body = 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n\n';
    const parsed = parseSseJson(body);
    expect(parsed.result.ok).toBe(true);
  });

  test('tolerates trailing whitespace / CR on the data line', () => {
    const body = 'data: {"id":7}  \r\n';
    expect(parseSseJson(body).id).toBe(7);
  });

  test('takes the FIRST data: line when several are present', () => {
    const body = 'data: {"id":1}\ndata: {"id":2}\n';
    expect(parseSseJson(body).id).toBe(1);
  });

  test('falls back to plain-JSON body when no SSE framing', () => {
    expect(parseSseJson('{"id":42}').id).toBe(42);
    expect(parseSseJson('[1,2,3]')).toEqual([1, 2, 3]);
  });

  test('throws on a non-JSON, non-SSE body', () => {
    expect(() => parseSseJson('not json at all')).toThrow();
  });

  test('throws on a malformed JSON data payload', () => {
    expect(() => parseSseJson('data: {oops')).toThrow();
  });
});

// ─── parseRetrieveResult ─────────────────────────────────────────────────────

describe('parseRetrieveResult', () => {
  function rpcWith(payload: unknown): any {
    return {
      jsonrpc: '2.0',
      id: 1,
      result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
    };
  }

  test('extracts engram + score pairs from content[0].text', () => {
    const payload = [
      { engram: { id: 'sem-1', type: 'semantic' }, score: 0.9 },
      { engram: { id: 'epi-2', type: 'episodic' }, score: 0.4 },
    ];
    const out = parseRetrieveResult(rpcWith(payload));
    expect(out).toHaveLength(2);
    expect(out[0].engram.id).toBe('sem-1');
    expect(out[0].score).toBe(0.9);
    expect(out[1].engram.id).toBe('epi-2');
  });

  test('defaults a missing score to 0', () => {
    const out = parseRetrieveResult(rpcWith([{ engram: { id: 'x', type: 'semantic' } }]));
    expect(out[0].score).toBe(0);
  });

  test('handles an empty result array', () => {
    expect(parseRetrieveResult(rpcWith([]))).toEqual([]);
  });

  test('surfaces a JSON-RPC error as a thrown Error', () => {
    expect(() =>
      parseRetrieveResult({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'boom' } }),
    ).toThrow(/boom/);
  });

  test('throws when content[0].text is absent and no structuredContent', () => {
    expect(() => parseRetrieveResult({ result: {} })).toThrow(/unexpected tools\/call result/);
  });

  test('accepts structuredContent array fallback', () => {
    const out = parseRetrieveResult({
      result: { structuredContent: [{ engram: { id: 'z', type: 'working' }, score: 1 }] },
    });
    expect(out[0].engram.id).toBe('z');
  });

  test('throws when a result item has no .engram', () => {
    expect(() => parseRetrieveResult(rpcWith([{ score: 0.5 }]))).toThrow(/missing \.engram/);
  });

  test('throws when the payload is not an array', () => {
    expect(() => parseRetrieveResult(rpcWith({ engram: { id: 'a' } }))).toThrow(/not an array/);
  });
});

// ─── retrieveViaMcp / initMcpSession against a stubbed fetch ──────────────────

describe('retrieveViaMcp (stubbed fetch — no real daemon, no Kuzu)', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const CFG: McpClientConfig = { url: 'http://stub/', token: 'tok', timeoutMs: 1000 };

  function sseResponse(payload: unknown, status = 200): Response {
    const rpc = {
      jsonrpc: '2.0',
      id: 1,
      result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
    };
    const body = `data: ${JSON.stringify(rpc)}\n\n`;
    return new Response(body, {
      status,
      headers: { 'content-type': 'text/event-stream' },
    });
  }

  test('sends a tools/call for connectome_retrieve and parses the SSE result', async () => {
    const calls: Array<{ url: string; body: any; headers: any }> = [];
    globalThis.fetch = (async (url: any, init: any) => {
      calls.push({ url: String(url), body: JSON.parse(init.body), headers: init.headers });
      return sseResponse([{ engram: { id: 'sem-hit', type: 'semantic' }, score: 0.77 }]);
    }) as typeof fetch;

    const out = await retrieveViaMcp(CFG, { text: 'photosynthesis', limit: 10 }, { id: 'sess-9' });
    expect(out).toHaveLength(1);
    expect(out[0].engram.id).toBe('sem-hit');
    expect(out[0].score).toBe(0.77);

    expect(calls).toHaveLength(1);
    const c = calls[0];
    expect(c.body.method).toBe('tools/call');
    expect(c.body.params.name).toBe('connectome_retrieve');
    expect(c.body.params.arguments.text).toBe('photosynthesis');
    expect(c.body.params.arguments.limit).toBe(10);
    // CRITICAL: no session_id in the tool args → stateless retrieval, no writes.
    expect(c.body.params.arguments.session_id).toBeUndefined();
    // Bearer auth + mcp-session-id threaded through.
    expect(c.headers.authorization).toBe('Bearer tok');
    expect(c.headers['mcp-session-id']).toBe('sess-9');
  });

  test('passes the types filter through to the tool args when set', async () => {
    let captured: any;
    globalThis.fetch = (async (_url: any, init: any) => {
      captured = JSON.parse(init.body);
      return sseResponse([]);
    }) as typeof fetch;

    await retrieveViaMcp(CFG, { text: 'x', limit: 5, types: ['semantic', 'episodic'] });
    expect(captured.params.arguments.types).toEqual(['semantic', 'episodic']);
  });

  test('omits mcp-session-id header when there is no session (stateless daemon)', async () => {
    let headers: any;
    globalThis.fetch = (async (_url: any, init: any) => {
      headers = init.headers;
      return sseResponse([]);
    }) as typeof fetch;

    await retrieveViaMcp(CFG, { text: 'x', limit: 5 }, {});
    expect(headers['mcp-session-id']).toBeUndefined();
  });

  test('throws a descriptive error on HTTP 4xx', async () => {
    globalThis.fetch = (async () =>
      new Response('nope', { status: 401 })) as unknown as typeof fetch;
    await expect(retrieveViaMcp(CFG, { text: 'x', limit: 5 })).rejects.toThrow(/HTTP 401/);
  });

  test('throws a descriptive error when the endpoint is unreachable', async () => {
    globalThis.fetch = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    await expect(retrieveViaMcp(CFG, { text: 'x', limit: 5 })).rejects.toThrow(/unreachable/);
  });

  test('surfaces a JSON-RPC tool error', async () => {
    globalThis.fetch = (async () => {
      const rpc = { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'retrieve blew up' } };
      return new Response(`data: ${JSON.stringify(rpc)}\n\n`, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as unknown as typeof fetch;
    await expect(retrieveViaMcp(CFG, { text: 'x', limit: 5 })).rejects.toThrow(/retrieve blew up/);
  });
});

describe('initMcpSession (stubbed fetch)', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const CFG: McpClientConfig = { url: 'http://stub/', timeoutMs: 1000 };

  test('returns the mcp-session-id header when present (stateful)', async () => {
    globalThis.fetch = (async () =>
      new Response('data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'mcp-session-id': 'sid-123' },
      })) as unknown as typeof fetch;
    const s = await initMcpSession(CFG);
    expect(s.id).toBe('sid-123');
  });

  test('returns undefined id when no header (stateless daemon)', async () => {
    globalThis.fetch = (async () =>
      new Response('data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })) as unknown as typeof fetch;
    const s = await initMcpSession(CFG);
    expect(s.id).toBeUndefined();
  });

  test('throws with a token hint on HTTP 401', async () => {
    globalThis.fetch = (async () =>
      new Response('unauthorized', { status: 401 })) as unknown as typeof fetch;
    await expect(initMcpSession(CFG)).rejects.toThrow(/CONNECTOME_MCP_TOKEN/);
  });

  test('throws an actionable error when the daemon is unreachable', async () => {
    globalThis.fetch = (async () => {
      throw new Error('connect ECONNREFUSED');
    }) as unknown as typeof fetch;
    await expect(initMcpSession(CFG)).rejects.toThrow(/could not reach/);
  });
});
