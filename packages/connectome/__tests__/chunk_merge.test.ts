/**
 * Unit tests for the pure merge-undersized chunk step.
 *
 * Covers `estimateTokens` and `mergeUndersizedChunks` from
 * `migration/chunk_merge.ts`. That module has ZERO runtime imports (only a
 * type-only import of MarkdownChunk from the import-free `ingest/types`),
 * so these tests run locally without the package's native deps
 * (sqlite-vec / kuzu / ollama / umap-js) — matching the repo's pure-helper
 * test pattern (cf. types.test.ts).
 *
 * Run with:
 *   bun test packages/connectome/__tests__/chunk_merge.test.ts
 */

import { describe, expect, test } from 'bun:test';
import {
  estimateTokens,
  mergeUndersizedChunks,
  CHARS_PER_TOKEN,
} from '../ingest/chunk_merge';
import type { MarkdownChunk } from '../ingest/types';

// ─── Fixtures / helpers ────────────────────────────────────────────────────

/** Build a chunk whose body is `tokens` × CHARS_PER_TOKEN chars (so estimateTokens ≈ tokens). */
function chunkOfTokens(
  file: string,
  index: number,
  approxTokens: number,
  headingPath: string[] = [],
): MarkdownChunk {
  const chars = approxTokens * CHARS_PER_TOKEN;
  // Use 'a' filler; trim() in estimateTokens won't shrink it.
  return {
    source_file: file,
    chunk_index: index,
    heading_path: headingPath,
    content: 'a'.repeat(chars),
  };
}

// ─── estimateTokens ─────────────────────────────────────────────────────────

describe('estimateTokens', () => {
  test('empty / whitespace → 0', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('   \n\t ')).toBe(0);
  });

  test('~4 chars per token (ceil)', () => {
    expect(estimateTokens('a'.repeat(4))).toBe(1);
    expect(estimateTokens('a'.repeat(8))).toBe(2);
    expect(estimateTokens('a'.repeat(5))).toBe(2); // ceil(5/4)
    // audit calibration: ~300 chars ≈ ~75 tokens
    expect(estimateTokens('a'.repeat(300))).toBe(75);
  });

  test('ignores surrounding whitespace', () => {
    expect(estimateTokens('   ' + 'a'.repeat(8) + '   ')).toBe(2);
  });
});

// ─── mergeUndersizedChunks ───────────────────────────────────────────────────

describe('mergeUndersizedChunks', () => {
  test('empty input → empty output', () => {
    expect(mergeUndersizedChunks([])).toEqual([]);
  });

  test('merges adjacent undersized same-file sections up to the floor', () => {
    // Four 60-token sections; floor 200. Greedy: 60+60+60=180 (<200, keep going)
    // +60=240 (≥200 → emit). So all four collapse into ONE chunk.
    const input = [
      chunkOfTokens('a.md', 0, 60, ['# H1']),
      chunkOfTokens('a.md', 1, 60, ['# H2']),
      chunkOfTokens('a.md', 2, 60, ['# H3']),
      chunkOfTokens('a.md', 3, 60, ['# H4']),
    ];
    const out = mergeUndersizedChunks(input, { minTokens: 200 });
    expect(out.length).toBe(1);
    expect(estimateTokens(out[0].content)).toBeGreaterThanOrEqual(200);
    // Keeps the FIRST section's heading_path.
    expect(out[0].heading_path).toEqual(['# H1']);
    // chunk_index reassigned densely from 0.
    expect(out[0].chunk_index).toBe(0);
  });

  test('greedy: emits each buffer as soon as it reaches the floor', () => {
    // Six 100-token sections, floor 200 → pairs: (0+1),(2+3),(4+5) = 3 chunks.
    const input = Array.from({ length: 6 }, (_, i) => chunkOfTokens('a.md', i, 100));
    const out = mergeUndersizedChunks(input, { minTokens: 200 });
    expect(out.length).toBe(3);
    for (const c of out) expect(estimateTokens(c.content)).toBeGreaterThanOrEqual(200);
    expect(out.map((c) => c.chunk_index)).toEqual([0, 1, 2]);
  });

  test('a section already at/above the floor is emitted alone', () => {
    const input = [
      chunkOfTokens('a.md', 0, 300, ['# Big']),
      chunkOfTokens('a.md', 1, 50, ['# Small1']),
      chunkOfTokens('a.md', 2, 50, ['# Small2']),
    ];
    const out = mergeUndersizedChunks(input, { minTokens: 200 });
    // Big stands alone; the two smalls merge into a trailing under-floor chunk.
    expect(out.length).toBe(2);
    expect(out[0].heading_path).toEqual(['# Big']);
    expect(estimateTokens(out[0].content)).toBeGreaterThanOrEqual(200);
    expect(out[1].heading_path).toEqual(['# Small1']);
  });

  test('never merges across source_file boundaries', () => {
    const input = [
      chunkOfTokens('a.md', 0, 50, ['# A']),
      chunkOfTokens('b.md', 0, 50, ['# B']),
    ];
    const out = mergeUndersizedChunks(input, { minTokens: 200 });
    expect(out.length).toBe(2);
    expect(out[0].source_file).toBe('a.md');
    expect(out[1].source_file).toBe('b.md');
    // chunk_index reassigned per-output, not per-file.
    expect(out.map((c) => c.chunk_index)).toEqual([0, 1]);
  });

  test('trailing under-floor buffer is still emitted (content never dropped)', () => {
    const input = [
      chunkOfTokens('a.md', 0, 50, ['# A']),
      chunkOfTokens('a.md', 1, 50, ['# B']),
    ];
    const out = mergeUndersizedChunks(input, { minTokens: 200 });
    // 50+50≈100 tokens < 200, no more peers → still emitted as one short chunk.
    expect(out.length).toBe(1);
    // Stays under the floor (the two short bodies, joined by the separator).
    expect(estimateTokens(out[0].content)).toBeLessThan(200);
    // Both bodies are present — content is never dropped.
    expect(out[0].content).toContain(input[0].content);
    expect(out[0].content).toContain(input[1].content);
  });

  test('separator joins merged bodies; total content is preserved', () => {
    const input = [
      { source_file: 'a.md', chunk_index: 0, heading_path: ['# A'], content: 'first body' },
      { source_file: 'a.md', chunk_index: 1, heading_path: ['# B'], content: 'second body' },
    ];
    const out = mergeUndersizedChunks(input, { minTokens: 200, separator: '\n\n' });
    expect(out.length).toBe(1);
    expect(out[0].content).toBe('first body\n\nsecond body');
  });

  test('maxTokens ceiling prevents over-merging; emits before exceeding', () => {
    // Three 150-token sections, floor 200, ceiling 400.
    // 150 (<200) +150=300 (≥200 → emit). Then 150 trailing (<200, no peer → emit).
    // Ceiling never binds here since 300 < 400; verify a tighter ceiling does bind.
    const input = Array.from({ length: 3 }, (_, i) => chunkOfTokens('a.md', i, 150));
    const out = mergeUndersizedChunks(input, { minTokens: 200, maxTokens: 250 });
    // 150 buffer; +150=300 > 250 ceiling → emit the 150 alone, start new 150.
    // Each 150 < 200 floor and adding the next would exceed 250 → 3 separate chunks.
    expect(out.length).toBe(3);
    for (const c of out) expect(estimateTokens(c.content)).toBeLessThanOrEqual(250);
  });

  test('does not mutate the input array or its chunks', () => {
    const input = [
      chunkOfTokens('a.md', 0, 60),
      chunkOfTokens('a.md', 1, 60),
    ];
    const snapshotLen = input.length;
    const snapshotContent0 = input[0].content;
    mergeUndersizedChunks(input, { minTokens: 200 });
    expect(input.length).toBe(snapshotLen);
    expect(input[0].content).toBe(snapshotContent0);
    expect(input[0].chunk_index).toBe(0);
  });

  test('default floor is 200 tokens when minTokens omitted', () => {
    // Two 120-token sections = 240 ≥ 200 default → merge to one.
    const input = [chunkOfTokens('a.md', 0, 120), chunkOfTokens('a.md', 1, 120)];
    const out = mergeUndersizedChunks(input);
    expect(out.length).toBe(1);
  });

  test('single already-large section passes through unchanged', () => {
    const input = [chunkOfTokens('a.md', 0, 500, ['# Big'])];
    const out = mergeUndersizedChunks(input, { minTokens: 200 });
    expect(out.length).toBe(1);
    expect(out[0].content).toBe(input[0].content);
    expect(out[0].heading_path).toEqual(['# Big']);
  });
});
