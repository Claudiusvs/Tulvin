/**
 * VaultEmbedIngester.
 *
 * Walks a folder of markdown (for example an Obsidian vault), chunks markdown files at
 * heading boundaries (with a fallback paragraph chunker for long
 * single-section files), and ingests each chunk as a Semantic engram
 * via mapMarkdownChunkToSemantic.
 *
 * Spec acceptance: "chunk-level granularity, not file-level". Each
 * markdown file produces 1..N Semantic engrams keyed by source_file +
 * chunk_index for deterministic re-ingest.
 *
 * Files matching `excludeGlobs` (default: `.obsidian/`, hidden dirs)
 * are skipped. Files larger than `maxFileBytes` (default 2 MB) are
 * skipped with a warning to avoid pathological inputs.
 */

import { readFileSync, statSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Connectome } from '../engram';
import { mapMarkdownChunkToSemantic } from './mapper';
import type { MarkdownChunk } from './types';
import { mergeUndersizedChunks } from './chunk_merge';

export interface VaultEmbedConfig {
  /** Vault root directory. */
  vaultPath: string;
  /** Skip files matching ANY of these path-substring rules. */
  excludeSubstrings?: string[];
  /** Skip files larger than this (default 2 MB). */
  maxFileBytes?: number;
  /** Soft cap per chunk: when a section exceeds this many chars, split by paragraph. Default 4000. */
  maxChunkChars?: number;
  /**
   * Merge-undersized step. When true, after sectioning,
   * adjacent same-file sections below a ~200-token floor are greedily merged
   * up toward it (mirrors Docling's `merge_peers`). Default: read from
   * CONNECTOME_CHUNK_MERGE_UNDERSIZED (default OFF). Explicitly setting this
   * overrides the env flag.
   */
  mergeUndersized?: boolean;
  /** Token floor for the merge-undersized step. Default 200 (bottom of the 200-512 SOTA band). */
  mergeMinTokens?: number;
}

/**
 * Whether the merge-undersized chunk step is enabled by default (env flag).
 *
 * FLAG-GATED, DEFAULT OFF — merging this change alters no behaviour until
 * CONNECTOME_CHUNK_MERGE_UNDERSIZED is explicitly set truthy AND a re-ingest is
 * run to re-chunk the existing corpus (the incremental-skip keys on
 * byte-identical chunk content, so changed chunk boundaries re-embed).
 * Matches the existing idiom (CONNECTOME_SOFT_FORGETTING,
 * CONNECTOME_COMMUNITY_DETECT_SCHEDULE, CONNECTOME_EMBED_BATCH_DELAY_MS).
 */
export function chunkMergeUndersizedEnabled(): boolean {
  const v = (process.env.CONNECTOME_CHUNK_MERGE_UNDERSIZED ?? '').trim().toLowerCase();
  return v === 'true' || v === '1' || v === 'yes' || v === 'on';
}

/** Token floor for the merge-undersized step, from env (default 200). */
export function chunkMergeMinTokens(): number {
  const n = Number(process.env.CONNECTOME_CHUNK_MERGE_MIN_TOKENS);
  return Number.isFinite(n) && n > 0 ? n : 200;
}

export interface VaultEmbedImportResult {
  filesScanned: number;
  filesSkipped: number;
  chunksWritten: number;
  /** Chunks skipped because a byte-identical engram already exists (incremental). */
  chunksSkipped: number;
  patternSeparated: number;
}

/**
 * Path substrings that are never ingested, by the full ingest and the live watcher
 * alike. The defaults cover editor and tooling folders. Add your own with
 * CONNECTOME_VAULT_EXCLUDE, a comma-separated list such as "/archive/,/drafts/".
 * Exclude any file that another process rewrites on a timer: every rewrite
 * would otherwise trigger a fresh embed.
 */
export const BASE_EXCLUDE_SUBSTRINGS: readonly string[] = [
  '/.obsidian/',
  '/.git/',
  '/node_modules/',
  '/.DS_Store',
  '/.trash/',
];

export function vaultExcludeSubstrings(
  env: Record<string, string | undefined> = process.env,
): string[] {
  const extra = (env.CONNECTOME_VAULT_EXCLUDE ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return [...BASE_EXCLUDE_SUBSTRINGS, ...extra];
}

export const DEFAULT_EXCLUDE_SUBSTRINGS = vaultExcludeSubstrings();

export class VaultEmbedIngester {
  private vaultPath: string;
  private excludeSubstrings: string[];
  private maxFileBytes: number;
  private maxChunkChars: number;
  private mergeUndersized: boolean;
  private mergeMinTokens: number;

  constructor(config: VaultEmbedConfig) {
    this.vaultPath = config.vaultPath;
    this.excludeSubstrings = [...(config.excludeSubstrings ?? []), ...DEFAULT_EXCLUDE_SUBSTRINGS];
    this.maxFileBytes = config.maxFileBytes ?? 2 * 1024 * 1024;
    this.maxChunkChars = config.maxChunkChars ?? 4000;
    // Flag-gated, default OFF (env) — an explicit config value overrides the env flag.
    this.mergeUndersized = config.mergeUndersized ?? chunkMergeUndersizedEnabled();
    this.mergeMinTokens = config.mergeMinTokens ?? chunkMergeMinTokens();
  }

  /**
   * Walk the vault + return all `.md` paths (vault-relative). Recursive.
   */
  walk(): string[] {
    const out: string[] = [];
    const recurse = (dir: string) => {
      const entries = readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = join(dir, entry.name);
        const rel = relative(this.vaultPath, full);
        if (this.excludeSubstrings.some((s) => `/${rel}/`.includes(s))) continue;
        if (entry.isDirectory()) {
          recurse(full);
        } else if (entry.isFile() && entry.name.endsWith('.md')) {
          out.push(rel);
        }
      }
    };
    recurse(this.vaultPath);
    return out.sort();
  }

  /**
   * Read + chunk a single vault file. Chunks are split at level-1+
   * headings; very long sections are then sub-split by blank-line
   * paragraphs to respect maxChunkChars.
   */
  chunkFile(relPath: string): MarkdownChunk[] {
    const fullPath = join(this.vaultPath, relPath);
    const raw = readFileSync(fullPath, 'utf8');
    return chunkMarkdown(raw, relPath, this.maxChunkChars, {
      mergeUndersized: this.mergeUndersized,
      mergeMinTokens: this.mergeMinTokens,
    });
  }

  /**
   * Walk + chunk + import the entire vault. Skips files larger than
   * maxFileBytes. Idempotent — chunk ids are deterministic via
   * mapMarkdownChunkToSemantic.
   *
   * **Incremental**: a chunk whose deterministic-id engram already exists
   * with byte-identical content is skipped (no embed, no write). So a
   * re-ingest of an unchanged vault is near-free, and the full ingest only
   * embeds chunks that actually changed — not the whole vault every night.
   *
   * Embeddings are computed in batches of `batchSize` (default 32) via
   * `EmbeddingAdapter.embedBatch` when the storage layer's embedding
   * mode is `eager` + the vec table is loaded. This is ~10× faster
   * than the per-write embed round-trip for large vaults.
   *
   * `progress` callback fires periodically with running counts; useful
   * for long-running ingests driven by the CLI.
   */
  async importAll(connectome: Connectome, options: { batchSize?: number; signal?: AbortSignal; progress?: (p: { filesScanned: number; chunksWritten: number; elapsedMs: number }) => void } = {}): Promise<VaultEmbedImportResult> {
    const files = this.walk();
    // Cooperative abort (graceful shutdown): the ingest checks the
    // injected AbortSignal between files / batches so a SIGTERM stops the ingest
    // at a safe yield point (after the current batch flush) instead of being
    // SIGKILLed mid-write. Undefined signal = never aborts = byte-for-byte the
    // old default path.
    const aborted = () => options.signal?.aborted === true;
    const batchSize = options.batchSize ?? 32;
    let filesScanned = 0;
    let filesSkipped = 0;
    let chunksWritten = 0;
    let chunksSkipped = 0;
    let patternSeparated = 0;
    const startTs = Date.now();

    const useBatched =
      connectome.storage.embeddingMode === 'eager' && connectome.storage.sqlite.isVectorReady();

    // Buffer per-batch
    let pendingChunks: ReturnType<typeof this.chunkFile> = [];

    const flushBatch = async () => {
      if (pendingChunks.length === 0) return;
      const chunks = pendingChunks;
      pendingChunks = [];
      let embeddings: Float32Array[] | null = null;
      if (useBatched) {
        const texts = chunks.map((c) => c.content);
        try {
          embeddings = await connectome.storage.embedding.embedBatch(texts);
        } catch (err) {
          console.warn(`[vault_embed] batch embed failed (${(err as Error).message}); falling back to per-write embeds`);
          embeddings = null;
        }
      }
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        const writeOpts: { precomputedEmbedding?: Float32Array } = {};
        if (embeddings) writeOpts.precomputedEmbedding = embeddings[i];
        const r = await connectome.storage.writeEngram(mapMarkdownChunkToSemantic(chunk), writeOpts);
        chunksWritten += 1;
        if (r.patternSeparated) patternSeparated += 1;
      }
      // Throttle (B): a small inter-batch delay so the embed loop doesn't
      // saturate Ollama + the connectome CPU — which can starve recall into
      // timeouts. Configurable via CONNECTOME_EMBED_BATCH_DELAY_MS
      // (0 disables); the default yields enough CPU for live academic queries.
      const embedDelayMs = Number(process.env.CONNECTOME_EMBED_BATCH_DELAY_MS ?? '250');
      if (embedDelayMs > 0) await new Promise((r) => setTimeout(r, embedDelayMs));
    };

    for (const rel of files) {
      // Stop starting new file work once aborted (the in-flight flushBatch
      // already completed at this point). Returns the partial counts so the
      // caller logs an honest tally of what was written before shutdown.
      if (aborted()) break;
      filesScanned += 1;
      const fullPath = join(this.vaultPath, rel);
      let size: number;
      try {
        size = statSync(fullPath).size;
      } catch {
        filesSkipped += 1;
        continue;
      }
      if (size > this.maxFileBytes) {
        console.warn(`[vault_embed] skipping oversize file (${size} > ${this.maxFileBytes}): ${rel}`);
        filesSkipped += 1;
        continue;
      }
      const chunks = this.chunkFile(rel);
      for (const chunk of chunks) {
        // Incremental skip: if an engram with this chunk's deterministic id
        // already exists with byte-identical content, the chunk is unchanged —
        // skip it entirely (no embed, no write). This is what keeps a
        // re-ingest of an unchanged vault near-free.
        const existing = connectome.storage.sqlite.get(mapMarkdownChunkToSemantic(chunk).id);
        if (existing && existing.metadata?.chunk_content === chunk.content) {
          chunksSkipped += 1;
          continue;
        }
        pendingChunks.push(chunk);
      }
      while (pendingChunks.length >= batchSize) {
        if (aborted()) break;
        const head = pendingChunks.slice(0, batchSize);
        pendingChunks = pendingChunks.slice(batchSize);
        const wasPending = pendingChunks;
        pendingChunks = head;
        await flushBatch();
        pendingChunks = wasPending;
      }
      if (options.progress && filesScanned % 50 === 0) {
        options.progress({ filesScanned, chunksWritten, elapsedMs: Date.now() - startTs });
      }
      // Cooperative yield every 50 files so the HTTP server stays responsive
      // even when the vault is fully current (all chunks skipped — flushBatch
      // never fires, so without this the file-scan loop would be tight).
      if (filesScanned % 50 === 0) {
        await new Promise<void>((r) => setImmediate(r));
      }
    }
    // Flush any remainder — unless aborted, in which case we stop at the last
    // completed batch (a clean boundary; the skipped chunks are incremental and
    // re-ingest near-free on the next full ingest).
    if (!aborted()) await flushBatch();

    return { filesScanned, filesSkipped, chunksWritten, chunksSkipped, patternSeparated };
  }
}

// ─── Markdown chunker ──────────────────────────────────────────────────────

/**
 * Pure chunker — splits a markdown string into MarkdownChunks. Exported
 * for tests + alternate ingest pipelines.
 *
 * Algorithm:
 *   1. Split at any heading line (lines starting with `# ` through `###### `).
 *      Each heading begins a new chunk; the heading-path stack tracks
 *      ancestor headings.
 *   2. Within each section, if the chunk exceeds `maxChunkChars`, split
 *      by blank-line paragraphs into multiple sub-chunks.
 *   3. Empty chunks are dropped.
 *   4. (OPT-IN, default OFF) merge-undersized: when
 *      `opts.mergeUndersized` is true, adjacent same-file chunks below a
 *      ~`mergeMinTokens` (default 200) floor are greedily merged up toward it,
 *      mirroring Docling's `merge_peers`. chunk_index is reassigned densely
 *      over the merged output. Flag-gated at the call site
 *      (CONNECTOME_CHUNK_MERGE_UNDERSIZED); merging changes nothing until
 *      enabled + a re-ingest re-chunks the corpus.
 *
 * The first chunk (before any heading) gets heading_path = [].
 */
export function chunkMarkdown(
  content: string,
  sourceFile: string,
  maxChunkChars = 4000,
  opts: { mergeUndersized?: boolean; mergeMinTokens?: number } = {},
): MarkdownChunk[] {
  const lines = content.split('\n');
  const sections: { headingPath: string[]; body: string }[] = [];
  let current: { headingPath: string[]; body: string } = { headingPath: [], body: '' };
  let headingStack: { level: number; text: string }[] = [];
  for (const line of lines) {
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(line);
    if (headingMatch) {
      // Flush prior section
      if (current.body.trim().length > 0) sections.push(current);
      const level = headingMatch[1].length;
      const text = headingMatch[2].trim();
      // Pop deeper-or-equal headings
      headingStack = headingStack.filter((h) => h.level < level);
      headingStack.push({ level, text });
      current = {
        headingPath: headingStack.map((h) => '#'.repeat(h.level) + ' ' + h.text),
        body: '',
      };
    } else {
      current.body += line + '\n';
    }
  }
  if (current.body.trim().length > 0) sections.push(current);

  const chunks: MarkdownChunk[] = [];
  let chunkIndex = 0;
  for (const section of sections) {
    const trimmed = section.body.trim();
    if (trimmed.length === 0) continue;
    if (trimmed.length <= maxChunkChars) {
      chunks.push({
        source_file: sourceFile,
        chunk_index: chunkIndex++,
        heading_path: section.headingPath,
        content: trimmed,
      });
    } else {
      // Sub-split by paragraphs
      const paragraphs = trimmed.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p.length > 0);
      let buffer = '';
      const flush = () => {
        if (buffer.length === 0) return;
        chunks.push({
          source_file: sourceFile,
          chunk_index: chunkIndex++,
          heading_path: section.headingPath,
          content: buffer.trim(),
        });
        buffer = '';
      };
      for (const para of paragraphs) {
        if ((buffer + '\n\n' + para).length > maxChunkChars) flush();
        buffer = buffer.length === 0 ? para : `${buffer}\n\n${para}`;
      }
      flush();
    }
  }

  // (4) Merge-undersized step — opt-in, default OFF.
  // When disabled, return the structural chunks unchanged (no behaviour change).
  if (opts.mergeUndersized) {
    return mergeUndersizedChunks(chunks, { minTokens: opts.mergeMinTokens ?? 200 });
  }
  return chunks;
}
