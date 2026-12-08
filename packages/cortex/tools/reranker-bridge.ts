/**
 * Reranker bridge.
 *
 * Supervises a long-running Python reranker sidecar (`sidecar/reranker_sidecar.py`)
 * and exposes a typed `rerank()` / `ping()` over the same line-delimited-JSON
 * protocol as the Docling bridge. The sidecar loads the `bge-reranker-v2-m3`
 * cross-encoder once, so the model load is paid once, not per rerank.
 *
 * `bge-reranker-v2-m3` is the BAAI cross-encoder paired with the `bge-m3`
 * embeddings Connectome uses, so retrieval and reranking share one family.
 *
 * Lazy spawn on first use; if the sidecar exits, in-flight requests reject
 * and the next call respawns it. If the interpreter or script is missing,
 * `isAvailable()` is false and `cortex_search` skips reranking.
 */

import { join } from 'node:path';
import { existsSync } from 'node:fs';

/** The minimal reranker surface `searchCore` depends on (DI seam for tests). */
export interface Reranker {
  isAvailable(): boolean;
  rerank(query: string, documents: string[]): Promise<number[]>;
}

export interface RerankerBridgeConfig {
  /** Python interpreter for the sidecar. Default: `CORTEX_SIDECAR_PYTHON`, else `sidecar/.venv/bin/python`. */
  pythonPath?: string;
  /** The sidecar script. Default: this package's `sidecar/reranker_sidecar.py`. */
  sidecarPath?: string;
  /** Per-request timeout (ms). Default 60_000. */
  requestTimeoutMs?: number;
}

// Shares the sidecar interpreter with the Docling bridge.
const DEFAULT_PYTHON =
  process.env.CORTEX_SIDECAR_PYTHON ||
  join(import.meta.dir, '..', 'sidecar', '.venv', 'bin', 'python');
const DEFAULT_SIDECAR = join(import.meta.dir, '..', 'sidecar', 'reranker_sidecar.py');
/** Generous — a first run downloads the ~600 MB bge-reranker-v2-m3 weights. */
const READY_TIMEOUT_MS = 300_000;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class RerankerBridge implements Reranker {
  private readonly python: string;
  private readonly sidecar: string;
  private readonly timeoutMs: number;
  private proc: Bun.Subprocess | null = null;
  private readyPromise: Promise<void> | null = null;
  private readonly pending = new Map<string, Pending>();
  private seq = 0;
  private buf = '';

  constructor(config: RerankerBridgeConfig = {}) {
    this.python = config.pythonPath ?? DEFAULT_PYTHON;
    this.sidecar = config.sidecarPath ?? DEFAULT_SIDECAR;
    this.timeoutMs = config.requestTimeoutMs ?? 60_000;
  }

  /** True when the configured python interpreter + sidecar script both exist. */
  isAvailable(): boolean {
    return existsSync(this.python) && existsSync(this.sidecar);
  }

  /** Spawn the sidecar (idempotent) and resolve once it signals readiness. */
  async start(): Promise<void> {
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = this.spawnAndWait();
    return this.readyPromise;
  }

  private spawnAndWait(): Promise<void> {
    const proc = Bun.spawn([this.python, this.sidecar], {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    this.proc = proc;
    this.buf = '';

    const ready = new Promise<void>((resolve, reject) => {
      this.pending.set('__ready__', {
        resolve: () => resolve(),
        reject,
        timer: setTimeout(() => {
          this.pending.delete('__ready__');
          reject(new Error(`reranker sidecar did not signal ready within ${READY_TIMEOUT_MS}ms`));
        }, READY_TIMEOUT_MS),
      });
    });

    void this.readLoop(proc);
    void this.watchExit(proc);
    return ready;
  }

  private async readLoop(proc: Bun.Subprocess): Promise<void> {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
        this.buf += decoder.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = this.buf.indexOf('\n')) >= 0) {
          const line = this.buf.slice(0, nl).trim();
          this.buf = this.buf.slice(nl + 1);
          if (line) this.handleLine(line);
        }
      }
    } catch {
      // stream ended/errored — watchExit performs cleanup
    }
  }

  private handleLine(line: string): void {
    let msg: { id?: string | null; ok?: boolean; result?: unknown; error?: string };
    try {
      msg = JSON.parse(line);
    } catch {
      return; // ignore non-protocol noise on stdout
    }
    const p = this.pending.get(msg.id ?? '');
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(msg.id ?? '');
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.error ?? 'reranker sidecar error'));
  }

  private async watchExit(proc: Bun.Subprocess): Promise<void> {
    const code = await proc.exited;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(`reranker sidecar exited (code ${code})`));
    }
    this.pending.clear();
    if (this.proc === proc) {
      this.proc = null;
      this.readyPromise = null; // a fresh start() respawns
    }
  }

  private send<T>(op: string, extra: Record<string, unknown> = {}): Promise<T> {
    const proc = this.proc;
    if (!proc) return Promise.reject(new Error('reranker bridge not running'));
    const id = `r${++this.seq}`;
    const result = new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`reranker ${op} request timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    });
    const sink = proc.stdin as { write: (s: string) => void; flush: () => void };
    sink.write(JSON.stringify({ id, op, ...extra }) + '\n');
    sink.flush();
    return result;
  }

  /** Health check — round-trips a ping through the sidecar. */
  async ping(): Promise<boolean> {
    await this.start();
    return (await this.send<string>('ping')) === 'pong';
  }

  /**
   * Score each document against the query. Returns one score per document,
   * in input order (higher = more relevant). An empty input yields `[]`.
   */
  async rerank(query: string, documents: string[]): Promise<number[]> {
    if (documents.length === 0) return [];
    await this.start();
    return this.send<number[]>('rerank', { query, documents });
  }

  /** Shut the sidecar down cleanly. */
  async close(): Promise<void> {
    const proc = this.proc;
    if (!proc) return;
    try {
      const sink = proc.stdin as { write: (s: string) => void; flush: () => void; end: () => void };
      sink.write(JSON.stringify({ id: '__shutdown__', op: 'shutdown' }) + '\n');
      sink.flush();
      sink.end();
    } catch {
      /* sidecar already gone */
    }
    try {
      await proc.exited;
    } catch {
      /* */
    }
    this.proc = null;
    this.readyPromise = null;
  }
}
