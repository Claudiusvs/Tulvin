/**
 * Naming shared by the ingest side (which writes paper chunks as engrams) and
 * the tool side (which reads them back). Keeping it in one place means the
 * two can never drift apart.
 */

/** The Connectome `source` (and namespace) every Cortex engram carries by default. */
export const PAPERS_SOURCE_ID = 'papers';

/**
 * Deterministic engram id for chunk `index` of a Zotero item, using a
 * caller-supplied prefix. Deterministic so that re-ingesting a paper upserts
 * its chunks instead of duplicating them, and so the tools can fetch a paper's
 * chunks by id without a search. Chunk indexes are 0-based and contiguous.
 *
 * Use this when you need a non-default prefix (e.g. a legacy `cortex-` prefix
 * kept for backward compatibility). Use `chunkEngramId` for the default.
 */
export function makeChunkEngramId(prefix: string, itemKey: string, index: number): string {
  return `${prefix}-${itemKey}-${index}`;
}

/**
 * Deterministic engram id using the default `papers` prefix.
 * Equivalent to `makeChunkEngramId(PAPERS_SOURCE_ID, itemKey, index)`.
 */
export function chunkEngramId(itemKey: string, index: number): string {
  return makeChunkEngramId(PAPERS_SOURCE_ID, itemKey, index);
}
