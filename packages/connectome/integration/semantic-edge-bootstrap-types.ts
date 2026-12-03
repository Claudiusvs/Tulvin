/**
 * Thin native-dep seam for semantic-edge-bootstrap.
 *
 * Isolated in its own module (no `kuzu` / `sqlite-vec` imports) so the pure
 * runner + helpers in semantic-edge-bootstrap.ts can be imported by unit tests
 * without dragging in native bindings. The real implementation in the MCP
 * registration wires these to:
 *   - kuzuQuerySync       → connectome.storage.kuzu.conn.querySync
 *   - getEmbedding        → connectome.storage.sqlite.getEmbedding
 *   - knn                 → connectome.storage.sqlite.knn
 *   - getAllEmbeddingIds  → connectome.storage.sqlite.getAllEmbeddingIds
 */

/** Minimal shape of the Kuzu connection's sync query path. */
export interface KuzuQueryHandle {
  getAllSync: () => unknown[];
}

/** The dependency seam the runner needs. All synchronous (Bun+Kuzu async segfaults). */
export interface SemanticEdgeBootstrapDeps {
  /** Run a Cypher statement on the daemon's EXISTING Kuzu connection (single-writer-safe). */
  kuzuQuerySync: (cypher: string) => KuzuQueryHandle;
  /** Fetch a stored bge-m3 embedding by engram id, or null if none. */
  getEmbedding: (id: string) => Float32Array | null;
  /** kNN over the sqlite-vec index. Returns ids + raw (vec0-metric) distance. */
  knn: (vec: Float32Array, k: number) => Array<{ id: string; distance: number }>;
  /** Enumerate all engram ids that have a stored embedding (full-bootstrap seed set). */
  getAllEmbeddingIds: () => string[];
  /**
   * Enumerate semantic engram ids created at/after `cutoffMs`, oldest-first,
   * capped at `limit`. Used by the nightly lookback refresh to scope the pass to
   * recently-written engrams. Optional — only needed when a run sets
   * `lookbackHours` and supplies no explicit `seedIds`.
   */
  recentSemanticIds?: (cutoffMs: number, limit: number) => string[];
}
