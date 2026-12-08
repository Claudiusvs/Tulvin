/**
 * `cortex_explore_graph`: academic graph-exploration core.
 *
 * The single implementation behind the sync `cortex_explore_graph` tool and
 * the `cortex_explore_graph_async_*` triplet. Traverses Connectome's Kuzu
 * graph by spreading activation from a paper's first chunk, returning the
 * related paper chunks ranked by accumulated edge weight.
 *
 * The graph starts sparse: `RELATED` edges between chunks accrue as they are
 * retrieved together, so the neighbourhoods get richer with use.
 */

import type { Connectome } from '@connectome';
import { PAPERS_SOURCE_ID, makeChunkEngramId } from '../engram-ids';
import type { CortexNamingOpts } from './search';

export interface ExploreGraphParams {
  itemKey: string;
  /** Traversal depth, 1–3 (clamped). Default 2. */
  hops?: number;
  limit?: number;
}

export interface GraphNeighbor {
  itemKey: string;
  title: string;
  preview: string;
  /** Accumulated spreading-activation edge weight. */
  weight: number;
  /** Hop distance from the seed. */
  hops: number;
}

export interface CortexGraphResult {
  itemKey: string;
  /** False when the paper has no ingested chunks (no seed engram). */
  seedFound: boolean;
  count: number;
  neighbors: GraphNeighbor[];
}

export function exploreGraphCore(
  connectome: Connectome,
  params: ExploreGraphParams,
  opts: CortexNamingOpts = {},
): CortexGraphResult {
  const sourceName = opts.sourceName ?? PAPERS_SOURCE_ID;
  const idPrefix = opts.idPrefix ?? PAPERS_SOURCE_ID;
  const hops = Math.min(Math.max(Math.trunc(params.hops ?? 2), 1), 3);
  const limit = Math.min(Math.max(params.limit ?? 20, 1), 100);
  const seedId = makeChunkEngramId(idPrefix, params.itemKey, 0);

  if (!connectome.storage.sqlite.get(seedId)) {
    return { itemKey: params.itemKey, seedFound: false, count: 0, neighbors: [] };
  }

  const activated = connectome.storage.kuzu.spreadingActivation(seedId, hops);
  const neighbors: GraphNeighbor[] = [];
  for (const node of activated) {
    const md = connectome.storage.sqlite.get(node.id)?.metadata;
    if (!md || md.source !== sourceName) continue; // papers source only
    neighbors.push({
      itemKey: typeof md.item_key === 'string' ? md.item_key : '',
      title: typeof md.title === 'string' ? md.title : '',
      preview: typeof md.chunk_content === 'string' ? md.chunk_content.slice(0, 200) : '',
      weight: node.weight,
      hops: node.hops,
    });
    if (neighbors.length >= limit) break;
  }
  return { itemKey: params.itemKey, seedFound: true, count: neighbors.length, neighbors };
}
