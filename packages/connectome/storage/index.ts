/**
 * Connectome unified Storage layer.
 *
 * Composes the SQLite adapter (canonical store + sqlite-vec ANN), the
 * Kuzu adapter (graph index for semantic relationships + Conway hierarchy),
 * and the Ollama embedding adapter (bge-m3 1024-dim vectors). Implements:
 *
 *   - 2-phase commit across SQLite + Kuzu (with SQLite as canonical;
 *     Kuzu eventually-consistent on failure — see writeEngram below)
 *   - pattern-separation guard at write time (>0.95 cosine to an existing
 *     engram → new engram links via parent_id rather than duplicating;
 *     hippocampal-DG-inspired, Yassa & Stark 2011 TICS 15)
 *   - lazy + eager embedding modes (configurable via env or constructor)
 *   - failure-injection hooks for transactional-safety tests
 *
 * Configurable via env:
 *   CONNECTOME_EMBEDDING_MODE   — 'eager' | 'lazy'  (default 'eager')
 *   CONNECTOME_PATTERN_SEPARATION_THRESHOLD — float (default 0.95)
 */

import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Index, MetricKind, type IndexConfig } from 'usearch';
import { SqliteAdapter, type SqliteAdapterConfig } from './sqlite';
import { WalMaintainer, walMaintenanceOptionsFromEnv, type WalMaintenanceOptions } from './wal-maintenance';
import { KuzuAdapter, type KuzuAdapterConfig } from './kuzu';
import {
  OllamaEmbeddingAdapter,
  cosineSimilarity,
  type EmbeddingAdapter,
  type EmbeddingAdapterConfig,
} from './embedding';
import {
  WarmupAwareEmbeddingAdapter,
  embedForRequest,
  isEmbeddingNotReady,
  type EmbeddingWarmupState,
  type WarmupOptions,
} from './embedding-warmup';
import {
  UsearchSidecar,
  isAnnEnabled,
  loadAnnSidecar,
  loadIdMap,
  type IdMapJson,
} from './ann/usearch-sidecar';
import {
  type Engram,
  isSemantic,
  isEpisodic,
  isEpisodicGroup,
  isImplicit,
  isWorking,
  validateEngram,
  MAX_ACTIVE_WORKING_PER_SESSION,
} from '../types';
import type { EngramWriter, SourceRegistry } from '../plugin';

export type EmbeddingMode = 'eager' | 'lazy';

export interface StorageConfig {
  sqlite?: SqliteAdapterConfig;
  /**
   * Periodic WAL checkpointing (#112). Default: on for file-backed stores,
   * configured from CONNECTOME_WAL_* env (see storage/wal-maintenance.ts).
   * `false` disables it; an object overrides individual options.
   */
  walMaintenance?: Partial<WalMaintenanceOptions> | false;
  kuzu?: KuzuAdapterConfig;
  embedding?: EmbeddingAdapterConfig;
  embeddingMode?: EmbeddingMode;
  /**
   * Pattern-separation cosine threshold. Writes whose nearest existing
   * engram has cosine ≥ threshold link via parent_id rather than duplicate.
   * Default 0.95.
   */
  patternSeparationThreshold?: number;
  /**
   * Optional override embedding adapter — used by failure-injection tests
   * to swap in a mock implementation.
   */
  embeddingAdapterOverride?: EmbeddingAdapter;
  /**
   * Bound (ms) on request-time embeds while the embedding model is not yet
   * ready (see storage/embedding-warmup.ts). Default
   * CONNECTOME_EMBED_COLD_WAIT_MS or 2000.
   */
  embeddingColdWaitMs?: number;
  /**
   * Optional source registry (plugin API). When set, `writeEngram`
   * validates each engram's declared `metadata.source` against it — a write
   * declaring an unregistered source is rejected. When unset, source
   * validation is skipped (pre-plugin-API behavior).
   */
  sourceRegistry?: SourceRegistry;
  /**
   * Failure-injection hooks. If set, throw at the named lifecycle point.
   * Used exclusively by tests to verify 2PC rollback semantics.
   */
  injectFailure?: {
    afterSqliteUpsert?: boolean;
    beforeKuzuUpsert?: boolean;
    duringKuzuUpsert?: boolean;
  };
}

export interface WriteEngramOptions {
  /**
   * Cheap-write fast path: skip embedding + pattern-separation entirely.
   * Pure SQLite + Kuzu writes; zero LLM calls. Useful for high-volume
   * basic ingest where the caller knows the content doesn't need
   * semantic-similarity treatment yet (lazy-mode equivalent for a
   * single call). The embedding can still be computed later via
   * Storage.ensureEmbedding().
   */
  skipEmbedding?: boolean;
  /**
   * Pre-computed embedding (e.g., from a batched call upstream). When
   * supplied + the vec table is loaded, the storage layer uses this
   * vector for the pattern-separation probe + persists it directly,
   * skipping the per-call embed() round-trip. Mutually exclusive with
   * skipEmbedding (skipEmbedding wins if both set).
   */
  precomputedEmbedding?: Float32Array;
  /**
   * Skip the pattern-separation KNN probe. The embedding is still persisted
   * (the vector is written normally), but the per-write nearest-neighbour
   * search — which sets `parent_id` to link near-duplicates — is bypassed.
   *
   * For high-volume bulk loads where that O(index-size) probe per write would
   * dominate (e.g. the Qdrant→Connectome migration). The near-duplicate
   * linkage is a pure function of the stored engrams + vectors, so it can be
   * recomputed by a later offline pass to the identical result — no data is
   * lost, only the linkage annotation is deferred.
   */
  skipPatternSeparation?: boolean;
}

export interface WriteResult {
  /** The engram id that was written (may be `linkedToId` if pattern-separated). */
  id: string;
  /** True if the write was deduplicated via the pattern-separation guard. */
  patternSeparated: boolean;
  /** When patternSeparated, the existing engram this write was linked to. */
  linkedToId?: string;
  /** When patternSeparated, the cosine similarity that triggered linkage. */
  similarity?: number;
  /** Whether the Kuzu mirror succeeded (false → SQLite-canonical, Kuzu pending). */
  kuzuSynced: boolean;
  /**
   * True when the embedding model was still warming up: the engram was
   * written without a vector (and without the pattern-separation probe), and
   * its embedding is computed in the background once the model is ready.
   */
  embeddingDeferred?: boolean;
}

/** Cap on engrams queued for a post-warm-up embedding. */
const MAX_DEFERRED_EMBEDDINGS = 10_000;

// ─── ANN constants ─────────────────────────────────────────────────────────────
const ANN_DIMENSIONS = 1024;
const ANN_CONNECTIVITY = 32;       // HNSW M
const ANN_EXPANSION_ADD = 200;     // ef_construction
const ANN_EXPANSION_SEARCH = 128;  // ef_search default
const ANN_WRITE_FLUSH_INTERVAL = 50;

export class Storage implements EngramWriter {
  readonly sqlite: SqliteAdapter;
  readonly kuzu: KuzuAdapter;
  /** WAL checkpoint timer; null for in-memory stores or when disabled. */
  readonly walMaintainer: WalMaintainer | null = null;
  /** Warm-up aware wrapper around the configured adapter (embed/embedBatch unchanged). */
  readonly embedding: WarmupAwareEmbeddingAdapter;
  readonly embeddingMode: EmbeddingMode;
  readonly patternSeparationThreshold: number;
  readonly sourceRegistry?: SourceRegistry;
  private readonly inject: NonNullable<StorageConfig['injectFailure']>;
  private kuzuInitialized = false;
  /** Tracks per-session active Working engram count (Cowan 2001 ≤4 chunks). */
  private workingCounts = new Map<string, Set<string>>();
  /** Engrams written while the model was warming up, embedded once it is ready. */
  private deferredEmbeddings = new Set<string>();
  private deferredDrainArmed = false;
  private closed = false;

  // ─── ANN sidecar (derived, flag-gated) ──────────────────────────────────
  /** Read-only mmap sidecar for query routing. */
  private annSidecar: UsearchSidecar | null = null;
  /** Writable Index for incremental mirror updates. */
  private annWriteIndex: Index | null = null;
  /** Forward/reverse id-maps (UUID ↔ usearch bigint key). */
  private annIdMap = new Map<string, bigint>();
  private annIdMapReverse = new Map<bigint, string>();
  private annNextId = 0n;
  private annPendingWrites = 0;
  /** Paths used for flush. */
  private annIndexPath = '';
  private annIdmapPath = '';

  constructor(config: StorageConfig = {}) {
    this.sqlite = new SqliteAdapter(config.sqlite);
    this.kuzu = new KuzuAdapter(config.kuzu);
    // #112: journal the graph changes a rebuild cannot derive (plasticity
    // deltas, manual edge adds/removes) into SQLite's append-only event log.
    // The daemon is the single writer of both stores.
    if (!this.kuzu.readOnly) {
      this.kuzu.eventSink = (event) => {
        this.sqlite.appendEngramEvent(event);
      };
    }
    this.embedding = new WarmupAwareEmbeddingAdapter(
      config.embeddingAdapterOverride ?? new OllamaEmbeddingAdapter(config.embedding),
      { coldWaitMs: config.embeddingColdWaitMs },
    );
    const envMode = process.env.CONNECTOME_EMBEDDING_MODE as EmbeddingMode | undefined;
    this.embeddingMode = config.embeddingMode ?? envMode ?? 'eager';
    this.patternSeparationThreshold =
      config.patternSeparationThreshold ??
      Number(process.env.CONNECTOME_PATTERN_SEPARATION_THRESHOLD ?? 0.95);
    this.inject = config.injectFailure ?? {};
    this.sourceRegistry = config.sourceRegistry;
    this.initAnn();
    if (config.walMaintenance !== false && this.sqlite.isFileBacked()) {
      const env = walMaintenanceOptionsFromEnv();
      // An explicit options object turns it on even when env disables it.
      if (env.enabled || config.walMaintenance) {
        this.walMaintainer = new WalMaintainer(this.sqlite, config.walMaintenance || {});
        this.walMaintainer.start();
      }
    }
  }

  /**
   * Load the embedding model in the background (fire-and-forget on the boot
   * path; the returned promise never rejects). Until it is ready, request-time
   * embeds are bounded and degrade — see storage/embedding-warmup.ts.
   */
  startEmbeddingWarmup(opts: WarmupOptions = {}): Promise<EmbeddingWarmupState> {
    return this.embedding.startWarmup(opts);
  }

  /** Warm-up state plus the number of writes waiting for a deferred embedding. */
  embeddingWarmupStatus(): EmbeddingWarmupState & { deferred_embeddings: number } {
    return { ...this.embedding.state(), deferred_embeddings: this.deferredEmbeddings.size };
  }

  /**
   * Lexical (FTS5 BM25) search — the fallback when no query vector is
   * available. Returns engrams in rank order; empty when FTS is not ready.
   */
  lexicalSearch(query: string, k = 10): Engram[] {
    return this.sqlite
      .bm25Search(query, k)
      .map((h) => this.sqlite.get(h.id))
      .filter((e): e is Engram => e !== null);
  }

  /** WAL size + maintenance snapshot (cheap: two stat calls). */
  walStatus(): Record<string, unknown> {
    return {
      wal_bytes: this.sqlite.walFileBytes(),
      db_bytes: this.sqlite.dbFileBytes(),
      wal_size_limit_bytes: this.sqlite.walSizeLimitBytes,
      maintenance: this.walMaintainer?.status() ?? null,
    };
  }

  // ─── ANN sidecar initialisation ─────────────────────────────────────────────

  private initAnn(): void {
    if (!isAnnEnabled()) return;
    try {
      const dataDir = process.env.DATA_DIR ?? './data';
      this.annIndexPath = process.env.CONNECTOME_ANN_PATH ?? join(dataDir, 'usearch.index');
      this.annIdmapPath = process.env.CONNECTOME_ANN_IDMAP ?? join(dataDir, 'usearch.idmap.json');

      // Load read-only sidecar for queries
      this.annSidecar = loadAnnSidecar(dataDir);

      // Load writable index for incremental updates
      try {
        // usearch's IndexConfig marks every field required; the constructor defaults the omitted ones.
        const writeIndex = new Index({
          metric: MetricKind.Cos,
          dimensions: ANN_DIMENSIONS,
          connectivity: ANN_CONNECTIVITY,
          expansion_add: ANN_EXPANSION_ADD,
          expansion_search: ANN_EXPANSION_SEARCH,
        } as IndexConfig);
        if (existsSync(this.annIndexPath)) {
          writeIndex.load(this.annIndexPath);
        }
        this.annWriteIndex = writeIndex;
      } catch (err) {
        console.warn('[connectome/ann] failed to init write index:', (err as Error).message);
        this.annWriteIndex = null;
      }

      // Load id-map for write path
      if (existsSync(this.annIdmapPath)) {
        const idMap = loadIdMap(this.annIdmapPath);
        if (idMap) {
          this.annIdMap = idMap.forward;
          this.annIdMapReverse = idMap.reverse;
          this.annNextId = idMap.nextId;
        }
      }
    } catch (err) {
      console.warn('[connectome/ann] initAnn failed (ANN disabled for this session):', (err as Error).message);
      this.annSidecar = null;
      this.annWriteIndex = null;
    }
  }

  private _annMirrorAdd(id: string, vec: Float32Array): void {
    try {
      if (!this.annWriteIndex) return;
      let key = this.annIdMap.get(id);
      if (key === undefined) {
        key = this.annNextId++;
        this.annIdMap.set(id, key);
        this.annIdMapReverse.set(key, id);
      }
      this.annWriteIndex.add(key, vec);
      this.annPendingWrites++;
      if (this.annPendingWrites >= ANN_WRITE_FLUSH_INTERVAL) {
        this._annFlush();
      }
    } catch (err) {
      console.warn('[connectome/ann] _annMirrorAdd error (non-fatal):', (err as Error).message);
    }
  }

  private _annMirrorRemove(id: string): void {
    try {
      if (!this.annWriteIndex) return;
      const key = this.annIdMap.get(id);
      if (key === undefined) return;
      this.annWriteIndex.remove(key);
      this.annIdMap.delete(id);
      this.annIdMapReverse.delete(key);
      this.annPendingWrites++;
      if (this.annPendingWrites >= ANN_WRITE_FLUSH_INTERVAL) {
        this._annFlush();
      }
    } catch (err) {
      console.warn('[connectome/ann] _annMirrorRemove error (non-fatal):', (err as Error).message);
    }
  }

  _annFlush(): void {
    try {
      if (!this.annWriteIndex || !this.annIndexPath) return;
      this.annWriteIndex.save(this.annIndexPath);
      const mapObj: IdMapJson = {};
      for (const [uuid, key] of this.annIdMap.entries()) {
        mapObj[uuid] = key.toString();
      }
      writeFileSync(this.annIdmapPath, JSON.stringify(mapObj));
      this.annPendingWrites = 0;
    } catch (err) {
      console.warn('[connectome/ann] _annFlush error (non-fatal):', (err as Error).message);
    }
  }

  /** Apply Kuzu schema (one-time per Storage instance). */
  init(): void {
    if (!this.kuzuInitialized) {
      this.kuzu.init();
      this.kuzuInitialized = true;
    }
    // Reload Working-session counts from SQLite so capacity enforcement
    // survives restarts.
    const workingEngrams = this.sqlite.listByType('working', 10_000);
    for (const e of workingEngrams) {
      if (isWorking(e)) {
        const set = this.workingCounts.get(e.content.session_id) ?? new Set<string>();
        set.add(e.id);
        this.workingCounts.set(e.content.session_id, set);
      }
    }
  }

  // ─── Write path ────────────────────────────────────────────────────────

  /**
   * Write an Engram with full 2PC + pattern-separation + embedding modes.
   *
   * 2PC strategy:
   *   1. Validate the Engram structurally (validateEngram).
   *   2. Compute embedding when relevant (eager mode + types with embeddable
   *      content).
   *   3. Pattern-separation probe (only when an embedding is available): if
   *      nearest existing engram's cosine ≥ threshold, set parent_id and
   *      skip duplicate creation.
   *   4. SQLite txn: upsert engram + (if eager) embedding.
   *   5. Kuzu mirror: upsert the corresponding node + Conway-hierarchy
   *      edges if applicable. SQLite is canonical — if Kuzu fails, the
   *      engram is still authoritatively stored; `kuzuSynced = false` is
   *      surfaced to the caller for retry / out-of-band reconciliation.
   *   6. Working capacity enforcement: when writing a Working engram, if
   *      the session is at MAX_ACTIVE_WORKING_PER_SESSION (Cowan 2001),
   *      evict the lowest-activation incumbent first.
   */
  async writeEngram(engram: Engram, options: WriteEngramOptions = {}): Promise<WriteResult> {
    const issues = validateEngram(engram);
    if (issues.length > 0) {
      throw new Error(`writeEngram: validation failed — ${issues.join('; ')}`);
    }

    // ─── Source-registry validation (plugin API) ──────────────────
    // When a registry is configured, an engram that declares a
    // `metadata.source` must name a registered source. Engrams with no
    // declared source are unaffected (core / pre-plugin-API writes).
    if (this.sourceRegistry) {
      const src = engram.metadata?.source;
      if (typeof src === 'string' && !this.sourceRegistry.has(src)) {
        throw new Error(
          `writeEngram: unknown source "${src}" — not registered in the source registry`,
        );
      }
    }

    // ─── Cowan WM capacity enforcement ─────────────────────────────────
    if (isWorking(engram)) {
      this.enforceWorkingCapacity(engram);
    }

    // ─── Embedding (eager mode + embeddable types; skipEmbedding override) ─
    let embedding: Float32Array | null = null;
    let embeddingDeferred = false;
    const text = embeddableText(engram);
    if (options.skipEmbedding) {
      embedding = null;
    } else if (options.precomputedEmbedding && this.sqlite.isVectorReady()) {
      // Caller pre-computed the vector (e.g., a batched ingest). Use as-is.
      embedding = options.precomputedEmbedding;
    } else if (this.embeddingMode === 'eager' && this.sqlite.isVectorReady() && text !== null) {
      try {
        embedding = await embedForRequest(this.embedding, text!);
      } catch (err) {
        // Model still warming up: write now, embed once it is ready, rather
        // than hold the caller for the length of the model load.
        if (!isEmbeddingNotReady(err)) throw err;
        embeddingDeferred = true;
      }
    }

    // ─── Pattern-separation probe ──────────────────────────────────────
    let patternSeparated = false;
    let linkedToId: string | undefined;
    let similarity: number | undefined;
    if (embedding && this.sqlite.isVectorReady() && !options.skipPatternSeparation) {
      const probe = this.sqlite.knn(embedding, 1);
      if (probe.length > 0) {
        const nearest = probe[0];
        // sqlite-vec returns distance; convert to similarity. vec0's default
        // distance metric for FLOAT[] is L2. Recompute cosine against the
        // stored vector for correctness.
        const nearestVec = this.sqlite.getEmbedding(nearest.id);
        if (nearestVec) {
          similarity = cosineSimilarity(embedding, nearestVec);
          if (similarity >= this.patternSeparationThreshold && nearest.id !== engram.id) {
            // Link as iteration rather than store a duplicate
            engram.parent_id = nearest.id;
            patternSeparated = true;
            linkedToId = nearest.id;
          }
        }
      }
    }

    // ─── SQLite write (canonical) ─────────────────────────────────────
    this.sqlite.transaction(() => {
      this.sqlite.upsert(engram);
      if (this.inject.afterSqliteUpsert) {
        throw new Error('inject: afterSqliteUpsert');
      }
      if (embedding) {
        this.sqlite.upsertEmbedding(engram.id, embedding);
      }
    });

    // ─── ANN mirror (fire-and-forget, non-blocking) ───────────────────
    if (this.annWriteIndex && embedding && isAnnEnabled()) {
      this._annMirrorAdd(engram.id, embedding);
    }

    // ─── Kuzu mirror (eventually-consistent) ──────────────────────────
    let kuzuSynced = false;
    try {
      if (this.inject.beforeKuzuUpsert) {
        throw new Error('inject: beforeKuzuUpsert');
      }
      this.mirrorToKuzu(engram);
      kuzuSynced = true;
    } catch (err) {
      // SQLite remains canonical. Surface the failure so the caller can
      // log/retry; do NOT roll back SQLite.
      console.warn(`[connectome/storage] Kuzu mirror failed for ${engram.id}: ${(err as Error).message}`);
    }

    if (embeddingDeferred) this.deferEmbedding(engram.id);

    return {
      id: engram.id,
      patternSeparated,
      linkedToId,
      similarity,
      kuzuSynced,
      ...(embeddingDeferred ? { embeddingDeferred: true } : {}),
    };
  }

  private deferEmbedding(id: string): void {
    if (this.deferredEmbeddings.size >= MAX_DEFERRED_EMBEDDINGS) {
      console.warn(`[connectome/storage] deferred-embedding queue full; ${id} left for connectome_batch_embed_recent`);
      return;
    }
    this.deferredEmbeddings.add(id);
    if (this.deferredDrainArmed) return;
    this.deferredDrainArmed = true;
    this.embedding.onReady(() => { void this.drainDeferredEmbeddings(); });
  }

  /** Embed the engrams written during warm-up, one at a time, yielding between them. */
  private async drainDeferredEmbeddings(): Promise<void> {
    while (this.deferredEmbeddings.size > 0 && !this.closed) {
      const id = this.deferredEmbeddings.values().next().value as string;
      this.deferredEmbeddings.delete(id);
      try {
        const engram = this.sqlite.get(id);
        if (engram) await this.ensureEmbedding(engram);
      } catch (err) {
        console.warn(`[connectome/storage] deferred embedding failed for ${id}: ${(err as Error).message}`);
      }
      await new Promise<void>((r) => setImmediate(r));
    }
    // Ids added while draining were picked up by the loop above.
    this.deferredDrainArmed = false;
  }

  private enforceWorkingCapacity(engram: Engram): void {
    if (!isWorking(engram)) return;
    const sessionId = engram.content.session_id;
    const slots = this.workingCounts.get(sessionId) ?? new Set<string>();
    if (slots.has(engram.id)) {
      // updating an existing Working engram — no eviction needed
      return;
    }
    if (slots.size >= MAX_ACTIVE_WORKING_PER_SESSION) {
      // Find the lowest-activation Working engram in this session and evict.
      const candidates = Array.from(slots)
        .map((id) => this.sqlite.get(id))
        .filter((e): e is NonNullable<ReturnType<SqliteAdapter['get']>> => e !== null && isWorking(e));
      if (candidates.length > 0) {
        candidates.sort((a, b) => a.activation_strength - b.activation_strength);
        const evicted = candidates[0];
        this.sqlite.delete(evicted.id);
        if (isAnnEnabled()) {
          this._annMirrorRemove(evicted.id);
        }
        slots.delete(evicted.id);
      }
    }
    slots.add(engram.id);
    this.workingCounts.set(sessionId, slots);
  }

  private mirrorToKuzu(engram: Engram): void {
    if (this.inject.duringKuzuUpsert) {
      throw new Error('inject: duringKuzuUpsert');
    }
    if (isSemantic(engram)) {
      this.kuzu.upsertSemantic(engram);
    } else if (isEpisodic(engram)) {
      this.kuzu.upsertEpisodic(engram);
      // Conway upward-link if specified
      if (engram.content.parent_group_id) {
        try {
          this.kuzu.aggregateEpisodicIntoGroup(engram.id, engram.content.parent_group_id);
        } catch {
          // parent group may not exist yet — caller can backfill via API
        }
      }
    } else if (isEpisodicGroup(engram)) {
      this.kuzu.upsertEpisodicGroup(engram);
      // Conway upward-link to enclosing higher-tier group
      if (engram.content.parent_group_id) {
        try {
          this.kuzu.aggregateGroupIntoGroup(engram.id, engram.content.parent_group_id);
        } catch {
          // parent group may not exist yet
        }
      }
    } else if (isImplicit(engram)) {
      this.kuzu.upsertImplicit(engram);
    }
    // Working + Prospective engrams are NOT mirrored to Kuzu — they're
    // session-scoped (Working) or trigger-driven (Prospective) and don't
    // participate in semantic-graph traversals.
  }

  // ─── Read path ─────────────────────────────────────────────────────────

  /**
   * Get an engram by id. Hydrates from SQLite (canonical) and lazily
   * computes + persists the embedding if `lazy` mode is in effect and
   * a missing embedding is needed at retrieval time.
   */
  async getEngram(id: string): Promise<Engram | null> {
    return this.sqlite.get(id);
  }

  /**
   * Resolve (or compute + persist) the embedding for an engram. Used by
   * the retrieval engine. In `lazy` mode, computes on first
   * access; in `eager` mode, returns the existing embedding.
   */
  async ensureEmbedding(engram: Engram): Promise<Float32Array | null> {
    if (!this.sqlite.isVectorReady()) return null;
    const existing = this.sqlite.getEmbedding(engram.id);
    if (existing) return existing;
    const text = embeddableText(engram);
    if (!text) return null;
    const vec = await this.embedding.embed(text);
    this.sqlite.upsertEmbedding(engram.id, vec);
    return vec;
  }

  /**
   * k-nearest-neighbour search over the embedding space.
   * Routes to the usearch HNSW sidecar when CONNECTOME_ANN=on and the
   * index is consistent; falls back to vec0 exact search on any error.
   */
  async knnEngrams(query: string | Float32Array, k = 10): Promise<Array<{ engram: Engram; distance: number }>> {
    if (!this.sqlite.isVectorReady()) {
      throw new Error('knnEngrams: vector index not loaded');
    }
    // A string query is a live request: bounded while the model warms up
    // (throws EmbeddingNotReadyError so the caller can fall back to lexical).
    const queryVec = typeof query === 'string' ? await embedForRequest(this.embedding, query) : query;

    // ── ANN fast path ──────────────────────────────────────────────────
    if (this.annSidecar && isAnnEnabled()) {
      const vec0Count = this.sqlite.countEmbeddings();
      if (this.annSidecar.isConsistent(vec0Count)) {
        const annResult = this.annSidecar.searchAnn(queryVec, k);
        if (annResult) {
          return annResult.ids
            .map((id, i) => {
              const engram = this.sqlite.get(id);
              return engram ? { engram, distance: annResult.distances[i] } : null;
            })
            .filter((x): x is { engram: Engram; distance: number } => x !== null);
        }
        // fall through to vec0 when sidecar returns null (index error)
      }
    }

    // ── vec0 exact path (always available) ────────────────────────────
    return this.knnExact(queryVec, k);
  }

  /**
   * vec0 exact KNN. Exposed separately for A/B testing / benchmarking.
   * Bypasses the ANN sidecar regardless of CONNECTOME_ANN.
   */
  async knnExact(queryVec: Float32Array, k: number): Promise<Array<{ engram: Engram; distance: number }>> {
    const hits = this.sqlite.knn(queryVec, k);
    return hits
      .map((h) => {
        const engram = this.sqlite.get(h.id);
        return engram ? { engram, distance: h.distance } : null;
      })
      .filter((x): x is { engram: Engram; distance: number } => x !== null);
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────────

  async close(): Promise<void> {
    this.closed = true;
    this.walMaintainer?.stop();
    await this.kuzu.close();
    this.sqlite.close();
  }
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Choose the textual content to embed for a given engram type.
 * Returns null for engrams whose content shouldn't be embedded
 * (e.g., Working — too transient; Prospective — trigger-pattern is not
 * a search target).
 */
function embeddableText(engram: Engram): string | null {
  if (isEpisodic(engram)) {
    return engram.content.description;
  }
  if (isEpisodicGroup(engram)) {
    return `${engram.content.title}\n${engram.content.description}`;
  }
  if (isSemantic(engram)) {
    return `${engram.content.subject} ${engram.content.predicate} ${engram.content.object}`;
  }
  if (isImplicit(engram)) {
    return `${engram.content.trigger_pattern}\n${engram.content.action}`;
  }
  return null;
}
