/**
 * chunk_merge — pure, dependency-free merge-undersized step for the vault
 * markdown chunker.
 *
 * Problem: the full-ingest pipeline
 * (`chunkMarkdown()` in vault_embed.ts) is a pure structural splitter with
 * **no merge step**. 64% of vault chunks (60,951 / 95,240) are under ~75
 * tokens — far below the 200-512-token retrieval-quality band. Sub-threshold
 * chunks under-perform on recall (too little signal to match a query) and
 * bloat the index. Docling's HybridChunker
 * avoids this with `merge_peers=True` — "merge undersized adjacent chunks
 * with matching metadata." This module is the vault-path analogue.
 *
 * Design:
 *   - GREEDY, left-to-right merge of ADJACENT, SAME-FILE sections up to a
 *     ~200-token floor (mirrors Docling merge_peers). Once a running buffer
 *     reaches the floor it is emitted and a fresh buffer begins.
 *   - The merged chunk keeps the FIRST (lowest-index) section's heading_path
 *     so the chunk_index→heading_path mapping stays the natural top-down one
 *     and the deterministic chunk id (source_file + chunk_index) is stable
 *     for a given input.
 *   - chunk_index is reassigned sequentially over the OUTPUT so ids remain
 *     dense and deterministic.
 *
 * Purity: ZERO runtime imports. `MarkdownChunk` is a type-only import from
 * the import-free `./types`, erased at compile time — so this module (and its
 * unit tests) run locally without the package's native deps (sqlite-vec /
 * kuzu / ollama / umap-js), matching the repo's pure-helper test pattern.
 *
 * Behaviour is FLAG-GATED at the call site (vault_embed.ts): default OFF, so
 * merging this module changes nothing until CONNECTOME_CHUNK_MERGE_UNDERSIZED
 * is explicitly enabled and a re-ingest is run.
 */

import type { MarkdownChunk } from './types';

/**
 * Approximate bge-m3 token count for a string.
 *
 * Calibration: ~300 chars ≈ ~75 tokens and ~950 chars ≈ ~235 tokens
 * (vault avg), i.e. ≈ 4 chars/token for this corpus' English-prose markdown.
 * We deliberately use a cheap char/4 heuristic rather than loading a real
 * tokenizer: this module must stay dependency-free, the merge floor is a soft
 * target (over-/under-estimating by a few tokens only shifts a boundary), and
 * the embedder is never starved by it (bge-m3's window is 8192 tokens, far
 * above any floor we set). Empty/whitespace strings score 0.
 */
export const CHARS_PER_TOKEN = 4;

export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) return 0;
  return Math.ceil(trimmed.length / CHARS_PER_TOKEN);
}

export interface MergeUndersizedOptions {
  /**
   * Token floor a chunk should reach before it is emitted as its own chunk.
   * Adjacent same-file sections below this are greedily merged up toward it.
   * Default 200 (the bottom of the 200-512-token SOTA band).
   */
  minTokens?: number;
  /**
   * Optional hard ceiling (in tokens) on a merged chunk. A merge that would
   * push the buffer strictly above this is NOT performed — the buffer is
   * emitted first and the next section starts a new buffer. This prevents the
   * merge step from defeating the upstream maxChunkChars cap. Default
   * undefined = no ceiling (a single already-large section is always emitted
   * as-is; only ADJACENT-section accumulation is bounded).
   */
  maxTokens?: number;
  /** Separator inserted between merged section bodies. Default '\n\n'. */
  separator?: string;
}

const DEFAULT_MIN_TOKENS = 200;
const DEFAULT_SEPARATOR = '\n\n';

/**
 * Greedily merge adjacent under-floor chunks from the SAME source_file.
 *
 * Pure: returns a NEW array; the input is not mutated. Chunks from different
 * source_files never merge (the input from chunkMarkdown is single-file, but
 * we guard anyway so the helper is safe for any caller). chunk_index is
 * reassigned 0..N-1 over the output.
 *
 * Greedy rule (left-to-right):
 *   - Accumulate sections into a running buffer.
 *   - Emit the buffer when (a) it has reached `minTokens`, OR (b) appending
 *     the next section would exceed `maxTokens` (when set), OR (c) the next
 *     section belongs to a different file.
 *   - A buffer is never split: a single section already ≥ minTokens is
 *     emitted alone (it is its own buffer that immediately satisfies (a)).
 *   - Any trailing under-floor buffer is still emitted (we never drop
 *     content; a short tail with no following peer to merge into stays short).
 */
export function mergeUndersizedChunks(
  chunks: MarkdownChunk[],
  options: MergeUndersizedOptions = {},
): MarkdownChunk[] {
  const minTokens = options.minTokens ?? DEFAULT_MIN_TOKENS;
  const maxTokens = options.maxTokens;
  const sep = options.separator ?? DEFAULT_SEPARATOR;

  if (chunks.length === 0) return [];

  const out: MarkdownChunk[] = [];

  // Running buffer state. `null` = no open buffer.
  let bufFile: string | null = null;
  let bufHeadingPath: string[] = [];
  let bufContent = '';
  let bufTokens = 0;

  const flush = () => {
    if (bufFile === null) return;
    out.push({
      source_file: bufFile,
      chunk_index: out.length, // reassigned densely over the output
      heading_path: bufHeadingPath,
      content: bufContent,
    });
    bufFile = null;
    bufHeadingPath = [];
    bufContent = '';
    bufTokens = 0;
  };

  for (const chunk of chunks) {
    const content = chunk.content;
    const tokens = estimateTokens(content);

    // No open buffer → open one with this section. Keep the FIRST section's
    // heading_path for the merged chunk.
    if (bufFile === null) {
      bufFile = chunk.source_file;
      bufHeadingPath = chunk.heading_path;
      bufContent = content;
      bufTokens = tokens;
      // A section that already meets the floor is emitted alone.
      if (bufTokens >= minTokens) flush();
      continue;
    }

    // Different file → never merge across files; flush and reopen.
    if (chunk.source_file !== bufFile) {
      flush();
      bufFile = chunk.source_file;
      bufHeadingPath = chunk.heading_path;
      bufContent = content;
      bufTokens = tokens;
      if (bufTokens >= minTokens) flush();
      continue;
    }

    // Same file, buffer is still under the floor. Would appending exceed the
    // ceiling? If so, emit the buffer first and start fresh with this section.
    const combinedTokens = bufTokens + tokens;
    if (maxTokens !== undefined && combinedTokens > maxTokens) {
      flush();
      bufFile = chunk.source_file;
      bufHeadingPath = chunk.heading_path;
      bufContent = content;
      bufTokens = tokens;
      if (bufTokens >= minTokens) flush();
      continue;
    }

    // Merge: append to the buffer.
    bufContent = `${bufContent}${sep}${content}`;
    bufTokens = combinedTokens;
    if (bufTokens >= minTokens) flush();
  }

  // Trailing under-floor buffer is still emitted (never drop content).
  flush();

  return out;
}
