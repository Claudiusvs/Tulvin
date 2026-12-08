/**
 * `cortex_search`: academic search core.
 *
 * The single implementation behind the sync `cortex_search` tool and the
 * `cortex_search_async_*` triplet. A Connectome retrieval scoped to Semantic
 * engrams from the `papers` source, optionally re-ranked by the
 * `bge-reranker-v2-m3` cross-encoder.
 *
 * Collection-scoped search: when `collection` is a Zotero collection key,
 * results are limited to items in that collection. Membership comes from the
 * Zotero Web API and is cached by a `CollectionResolver` (default TTL 5 min).
 *
 * The filter is applied after retrieval over a bounded, over-fetched pool
 * (widened once if too few hits survive). Filtering inside the retrieval
 * engine would need an item-key allowlist on `RetrieveQuery`, a much more
 * invasive change for the same result.
 */

import type { Connectome } from '@connectome';
import type { Reranker } from './reranker-bridge';
import { PAPERS_SOURCE_ID } from '../engram-ids';

/** Naming options shared across the core search/summarize/export/explore functions. */
export interface CortexNamingOpts {
  /**
   * The `source` name used to scope retrieval and graph-filter to Cortex
   * paper engrams. Defaults to `PAPERS_SOURCE_ID` (`"papers"`).
   */
  sourceName?: string;
  /**
   * The id prefix used to look up paper chunks by deterministic id
   * (`<prefix>-<itemKey>-<n>`). Defaults to `PAPERS_SOURCE_ID` (`"papers"`).
   */
  idPrefix?: string;
}

export interface SearchParams {
  query: string;
  limit?: number;
  /**
   * Optional Zotero collection key (8 characters, e.g. `ABCD2345`). When set, only hits
   * whose `metadata.item_key` belongs to that Zotero collection are returned.
   * Omit (or pass `undefined`) for the existing unrestricted behaviour.
   */
  collection?: string;
}

// ─── Collection membership resolver + cache ──────────────────────────────────

/** Anything that can return the item keys for a collection. Exists so tests
 *  can inject a mock without touching the ZoteroWebClient. */
export interface CollectionMembershipSource {
  listCollectionItemKeys(collectionKey: string): Promise<string[]>;
}

interface CacheEntry {
  keys: Set<string>;
  fetchedAt: number;
}

/**
 * In-process TTL cache for collection → item-key membership.
 *
 * Created once in the tool provider and shared across every `searchCore` call.
 * When `collection` is absent from `SearchParams`, this is never consulted.
 */
export class CollectionResolver {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly source: CollectionMembershipSource;
  /** Cache TTL in milliseconds. Default 5 minutes. */
  private readonly ttlMs: number;

  constructor(source: CollectionMembershipSource, ttlMs = 5 * 60 * 1000) {
    this.source = source;
    this.ttlMs = ttlMs;
  }

  /** Return the item-key set for `collectionKey`, fetching + caching if stale. */
  async resolve(collectionKey: string): Promise<Set<string>> {
    const now = Date.now();
    const cached = this.cache.get(collectionKey);
    if (cached && now - cached.fetchedAt < this.ttlMs) {
      return cached.keys;
    }
    const keys = await this.source.listCollectionItemKeys(collectionKey);
    const entry: CacheEntry = { keys: new Set(keys), fetchedAt: now };
    this.cache.set(collectionKey, entry);
    return entry.keys;
  }

  /** Force-invalidate a collection's cache entry (e.g. after a membership update). */
  invalidate(collectionKey: string): void {
    this.cache.delete(collectionKey);
  }
}

export interface CortexSearchHit {
  itemKey: string;
  title: string;
  text: string;
  chunkIndex: number;
  /** Connectome composite score. */
  score: number;
  /** Cross-encoder rerank score — present only when a reranker re-ordered the hits. */
  rerankScore?: number;
}

export interface CortexSearchResult {
  query: string;
  count: number;
  hits: CortexSearchHit[];
}

/**
 * Run an academic search. Retrieves Semantic engrams from Connectome, scoped
 * to `source: 'papers'` via the retrieval engine's source axis, optionally
 * re-ranks them with the cross-encoder, and returns the top `limit`.
 *
 * When `params.collection` is set, only hits belonging to that Zotero
 * collection are returned. Membership is resolved once via `resolver` (which
 * caches per-collection with a TTL). The over-fetch pool is bounded at
 * `limit × COLLECTION_POOL` (capped at 200) to avoid unbounded fetches when
 * the collection is sparse; if fewer than `limit` hits survive the filter, a
 * second wider pass at `min(pool × 3, 200)` is issued automatically. When
 * `collection` is absent no membership lookup happens.
 *
 * The reranker is optional: when absent / unavailable / failing, the results
 * keep Connectome's composite ordering.
 */
export async function searchCore(
  connectome: Connectome,
  params: SearchParams,
  reranker?: Reranker,
  resolver?: CollectionResolver,
  onProgress?: (pct: number, message: string) => void,
  opts: CortexNamingOpts = {},
): Promise<CortexSearchResult> {
  const sourceName = opts.sourceName ?? PAPERS_SOURCE_ID;
  const report = onProgress ?? (() => {});
  const limit = Math.min(Math.max(params.limit ?? 10, 1), 50);
  report(10, 'Resolving scope…');

  // ─── Collection membership (resolved once; cached by resolver) ─────────────
  const collectionKeys: Set<string> | undefined =
    params.collection && resolver
      ? await resolver.resolve(params.collection)
      : undefined;

  // ─── Determine fetch pool size ────────────────────────────────────────────
  // When a reranker is present we over-fetch for the cross-encoder to work on.
  // When a collection filter is active we additionally over-fetch because only
  // a subset of results will survive the membership gate.
  const RERANK_POOL = 5;
  const COLLECTION_POOL = 10;
  // SQLite kNN hard cap: bun-sqlite's knn() tops out at 4096. The retrieval
  // engine multiplies the fetchLimit by perTypeMultiplier(3) × scopeFilter(4) =
  // 12, and then per-type semantic retrieval multiplies again by 3 (for the ANN
  // over-fetch). Total amplification from fetchLimit → actual kNN k: × 36.
  // Safe ceiling: floor(4096 / 36) = 113. Use 100 to leave headroom.
  const MAX_FETCH = 100;

  const baseFetchLimit = reranker?.isAvailable() ? limit * RERANK_POOL : limit;
  const fetchLimit = collectionKeys
    ? Math.min(limit * COLLECTION_POOL, MAX_FETCH)
    : baseFetchLimit;

  report(25, 'Embedding query + retrieving candidates…');
  const raw = await connectome.retrieve({
    text: params.query,
    types: ['semantic'],
    source: sourceName,
    limit: fetchLimit,
  });

  // Build hit list. Every result is from the papers source
  // (the retrieval engine filtered at fetch time), so no post-filter needed.
  // Keep the FULL candidate set — do not truncate here; the reranker needs
  // every candidate to re-order over.
  let hits: CortexSearchHit[] = [];
  for (const r of raw) {
    const md = r.engram.metadata;
    hits.push({
      itemKey: typeof md?.item_key === 'string' ? md.item_key : '',
      title: typeof md?.title === 'string' ? md.title : '',
      text: typeof md?.chunk_content === 'string' ? md.chunk_content : '',
      chunkIndex: typeof md?.chunk_index === 'number' ? md.chunk_index : -1,
      score: r.score,
    });
  }

  // ─── Collection filter ────────────────────────────────────────────────────
  // Post-filter to the collection's member item_keys. When the first pass
  // yields fewer than `limit` survivors, issue one wider pass (pool × 3,
  // capped at MAX_FETCH) to recover more candidates. Beyond that we accept
  // whatever survived — a hard retry loop is not worth the added latency and
  // complexity for a sparse-corpus edge case.
  if (collectionKeys) {
    hits = hits.filter((h) => h.itemKey !== '' && collectionKeys.has(h.itemKey));

    if (hits.length < limit && fetchLimit < MAX_FETCH) {
      const widerLimit = Math.min(fetchLimit * 3, MAX_FETCH);
      const rawWider = await connectome.retrieve({
        text: params.query,
        types: ['semantic'],
        source: sourceName,
        limit: widerLimit,
      });
      const seenIds = new Set(hits.map((h) => h.itemKey + ':' + h.chunkIndex));
      for (const r of rawWider) {
        const md = r.engram.metadata;
        const itemKey = typeof md?.item_key === 'string' ? md.item_key : '';
        if (!collectionKeys.has(itemKey) || itemKey === '') continue;
        const chunkIndex = typeof md?.chunk_index === 'number' ? md.chunk_index : -1;
        if (seenIds.has(itemKey + ':' + chunkIndex)) continue;
        hits.push({
          itemKey,
          title: typeof md?.title === 'string' ? md.title : '',
          text: typeof md?.chunk_content === 'string' ? md.chunk_content : '',
          chunkIndex,
          score: r.score,
        });
        seenIds.add(itemKey + ':' + chunkIndex);
      }
    }
  }

  // Optional cross-encoder rerank (bge-reranker-v2-m3). On any failure, keep
  // Connectome's composite ordering — reranking is an enhancement, not a gate.
  if (reranker && hits.length > 1 && reranker.isAvailable()) {
    // On CPU the cross-encoder is by far the slowest stage (it can take a
    // minute or more for a full pool), so report it: a long wait then reads
    // as work in progress rather than a hang.
    report(60, `Reranking ${hits.length} candidates (cross-encoder)…`);
    try {
      const scores = await reranker.rerank(params.query, hits.map((h) => h.text));
      hits = hits
        .map((h, i) => ({ ...h, rerankScore: scores[i] ?? 0 }))
        .sort((a, b) => (b.rerankScore ?? 0) - (a.rerankScore ?? 0));
    } catch {
      // reranker failed mid-flight — fall through with the composite ordering
    }
  }

  report(95, 'Assembling results…');
  const top = hits.slice(0, limit);
  return { query: params.query, count: top.length, hits: top };
}
