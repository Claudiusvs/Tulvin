/**
 * metrics.ts — Pure retrieval-quality metric functions for recall-eval.
 *
 * ── WHY THIS FILE EXISTS (the pure-helper pattern) ───────────────────────────
 *
 * These functions are deliberately split OUT of `scripts/recall-eval.ts`.
 * The script imports `../engram` (the full Connectome class), which transitively
 * pulls in native deps (`ollama`, sqlite-vec, kuzu) that are NOT installed in a
 * local dev/CI checkout. Co-locating the metric functions there made the unit
 * test un-runnable locally: `import { hitRate } from '../scripts/recall-eval'`
 * dragged in `ollama` and crashed at import time.
 *
 * This module imports ONLY `type Engram` (an `import type`, erased at runtime),
 * so it has ZERO runtime dependencies. The metric functions are pure: given a
 * ranked list of engrams + the expected-relevance criteria, they return a number.
 * That makes them unit-testable with hand-built fixtures and no native deps.
 *
 * ── THE RELEVANCE MODEL ──────────────────────────────────────────────────────
 *
 * Connectome has no hand-labelled gold set with a known relevance denominator
 * (a real store can hold hundreds of thousands of engrams, and nobody has
 * annotated which are relevant to which query). Binary substring matching "cannot compute nDCG (needs graded relevance) and
 * cannot compute true recall@k (no labelled gold set — denominator unknown)".
 *
 * We resolve this WITHOUT hardcoding engram ids we can't verify, by treating the
 * curated **expected-match predicates** as the relevance criteria:
 *
 *   - Each query carries an `expected: ExpectedMatch[]` list of CONTENT PREDICATES
 *     (case-insensitive substrings over the engram's text fields), each with an
 *     optional graded `gain` (default 1) expressing how relevant a hit on that
 *     predicate is. A predicate is a verifiable property of the *content*, not an
 *     opaque id — so it survives re-ingestion / re-embedding of the corpus.
 *
 *   - recall@k is computed against the predicate set as the gold set:
 *         recall@k = (# distinct expected predicates satisfied in top-k)
 *                    / (total # expected predicates)
 *     This denominator is well-defined (the curated predicate count), so recall@k
 *     is honest — it answers "of the things we said SHOULD surface, how many did,
 *     within k?". It is NOT the impossible "fraction of all relevant engrams in
 *     the corpus" (that denominator is genuinely unknown and we do not fake it).
 *
 *   - nDCG@k uses GRADED relevance: an engram's relevance grade is the MAX `gain`
 *     over the predicates it satisfies (0 if it satisfies none). DCG@k sums
 *     graded gains discounted by log2(rank+1); IDCG@k is the same over the ideal
 *     ranking — the achievable per-predicate gains sorted descending (one slot
 *     per distinct satisfiable predicate, since each predicate is "found" once).
 *     nDCG@k = DCG@k / IDCG@k ∈ [0,1], or 1.0 when there is nothing to retrieve.
 *
 * This keeps the gold standard as auditable content predicates, gives graded
 * relevance for nDCG, and gives a well-defined recall denominator — all three
 * without asserting unverifiable engram ids.
 */

import type { Engram } from '../types';

// ─── Relevance criteria types ────────────────────────────────────────────────

/** A single expected match within a query's result set. */
export interface ExpectedMatch {
  /** Case-insensitive substring to search for in any engram text field. */
  match: string;
  /**
   * If set, this match must appear within the top-k results
   * (1-indexed rank ≤ mustRank). If omitted, just needs to be present
   * anywhere in the top-k results.
   */
  mustRank?: number;
  /**
   * Graded relevance / gain for nDCG. Higher = more relevant. Defaults to 1
   * when omitted, which reduces nDCG to binary relevance for that predicate.
   * Use e.g. 3 for "this is the bullseye engram for the query", 1 for "an
   * acceptable peripheral hit".
   */
  gain?: number;
}

// ─── Engram text extraction ──────────────────────────────────────────────────

/**
 * Extract all searchable text from an engram into a single lowercase string.
 * Checks every content field that could carry a title or keyword.
 */
export function engramText(engram: Engram): string {
  const parts: string[] = [];
  // Widen through `object`: the typed content interfaces have no index signature.
  const content: object = engram.content ?? {};
  const c = content as Record<string, unknown>;

  // Common across all types
  if (typeof c['subject'] === 'string') parts.push(c['subject']);
  if (typeof c['predicate'] === 'string') parts.push(c['predicate']);
  if (typeof c['object'] === 'string') parts.push(c['object']);
  if (typeof c['description'] === 'string') parts.push(c['description']);
  if (typeof c['title'] === 'string') parts.push(c['title']);

  // Working
  if (typeof c['content'] === 'string') parts.push(c['content']);

  // Implicit
  if (typeof c['trigger_pattern'] === 'string') parts.push(c['trigger_pattern']);
  if (typeof c['action'] === 'string') parts.push(c['action']);

  // Prospective
  if (typeof c['intended_action'] === 'string') parts.push(c['intended_action']);
  if (typeof c['completion_criteria'] === 'string') parts.push(c['completion_criteria']);

  // Metadata fields (source_file, note path, etc.)
  const md = (engram as { metadata?: unknown }).metadata as
    | Record<string, unknown>
    | undefined;
  if (md) {
    if (typeof md['source_file'] === 'string') parts.push(md['source_file']);
    if (typeof md['title'] === 'string') parts.push(md['title']);
    if (typeof md['note_path'] === 'string') parts.push(md['note_path']);
  }

  return parts.join(' ').toLowerCase();
}

/**
 * Check whether an engram's text fields contain the given substring
 * (case-insensitive).
 */
export function matchesEngram(engram: Engram, substring: string): boolean {
  return engramText(engram).includes(substring.toLowerCase());
}

/**
 * Graded relevance of a single engram against the expected-match criteria:
 * the MAX `gain` over all predicates this engram satisfies, or 0 if none.
 * Treats an undefined gain as 1 (binary relevance). Used by nDCG.
 */
export function gradedRelevance(engram: Engram, expected: ExpectedMatch[]): number {
  let best = 0;
  for (const ex of expected) {
    if (matchesEngram(engram, ex.match)) {
      const g = ex.gain ?? 1;
      if (g > best) best = g;
    }
  }
  return best;
}

// ─── Binary metrics (hit-rate / precision / MRR) ──────────────────────────────

/**
 * Hit-rate@k: fraction of expected matches found anywhere in the top-k results.
 * Returns a value in [0, 1]. An empty expected list returns 1.0 (vacuously true).
 *
 * NOTE: hit-rate and recall@k compute the SAME quantity here (fraction of
 * expected predicates satisfied within the result window). They are kept as
 * separate names because (a) the harness historically reported "hit_rate", and
 * (b) recallAtK enforces the top-k slice explicitly, making the @k semantics
 * unambiguous regardless of how many results the engine returned.
 */
export function hitRate(results: Engram[], expected: ExpectedMatch[]): number {
  if (expected.length === 0) return 1.0;
  let hits = 0;
  for (const ex of expected) {
    const found = results.some((r) => matchesEngram(r, ex.match));
    if (found) hits++;
  }
  return hits / expected.length;
}

/**
 * Precision@k: fraction of top-k results that are relevant — i.e., satisfy
 * at least one expected match. Returns a value in [0, 1].
 * Returns 0 when results is empty.
 */
export function precisionAtK(results: Engram[], expected: ExpectedMatch[]): number {
  if (results.length === 0) return 0;
  if (expected.length === 0) return 1.0;
  let relevant = 0;
  for (const r of results) {
    const isRel = expected.some((ex) => matchesEngram(r, ex.match));
    if (isRel) relevant++;
  }
  return relevant / results.length;
}

/**
 * Mean Reciprocal Rank: 1/rank of the FIRST match found in the results.
 * Returns 0 when no match is found. Results are 1-indexed.
 * An empty expected list returns 1.0 (vacuously satisfied).
 */
export function mrr(results: Engram[], expected: ExpectedMatch[]): number {
  if (expected.length === 0) return 1.0;
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const matches = expected.some((ex) => matchesEngram(r, ex.match));
    if (matches) return 1 / (i + 1);
  }
  return 0;
}

// ─── recall@k ────────────────────────────────────────────────────────────────

/**
 * recall@k against the curated expected-predicate set.
 *
 *   recall@k = (# distinct expected predicates satisfied within the top-k results)
 *              / (total # expected predicates)
 *
 * The denominator is the count of curated relevance criteria for the query — a
 * known, auditable quantity — NOT the (unknown) total number of relevant engrams
 * in the corpus. This is the honest, well-defined recall: "of the things we declared should surface, how many did, within k?".
 *
 * Returns a value in [0, 1]. An empty expected list returns 1.0 (vacuous).
 * Explicitly slices to the top-k so the @k semantics hold even if `results`
 * is longer than k (caller is encouraged to pass k = the retrieval limit).
 */
export function recallAtK(results: Engram[], expected: ExpectedMatch[], k: number): number {
  if (expected.length === 0) return 1.0;
  const topK = results.slice(0, k);
  let found = 0;
  for (const ex of expected) {
    if (topK.some((r) => matchesEngram(r, ex.match))) found++;
  }
  return found / expected.length;
}

// ─── nDCG@k ──────────────────────────────────────────────────────────────────

/**
 * Discounted Cumulative Gain at k over a ranked result list.
 * DCG@k = Σ_{i=1..k}  gain_i / log2(i + 1)   (standard, rank-1 discount = log2(2)=1)
 * where gain_i is the graded relevance of the engram at rank i.
 *
 * Exported for testability; nDCG composes it with the ideal DCG.
 */
export function dcgAtK(results: Engram[], expected: ExpectedMatch[], k: number): number {
  const topK = results.slice(0, k);
  let dcg = 0;
  for (let i = 0; i < topK.length; i++) {
    const gain = gradedRelevance(topK[i], expected);
    if (gain > 0) {
      dcg += gain / Math.log2(i + 2); // rank i (0-indexed) → position i+1 → log2((i+1)+1)
    }
  }
  return dcg;
}

/**
 * The ideal (maximum-achievable) DCG@k for this query's relevance criteria.
 *
 * The ideal ranking places the highest-gain relevant items first. Because each
 * expected predicate is "found" once (recall counts distinct predicates), the
 * ideal gain vector is the per-predicate gains sorted descending, truncated to
 * k slots. (If two predicates carry the same gain they each occupy a slot.)
 *
 * This is a faithful upper bound: no ranking can do better than surfacing the
 * highest-value satisfiable predicates in the earliest slots.
 */
export function idealDcgAtK(expected: ExpectedMatch[], k: number): number {
  const gains = expected.map((ex) => ex.gain ?? 1).sort((a, b) => b - a);
  let idcg = 0;
  const n = Math.min(k, gains.length);
  for (let i = 0; i < n; i++) {
    idcg += gains[i] / Math.log2(i + 2);
  }
  return idcg;
}

/**
 * nDCG@k = DCG@k / IDCG@k, graded by each predicate's `gain` (default 1).
 * Returns a value in [0, 1].
 *
 * Edge cases:
 *   - empty expected list → 1.0 (nothing to retrieve; vacuously perfect).
 *   - IDCG@k == 0 (e.g. all gains 0, which shouldn't happen for real criteria)
 *     → 1.0 if DCG is also 0, else clamp (defensive; real gains are ≥ 1).
 */
export function ndcgAtK(results: Engram[], expected: ExpectedMatch[], k: number): number {
  if (expected.length === 0) return 1.0;
  const idcg = idealDcgAtK(expected, k);
  if (idcg === 0) return 1.0;
  const dcg = dcgAtK(results, expected, k);
  const ndcg = dcg / idcg;
  // Numerical guard: clamp to [0,1] (DCG can never exceed IDCG analytically,
  // but floating-point rounding could nudge it a hair over).
  return ndcg > 1 ? 1 : ndcg < 0 ? 0 : ndcg;
}

// ─── mustRank constraints ─────────────────────────────────────────────────────

/**
 * Check mustRank constraints: for each expected match with mustRank,
 * verify that a matching result appears at rank ≤ mustRank.
 * Returns { ok: boolean, violations: string[] }.
 */
export function checkRankConstraints(
  results: Engram[],
  expected: ExpectedMatch[],
): { ok: boolean; violations: string[] } {
  const violations: string[] = [];
  for (const ex of expected) {
    if (ex.mustRank === undefined) continue;
    const topK = results.slice(0, ex.mustRank);
    const found = topK.some((r) => matchesEngram(r, ex.match));
    if (!found) {
      violations.push(`"${ex.match}" not in top-${ex.mustRank}`);
    }
  }
  return { ok: violations.length === 0, violations };
}

// ─── canary check (forgetting-gate false-negative guard) ───────

/**
 * Canary check (forgetting-gate false-negative guard).
 *
 * A canary query asserts that a "should-always-be-findable" anchor is present
 * in the result set. It PASSES iff every expected match is found somewhere in
 * the results (hit_rate === 1.0). Pure + deterministic so it is unit-testable
 * without a live store — lives here (not in scripts/recall-eval) precisely so
 * the unit test stays free of the Connectome class's native deps.
 *
 * Returns the list of missing match strings (empty ⇒ canary satisfied).
 */
export function canaryFailures(results: Engram[], expected: ExpectedMatch[]): string[] {
  const missing: string[] = [];
  for (const ex of expected) {
    if (!results.some((r) => matchesEngram(r, ex.match))) {
      missing.push(ex.match);
    }
  }
  return missing;
}
