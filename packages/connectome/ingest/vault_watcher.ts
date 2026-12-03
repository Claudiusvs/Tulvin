/**
 * VaultWatcher — event-driven vault-to-Connectome ingestion.
 *
 * WHY
 * ───
 * A full ingest (run on a schedule, or by hand) is the reconciliation sweep.
 * This module adds a filesystem watcher so vault edits are ingested within
 * seconds of being saved rather than waiting up to ~24h. The two paths are
 * complementary: the watcher catches live edits; the full ingest guarantees the full
 * corpus is consistent even if the watcher missed an event (process restart,
 * sync burst, etc.).
 *
 * DESIGN
 * ──────
 * Uses node's `fs.watch` with a recursive guard. Chokidar is NOT a dependency.
 *
 * Debounce: Obsidian Sync writes files in bursts (partial writes → renames).
 * A per-file debounce of ~8s (CONNECTOME_VAULT_WATCH_DEBOUNCE_MS, default 8000)
 * lets the burst settle before we ingest. Each file event resets its own timer
 * independently so a burst on one file doesn't delay an unrelated file.
 *
 * Single-writer constraint: writes go through the injected `Connectome` instance
 * (same in-process instance the daemon already holds). Never opens a second Kuzu
 * connection — that would corrupt the graph or deadlock on the write lock.
 *
 * Batch throttle: reuses the CONNECTOME_EMBED_BATCH_DELAY_MS inter-batch delay
 * to avoid starving recall when a burst lands (the same throttle
 * that protects the full ingest).
 *
 * Idempotency: the incremental-skip check in VaultEmbedIngester.importAll
 * (byte-identical chunk_content comparison) is inherited here via per-file
 * ingest — the deterministic chunk id ensures re-ingest of an unchanged file
 * is near-free.
 *
 * GATE
 * ────
 * Disabled by default. Set CONNECTOME_VAULT_WATCH=true to enable.
 * Also requires CONNECTOME_VAULT_PATH, the folder to watch.
 *
 * CONFIGURATION
 * ─────────────
 * CONNECTOME_VAULT_WATCH             — 'true' to enable (default: false)
 * CONNECTOME_VAULT_PATH              — the markdown folder to watch
 * CONNECTOME_VAULT_WATCH_DEBOUNCE_MS — per-file debounce in ms (default 8000)
 * CONNECTOME_EMBED_BATCH_DELAY_MS    — inter-batch delay inherited from the full ingest
 *                                      (default 250ms); shared knob
 *
 * LOGGING
 * ───────
 * Emits structured JSON lines to stdout (same pattern as the rest of the server):
 *   connectome.vault_watch.start        — watcher armed
 *   connectome.vault_watch.file_changed — debounce fired, ingesting file
 *   connectome.vault_watch.ingest_done  — per-file ingest result
 *   connectome.vault_watch.ingest_error — per-file ingest error
 *   connectome.vault_watch.error        — watcher-level error (non-fatal)
 *   connectome.vault_watch.stopped      — watcher closed
 */

import { watch, existsSync, statSync, readFileSync, type FSWatcher } from 'node:fs';
import { join, relative, extname } from 'node:path';
import type { Connectome } from '../engram';
import { DEFAULT_EXCLUDE_SUBSTRINGS } from './vault_embed';
import { mapMarkdownChunkToSemantic } from './mapper';
import { chunkMarkdown } from './vault_embed';

// ─── configuration ────────────────────────────────────────────────────────────

/** Default per-file debounce window (ms). Obsidian Sync writes in bursts. */
const DEFAULT_DEBOUNCE_MS = 8_000;

/**
 * Consecutive ingest failures on ONE file before that file is tripped out of
 * the live-watch path (CONNECTOME_VAULT_WATCH_FAIL_LIMIT).
 *
 * WHY. A file that another process rewrites on every cycle is re-ingested every
 * time, and each ingest fires an embed. On a slow, CPU-only host those embeds
 * time out after minutes, and a watcher that logs each failure identically and
 * carries on becomes a self-sustaining load that nothing flags.
 *
 * A retry loop with no failure budget is not resilience, it is an unbounded
 * work generator. Three strikes is deliberately low: live watch is the FAST
 * path, and the scheduled full ingest is the reconciliation path that still picks the
 * file up. Tripping costs at most one full-ingest interval of staleness on that file.
 */
const DEFAULT_FAIL_LIMIT = 3;

/**
 * How long a tripped file stays out (CONNECTOME_VAULT_WATCH_FAIL_COOLDOWN_MS).
 * One hour: long enough that a persistent fault cannot re-arm into a hot loop,
 * short enough that a transient one (Ollama restarting, a slow embed) heals
 * without human action. The full ingest covers the gap either way.
 */
const DEFAULT_FAIL_COOLDOWN_MS = 3_600_000;

/**
 * Maximum file size to ingest live (bytes). Mirrors VaultEmbedIngester default.
 * Files larger than this are skipped — they will be picked up by the full ingest.
 */
const MAX_FILE_BYTES = 2 * 1024 * 1024; // 2 MB

/**
 * Path substrings that are never ingested live. This is the same list the full ingest
 * uses, so the two paths cannot drift apart.
 */
export const EXCLUDE_SUBSTRINGS: readonly string[] = DEFAULT_EXCLUDE_SUBSTRINGS;

// ─── logging helper ───────────────────────────────────────────────────────────

function vaultLog(msg: string, extra: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ ts: Date.now(), level: 'info', msg, ...extra }));
}

function vaultWarn(msg: string, extra: Record<string, unknown> = {}): void {
  console.error(JSON.stringify({ ts: Date.now(), level: 'warn', msg, ...extra }));
}

// ─── watcher class ─────────────────────────────────────────────────────────

export interface VaultWatcherConfig {
  /** Absolute path to the vault root (VAULT_PATH). */
  vaultPath: string;
  /** Connectome instance — the already-open in-process instance. */
  connectome: Connectome;
  /** Per-file debounce in ms (default: CONNECTOME_VAULT_WATCH_DEBOUNCE_MS or 8000). */
  debounceMs?: number;
  /** Consecutive failures before a file is tripped out (default 3). */
  failLimit?: number;
  /** How long a tripped file stays out, in ms (default 3_600_000). */
  failCooldownMs?: number;
}

export interface VaultWatcherStatus {
  running: boolean;
  vaultPath: string;
  debounceMs: number;
  pendingFiles: number;
  lastIngestMs: number | null;
  /** Files currently tripped out by the circuit breaker, with expiry epoch ms. */
  trippedFiles: Array<{ relPath: string; untilMs: number }>;
}

/**
 * Event-driven vault watcher: watches the vault directory recursively for
 * `.md` file additions/changes and debounce-ingests each changed file using
 * the existing VaultEmbedIngester chunk pipeline.
 */
export class VaultWatcher {
  private readonly vaultPath: string;
  private readonly connectome: Connectome;
  private readonly debounceMs: number;
  private watcher: FSWatcher | null = null;
  private readonly debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private running = false;
  private lastIngestMs: number | null = null;
  /** Per-file consecutive-failure counters + trip expiry (the circuit breaker). */
  private readonly failCounts = new Map<string, number>();
  private readonly trippedUntil = new Map<string, number>();
  private readonly failLimit: number;
  private readonly failCooldownMs: number;

  constructor(config: VaultWatcherConfig) {
    this.vaultPath = config.vaultPath;
    this.connectome = config.connectome;
    this.debounceMs =
      config.debounceMs ??
      (Number(process.env.CONNECTOME_VAULT_WATCH_DEBOUNCE_MS) || DEFAULT_DEBOUNCE_MS);
    this.failLimit =
      config.failLimit ?? (Number(process.env.CONNECTOME_VAULT_WATCH_FAIL_LIMIT) || DEFAULT_FAIL_LIMIT);
    this.failCooldownMs =
      config.failCooldownMs ??
      (Number(process.env.CONNECTOME_VAULT_WATCH_FAIL_COOLDOWN_MS) || DEFAULT_FAIL_COOLDOWN_MS);
  }

  /**
   * Start watching the vault. Idempotent. Errors during watch start are caught
   * and logged — they do NOT crash the daemon.
   */
  start(): void {
    if (this.running) return;
    if (!existsSync(this.vaultPath)) {
      vaultWarn('connectome.vault_watch.vault_missing', { vaultPath: this.vaultPath });
      return;
    }

    try {
      // recursive:true requires macOS / Windows / Linux ≥ 5.8 (inotify-recursive).
      // If the OS doesn't support it, fs.watch falls back to a non-recursive watch
      // on the root dir — we'll still catch top-level changes but miss nested dirs.
      this.watcher = watch(
        this.vaultPath,
        { recursive: true },
        (_event: string | null, filename: string | null) => {
          if (!filename) return;
          this.handleChange(filename);
        },
      );

      this.watcher.on('error', (err: unknown) => {
        vaultWarn('connectome.vault_watch.error', { error: (err as Error).message });
        // Non-fatal: watcher errors do not stop the daemon.
      });

      this.running = true;
      vaultLog('connectome.vault_watch.start', {
        vaultPath: this.vaultPath,
        debounceMs: this.debounceMs,
      });
    } catch (err) {
      vaultWarn('connectome.vault_watch.start_error', {
        vaultPath: this.vaultPath,
        error: (err as Error).message,
      });
      // Non-fatal: the full ingest is the fallback.
    }
  }

  /** Stop watching and cancel all pending debounce timers. Idempotent. */
  stop(): void {
    if (!this.running) return;
    for (const timer of this.debounceTimers.values()) clearTimeout(timer);
    this.debounceTimers.clear();
    this.watcher?.close();
    this.watcher = null;
    this.running = false;
    vaultLog('connectome.vault_watch.stopped', { vaultPath: this.vaultPath });
  }

  getStatus(): VaultWatcherStatus {
    return {
      running: this.running,
      vaultPath: this.vaultPath,
      debounceMs: this.debounceMs,
      pendingFiles: this.debounceTimers.size,
      lastIngestMs: this.lastIngestMs,
      trippedFiles: [...this.trippedUntil.entries()].map(([relPath, untilMs]) => ({ relPath, untilMs })),
    };
  }

  // ─── private ──────────────────────────────────────────────────────────────

  private handleChange(filename: string): void {
    // Only process .md files
    if (extname(filename) !== '.md') return;

    // Build the vault-relative path (fs.watch gives a relative path on most
    // platforms but may give absolute on some; normalise either way).
    const relPath = filename.startsWith(this.vaultPath)
      ? relative(this.vaultPath, filename)
      : filename;

    // Apply exclusion list
    if (this.shouldExclude(relPath)) return;

    // Circuit breaker: a file that has failed `failLimit` times in a row is out
    // of the live path until its cooldown expires. The full ingest still
    // reconciles it, so nothing is lost — only the hot retry loop is.
    const until = this.trippedUntil.get(relPath);
    if (until !== undefined) {
      if (Date.now() < until) return;
      // Cooldown expired — re-arm with a clean slate and say so, so a
      // repeatedly-tripping file leaves a visible trail rather than a silence.
      this.trippedUntil.delete(relPath);
      this.failCounts.delete(relPath);
      vaultLog('connectome.vault_watch.breaker_reset', { relPath });
    }

    // Per-file debounce: cancel prior timer and re-arm
    const existing = this.debounceTimers.get(relPath);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.debounceTimers.delete(relPath);
      void this.ingestFile(relPath);
    }, this.debounceMs);

    this.debounceTimers.set(relPath, timer);
  }

  private shouldExclude(relPath: string): boolean {
    const withSlashes = `/${relPath}/`;
    return EXCLUDE_SUBSTRINGS.some((s) => withSlashes.includes(s));
  }

  private async ingestFile(relPath: string): Promise<void> {
    const fullPath = join(this.vaultPath, relPath);

    // Guard: file must exist and be within size limit
    let size: number;
    try {
      size = statSync(fullPath).size;
    } catch {
      // File was deleted between event and debounce fire — skip silently.
      return;
    }
    if (size > MAX_FILE_BYTES) {
      vaultWarn('connectome.vault_watch.file_too_large', { relPath, size, max: MAX_FILE_BYTES });
      return;
    }

    vaultLog('connectome.vault_watch.file_changed', { relPath, size });

    try {
      const raw = readFileSync(fullPath, 'utf8');
      // Reuse the same chunker used by VaultEmbedIngester (heading + paragraph split).
      const chunks = chunkMarkdown(raw, relPath);

      let written = 0;
      let skipped = 0;

      for (const chunk of chunks) {
        const engram = mapMarkdownChunkToSemantic(chunk);

        // Incremental skip: byte-identical content means the chunk is unchanged.
        const existing = this.connectome.storage.sqlite.get(engram.id);
        if (existing && existing.metadata?.chunk_content === chunk.content) {
          skipped++;
          continue;
        }

        // Write via the in-process Connectome instance (respects single-writer).
        await this.connectome.storage.writeEngram(engram);
        written++;

        // Reuse the embed batch throttle so live edits never starve recall.
        // This is the same inter-write delay the full ingest uses (Throttle B).
        const embedDelayMs = Number(process.env.CONNECTOME_EMBED_BATCH_DELAY_MS ?? '250');
        if (embedDelayMs > 0 && written % 4 === 0) {
          // Yield every 4 writes (mirrors the full ingest's batchSize=4 default).
          await new Promise<void>((r) => setTimeout(r, embedDelayMs));
        }
      }

      this.lastIngestMs = Date.now();
      // Success resets the breaker — the counter is CONSECUTIVE failures.
      this.failCounts.delete(relPath);
      vaultLog('connectome.vault_watch.ingest_done', { relPath, written, skipped });
    } catch (err) {
      const fails = (this.failCounts.get(relPath) ?? 0) + 1;
      this.failCounts.set(relPath, fails);
      vaultWarn('connectome.vault_watch.ingest_error', {
        relPath,
        error: (err as Error).message,
        consecutiveFailures: fails,
        failLimit: this.failLimit,
      });
      if (fails >= this.failLimit) {
        const untilMs = Date.now() + this.failCooldownMs;
        this.trippedUntil.set(relPath, untilMs);
        // ERROR, not warn: a silent breaker hides a hot loop. This line must
        // be greppable and unmistakable.
        vaultWarn('connectome.vault_watch.breaker_tripped', {
          relPath,
          consecutiveFailures: fails,
          cooldownMs: this.failCooldownMs,
          untilIso: new Date(untilMs).toISOString(),
          note: 'live ingest disabled for this file until cooldown expires; the full ingest still covers it',
        });
      }
      // Non-fatal: the full ingest will pick up any missed chunks.
    }
  }
}

// ─── module-level helpers ─────────────────────────────────────────────────────

/**
 * Whether the vault watcher is enabled.
 *
 * FLAG-GATED, DEFAULT OFF — set CONNECTOME_VAULT_WATCH=true to activate.
 * Pattern mirrors CODE_GRAPH_ENABLED and CONNECTOME_SOAK_ON_BOOT.
 */
export function vaultWatchEnabled(): boolean {
  const v = (process.env.CONNECTOME_VAULT_WATCH ?? '').trim().toLowerCase();
  return v === 'true' || v === '1' || v === 'yes' || v === 'on';
}
