/**
 * Cell-assembly hub detection + reverberatory persistence.
 *
 * Hebb 1949 cell assemblies + Lorente de Nó reverberatory loops, at AI-
 * pragmatic granularity:
 *
 * 1. **Hub detection** (daily). Run a PageRank-style centrality pass
 *    over the Kuzu Semantic-Semantic RELATED edges. Top-N nodes by
 *    centrality are flagged as "hubs" — high-connectivity engrams
 *    that get priority access in composite scoring (the
 *    `centralityFactor` in compose.ts).
 *
 * 2. **Reverberatory persistence**. Working engrams whose `binding_refs`
 *    intersect any current hub get an extended `consolidation_score`
 *    + a deferred `expires_at`. The intuition: a working representation
 *    that is bound to memory hubs is part of an active cell assembly
 *    and shouldn't be evicted as quickly.
 *
 * Implementation notes:
 *   - Kuzu doesn't ship a built-in PageRank in the JS bindings (as of
 *     0.11.3), so we run a small iterative PageRank in-process. The
 *     graph is bounded (<10k Semantics for typical the user usage); 30
 *     iterations converge well under a second.
 *   - centrality_score is written back into the SQLite engram row +
 *     into the Kuzu node property so retrieval can read it from either.
 */

import type { Storage } from '../storage';
import { isWorking } from '../types';

export interface CellAssemblyOptions {
  /** PageRank damping factor. Default 0.85. */
  damping?: number;
  /** Iteration count. Default 30. */
  iterations?: number;
  /** Number of top-centrality engrams flagged as hubs. Default 50. */
  topN?: number;
  /** Reverberatory: how much to extend Working consolidation_score. Default 0.2. */
  reverberatoryBoost?: number;
  /** Reverberatory: how much extra time-to-live (ms). Default 30 min. */
  reverberatoryExtensionMs?: number;
  now?: number;
}

export interface CellAssemblyResult {
  semanticsScored: number;
  hubs: { id: string; score: number }[];
  workingBoosted: { id: string; oldExpiresAt: number; newExpiresAt: number }[];
}

export class CellAssembly {
  constructor(private storage: Storage) {}

  /**
   * Run the daily PageRank pass + apply reverberatory persistence.
   */
  async run(options: CellAssemblyOptions = {}): Promise<CellAssemblyResult> {
    const damping = options.damping ?? 0.85;
    const iterations = options.iterations ?? 30;
    const topN = options.topN ?? 50;
    const now = options.now ?? Date.now();

    // (1) Pull the Semantic-Semantic edge graph from Kuzu.
    const { nodeIds, outEdges } = this.snapshotGraph();
    if (nodeIds.length === 0) {
      return { semanticsScored: 0, hubs: [], workingBoosted: [] };
    }

    // (2) Iterative weighted PageRank.
    const scores = pageRank(nodeIds, outEdges, damping, iterations);

    // (3) Persist centrality_score back to SQLite + Kuzu.
    // Yield every YIELD_EVERY nodes so the HTTP server stays responsive during
    // a large pass (event-loop starvation fix).
    const YIELD_EVERY = 100;
    const updateStmt = this.storage.sqlite.db.prepare(
      `UPDATE engrams
       SET metadata = json_set(COALESCE(metadata, '{}'), '$.centrality_score', $score)
       WHERE id = $id`,
    );
    for (let i = 0; i < nodeIds.length; i++) {
      const id = nodeIds[i];
      const score = scores.get(id) ?? 0;
      updateStmt.run({ $score: score, $id: id });
      try {
        this.storage.kuzu.conn.querySync(
          `MATCH (n:SemanticEngram {id: '${id.replace(/'/g, "\\'")}'}) SET n.centrality_score = ${score}`,
        );
      } catch {
        // graph mirror best-effort
      }
      // Cooperative yield: give the event loop a turn every YIELD_EVERY nodes.
      if ((i + 1) % YIELD_EVERY === 0) {
        await new Promise<void>((r) => setImmediate(r));
      }
    }

    // (4) Top-N hubs.
    const ranked = Array.from(scores.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, topN);
    const hubIds = new Set(ranked.map(([id]) => id));
    const hubs = ranked.map(([id, score]) => ({ id, score }));

    // (5) Reverberatory persistence: extend Working engrams whose
    //     binding_refs intersect any hub.
    const workingBoosted = await this.applyReverberatoryPersistence(
      hubIds,
      options.reverberatoryBoost ?? 0.2,
      options.reverberatoryExtensionMs ?? 30 * 60 * 1000,
      now,
    );

    return { semanticsScored: nodeIds.length, hubs, workingBoosted };
  }

  private snapshotGraph(): { nodeIds: string[]; outEdges: Map<string, Map<string, number>> } {
    const nodeIds: string[] = [];
    const outEdges = new Map<string, Map<string, number>>();
    try {
      const nodeRes = this.storage.kuzu.conn.querySync(
        'MATCH (n:SemanticEngram) RETURN n.id AS id',
      );
      const nodeRows = (Array.isArray(nodeRes) ? nodeRes[0] : nodeRes).getAllSync() as Array<{ id: string }>;
      for (const row of nodeRows) nodeIds.push(String(row.id));

      const edgeRes = this.storage.kuzu.conn.querySync(
        'MATCH (a:SemanticEngram)-[r:RELATED]->(b:SemanticEngram) RETURN a.id AS from, b.id AS to, r.weight AS weight',
      );
      const edgeRows = (Array.isArray(edgeRes) ? edgeRes[0] : edgeRes).getAllSync() as Array<{
        from: string;
        to: string;
        weight: number;
      }>;
      for (const row of edgeRows) {
        const map = outEdges.get(row.from) ?? new Map<string, number>();
        map.set(row.to, Number(row.weight));
        outEdges.set(row.from, map);
      }
    } catch {
      // Kuzu access best-effort
    }
    return { nodeIds, outEdges };
  }

  private async applyReverberatoryPersistence(
    hubIds: Set<string>,
    boost: number,
    extensionMs: number,
    now: number,
  ): Promise<CellAssemblyResult['workingBoosted']> {
    if (hubIds.size === 0) return [];
    const workingEngrams = this.storage.sqlite
      .listByType('working', 10_000)
      .filter(isWorking);
    const boosted: CellAssemblyResult['workingBoosted'] = [];
    for (const w of workingEngrams) {
      const refs = w.content.binding_refs ?? [];
      if (refs.length === 0) continue;
      const intersects = refs.some((r) => hubIds.has(r));
      if (!intersects) continue;
      const newExpiresAt = w.content.expires_at + extensionMs;
      const newConsolidation = Math.min(1.0, w.content.consolidation_score + boost);
      const updated = {
        ...w,
        updated_at: now,
        content: {
          ...w.content,
          expires_at: newExpiresAt,
          consolidation_score: newConsolidation,
        },
      };
      await this.storage.writeEngram(updated, { skipEmbedding: true });
      boosted.push({ id: w.id, oldExpiresAt: w.content.expires_at, newExpiresAt });
    }
    return boosted;
  }
}

/**
 * Iterative weighted PageRank.
 *
 *   PR(n) = (1 − d) / N + d × Σ_{m → n} ( w(m → n) / outDegreeWeight(m) ) × PR(m)
 *
 * Edges are weighted by `w` (RELATED.weight in Kuzu). Out-degree weight
 * is the sum of outgoing edge weights from `m`.
 */
function pageRank(
  nodeIds: string[],
  outEdges: Map<string, Map<string, number>>,
  damping: number,
  iterations: number,
): Map<string, number> {
  const n = nodeIds.length;
  if (n === 0) return new Map();

  // outWeightSum[m] = Σ out-edges from m
  const outWeightSum = new Map<string, number>();
  for (const [from, m] of outEdges) {
    let sum = 0;
    for (const w of m.values()) sum += w;
    outWeightSum.set(from, sum);
  }
  // inEdges[n] = list of (m, w(m→n))
  const inEdges = new Map<string, Array<[string, number]>>();
  for (const [from, m] of outEdges) {
    for (const [to, w] of m) {
      const arr = inEdges.get(to) ?? [];
      arr.push([from, w]);
      inEdges.set(to, arr);
    }
  }

  const initial = 1 / n;
  let scores = new Map<string, number>();
  for (const id of nodeIds) scores.set(id, initial);

  const teleport = (1 - damping) / n;
  for (let iter = 0; iter < iterations; iter++) {
    const next = new Map<string, number>();
    for (const id of nodeIds) {
      let sum = 0;
      const ins = inEdges.get(id) ?? [];
      for (const [from, w] of ins) {
        const fromOut = outWeightSum.get(from) ?? 1;
        const fromScore = scores.get(from) ?? 0;
        sum += (w / fromOut) * fromScore;
      }
      next.set(id, teleport + damping * sum);
    }
    scores = next;
  }
  return scores;
}
