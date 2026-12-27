/**
 * semantic_edge_bootstrap — daemon-side chunked+throttled kNN RELATED-edge bootstrap.
 *
 * WHY THIS EXISTS:
 *   A large semantic Kuzu graph can hold hundreds of thousands of SemanticEngram
 *   nodes but only a handful of RELATED edges. The only edge source today is retrieval-time
 *   Hebbian co-activation, which cannot populate a graph at this scale. With no
 *   topology, spreading-activation, PageRank (cell-assembly) and Louvain
 *   (community-detect) all run over an essentially edgeless graph and return
 *   degenerate results. This pass seeds the graph offline from the embeddings
 *   that ALREADY exist in sqlite-vec — the HippoRAG "embedding + ANN synonym
 *   edges" construction strategy (arXiv:2502.14802).
 *
 * Registers three MCP tools as an async triplet:
 *   connectome_semantic_edge_bootstrap_async_start   — kick off; returns task_id immediately
 *   connectome_semantic_edge_bootstrap_async_status  — poll progress
 *   connectome_semantic_edge_bootstrap_async_results — final summary once done
 *
 * Safety properties (all inherited from the code_crosslink_backfill pattern):
 *   - Uses the daemon's EXISTING Kuzu connection (connectome.storage.kuzu.conn)
 *     — NOT a second Kuzu process. Kuzu 0.11.3 is single-writer; opening a 2nd
 *     connection against the live DB fails with "Could not set lock on file".
 *   - querySync ONLY (Bun + Kuzu async path segfaults — see kuzu.ts:5-8).
 *   - Yields by time: after any seed that ends more than MAX_BLOCK_MS after the last
 *     yield, control goes back to the event loop so the HTTP handler can answer.
 *     A chunk count alone is not enough: on a large store one seed's brute-force
 *     kNN takes close to a second, so 200 seeds blocked the daemon for minutes.
 *   - Chunked: processes CHUNK_SIZE seeds per iteration (default 200), then
 *     `await`s a throttle delay to leave idle time for other work.
 *   - Throttled: CONNECTOME_EDGE_BOOTSTRAP_THROTTLE_MS → CONNECTOME_ENRICH_THROTTLE_MS → 200ms.
 *   - Idempotent / resumable: RELATED edges are MERGE'd (re-running creates no
 *     duplicates); seeds are processed in a stable order; an optional
 *     `start_offset` lets a resumed run skip already-processed seeds.
 *   - Real-edge counting: a Kuzu MERGE whose MATCH binds nothing no-ops
 *     WITHOUT throwing, so we `RETURN count(r)` and only count rows that came
 *     back. `mergesSkipped` surfaces the store↔graph node-coverage gap.
 *
 * COSINE-METRIC NOTE (load-bearing):
 *   The vec0 table is created WITHOUT `distance=cosine` (sqlite.ts:284-291), so
 *   `sqlite.knn()` ranks by the vec0 DEFAULT metric (L2), not cosine. We
 *   therefore DO NOT threshold on the raw kNN distance. Instead we fetch the
 *   actual neighbor vectors and compute TRUE cosine similarity in JS, then apply
 *   the cosine floor. kNN is used only to cheaply shortlist candidates; the floor
 *   is enforced on real cosine. (Relying on the raw distance as cosine would be a
 *   silent bug.)
 *
 * EDGE DIRECTION:
 *   RELATED is a directed edge and spreadingActivation walks OUTGOING edges
 *   (kuzu.ts:497). kNN is asymmetric (B can be in A's top-K without A being in
 *   B's). We write a single directed edge seed→neighbor per qualifying pair.
 *   Because EVERY node is itself processed as a seed, the reverse direction is
 *   written when the neighbor is later visited as a seed — so both directions
 *   emerge across a full pass without doubling the write volume per seed. A run
 *   scoped to a subset (lookback refresh) is therefore intentionally directional
 *   from the new nodes outward.
 */

import type { SemanticEdgeBootstrapDeps } from './semantic-edge-bootstrap-types';

// ─── Pure helpers (exported for unit testing — no native deps) ────────────────

/**
 * Cypher string-escape — mirrors kuzu.ts cy(). Wraps a JS value in single
 * quotes (or emits NULL / a numeric literal).
 */
export function cy(value: string | number | bigint | null | undefined): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  const escaped = String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return `'${escaped}'`;
}

/**
 * Resolve the throttle delay (ms) between chunks, with fallback chain:
 *   CONNECTOME_EDGE_BOOTSTRAP_THROTTLE_MS → CONNECTOME_ENRICH_THROTTLE_MS → 200
 */
export function readThrottleMs(): number {
  const own = process.env.CONNECTOME_EDGE_BOOTSTRAP_THROTTLE_MS;
  if (own !== undefined && own !== '') {
    const n = Number(own);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  const enrich = process.env.CONNECTOME_ENRICH_THROTTLE_MS;
  if (enrich !== undefined && enrich !== '') {
    const n = Number(enrich);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return 200;
}

/** Longest run of seeds (ms) before the loop yields; one slow seed can exceed it. */
export const MAX_BLOCK_MS = 50;

/** Slice an array into chunks of `size`. The last chunk may be smaller. */
export function chunkArray<T>(arr: T[], size: number): T[][] {
  if (size <= 0) throw new RangeError('chunk size must be > 0');
  const chunks: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

/** Integer progress percentage, guarding divide-by-zero. */
export function progressPct(processed: number, total: number): number {
  if (total === 0) return 0;
  return Math.round((processed / total) * 100);
}

/**
 * Canonical UNDIRECTED pair key — used to dedup id-pairs WITHIN a single run so
 * we don't issue the same MERGE twice when A and B are mutual neighbors inside
 * the same chunk. (Kuzu's MERGE already dedups across runs; this just avoids
 * redundant in-run work.) Order-independent: pairKey(a,b) === pairKey(b,a).
 */
export function pairKey(a: string, b: string): string {
  return a < b ? `${a} ${b}` : `${b} ${a}`;
}

/**
 * Cosine similarity between two equal-length embedding vectors.
 * Returns 0 for zero-magnitude vectors (cannot be normalized). Metric-independent
 * of however the vec0 ANN index ranks — this is the value the floor is applied to.
 */
export function cosineSimilarity(a: Float32Array | number[], b: Float32Array | number[]): number {
  if (a.length !== b.length) {
    throw new RangeError(`cosineSimilarity: length mismatch ${a.length} vs ${b.length}`);
  }
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * Given a seed id, its kNN candidate ids (already self-excluded is NOT assumed),
 * a cosine-lookup fn, and a floor, return the qualifying neighbor ids with their
 * cosine similarity, descending. Pure given the lookup fn — unit-testable.
 *
 * - Drops the seed itself.
 * - Drops candidates with no resolvable vector (returns null from the lookup).
 * - Keeps only cosine >= floor.
 */
export function qualifyNeighbors(
  seedId: string,
  candidateIds: string[],
  cosineOf: (neighborId: string) => number | null,
  floor: number,
): Array<{ id: string; cosine: number }> {
  const out: Array<{ id: string; cosine: number }> = [];
  for (const cid of candidateIds) {
    if (cid === seedId) continue;
    const cos = cosineOf(cid);
    if (cos === null) continue;
    if (cos >= floor) out.push({ id: cid, cosine: cos });
  }
  out.sort((x, y) => y.cosine - x.cosine);
  return out;
}

export interface SeedNeighbors {
  /** Neighbors to link seed→neighbor, best first, at most k. */
  qualified: Array<{ id: string; cosine: number }>;
  /** Shortlisted candidates (self excluded) that did not qualify. */
  belowFloor: number;
}

/**
 * The per-seed step of the bootstrap: shortlist k+1 candidates by kNN, compute
 * TRUE cosine against each (see the metric note above), keep those at or above
 * the floor, best first, at most k. Shared with the graph rebuild
 * (scripts/rebuild-graph.ts) so both produce the same similarity edges.
 * Throws when the kNN call throws.
 */
export function seedNeighbors(
  deps: Pick<SemanticEdgeBootstrapDeps, 'getEmbedding' | 'knn'>,
  seedId: string,
  seedVec: Float32Array,
  k: number,
  cosineFloor: number,
): SeedNeighbors {
  // Over-fetch by one to absorb the self-hit, so that after dropping self +
  // sub-floor we still have a shot at k real neighbors.
  const candidateIds = deps.knn(seedVec, k + 1).map((h) => h.id);
  const cosineCache = new Map<string, number | null>();
  const cosineOf = (nid: string): number | null => {
    if (cosineCache.has(nid)) return cosineCache.get(nid)!;
    let v: Float32Array | null;
    try {
      v = deps.getEmbedding(nid);
    } catch {
      v = null;
    }
    const c = v ? cosineSimilarity(seedVec, v) : null;
    cosineCache.set(nid, c);
    return c;
  };
  const qualified = qualifyNeighbors(seedId, candidateIds, cosineOf, cosineFloor).slice(0, k);
  return { qualified, belowFloor: Math.max(0, candidateIds.length - 1 - qualified.length) };
}

// ─── Task state ───────────────────────────────────────────────────────────────

export interface EdgeBootstrapTaskState {
  taskId: string;
  status: 'running' | 'completed' | 'failed';
  /** Total seeds this run will process (after offset/limit applied). */
  seedsTotal: number;
  /** Seeds processed so far. */
  seedsProcessed: number;
  /** RELATED edges actually created/matched (MERGE returned a row — real edges). */
  edgesWritten: number;
  /**
   * MERGE attempts that no-op'd because an endpoint has no SemanticEngram node
   * in Kuzu (the store↔graph coverage gap). Surfaces the gap instead of
   * silently counting these as edges.
   */
  mergesSkipped: number;
  /** Candidate pairs dropped below the cosine floor (diagnostic). */
  belowFloor: number;
  k: number;
  cosineFloor: number;
  chunkSize: number;
  throttleMs: number;
  startOffset: number;
  errors: Array<{ seedId: string; error: string }>;
  startedAt: string;
  completedAt: string | null;
  errorMessage: string | null;
}

// ─── In-module task store (singleton Map — safe for daemon in-process) ────────

export const edgeBootstrapTaskStore = new Map<string, EdgeBootstrapTaskState>();

// ─── Core bootstrap runner ─────────────────────────────────────────────────────

export interface RunEdgeBootstrapOptions {
  k: number;
  cosineFloor: number;
  edgeType: string;
  /** Optional scoping: only process this many seeds starting at startOffset. */
  startOffset: number;
  limit: number | null;
  /**
   * Optional id allow-list. When provided, ONLY these ids are processed as seeds.
   * When omitted, the seed set is derived from `lookbackHours` (if set) else
   * every embedded SemanticEngram.
   */
  seedIds?: string[];
  /**
   * Optional lookback window (hours). When set (and no explicit seedIds), only
   * semantic engrams created within the last `lookbackHours` are seeds — the
   * nightly bounded refresh path. Requires deps.recentSemanticIds. Capped by
   * `lookbackLimit`.
   */
  lookbackHours?: number;
  /** Max recent seeds when lookbackHours is used. Default 2000. */
  lookbackLimit?: number;
}

/**
 * Chunked, throttled kNN RELATED-edge bootstrap. Runs async (fire-and-forget
 * from the _start handler). Mutates `taskState` in place as it progresses.
 *
 * `deps` is the thin native-dep seam: it carries the daemon's Kuzu connection
 * plus the two sqlite-vec accessors. Keeping it an interface lets tests exercise
 * the runner with in-memory fakes (no Kuzu / no sqlite-vec).
 */
export async function runEdgeBootstrap(
  deps: SemanticEdgeBootstrapDeps,
  taskState: EdgeBootstrapTaskState,
  opts: RunEdgeBootstrapOptions,
): Promise<void> {
  try {
    // Yield once BEFORE seed enumeration. The `_start` handler calls this via
    // `void runEdgeBootstrap(...)` then returns the task_id — but an async fn
    // runs synchronously up to its first `await`, and the seed resolution below
    // (getAllEmbeddingIds() + sort() over hundreds of thousands of ids) can be a multi-second sync
    // block. Without this yield it runs on the same tick, delaying the task_id
    // past the MCP client timeout (the observed async_start timeout). Yielding
    // hands control back so the task_id returns immediately; the heavy
    // enumeration then runs on the next tick.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    // Resolve the seed list, in priority order:
    //   1. explicit allow-list (seedIds)
    //   2. lookback window (recentSemanticIds) — the nightly bounded refresh
    //   3. every embedded engram id (full bootstrap)
    let allSeeds: string[];
    try {
      if (opts.seedIds && opts.seedIds.length > 0) {
        allSeeds = opts.seedIds.slice();
      } else if (opts.lookbackHours != null && opts.lookbackHours > 0) {
        if (!deps.recentSemanticIds) {
          throw new Error('lookbackHours set but deps.recentSemanticIds is unavailable');
        }
        const cutoff = Date.now() - opts.lookbackHours * 60 * 60 * 1000;
        allSeeds = deps.recentSemanticIds(cutoff, opts.lookbackLimit ?? 2000);
      } else {
        allSeeds = deps.getAllEmbeddingIds();
      }
      // Stable order → resumable. Sort so start_offset is deterministic across runs.
      allSeeds.sort();
    } catch (err) {
      taskState.status = 'failed';
      taskState.errorMessage = `Failed to enumerate seeds: ${(err as Error).message}`;
      taskState.completedAt = new Date().toISOString();
      return;
    }

    // Apply offset/limit scoping (resumability).
    const offset = Math.max(0, opts.startOffset);
    const sliced = opts.limit != null
      ? allSeeds.slice(offset, offset + opts.limit)
      : allSeeds.slice(offset);

    taskState.seedsTotal = sliced.length;

    const chunks = chunkArray(sliced, taskState.chunkSize);
    let lastYield = performance.now();

    for (const chunk of chunks) {
      for (const seedId of chunk) {
        // Checked before each seed, so the early `continue`s below cannot skip it.
        if (performance.now() - lastYield >= MAX_BLOCK_MS) {
          await new Promise<void>((r) => setTimeout(r, 0));
          lastYield = performance.now();
        }

        let seedVec: Float32Array | null;
        try {
          seedVec = deps.getEmbedding(seedId);
        } catch (err) {
          taskState.errors.push({ seedId, error: `getEmbedding failed: ${(err as Error).message}` });
          taskState.seedsProcessed++;
          continue;
        }
        if (!seedVec) {
          // No vector — nothing to link from. Not an error.
          taskState.seedsProcessed++;
          continue;
        }

        let shortlist: SeedNeighbors;
        try {
          shortlist = seedNeighbors(deps, seedId, seedVec, opts.k, opts.cosineFloor);
        } catch (err) {
          taskState.errors.push({ seedId, error: `knn failed: ${(err as Error).message}` });
          taskState.seedsProcessed++;
          continue;
        }
        const qualified = shortlist.qualified;

        // Diagnostic: count candidates that fell below the floor.
        taskState.belowFloor += shortlist.belowFloor;

        // In-run dedup so mutual neighbors within the shortlist aren't MERGE'd twice.
        const seenPairs = new Set<string>();

        for (const neighbor of qualified) {
          const pk = pairKey(seedId, neighbor.id);
          if (seenPairs.has(pk)) continue;
          seenPairs.add(pk);

          // MERGE the directed RELATED edge seed→neighbor. RETURN count(r) so we
          // count REAL edges (a MERGE whose MATCH binds nothing no-ops silently).
          try {
            const rows = deps.kuzuQuerySync(`
              MATCH (a:SemanticEngram {id: ${cy(seedId)}}), (b:SemanticEngram {id: ${cy(neighbor.id)}})
              MERGE (a)-[r:RELATED]->(b)
              ON CREATE SET r.weight = ${cy(neighbor.cosine)},
                            r.edge_type = ${cy(opts.edgeType)},
                            r.last_updated = ${cy(Date.now())},
                            r.retrieval_count = 0
              ON MATCH  SET r.weight = ${cy(neighbor.cosine)},
                            r.edge_type = ${cy(opts.edgeType)},
                            r.last_updated = ${cy(Date.now())}
              RETURN count(r) AS n
            `).getAllSync() as Array<Record<string, unknown>>;
            const created = rows.length > 0 ? Number(rows[0].n ?? 0) : 0;
            if (created > 0) taskState.edgesWritten++;
            else taskState.mergesSkipped++;
          } catch {
            // Unexpected query error (e.g. endpoint node missing) — non-fatal.
            taskState.mergesSkipped++;
          }
        }

        taskState.seedsProcessed++;
      }

      // Rest between chunks so other work gets idle time, not just a turn.
      await new Promise<void>((r) => setTimeout(r, taskState.throttleMs));
      lastYield = performance.now();
    }

    taskState.status = 'completed';
    taskState.completedAt = new Date().toISOString();
  } catch (err) {
    taskState.status = 'failed';
    taskState.errorMessage = (err as Error).message;
    taskState.completedAt = new Date().toISOString();
  }
}
