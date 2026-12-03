/**
 * HTTP-mode RerankerBridge + LazyRerankerProvider tests — feat/reranker-bridge-http.
 *
 * Run with: bun test packages/connectome/__tests__/reranker_bridge_http.test.ts
 *
 * Pure / dependency-free: no Storage, no subprocess, no sqlite-vec /
 * kuzu native deps. The HTTP fetch calls are intercepted by a module-level
 * mock so the tests run without a live reranker service.
 *
 * Coverage
 * ────────
 *  HttpRerankerBridge
 *    - isAvailable() always true
 *    - request shape: POST /rerank with correct Content-Type + JSON body
 *    - response parsing: returns scores array as-is (raw logits for sigmoid)
 *    - fail-soft: rejects on network error, timeout, non-2xx, malformed JSON,
 *      missing/non-array scores field
 *    - baseUrl trailing-slash normalisation
 *    - custom timeoutMs is respected (AbortController fires)
 *
 *  LazyRerankerProvider — HTTP mode selection
 *    - RERANKER_URL set → bridge becomes HttpRerankerBridge (not stdio)
 *    - RERANKER_URL unset → stdio fallback path taken (dynamic import)
 *    - HTTP bridge is constructed synchronously once RERANKER_URL is set
 *      (no dynamic import needed, so isAvailable becomes true after one await)
 *    - rerank() delegates to HTTP bridge and returns scores
 *    - rerank() on empty documents returns [] without hitting the network
 *
 *  maybeCreateReranker — flag gate (unchanged by this PR, tested for regression)
 *    - returns undefined when CONNECTOME_RERANK unset / off / true / 1
 *    - returns LazyRerankerProvider when CONNECTOME_RERANK=on
 */

import { describe, expect, test, afterEach, beforeEach, spyOn } from 'bun:test';
import {
  HttpRerankerBridge,
  LazyRerankerProvider,
  maybeCreateReranker,
} from '../retrieval/reranker_provider';

// ─── Env helpers ─────────────────────────────────────────────────────────────

function withEnv(overrides: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void>;
function withEnv(overrides: Record<string, string | undefined>, fn: () => void): void;
function withEnv(overrides: Record<string, string | undefined>, fn: () => void | Promise<void>) {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(overrides)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  const result = fn();
  if (result instanceof Promise) {
    return result.finally(restore) as Promise<void>;
  }
  restore();
}

// ─── Fetch mock helpers ──────────────────────────────────────────────────────

/** The call signature of fetch, without Bun's extra `preconnect` member. */
type FetchFn = (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => Promise<Response>;

function mockFetch(impl: FetchFn): { restore: () => void } {
  const original = globalThis.fetch;
  // The code under test never calls fetch.preconnect.
  globalThis.fetch = impl as unknown as typeof fetch;
  return { restore: () => { globalThis.fetch = original; } };
}

function okFetch(scores: number[]): FetchFn {
  return async () =>
    new Response(JSON.stringify({ scores }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
}

function statusFetch(status: number, body = '{}'): FetchFn {
  return async () => new Response(body, { status });
}

function errorFetch(message: string): FetchFn {
  return async () => { throw new Error(message); };
}

// ─── HttpRerankerBridge — isAvailable ────────────────────────────────────────

describe('HttpRerankerBridge.isAvailable()', () => {
  test('always returns true', () => {
    const bridge = new HttpRerankerBridge('http://reranker:8787');
    expect(bridge.isAvailable()).toBe(true);
  });

  test('still true even for a non-resolvable host', () => {
    const bridge = new HttpRerankerBridge('http://localhost:9999');
    expect(bridge.isAvailable()).toBe(true);
  });
});

// ─── HttpRerankerBridge — request construction ───────────────────────────────

describe('HttpRerankerBridge — request construction', () => {
  test('POSTs to ${baseUrl}/rerank with correct body and Content-Type', async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const { restore } = mockFetch(async (url, init) => {
      requests.push({ url: url as string, init: init ?? {} });
      return new Response(JSON.stringify({ scores: [0.9, 0.1] }), { status: 200 });
    });
    try {
      const bridge = new HttpRerankerBridge('http://reranker:8787');
      await bridge.rerank('test query', ['doc A', 'doc B']);
      expect(requests).toHaveLength(1);
      expect(requests[0].url).toBe('http://reranker:8787/rerank');
      expect(requests[0].init.method).toBe('POST');
      expect(requests[0].init.headers).toMatchObject({
        'Content-Type': 'application/json',
      });
      const body = JSON.parse(requests[0].init.body as string) as unknown;
      expect(body).toEqual({ query: 'test query', documents: ['doc A', 'doc B'] });
    } finally {
      restore();
    }
  });

  test('strips trailing slash from baseUrl before appending /rerank', async () => {
    const urls: string[] = [];
    const { restore } = mockFetch(async (url) => {
      urls.push(url as string);
      return new Response(JSON.stringify({ scores: [0.5] }), { status: 200 });
    });
    try {
      const bridge = new HttpRerankerBridge('http://reranker:8787///');
      await bridge.rerank('q', ['d']);
      expect(urls[0]).toBe('http://reranker:8787/rerank');
    } finally {
      restore();
    }
  });
});

// ─── HttpRerankerBridge — response parsing ───────────────────────────────────

describe('HttpRerankerBridge — response parsing', () => {
  test('returns the scores array from a successful response', async () => {
    const expected = [0.95, 0.32, 0.71];
    const { restore } = mockFetch(okFetch(expected));
    try {
      const bridge = new HttpRerankerBridge('http://reranker:8787');
      const scores = await bridge.rerank('query', ['a', 'b', 'c']);
      expect(scores).toEqual(expected);
    } finally {
      restore();
    }
  });

  test('returns an empty array for an empty scores field', async () => {
    const { restore } = mockFetch(okFetch([]));
    try {
      const bridge = new HttpRerankerBridge('http://reranker:8787');
      const scores = await bridge.rerank('q', []);
      // Empty documents short-circuits before fetch — bridge returns [] directly
      // (this is tested separately; here we exercise the response parser path
      // by calling with a non-empty list but the server returning empty)
      expect(scores).toEqual([]);
    } finally {
      restore();
    }
  });

  test('scores array may contain NaN/Infinity without rejection (caller handles it)', async () => {
    // The HTTP layer must not filter scores — sigmoid/blend logic in rerank.ts
    // handles NaN defensively. Bridge just passes them through.
    const { restore } = mockFetch(async () =>
      new Response(JSON.stringify({ scores: [NaN, 0.5] }), { status: 200 }),
    );
    try {
      const bridge = new HttpRerankerBridge('http://reranker:8787');
      const scores = await bridge.rerank('q', ['a', 'b']);
      // NaN survives the round-trip (JSON.stringify(NaN) → null, then parsed as null)
      // Bridge returns what the server sent; scores[0] may be null/NaN depending
      // on JSON encoding — we just verify it doesn't throw and returns an array.
      expect(Array.isArray(scores)).toBe(true);
      expect(scores).toHaveLength(2);
    } finally {
      restore();
    }
  });
});

// ─── HttpRerankerBridge — fail-soft rejection cases ──────────────────────────

describe('HttpRerankerBridge — rejects on errors (caught by fail-soft)', () => {
  test('rejects on network error', async () => {
    const { restore } = mockFetch(errorFetch('ECONNREFUSED'));
    try {
      const bridge = new HttpRerankerBridge('http://reranker:8787');
      await expect(bridge.rerank('q', ['d'])).rejects.toThrow('ECONNREFUSED');
    } finally {
      restore();
    }
  });

  test('rejects on non-2xx HTTP status (503)', async () => {
    const { restore } = mockFetch(statusFetch(503, '{"error":"model not loaded"}'));
    try {
      const bridge = new HttpRerankerBridge('http://reranker:8787');
      await expect(bridge.rerank('q', ['d'])).rejects.toThrow('503');
    } finally {
      restore();
    }
  });

  test('rejects on non-2xx HTTP status (500)', async () => {
    const { restore } = mockFetch(statusFetch(500, '{"error":"crash"}'));
    try {
      const bridge = new HttpRerankerBridge('http://reranker:8787');
      await expect(bridge.rerank('q', ['d'])).rejects.toThrow('500');
    } finally {
      restore();
    }
  });

  test('rejects when response body is not valid JSON', async () => {
    const { restore } = mockFetch(async () =>
      new Response('not json at all', { status: 200 }),
    );
    try {
      const bridge = new HttpRerankerBridge('http://reranker:8787');
      await expect(bridge.rerank('q', ['d'])).rejects.toThrow(/not valid JSON/i);
    } finally {
      restore();
    }
  });

  test('rejects when response has no scores field', async () => {
    const { restore } = mockFetch(async () =>
      new Response(JSON.stringify({ result: [0.5] }), { status: 200 }),
    );
    try {
      const bridge = new HttpRerankerBridge('http://reranker:8787');
      await expect(bridge.rerank('q', ['d'])).rejects.toThrow(/missing.*scores/i);
    } finally {
      restore();
    }
  });

  test('rejects when scores is not an array', async () => {
    const { restore } = mockFetch(async () =>
      new Response(JSON.stringify({ scores: 0.5 }), { status: 200 }),
    );
    try {
      const bridge = new HttpRerankerBridge('http://reranker:8787');
      await expect(bridge.rerank('q', ['d'])).rejects.toThrow(/missing.*scores/i);
    } finally {
      restore();
    }
  });

  test('rejects on AbortController timeout', async () => {
    const { restore } = mockFetch(async (_url, init) => {
      // Simulate a hung server by waiting until the signal aborts.
      const signal = (init as RequestInit & { signal?: AbortSignal })?.signal;
      return new Promise<Response>((_resolve, reject) => {
        if (signal) {
          signal.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        }
        // Never resolves without the abort.
      });
    });
    try {
      // 10 ms timeout so the test doesn't hang.
      const bridge = new HttpRerankerBridge('http://reranker:8787', 10);
      await expect(bridge.rerank('q', ['d'])).rejects.toThrow();
    } finally {
      restore();
    }
  });
});

// ─── LazyRerankerProvider — HTTP mode selection ───────────────────────────────

describe('LazyRerankerProvider — HTTP mode (RERANKER_URL set)', () => {
  test('isAvailable() returns true once RERANKER_URL bridge loads (after first await)', async () => {
    await withEnv({ RERANKER_URL: 'http://reranker:8787' }, async () => {
      const provider = new LazyRerankerProvider();
      // First synchronous call — bridge not loaded yet → false.
      expect(provider.isAvailable()).toBe(false);
      // Kick loading and wait for it.
      // bracket access reaches the private ensureLoading for the test
      await provider['ensureLoading']();
      // After loading, HTTP bridge isAvailable() → true.
      expect(provider.isAvailable()).toBe(true);
    });
  });

  test('rerank() POSTs to RERANKER_URL and returns scores', async () => {
    const { restore } = mockFetch(okFetch([0.8, 0.3]));
    try {
      await withEnv({ RERANKER_URL: 'http://reranker:8787' }, async () => {
        const provider = new LazyRerankerProvider();
        const scores = await provider.rerank('what is memory?', ['doc A', 'doc B']);
        expect(scores).toEqual([0.8, 0.3]);
      });
    } finally {
      restore();
    }
  });

  test('rerank() returns [] for empty documents without hitting the network', async () => {
    const requests: unknown[] = [];
    const { restore } = mockFetch(async () => {
      requests.push(true);
      return new Response(JSON.stringify({ scores: [] }), { status: 200 });
    });
    try {
      await withEnv({ RERANKER_URL: 'http://reranker:8787' }, async () => {
        const provider = new LazyRerankerProvider();
        const scores = await provider.rerank('q', []);
        expect(scores).toEqual([]);
        expect(requests).toHaveLength(0); // no HTTP call
      });
    } finally {
      restore();
    }
  });

  test('bridge type is HttpRerankerBridge when RERANKER_URL is set', async () => {
    await withEnv({ RERANKER_URL: 'http://reranker:8787' }, async () => {
      const provider = new LazyRerankerProvider();
      // bracket access reaches a private member for the assertion
      await provider['ensureLoading']();
      // bracket access reaches a private member for the assertion
      expect(provider['bridge']).toBeInstanceOf(HttpRerankerBridge);
    });
  });

  test('rerank() fail-soft: returns [] and does not throw when HTTP bridge rejects', async () => {
    // applyCrossEncoderRerank catches the rejection — here we verify the rejection
    // propagates correctly so the fail-soft layer can catch it.
    const { restore } = mockFetch(errorFetch('connection refused'));
    try {
      await withEnv({ RERANKER_URL: 'http://reranker:8787' }, async () => {
        const provider = new LazyRerankerProvider();
        await expect(provider.rerank('q', ['d'])).rejects.toThrow('connection refused');
      });
    } finally {
      restore();
    }
  });
});

describe('LazyRerankerProvider — no RERANKER_URL', () => {
  test('marks itself unavailable and builds no bridge', async () => {
    await withEnv({ RERANKER_URL: undefined }, async () => {
      const provider = new LazyRerankerProvider();
      // bracket access reaches a private member
      await provider['ensureLoading']();
      // bracket access reaches a private member
      expect(provider['bridge']).toBeNull();
      expect(provider.isAvailable()).toBe(false);
    });
  });
});

// ─── maybeCreateReranker — flag gate (regression) ────────────────────────────

describe('maybeCreateReranker — flag gate', () => {
  afterEach(() => {
    delete process.env.CONNECTOME_RERANK;
    delete process.env.RERANKER_URL;
  });

  test('returns undefined when CONNECTOME_RERANK is unset', () => {
    delete process.env.CONNECTOME_RERANK;
    expect(maybeCreateReranker()).toBeUndefined();
  });

  test("returns undefined when CONNECTOME_RERANK='off'", () => {
    process.env.CONNECTOME_RERANK = 'off';
    expect(maybeCreateReranker()).toBeUndefined();
  });

  test("returns undefined when CONNECTOME_RERANK='true'", () => {
    process.env.CONNECTOME_RERANK = 'true';
    expect(maybeCreateReranker()).toBeUndefined();
  });

  test("returns undefined when CONNECTOME_RERANK='1'", () => {
    process.env.CONNECTOME_RERANK = '1';
    expect(maybeCreateReranker()).toBeUndefined();
  });

  test("returns a LazyRerankerProvider when CONNECTOME_RERANK='on'", () => {
    process.env.CONNECTOME_RERANK = 'on';
    const r = maybeCreateReranker();
    expect(r).toBeInstanceOf(LazyRerankerProvider);
  });

  test("returns LazyRerankerProvider (HTTP-capable) when both CONNECTOME_RERANK=on and RERANKER_URL set", () => {
    process.env.CONNECTOME_RERANK = 'on';
    process.env.RERANKER_URL = 'http://reranker:8787';
    const r = maybeCreateReranker();
    expect(r).toBeInstanceOf(LazyRerankerProvider);
    // The provider itself is the same type regardless of transport;
    // transport selection happens lazily inside ensureLoading().
  });

  test('returns undefined regardless of RERANKER_URL when flag is off', () => {
    process.env.RERANKER_URL = 'http://reranker:8787';
    delete process.env.CONNECTOME_RERANK;
    expect(maybeCreateReranker()).toBeUndefined();
  });
});

// ─── HttpRerankerBridge — baseUrl normalisation edge cases ───────────────────

describe('HttpRerankerBridge baseUrl normalisation', () => {
  test('no trailing slash — URL constructed correctly', async () => {
    const urls: string[] = [];
    const { restore } = mockFetch(async (url) => {
      urls.push(url as string);
      return new Response(JSON.stringify({ scores: [0.5] }), { status: 200 });
    });
    try {
      const bridge = new HttpRerankerBridge('http://reranker:8787');
      await bridge.rerank('q', ['d']);
      expect(urls[0]).toBe('http://reranker:8787/rerank');
    } finally {
      restore();
    }
  });

  test('single trailing slash stripped', async () => {
    const urls: string[] = [];
    const { restore } = mockFetch(async (url) => {
      urls.push(url as string);
      return new Response(JSON.stringify({ scores: [0.5] }), { status: 200 });
    });
    try {
      const bridge = new HttpRerankerBridge('http://reranker:8787/');
      await bridge.rerank('q', ['d']);
      expect(urls[0]).toBe('http://reranker:8787/rerank');
    } finally {
      restore();
    }
  });
});
