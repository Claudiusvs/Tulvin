/**
 * Docling parsing bridge.
 *
 * Supervises a long-running Python Docling sidecar (`sidecar/docling_sidecar.py`)
 * and exposes typed `parse()` / `ping()` over a line-delimited-JSON protocol.
 * Docling has no TypeScript equivalent, so Cortex shells out to Python; the
 * sidecar is long-running so the heavy model load is paid once, not per parse.
 *
 * Supervision: the sidecar is spawned lazily on first use; if it exits
 * unexpectedly, in-flight requests are rejected and the next call respawns it.
 *
 * The Python side is optional. Install it only if you run the ingest daemon
 * (see packages/cortex/README.md).
 */

import { join } from 'node:path';
import { existsSync } from 'node:fs';
import type { ParsedChunk } from './parse-cache';

/** Result of parsing a PDF, as returned by the sidecar's `DoclingParser.parse_pdf()`. */
export interface DoclingParseResult {
  text: string;
  chunks: ParsedChunk[];
  tables: Array<{ content: string; caption: unknown; page: unknown }>;
  figures: Array<{ caption: unknown; page: unknown }>;
  metadata: {
    num_pages?: number | null;
    num_chunks?: number;
    num_tables?: number;
    num_figures?: number;
    backend_used?: string;
    text_length?: number;
  };
}

export interface DoclingBridgeConfig {
  /** Python interpreter for the sidecar. Default: `CORTEX_SIDECAR_PYTHON`, else `sidecar/.venv/bin/python`. */
  pythonPath?: string;
  /** The sidecar script. Default: this package's `sidecar/docling_sidecar.py`. */
  sidecarPath?: string;
  /**
   * Per-request timeout (ms). Default `CORTEX_DOCLING_TIMEOUT_MS`, else
   * 600_000 (10 min). Docling loads its models on the first parse, which can
   * take minutes before parsing begins, and long books parse at roughly a
   * second or two per page on CPU. Keep the value finite: a hung parse would
   * otherwise block the ingest queue forever.
   */
  requestTimeoutMs?: number;
}

// The interpreter can be overridden so a deployment can point at any Python
// that has Docling installed. isAvailable() checks the path exists, so a
// machine without the Python side degrades cleanly instead of crashing.
const DEFAULT_PYTHON =
  process.env.CORTEX_SIDECAR_PYTHON ||
  join(import.meta.dir, 'sidecar', '.venv', 'bin', 'python');
const DEFAULT_SIDECAR = join(import.meta.dir, 'sidecar', 'docling_sidecar.py');
const READY_TIMEOUT_MS = 30_000;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class DoclingBridge {
  private readonly python: string;
  private readonly sidecar: string;
  private readonly timeoutMs: number;
  private proc: Bun.Subprocess | null = null;
  private readyPromise: Promise<void> | null = null;
  private readonly pending = new Map<string, Pending>();
  private seq = 0;
  private buf = '';

  constructor(config: DoclingBridgeConfig = {}) {
    this.python = config.pythonPath ?? DEFAULT_PYTHON;
    this.sidecar = config.sidecarPath ?? DEFAULT_SIDECAR;
    this.timeoutMs =
      config.requestTimeoutMs ?? (Number(process.env.CORTEX_DOCLING_TIMEOUT_MS) || 600_000);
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
          reject(new Error(`docling sidecar did not signal ready within ${READY_TIMEOUT_MS}ms`));
        }, READY_TIMEOUT_MS),
      });
    });

    void this.readLoop(proc);
    void this.drainStderr(proc); // must be drained, see drainStderr()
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

  /**
   * Drain the sidecar's stderr and log it line by line.
   *
   * stderr is a pipe, and Python writes plenty to it (model-loading progress
   * bars, deprecation warnings). If nothing reads the pipe it fills up (about
   * 64 KB), Python's next write blocks, and because the sidecar is
   * single-threaded the parse blocks with it until the request times out.
   */
  private async drainStderr(proc: Bun.Subprocess): Promise<void> {
    const decoder = new TextDecoder();
    let buf = '';
    try {
      for await (const chunk of proc.stderr as ReadableStream<Uint8Array>) {
        buf += decoder.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) {
            // Skip pure-progress lines (TQDM uses '\r' so they may not
            // hit our line-split; emit them as info only when whole lines
            // appear). Errors keep the level.
            const isErrorish = /error|exception|traceback|fatal/i.test(line);
            console.log(JSON.stringify({
              ts: Date.now(),
              level: isErrorish ? 'error' : 'info',
              msg: 'cortex.docling.stderr',
              line: line.slice(0, 500),
            }));
          }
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
      return; // ignore any non-protocol noise on stdout
    }
    const p = this.pending.get(msg.id ?? '');
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(msg.id ?? '');
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.error ?? 'docling sidecar error'));
  }

  private async watchExit(proc: Bun.Subprocess): Promise<void> {
    const code = await proc.exited;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(`docling sidecar exited (code ${code})`));
    }
    this.pending.clear();
    if (this.proc === proc) {
      this.proc = null;
      this.readyPromise = null; // a fresh start() will respawn
    }
  }

  private send<T>(op: string, extra: Record<string, unknown> = {}): Promise<T> {
    const proc = this.proc;
    if (!proc) return Promise.reject(new Error('docling bridge not running'));
    const id = `r${++this.seq}`;
    const result = new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`docling ${op} request timed out after ${this.timeoutMs}ms`));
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

  /** Parse a PDF via the sidecar's Docling pipeline. */
  async parse(pdfPath: string): Promise<DoclingParseResult> {
    await this.start();
    return this.send<DoclingParseResult>('parse', { pdf_path: pdfPath });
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
