/**
 * `cortex_summarize`: paper-summarization core.
 *
 * The single implementation behind the sync `cortex_summarize` tool and the
 * `cortex_summarize_async_*` triplet. Fetches a paper's chunk engrams from
 * Connectome by their deterministic ids (see `engram-ids.ts`) and summarizes
 * the reconstructed text with the substrate's LLM (`connectome.llm`).
 */

import type { Connectome } from '@connectome';
import { PAPERS_SOURCE_ID, makeChunkEngramId } from '../engram-ids';
import type { CortexNamingOpts } from './search';

export type SummaryDepth = 'brief' | 'standard' | 'full';

export interface SummarizeParams {
  itemKey: string;
  depth?: SummaryDepth;
}

export interface CortexSummary {
  itemKey: string;
  title: string;
  chunkCount: number;
  summary: string;
}

const DEPTH_TOKENS: Record<SummaryDepth, number> = { brief: 256, standard: 600, full: 1200 };
/** Loop ceiling — a guard; the fetch actually stops at the first missing chunk id. */
const MAX_CHUNKS = 50_000;

/**
 * Summarize the academic paper identified by `itemKey`. Returns an empty
 * summary (not an error) when the item has no ingested chunks.
 */
export async function summarizeCore(
  connectome: Connectome,
  params: SummarizeParams,
  opts: CortexNamingOpts = {},
): Promise<CortexSummary> {
  const idPrefix = opts.idPrefix ?? PAPERS_SOURCE_ID;
  const chunks: string[] = [];
  let title = '';
  for (let i = 0; i < MAX_CHUNKS; i++) {
    const engram = connectome.storage.sqlite.get(makeChunkEngramId(idPrefix, params.itemKey, i));
    if (!engram) break; // chunk ids are 0-based + contiguous
    const md = engram.metadata ?? {};
    if (typeof md.chunk_content === 'string') chunks.push(md.chunk_content);
    if (!title && typeof md.title === 'string') title = md.title;
  }

  if (chunks.length === 0) {
    return {
      itemKey: params.itemKey,
      title: '',
      chunkCount: 0,
      summary: '(no academic content found for this item key)',
    };
  }

  const depth = params.depth ?? 'standard';
  const prompt =
    `Summarize the academic paper${title ? ` "${title}"` : ''}, reconstructed from ` +
    `${chunks.length} text chunk(s). Give a ${depth} summary covering its core ` +
    `contribution, methods, and findings.\n\n${chunks.join('\n\n')}`;
  const summary = await connectome.llm.summarize(prompt, { maxTokens: DEPTH_TOKENS[depth] });

  return { itemKey: params.itemKey, title, chunkCount: chunks.length, summary };
}
