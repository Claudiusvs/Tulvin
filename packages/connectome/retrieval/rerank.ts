/**
 * Cross-encoder rerank stage.
 *
 * A second-stage reranker over the top-N candidates the composite scorer
 * produced. The composite scorer (relevance × recency × activation ×
 * centrality × … plus hybrid RRF and graph rerank) is a *bi-encoder + signal*
 * pipeline: it never looks at the query and a candidate's text jointly. A
 * cross-encoder (`bge-reranker-v2-m3`, the BAAI reranker paired with the
 * `bge-m3` embeddings Connectome already uses) scores each (query, document)
 * pair *together*, which the RAG literature reports as a +5–15 nDCG@10 uplift
 * on generic retrieval. Connectome already has hybrid + graph, so the expected
 * uplift is smaller-but-real — to be measured on the recall-eval set
 * before the flag is ever flipped on.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * Flag contract
 *
 *   Everything here is behind `CONNECTOME_RERANK=on` (default OFF). When the
 *   flag is off — the merged default — `isRerankEnabled()` is false and the
 *   engine never enters the over-fetch / cross-encode path, so the existing
 *   retrieval ordering is byte-identical. Merging this changes nothing until
 *   the flag is explicitly set. Mirrors the `CONNECTOME_GRAPH_RETRIEVAL` /
 *   `CONNECTOME_SOFT_FORGETTING` idiom (`=== 'on'`).
 *
 * ─────────────────────────────────────────────────────────────────────────
 * Fail-soft contract
 *
 *   The cross-encoder runs in a separate HTTP service (RERANKER_URL) that may
 *   be absent, slow, or crash.
 *   `applyCrossEncoderRerank` NEVER throws and NEVER drops results: on any
 *   failure (reranker unavailable, sidecar error, score/result length
 *   mismatch) it returns the input ordering truncated to `limit`. A rerank
 *   stage must only ever *re-order* what the composite scorer already found —
 *   it must not be able to make recall worse by erroring.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * Dependency contract
 *
 *   This module has ZERO runtime imports beyond `./types` (pure type-only).
 *   The `Reranker` surface is declared structurally so the cross-encoder
 *   bridge is injected by the engine, never imported here. That keeps the
 *   scoring/merge logic unit-testable with no native deps.
 */

import type { RetrieveResult } from './types';

// ─── Flag gate ──────────────────────────────────────────────────────────────

/**
 * Returns true when `CONNECTOME_RERANK=on`. Default off.
 * Exported so the engine and tests can branch on the gate without importing
 * a reranker / Storage.
 */
export function isRerankEnabled(): boolean {
  return process.env.CONNECTOME_RERANK === 'on';
}

// ─── Over-fetch sizing ────────────────────────────────────────────────────────

/**
 * Over-fetch multiplier — how many candidates to feed the cross-encoder per
 * requested result: ~5× (`limit × 5`). A cross-encoder is only useful if
 * the bi-encoder retrieved the right document in its top-N pool; 5× is the
 * standard pool depth that balances recall of the pool against cross-encoder
 * latency.
 */
export const RERANK_POOL = 5;

/**
 * Hard ceiling on the cross-encoder pool size. The cross-encoder is O(pool)
 * forward passes — on a CPU-only host each pass costs real wall-time, so
 * the pool must not balloon when a caller asks for a large `limit`. Also keeps
 * the upstream kNN over-fetch under bun-sqlite's knn() cap (4096) given the
 * retrieval engine's per-type (×3) × scope (×4) amplification.
 */
export const MAX_RERANK_POOL = 100;

/**
 * The candidate-pool size the engine should over-fetch when rerank is enabled.
 * `limit × RERANK_POOL`, clamped to [limit, MAX_RERANK_POOL]. Pure — no env
 * read here so the engine controls the gate decision in one place.
 */
export function rerankPoolSize(limit: number): number {
  const want = Math.max(1, limit) * RERANK_POOL;
  return Math.min(Math.max(want, Math.max(1, limit)), MAX_RERANK_POOL);
}

// ─── Reranker surface (structural — DI seam) ──────────────────────────────────

/**
 * The minimal cross-encoder surface the rerank stage depends on. Declared
 * structurally so this module never imports a concrete transport. The engine
 * injects a concrete reranker; tests inject a stub.
 */
export interface Reranker {
  /** True when the cross-encoder model + interpreter are present + usable. */
  isAvailable(): boolean;
  /**
   * Score each document against the query. Returns one score per document, in
   * INPUT ORDER (higher = more relevant). An empty input yields `[]`.
   */
  rerank(query: string, documents: string[]): Promise<number[]>;
}

// ─── Engram → document text ───────────────────────────────────────────────────

/**
 * Extract the natural-language text a cross-encoder should score against the
 * query, per engram type. The cross-encoder reads raw text, so we surface the
 * most query-relevant field of each engram's typed content. Returns '' when
 * no usable text exists (the merge step treats a candidate with no text as
 * un-scorable and leaves it in composite order).
 *
 * Pure: depends only on the engram shape, never touches Storage.
 */
export function extractEngramText(engram: RetrieveResult['engram']): string {
  // Widen through `object`: the typed content interfaces have no index signature.
  const content: object | undefined = engram.content;
  const c = content as Record<string, unknown> | undefined;
  if (!c) return '';

  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

  switch (engram.type) {
    case 'semantic': {
      // A subject–predicate–object triple reads as a short statement.
      const triple = [str(c.subject), str(c.predicate), str(c.object)]
        .filter(Boolean)
        .join(' ');
      return triple;
    }
    case 'episodic':
      return str(c.description);
    case 'episodic_group':
      // Title + description carry the autobiographical summary.
      return [str(c.title), str(c.description)].filter(Boolean).join(' — ');
    case 'working':
      return str(c.content);
    case 'implicit':
      // The learned pattern: when <trigger> do <action>.
      return [str(c.trigger_pattern), str(c.action)].filter(Boolean).join(' → ');
    case 'prospective':
      return [str(c.intended_action), str(c.trigger_pattern)]
        .filter(Boolean)
        .join(' @ ');
    default: {
      // Defensive fallback for any future / mis-typed content shape: prefer a
      // few common text-bearing fields before giving up.
      return (
        str(c.description) ||
        str(c.content) ||
        str(c.title) ||
        [str(c.subject), str(c.predicate), str(c.object)].filter(Boolean).join(' ')
      );
    }
  }
}

// ─── Score normalisation + merge ──────────────────────────────────────────────

/** Logistic squash → (0,1). bge cross-encoder logits are unbounded reals. */
function sigmoid(x: number): number {
  // Guard against overflow on large-magnitude logits.
  if (x >= 0) {
    const z = Math.exp(-x);
    return 1 / (1 + z);
  }
  const z = Math.exp(x);
  return z / (1 + z);
}

export interface RerankMergeOptions {
  /**
   * Blend weight λ ∈ [0,1] for the cross-encoder score against the existing
   * composite score:
   *
   *   blended = (1 − λ) · composite + λ · crossEncoder      (when 0 < λ < 1)
   *   blended = crossEncoder                                 (when λ = 1)
   *
   * Default 1.0 — pure cross-encoder ordering over the pool. The cross-encoder
   * is the strongest single relevance signal (it reads query+doc jointly); the
   * default lets it fully re-order the pool, which is the standard two-stage
   * RAG pattern. A blend (λ < 1) keeps part of the composite signal — exposed
   * so tuning against the recall-eval set can find the best mix without a
   * code change.
   */
  blendWeight?: number;
  /**
   * Whether cross-encoder logits are already in [0,1]. When false (default)
   * they are squashed with a sigmoid so the blend with the [0,1] composite
   * score is on a comparable scale. The bge sidecar returns raw logits, so
   * the default squashes.
   */
  scoresArePreNormalised?: boolean;
}

/**
 * Merge cross-encoder `scores` into `results` and re-order.
 *
 * `scores[i]` is the cross-encoder relevance of `results[i]` (input-aligned,
 * as the reranker contract guarantees). Returns a NEW array sorted by the
 * merged score, descending. Does not mutate the inputs.
 *
 * Robustness:
 *   - If `scores.length !== results.length`, the merge is unsafe (we can't be
 *     sure which score maps to which result) → return `results` unchanged.
 *   - A `NaN` / non-finite score for a given result falls back to that
 *     result's existing composite score, so a single bad logit can't sink a
 *     real hit.
 *   - The cross-encoder's score is recorded on `relevance` so diagnostics /
 *     downstream callers can see what the reranker thought, while `score`
 *     carries the merged ordering key.
 *
 * Pure — no env, no I/O.
 */
export function mergeRerankScores(
  results: RetrieveResult[],
  scores: number[],
  options: RerankMergeOptions = {},
): RetrieveResult[] {
  if (results.length === 0) return results;
  // Length mismatch: cannot align scores to results — refuse to re-order.
  if (scores.length !== results.length) return results;

  const lambda = clamp01(options.blendWeight ?? 1.0);
  const normalise = options.scoresArePreNormalised ? identity : sigmoid;

  const merged = results.map((r, i) => {
    const raw = scores[i];
    if (!Number.isFinite(raw)) {
      // Bad/missing cross-encoder score → keep composite ordering for this one.
      return { ...r };
    }
    const ce = normalise(raw);
    const blended = lambda >= 1 ? ce : (1 - lambda) * r.score + lambda * ce;
    return { ...r, score: blended, relevance: ce };
  });

  // Stable-ish sort: ties keep their incoming (composite) order.
  return merged
    .map((r, i) => ({ r, i }))
    .sort((a, b) => b.r.score - a.r.score || a.i - b.i)
    .map(({ r }) => r);
}

// ─── Async orchestrator (the engine's single entry point) ─────────────────────

export interface CrossEncoderRerankOptions extends RerankMergeOptions {
  /** Final result count to return after re-ordering. Defaults to results.length. */
  limit?: number;
}

/**
 * Cross-encode `results` against `queryText`, re-order, truncate to `limit`.
 * The engine calls this once, after the composite scorer + graph reranks have
 * produced an over-fetched pool.
 *
 * NEVER throws. Returns `results.slice(0, limit)` (the composite ordering)
 * when any of the following holds:
 *   - `queryText` is empty
 *   - `results` is empty
 *   - `reranker` is undefined or `!isAvailable()`
 *   - every candidate yields empty document text
 *   - the reranker rejects / times out
 *   - the returned score count doesn't match the candidate count
 *
 * This is the only async surface; all scoring/merge logic above is pure and
 * unit-tested independently.
 */
export async function applyCrossEncoderRerank(
  results: RetrieveResult[],
  reranker: Reranker | undefined,
  queryText: string | undefined,
  options: CrossEncoderRerankOptions = {},
): Promise<RetrieveResult[]> {
  const limit = options.limit ?? results.length;
  const truncate = (rs: RetrieveResult[]) => rs.slice(0, Math.max(0, limit));

  if (!queryText || results.length === 0) return truncate(results);
  if (!reranker || !reranker.isAvailable()) return truncate(results);

  // Build the document list aligned to `results`. A candidate with no usable
  // text gets a single space so the reranker still returns a score in the same
  // position (keeps scores[] aligned to results[]); its score will be low.
  const documents = results.map((r) => extractEngramText(r.engram) || ' ');
  // If literally nothing is text-bearing, the cross-encoder can't help.
  if (documents.every((d) => d.trim() === '')) return truncate(results);

  let scores: number[];
  try {
    scores = await reranker.rerank(queryText, documents);
  } catch {
    // Sidecar missing / crashed / timed out — fail soft to composite order.
    return truncate(results);
  }

  const merged = mergeRerankScores(results, scores, options);
  return truncate(merged);
}

// ─── tiny pure helpers ────────────────────────────────────────────────────────

function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 1;
  if (x < 0) return 0;
  if (x > 1) return 1;
  return x;
}

function identity(x: number): number {
  return x;
}
