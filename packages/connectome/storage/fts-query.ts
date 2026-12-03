/**
 * fts-query.ts — FTS5 query construction (pure, dependency-free).
 *
 * Split out of sqlite.ts so the query-builder is unit-testable without the
 * native sqlite-vec/bun:sqlite deps.
 */

/**
 * Build an FTS5 MATCH expression from a natural-language query.
 *
 * The previous code wrapped the WHOLE query in double quotes
 * (`"foo bar baz"`), which FTS5 treats as an EXACT PHRASE — so any multi-word
 * natural-language query matched almost nothing, and the hybrid dense+sparse
 * retriever silently collapsed to dense-only on exactly the conversational
 * recall queries the user issues. Instead, tokenize and OR the terms so BM25
 * ranks documents containing ANY of the query terms (standard bag-of-words
 * lexical retrieval). Each token is quoted as a single-token phrase so FTS5
 * operators/special chars in the input can't break the query.
 *
 * Returns null when the query has no usable tokens (caller returns []).
 */
export function buildFtsMatchExpr(query: string): string | null {
  const terms = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u) // split on non-(letter|number); keeps unicode (e.g. German)
    .filter((t) => t.length > 0)
    .map((t) => `"${t.replace(/"/g, '""')}"`);
  if (terms.length === 0) return null;
  return terms.join(' OR ');
}
