/**
 * Lazy cross-encoder reranker provider.
 *
 * Bridges the Connectome retrieval engine to a cross-encoder (for example
 * `bge-reranker-v2-m3`) served over HTTP. Bring your own service and point
 * RERANKER_URL at it; Connectome does not ship one.
 *
 *  HTTP contract (POST ${RERANKER_URL}/rerank):
 *    request:  { "query": "…", "documents": ["…", …] }
 *    response: { "scores": [<float>, …] }           ← raw logits; sigmoid applied by TS
 *    errors:   non-2xx status or network failure → fail-soft (return original order)
 *    timeout:  RERANKER_HTTP_TIMEOUT_MS (default 30 000 ms)
 *
 *  Requires CONNECTOME_RERANK=on (enforced by maybeCreateReranker). With the
 *  flag on but RERANKER_URL unset, the rerank stage is skipped (fail-soft).
 */

import type { Reranker } from './rerank';

// ─── Shared internal surface ──────────────────────────────────────────────────

/** The minimal bridge surface used internally. */
interface BridgeLike {
  isAvailable(): boolean;
  rerank(query: string, documents: string[]): Promise<number[]>;
}

// ─── HTTP bridge ──────────────────────────────────────────────────────────────

/** POST /rerank request body. */
interface HttpRerankRequest {
  query: string;
  documents: string[];
}

/** POST /rerank success response body. */
interface HttpRerankResponse {
  scores: number[];
}

/**
 * Default per-request timeout for the HTTP reranker (ms).
 * Overridable via RERANKER_HTTP_TIMEOUT_MS for tuning on slower hosts.
 *
 * Reference latencies (bge-reranker-v2-m3, 2-core CPU host, float32):
 *   batch of 10  docs: ~200–500 ms
 *   batch of 50  docs: ~800 ms – 2 s
 *   batch of 100 docs: ~1.5 – 4 s
 * 30 s gives comfortable headroom for a 100-doc batch under load.
 */
const HTTP_TIMEOUT_MS = (() => {
  const v = Number(process.env.RERANKER_HTTP_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? v : 30_000;
})();

/**
 * Stateless HTTP bridge to the reranker sidecar service.
 *
 * `isAvailable()` is always true when RERANKER_URL is set — the URL is wired
 * by compose at container start time so the service is expected to be up.
 * Network failures during `rerank()` are handled by the fail-soft layer in
 * `applyCrossEncoderRerank`; this class never throws from `rerank()` itself —
 * it rejects so the caller's try/catch catches it.
 *
 * Exported for testing; not part of the public module API.
 */
export class HttpRerankerBridge implements BridgeLike {
  readonly baseUrl: string;
  readonly timeoutMs: number;

  constructor(baseUrl: string, timeoutMs = HTTP_TIMEOUT_MS) {
    // Strip trailing slash for predictable URL construction.
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
  }

  /** Always true — the URL being set means the service is expected to exist. */
  isAvailable(): boolean {
    return true;
  }

  /**
   * POST {query, documents} to `${baseUrl}/rerank` and return the scores array.
   *
   * Rejects on:
   *   - network error / connection refused
   *   - AbortController timeout
   *   - non-2xx HTTP status
   *   - malformed JSON response (missing/non-array `scores` field)
   *
   * All rejections are caught by `applyCrossEncoderRerank`'s fail-soft wrapper
   * which returns the composite order instead of propagating the error.
   */
  async rerank(query: string, documents: string[]): Promise<number[]> {
    const body: HttpRerankRequest = { query, documents };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/rerank`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      throw new Error(
        `reranker HTTP ${response.status} from ${this.baseUrl}/rerank`,
      );
    }

    let data: HttpRerankResponse;
    try {
      data = (await response.json()) as HttpRerankResponse;
    } catch (e) {
      throw new Error(`reranker HTTP response not valid JSON: ${e}`);
    }

    if (!Array.isArray(data?.scores)) {
      throw new Error(
        `reranker HTTP response missing 'scores' array (got ${JSON.stringify(data)})`,
      );
    }

    return data.scores as number[];
  }
}

// ─── LazyRerankerProvider ─────────────────────────────────────────────────────

export class LazyRerankerProvider implements Reranker {
  private bridge: BridgeLike | null = null;
  private loading: Promise<void> | null = null;
  private failed = false;

  /**
   * Begin loading the bridge (idempotent).
   *
   * When RERANKER_URL is set, the HTTP bridge is constructed synchronously
   * inside the promise. When unset, the provider marks itself unavailable.
   */
  private ensureLoading(): Promise<void> {
    if (this.loading) return this.loading;
    this.loading = (async () => {
      const rerankerUrl = process.env.RERANKER_URL;
      if (rerankerUrl) {
        this.bridge = new HttpRerankerBridge(rerankerUrl);
        return;
      }
      this.failed = true; // no RERANKER_URL: nothing to call
    })();
    return this.loading;
  }

  /**
   * Sync availability check.
   *
   * Returns true once RERANKER_URL resolves the bridge (after the first
   * ensureLoading() completes — on the very first call the bridge isn't set
   * yet, so we return false and kick the load in the background).
   *
   * The first query post-boot therefore skips rerank (fail-soft composite
   * order) rather than blocking — which is correct per the fail-soft contract.
   */
  isAvailable(): boolean {
    if (this.failed) return false;
    if (!this.bridge) {
      void this.ensureLoading();
      return false;
    }
    try {
      return this.bridge.isAvailable();
    } catch {
      return false;
    }
  }

  /**
   * Score `documents` against `query`. Awaits bridge load then delegates.
   * Rejects when the bridge can't be loaded or isn't available — the rejection
   * is caught by `applyCrossEncoderRerank`'s fail-soft wrapper.
   */
  async rerank(query: string, documents: string[]): Promise<number[]> {
    if (documents.length === 0) return [];
    await this.ensureLoading();
    if (!this.bridge || !this.bridge.isAvailable()) {
      throw new Error('reranker bridge unavailable');
    }
    return this.bridge.rerank(query, documents);
  }
}

/**
 * Construct a reranker for the engine — only when `CONNECTOME_RERANK=on`.
 * The provider calls the HTTP service at RERANKER_URL.
 *
 * Returns `undefined` when the flag is off (the default), so no reranker is
 * wired into the engine and the over-fetch / cross-encode path is never entered.
 */
export function maybeCreateReranker(): Reranker | undefined {
  if (process.env.CONNECTOME_RERANK !== 'on') return undefined;
  return new LazyRerankerProvider();
}
