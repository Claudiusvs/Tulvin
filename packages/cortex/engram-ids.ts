/**
 * Naming shared by the ingest side (which writes paper chunks as engrams) and
 * the tool side (which reads them back). Keeping it in one place means the
 * two can never drift apart.
 */

/** The Connectome `source` (and namespace) every Cortex engram carries. */
export const PAPERS_SOURCE_ID = 'papers';

/**
 * Deterministic engram id for chunk `index` of a Zotero item. Deterministic so
 * that re-ingesting a paper upserts its chunks instead of duplicating them,
 * and so the tools can fetch a paper's chunks by id without a search.
 * Chunk indexes are 0-based and contiguous.
 */
export function chunkEngramId(itemKey: string, index: number): string {
  return `${PAPERS_SOURCE_ID}-${itemKey}-${index}`;
}
