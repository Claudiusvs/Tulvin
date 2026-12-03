/**
 * Louvain community detection over the Kuzu RELATED graph.
 *
 * Snapshots the SemanticEngram RELATED graph from Kuzu (querySync only —
 * never async; Bun + kuzu async segfaults — see kuzu.ts header), runs Louvain
 * in-process, and writes community_id back to SQLite engram metadata.
 *
 * The Louvain pass is delegated to the mature, edge-bounded
 * `graphology-communities-louvain` (via partitionLouvain in
 * louvain_partition.ts). This REPLACES the original hand-rolled inline Louvain,
 * which was algorithmically O(n²) — it recomputed
 * per-community degree sums by scanning every node per candidate community, so
 * a single max_iterations:1 call timed out at ~4 min on a ~300k-node
 * graph — and (G3) single-level (Phase-1 node-moves only, no Phase-2
 * coarsening). The library implementation is near-linear in edges
 * (`fastLocalMoves` keeps incremental Σ_tot per community) and does the full
 * multi-level Louvain, supporting weighted graphs + a resolution parameter.
 * It is benchmarked at ≥100k synthetic nodes with a wall-clock ceiling in
 * community_detection.test.ts so the old "<10k nodes" scale assumption can't
 * silently rot again.
 *
 * The RELATED-edge projection is unchanged (snapshotGraph below); only the
 * partition algorithm moved to the library.
 *
 * Scale note: a mature store can hold hundreds of thousands of SemanticEngram
 * nodes (not the "<10k" the original header assumed). At low edge density the
 * partition is mostly singletons (edge construction is the gating work) — this change makes the
 * pass *feasible* at scale; it does not by itself manufacture structure. The
 * nightly schedule stays gated OFF behind CONNECTOME_COMMUNITY_DETECT_SCHEDULE
 * (default off) until that is re-enabled
 * deliberately and measured.
 *
 * LLM summaries: summarizeCommunity() uses the qwen3/Ollama path
 * (transitions/llm.ts) with graceful fallback to the member-count label
 * when the LLM is unavailable or null. Unchanged.
 */

import type { Storage } from '../storage';
import { createLlmSummarizer, type LlmSummarizer } from '../transitions/llm';
import { partitionLouvain } from './louvain_partition';

export interface CommunityDetectionOptions {
  /** Max Louvain phase-1 iterations per resolution pass.  Default 100. */
  maxIterations?: number;
  /** Resolution parameter γ — higher = more/smaller communities.  Default 1. */
  resolution?: number;
  now?: number;
}

export interface CommunityDetectionResult {
  /** Number of SemanticEngram nodes processed. */
  nodesProcessed: number;
  /** Number of distinct communities found. */
  communityCount: number;
  /** Per-community member counts, keyed by community_id string. */
  communities: Map<string, string[]>;
}

// Sentinel: means "construct OllamaSummarizer lazily on first use"
const LAZY_LLM = Symbol('LAZY_LLM');

export class CommunityDetection {
  private llmState: LlmSummarizer | null | typeof LAZY_LLM;

  /**
   * @param storage  The Connectome Storage instance.
   * @param llm      Optional LLM summarizer override (e.g. MockSummarizer in
   *                 tests). If omitted, an OllamaSummarizer is constructed
   *                 lazily on first summarize call. Pass `null` to explicitly
   *                 disable LLM summarization (fallback-only mode).
   */
  constructor(
    private storage: Storage,
    llm?: LlmSummarizer | null,
  ) {
    this.llmState = llm === undefined ? LAZY_LLM : llm;
  }

  private getLlm(): LlmSummarizer | null {
    if (this.llmState === null) return null;
    if (this.llmState === LAZY_LLM) {
      // Respect CONNECTOME_LLM_PROVIDER: claude or ollama (back-compat).
      this.llmState = createLlmSummarizer();
    }
    return this.llmState;
  }

  /**
   * Snapshot the Kuzu graph, run Louvain, write community_id back to
   * SQLite metadata for each SemanticEngram.
   */
  async run(options: CommunityDetectionOptions = {}): Promise<CommunityDetectionResult> {
    const { nodeIds, edges } = this.snapshotGraph();
    if (nodeIds.length === 0) {
      return { nodesProcessed: 0, communityCount: 0, communities: new Map() };
    }

    // Yield before the (CPU-bound, library) partition pass so the in-process
    // HTTP server can drain any queued requests first (event-loop starvation
    // fix). The partition itself is
    // synchronous inside graphology.
    await new Promise<void>((r) => setImmediate(r));

    // maxIterations is retained on the options surface for back-compat but is
    // not a parameter of the library Louvain (which is edge-bounded and runs
    // to convergence); only `resolution` maps through.
    const assignment = partitionLouvain(nodeIds, edges, {
      resolution: options.resolution ?? 1,
    });

    // Write community_id back to SQLite metadata.
    // Yield every YIELD_EVERY nodes so the HTTP server stays responsive during
    // a large pass (event-loop starvation fix).
    const YIELD_EVERY = 100;
    const updateStmt = this.storage.sqlite.db.prepare(
      `UPDATE engrams
       SET metadata = json_set(COALESCE(metadata, '{}'), '$.community_id', $cid)
       WHERE id = $id`,
    );
    let writeCount = 0;
    for (const [nodeId, communityId] of assignment) {
      try {
        updateStmt.run({ $cid: communityId, $id: nodeId });
      } catch {
        // Non-fatal — metadata write is best-effort
      }
      writeCount++;
      // Cooperative yield: give the event loop a turn every YIELD_EVERY nodes.
      if (writeCount % YIELD_EVERY === 0) {
        await new Promise<void>((r) => setImmediate(r));
      }
    }

    // Build community → members map
    const communities = new Map<string, string[]>();
    for (const [nodeId, communityId] of assignment) {
      const members = communities.get(communityId) ?? [];
      members.push(nodeId);
      communities.set(communityId, members);
    }

    return {
      nodesProcessed: nodeIds.length,
      communityCount: communities.size,
      communities,
    };
  }

  /**
   * Return the engram IDs that belong to the given community.
   * Reads live from SQLite metadata (so reflects the last run() call).
   */
  getCommunityMembers(communityId: string): string[] {
    try {
      const rows = this.storage.sqlite.db
        .prepare(
          `SELECT id FROM engrams
           WHERE json_extract(metadata, '$.community_id') = $cid`,
        )
        .all({ $cid: communityId }) as Array<{ id: string }>;
      return rows.map((r) => r.id);
    } catch {
      return [];
    }
  }

  /**
   * Return the number of distinct community_id values currently stored.
   */
  getCommunityCount(): number {
    try {
      const r = this.storage.sqlite.db
        .prepare(
          `SELECT COUNT(DISTINCT json_extract(metadata, '$.community_id')) AS n
           FROM engrams
           WHERE json_extract(metadata, '$.community_id') IS NOT NULL`,
        )
        .get() as { n: number } | undefined;
      return r?.n ?? 0;
    } catch {
      return 0;
    }
  }

  /**
   * Produce a short human label for a community using the qwen3/Ollama path.
   *
   * Reads the top-N member engrams' SemanticContent (subject + predicate +
   * object) from SQLite, builds a compact prompt, and asks the LLM for a
   * 3-7 word label.
   *
   * Graceful fallback: if the LLM is unavailable (null, network error,
   * timeout), returns the member-count placeholder
   * "Community <id>: N members" — identical to the old stub, so existing
   * callers that relied on that format continue to work.
   *
   * @param communityId  The community_id string (from run() metadata).
   * @param topN         Max member engrams to include in the prompt (default 8).
   */
  async summarizeCommunity(communityId: string, topN = 8): Promise<string> {
    const memberIds = this.getCommunityMembers(communityId);
    const fallback = `Community ${communityId}: ${memberIds.length} members`;

    const llm = this.getLlm();
    if (!llm) return fallback;

    // Gather subject/predicate/object triples from the top-N members
    const triples: string[] = [];
    for (const id of memberIds.slice(0, topN)) {
      try {
        const engram = await this.storage.getEngram(id);
        if (!engram) continue;
        // Widen through `object`: the typed content interfaces have no index signature.
        const content: object = engram.content;
        const c = content as Record<string, unknown>;
        const subject = typeof c.subject === 'string' ? c.subject : null;
        const predicate = typeof c.predicate === 'string' ? c.predicate : null;
        const object = typeof c.object === 'string' ? c.object : null;
        if (subject && predicate && object) {
          triples.push(`${subject} ${predicate} ${object}`);
        } else if (subject) {
          triples.push(subject);
        }
      } catch {
        // Non-fatal per-engram failure
      }
    }

    if (triples.length === 0) return fallback;

    const prompt =
      `You are labelling a cluster of related knowledge nodes. ` +
      `Here are up to ${topN} representative facts from this cluster:\n` +
      triples.map((t, i) => `${i + 1}. ${t}`).join('\n') +
      `\n\nRespond with ONLY a concise 3-7 word label that captures the ` +
      `central theme of this cluster. No explanation, no punctuation at the end.`;

    try {
      const label = await llm.summarize(prompt, { maxTokens: 32 });
      // Trim and guard against unexpectedly long outputs
      const trimmed = label.trim().slice(0, 120);
      return trimmed.length > 0 ? trimmed : fallback;
    } catch {
      // LLM unavailable or timed out — return fallback gracefully
      return fallback;
    }
  }

  private snapshotGraph(): {
    nodeIds: string[];
    edges: Array<{ from: string; to: string; weight: number }>;
  } {
    const nodeIds: string[] = [];
    const edges: Array<{ from: string; to: string; weight: number }> = [];
    try {
      const nodeRes = this.storage.kuzu.conn.querySync(
        'MATCH (n:SemanticEngram) RETURN n.id AS id',
      );
      const nodeRows = (Array.isArray(nodeRes) ? nodeRes[0] : nodeRes).getAllSync() as Array<{
        id: string;
      }>;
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
        edges.push({ from: String(row.from), to: String(row.to), weight: Number(row.weight) });
      }
    } catch {
      // Kuzu access best-effort
    }
    return { nodeIds, edges };
  }
}
