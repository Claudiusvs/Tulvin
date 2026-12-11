/**
 * Embedding warm-up tracking and bounded request-time embeds.
 *
 * On a CPU-only host the first bge-m3 embed after a restart loads the model
 * into Ollama, which can take minutes. Ollama queues every other embed behind
 * that load, so a request that needs a query vector (connectome_retrieve, the
 * *_search tools, an eager write) waits for the whole load. The HTTP listeners
 * and the event loop stay responsive throughout; only embedding-dependent
 * requests stall, and their clients time out.
 *
 * `WarmupAwareEmbeddingAdapter` wraps the real adapter and:
 *   - marks the model ready on the first successful embed (any caller),
 *   - runs a background warm-up (`startWarmup`) with retries,
 *   - offers `embedForRequest`, which waits at most `coldWaitMs` while the
 *     model is not ready and then throws `EmbeddingNotReadyError`, so the
 *     caller can degrade (lexical-only retrieval, a write with a deferred
 *     embedding) instead of hanging.
 *
 * While the model is cold at most one embed is sent to Ollama on behalf of
 * requests: later requests wait on the one in flight rather than adding to
 * Ollama's queue.
 *
 * `embed` and `embedBatch` keep their unbounded behaviour for background work
 * (ingest, nightly passes), which should wait for the model.
 *
 * Env:
 *   CONNECTOME_EMBED_COLD_WAIT_MS  bound for request-time embeds while the
 *                                  model is not ready (default 2000)
 */

import type { EmbeddingAdapter } from './embedding';

export type EmbeddingWarmupStatus = 'cold' | 'warming' | 'ready' | 'failed';

export interface EmbeddingWarmupState {
  /** cold: no embed tried yet; warming: an embed is in flight; ready: one succeeded; failed: the last one failed. */
  status: EmbeddingWarmupStatus;
  model: string;
  /** Unix ms of the first successful embed, or null. */
  ready_at: number | null;
  /** Unix ms when the warm-up (or, without one, the first embed) started. */
  started_at: number | null;
  /** Time from start to ready, or null while not ready. */
  warmup_duration_ms: number | null;
  /** Warm-up attempts made by startWarmup(). */
  attempts: number;
  last_error: string | null;
  /** Bound on request-time embeds while not ready. */
  cold_wait_ms: number;
  /** Requests that gave up waiting for the model and degraded. */
  degraded_requests: number;
  last_degraded_at: number | null;
}

/** Thrown by embedForRequest when the model did not become ready within the bound. */
export class EmbeddingNotReadyError extends Error {
  readonly code = 'EMBEDDING_NOT_READY';
  constructor(readonly waitedMs: number, readonly state: EmbeddingWarmupState) {
    super(`embedding model not ready after ${waitedMs} ms (warm-up ${state.status}); vector search skipped`);
    this.name = 'EmbeddingNotReadyError';
  }
}

export function isEmbeddingNotReady(err: unknown): err is EmbeddingNotReadyError {
  return err instanceof EmbeddingNotReadyError;
}

export interface WarmupOptions {
  /** Attempts before giving up (default CONNECTOME_EMBED_WARMUP_ATTEMPTS or 3). */
  attempts?: number;
  /** Delay between attempts, ms (default 5000). */
  retryDelayMs?: number;
  /** Text to embed (default 'warmup'). */
  text?: string;
  /** Structured log sink: msg is 'embedding_warmup_done' | '_retry' | '_failed'. */
  log?: (msg: string, extra: Record<string, unknown>) => void;
}

export interface WarmupAwareOptions {
  coldWaitMs?: number;
  now?: () => number;
}

const DEFAULT_COLD_WAIT_MS = 2000;

export class WarmupAwareEmbeddingAdapter implements EmbeddingAdapter {
  readonly inner: EmbeddingAdapter;
  readonly coldWaitMs: number;
  private readonly now: () => number;
  private readyAt: number | null = null;
  private startedAt: number | null = null;
  private attempts = 0;
  private lastError: string | null = null;
  private degraded = 0;
  private lastDegradedAt: number | null = null;
  /** The embed in flight while not ready; requests wait on it instead of queueing more. */
  private probe: Promise<void> | null = null;
  private warmup: Promise<EmbeddingWarmupState> | null = null;
  private readyCallbacks: Array<() => void> = [];

  constructor(inner: EmbeddingAdapter, opts: WarmupAwareOptions = {}) {
    this.inner = inner;
    const raw = process.env.CONNECTOME_EMBED_COLD_WAIT_MS;
    const envWait = raw ? Number(raw) : NaN;
    this.coldWaitMs = opts.coldWaitMs ?? (Number.isFinite(envWait) && envWait >= 0 ? envWait : DEFAULT_COLD_WAIT_MS);
    this.now = opts.now ?? Date.now;
  }

  get dimension(): number {
    return this.inner.dimension;
  }

  get model(): string {
    return this.inner.model;
  }

  isReady(): boolean {
    return this.readyAt !== null;
  }

  /** Unbounded embed (background work). Tracked: a success marks the model ready. */
  embed(text: string): Promise<Float32Array> {
    return this.track(this.inner.embed(text));
  }

  /** Unbounded batch embed (background work). An empty batch never reaches Ollama and is not tracked. */
  embedBatch(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return this.inner.embedBatch(texts);
    return this.track(this.inner.embedBatch(texts));
  }

  /**
   * Embed for a live request. Once the model is ready this is a plain embed.
   * Before that it waits at most `coldWaitMs` — on the embed already in
   * flight if there is one, else on its own (which then carries on in the
   * background as the warm-up) — and throws EmbeddingNotReadyError on expiry.
   * Errors from the embed itself propagate unchanged.
   */
  async embedForRequest(text: string): Promise<Float32Array> {
    if (this.readyAt !== null) return this.embed(text);
    const waitMs = this.coldWaitMs;
    if (this.probe) {
      await settledWithin(this.probe, waitMs);
      if (this.readyAt !== null) return this.embed(text);
      throw this.notReady(waitMs);
    }
    // Nothing in flight: this embed becomes the probe. `this.embed` may be
    // replaced on the instance (tests); track it here if it did not track itself.
    const p = this.embed(text);
    if (!this.probe) this.track(p);
    const r = await settledWithin(p, waitMs);
    if (r.done) return p;
    p.catch(() => {});
    throw this.notReady(waitMs);
  }

  /**
   * Start the background warm-up (idempotent). Never rejects; resolves with
   * the state once the model is ready or the attempts are spent. Callers
   * should not await it on the boot path.
   */
  startWarmup(opts: WarmupOptions = {}): Promise<EmbeddingWarmupState> {
    if (this.warmup) return this.warmup;
    const envAttempts = Number(process.env.CONNECTOME_EMBED_WARMUP_ATTEMPTS);
    const attempts = Math.max(1, opts.attempts ?? (Number.isFinite(envAttempts) && envAttempts > 0 ? envAttempts : 3));
    const retryDelayMs = opts.retryDelayMs ?? 5000;
    const text = opts.text ?? 'warmup';
    const log = opts.log ?? (() => {});
    this.startedAt ??= this.now();
    this.warmup = (async () => {
      for (let attempt = 1; attempt <= attempts; attempt++) {
        if (this.readyAt !== null) break;
        this.attempts = attempt;
        const t0 = this.now();
        try {
          await this.embed(text);
          log('embedding_warmup_done', { phase_duration_ms: this.now() - t0, attempt, model: this.model });
          break;
        } catch (err) {
          const error = (err as Error).message ?? String(err);
          if (this.readyAt !== null) break;
          if (attempt < attempts) {
            log('embedding_warmup_retry', { error, attempt, retry_delay_ms: retryDelayMs });
            await sleep(retryDelayMs);
          } else {
            log('embedding_warmup_failed', { error, attempt });
          }
        }
      }
      return this.state();
    })();
    return this.warmup;
  }

  /** Run `cb` once the model is ready (immediately, asynchronously, if it already is). */
  onReady(cb: () => void): void {
    if (this.readyAt !== null) queueMicrotask(cb);
    else this.readyCallbacks.push(cb);
  }

  state(): EmbeddingWarmupState {
    const status: EmbeddingWarmupStatus =
      this.readyAt !== null ? 'ready' : this.probe ? 'warming' : this.lastError ? 'failed' : 'cold';
    return {
      status,
      model: this.model,
      ready_at: this.readyAt,
      started_at: this.startedAt,
      warmup_duration_ms: this.readyAt !== null && this.startedAt !== null ? this.readyAt - this.startedAt : null,
      attempts: this.attempts,
      last_error: this.lastError,
      cold_wait_ms: this.coldWaitMs,
      degraded_requests: this.degraded,
      last_degraded_at: this.lastDegradedAt,
    };
  }

  private track<T>(p: Promise<T>): Promise<T> {
    if (this.readyAt !== null) return p;
    this.startedAt ??= this.now();
    // These handlers are registered on `p` before any caller awaits it, so
    // the state is settled by the time the caller's continuation runs.
    let probe: Promise<void>;
    const clear = () => {
      if (this.probe === probe) this.probe = null;
    };
    probe = p.then(
      () => {
        clear();
        this.markReady();
      },
      (err) => {
        clear();
        if (this.readyAt === null) this.lastError = (err as Error)?.message ?? String(err);
      },
    );
    this.probe = probe;
    return p;
  }

  private markReady(): void {
    if (this.readyAt !== null) return;
    this.readyAt = this.now();
    this.lastError = null;
    this.probe = null;
    const cbs = this.readyCallbacks;
    this.readyCallbacks = [];
    for (const cb of cbs) {
      try { cb(); } catch { /* a ready callback must not break the embed path */ }
    }
  }

  private notReady(waitMs: number): EmbeddingNotReadyError {
    this.degraded += 1;
    this.lastDegradedAt = this.now();
    return new EmbeddingNotReadyError(waitMs, this.state());
  }
}

/**
 * Embed for a live request through any adapter: bounded when the adapter is
 * warm-up aware, a plain embed otherwise (test doubles, custom adapters).
 */
export function embedForRequest(adapter: EmbeddingAdapter, text: string): Promise<Float32Array> {
  const a = adapter as Partial<WarmupAwareEmbeddingAdapter>;
  return typeof a.embedForRequest === 'function' ? a.embedForRequest.call(adapter, text) : adapter.embed(text);
}

/** Warm-up state of an adapter, or null when it does not track one. */
export function embeddingWarmupState(adapter: EmbeddingAdapter): EmbeddingWarmupState | null {
  const a = adapter as Partial<WarmupAwareEmbeddingAdapter>;
  return typeof a.state === 'function' ? a.state.call(adapter) : null;
}

async function settledWithin<T>(p: Promise<T>, ms: number): Promise<{ done: boolean }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ done: boolean }>((resolve) => {
    timer = setTimeout(() => resolve({ done: false }), ms);
  });
  try {
    return await Promise.race([p.then(() => ({ done: true })), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    (t as { unref?: () => void }).unref?.();
  });
}
