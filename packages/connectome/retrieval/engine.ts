/**
 * Retrieval engine, with graph-aware retrieval.
 *
 * The orchestrator. Takes a `RetrieveQuery` and runs the full pipeline:
 *
 *   1. Run all relevant per-type retrievers (parallel where async).
 *   2. Apply Ebbinghaus forgetting-curve gate to filter low-prob engrams.
 *   3. Read centrality scores from Kuzu for Semantic candidates.
 *   4. Apply pre-activation map from in-session prior retrievals.
 *   5. [flag-gated] Build cognitive-map locus maps (queryLocus + loci)
 *      so composeOne's spatial factor actually fires for text queries.
 *   6. Compose: relevance × per-type-weight × recency × activation ×
 *               centrality × emotion × uncertainty × diversity × spatial.
 *   7. Truncate to `limit`.
 *   8. Graph-distance rerank when query.engramId is set (existing).
 *   9. [flag-gated] Multi-seed graph traversal + community boost:
 *        - Seed spreading activation from top-K semantic hits (not just engramId).
 *        - Blend graph-proximity into scores for text-only queries.
 *        - Community anchor boost from metadata.community_id.
 *  10. POST-RETRIEVAL plasticity (when `query.session_id` set):
 *        - Hebbian retrieval-strengthening on every result.
 *        - Reset forgetting-curve anchor (last_accessed += now).
 *        - LTP co-retrieval edge strengthening.
 *        - STDP session-scale timing pass.
 *        - RIF inhibition of similar non-retrieved engrams.
 *        - Mark each result labile for reconsolidation.
 *        - Record events in the session for downstream traversal.
 *
 * Behaviors are behind CONNECTOME_GRAPH_RETRIEVAL=on (default off).
 * The existing default path (flag off) is byte-identical to the base engine.
 *
 * The engine is stateful only via the `SessionRegistry` + `ReconsolidationTracker`;
 * everything else is pulled live from `Storage` per call.
 */

import type { Storage } from '../storage';
import { embedForRequest, isEmbeddingNotReady } from '../storage/embedding-warmup';
import type { Engram, EngramType } from '../types';
import { ENGRAM_TYPES } from '../types';
import type { RetrieveQuery, RetrieveResult, ScoringWeights } from './types';
import { DEFAULT_SCORING_WEIGHTS } from './types';
import { retrievePerType, knnBulkForVectorTypes, type Candidate } from './per-type';
import { composeAll, readCentralityForCandidates } from './compose';
import { graphDistanceRerank } from './graph_rerank';
import {
  buildCandidateLociMap,
  deriveQueryLocus,
  applyGraphAwareRerank,
} from './graph_retrieval';
import {
  applyForgettingGate,
  applyRif,
  recordRetrieval,
  computeSoftForgettingPenalties,
} from './forgetting';
import { hebbianStrengthenAll, ltpCoActivate, stdpSessionPass } from './plasticity';
import { setEligibilityAll } from './eligibility';
import { SessionRegistry, RetrievalSession } from './session';
import { InMemoryReconsolidationTracker, type ReconsolidationTracker } from './reconsolidation';
import {
  isRerankEnabled,
  rerankPoolSize,
  applyCrossEncoderRerank,
  type Reranker,
} from './rerank';

export interface RetrievalEngineConfig {
  weights?: Partial<ScoringWeights>;
  /** Per-type candidate budget multiplier. Pull `limit × multiplier` per type. */
  perTypeMultiplier?: number;
  /** Reconsolidation labile-window override (ms). */
  reconsolidationWindowMs?: number;
  /** Disable RIF (useful for tests). Default false. */
  disableRif?: boolean;
  /** Disable LTP/STDP passes (useful for tests). Default false. */
  disablePlasticity?: boolean;
  /**
   * Cross-encoder reranker. When set AND
   * `CONNECTOME_RERANK=on`, the engine over-fetches a candidate pool, then
   * re-orders the post-compose results with this reranker (e.g. an HTTP
   * `bge-reranker-v2-m3` service). Injected so the engine never imports a
   * transport directly. When unset or the flag is
   * off, the rerank stage is a no-op and ordering is unchanged. Default
   * undefined.
   */
  reranker?: Reranker;
}

/**
 * How the query vector was obtained. 'used': vector + BM25 as normal;
 * 'not_ready': the embedding model was still warming up, so retrieval ran
 * lexical-only (BM25); 'embed_failed': the embed errored, lexical-only too;
 * 'none': the query had no text.
 */
export type VectorSearchMode = 'used' | 'not_ready' | 'embed_failed' | 'none';

export interface RetrievalDiagnostics {
  /** Set by retrieve(): whether vector search ran (see VectorSearchMode). */
  vectorSearch?: VectorSearchMode;
  /** The embed error when vectorSearch is 'not_ready' or 'embed_failed'. */
  vectorSearchError?: string;
  /** Per-engram-type candidate counts before gating. */
  candidatesByType: Record<string, number>;
  /** Engrams filtered out by the Ebbinghaus gate. */
  forgettingFilteredCount: number;
  /** Hebbian deltas applied (post-retrieval). */
  hebbianApplied: number;
  /** LTP edge updates applied. */
  ltpEdges: number;
  /** STDP edge updates applied (paired counts). */
  stdpStrengthened: number;
  stdpWeakened: number;
  /** RIF inhibitions applied. */
  rifInhibited: number;
  /** Reconsolidation labile marks applied. */
  reconsolidationLabile: number;
}

export class RetrievalEngine {
  readonly storage: Storage;
  readonly sessions: SessionRegistry;
  readonly reconsolidation: ReconsolidationTracker;
  readonly config: RetrievalEngineConfig;

  constructor(storage: Storage, config: RetrievalEngineConfig = {}) {
    this.storage = storage;
    this.sessions = new SessionRegistry();
    this.reconsolidation = new InMemoryReconsolidationTracker(
      config.reconsolidationWindowMs ?? 10 * 60 * 1000,
    );
    this.config = config;
  }

  /**
   * Public retrieve. Default limit 10. Returns an empty array (and no
   * side effects) if the query is empty + no engramId.
   */
  async retrieve(
    query: RetrieveQuery,
    diag?: RetrievalDiagnostics,
  ): Promise<RetrieveResult[]> {
    const limit = query.limit ?? 10;
    // ─── Cross-encoder rerank over-fetch ────────────────
    // When CONNECTOME_RERANK=on AND a reranker is wired + available, compose a
    // larger candidate POOL (limit × RERANK_POOL, capped) so the cross-encoder
    // has real candidates to re-order. The final rerank stage truncates back to
    // `limit`. When the flag is off the pool equals `limit` (byte-identical to
    // the pre-rerank path).
    const rerankActive =
      isRerankEnabled() && this.config.reranker?.isAvailable() === true && !!query.text;
    const composeLimit = rerankActive ? rerankPoolSize(limit) : limit;
    const types: readonly EngramType[] = query.types ?? ENGRAM_TYPES;
    // A source/facet/topic scope filter is applied post-flatten; for a
    // low-prevalence source most candidates can be dropped, so over-fetch
    // more aggressively when a filter is active.
    const scopeFiltered =
      query.source !== undefined ||
      query.facet !== undefined ||
      query.topic !== undefined;
    const perTypeBudget =
      composeLimit * (this.config.perTypeMultiplier ?? 3) * (scopeFiltered ? 4 : 1);

    if (!query.text && !query.engramId && !query.session_id) {
      return [];
    }

    // ─── Pre-embed once ───────────────────────────────────────────────────
    // The per-type retrievers all call knnEngrams(text, …) which embeds
    // the query independently. With 6 types in parallel that means up to
    // 6 concurrent Ollama round-trips — serialised on a 2-core host this
    // was the "stuck at 5% init" root cause: Ollama takes 2-10s per embed;
    // 6 serialised = 12-60s of wall time before any candidate is scored.
    //
    // Fix: embed once here and pin the Float32Array on the query as the
    // internal `_queryVec` field. Per-type retrievers prefer the pre-built
    // vector over re-embedding via `queryVector()` in per-type.ts.
    //
    // The embed is bounded while the embedding model is still warming up
    // (storage/embedding-warmup.ts). When no vector can be had — model not
    // ready, or the embed failed — the query is marked `_vectorUnavailable`:
    // per-type retrievers skip vector search and the BM25 step below carries
    // the query (lexical-only), instead of the request waiting minutes for a
    // cold model load or failing outright.
    let queryWithVec: RetrieveQuery = query;
    if (diag) {
      diag.vectorSearch =
        (query.text || query._queryVec) && this.storage.sqlite.isVectorReady() ? 'used' : 'none';
    }
    if (query.text && this.storage.sqlite.isVectorReady() && !query._queryVec) {
      try {
        const vec = await embedForRequest(this.storage.embedding, query.text);
        queryWithVec = { ...query, _queryVec: vec };
      } catch (err) {
        queryWithVec = { ...query, _vectorUnavailable: true };
        if (diag) {
          diag.vectorSearch = isEmbeddingNotReady(err) ? 'not_ready' : 'embed_failed';
          diag.vectorSearchError = (err as Error)?.message ?? String(err);
        }
      }
    }

    // ─── Single-scan KNN ────────────────────────────────────
    // When the vector index is ready and a pre-computed query vector is present,
    // issue ONE KNN scan of size `perTypeBudget*3` and partition by type —
    // replacing the 3 separate per-type brute-force scans (episodic /
    // episodic_group / semantic) that serialised on the synchronous bun:sqlite
    // connection (~4.6s → ~0.8s).
    //
    // RESULT IDENTITY: all 3 serial per-type calls issued the same scan size
    // (perTypeBudget*3) and received the same ordered list from the synchronous
    // sqlite-vec connection.  One shared scan of identical size + in-memory
    // partition gives byte-identical results.
    //
    // Disabled when: no query vector (no text query), vector index not ready,
    // or CONNECTOME_SHARED_KNN_SCAN=off (explicit opt-out for A/B baseline).
    //
    // The per-type retrievers detect the pre-built `_knnHits` map on the query
    // and skip their own `knnEngrams` call.  Non-vector types (implicit, working,
    // prospective) are unaffected.
    let queryForDispatch = queryWithVec;
    if (
      queryWithVec._queryVec &&
      this.storage.sqlite.isVectorReady() &&
      process.env.CONNECTOME_SHARED_KNN_SCAN !== 'off'
    ) {
      const knnHits = await knnBulkForVectorTypes(
        this.storage,
        queryWithVec._queryVec,
        perTypeBudget,
      );
      if (knnHits) {
        queryForDispatch = { ...queryWithVec, _knnHits: knnHits };
      }
    }

    // ─── (1) Per-type retrievers ─────────────────────────────────────────
    const perTypeResults = await Promise.all(
      types.map(async (t) => {
        const candidates = await retrievePerType(this.storage, queryForDispatch, t, perTypeBudget);
        if (diag) diag.candidatesByType[t] = candidates.length;
        return candidates;
      }),
    );
    let candidates: Candidate[] = perTypeResults.flat();

    // ─── (1a) Hybrid BM25 + vector fusion ───────────────────
    // When CONNECTOME_HYBRID_SEARCH !== '0' and FTS is ready, also run a
    // BM25 search over the FTS5 table and merge via Reciprocal-Rank Fusion
    // (Cormack et al. 2009).  Improves recall for exact-identifier queries
    // that embeddings rank poorly (e.g. function names, acronyms, IDs).
    if (query.text && process.env.CONNECTOME_HYBRID_SEARCH !== '0') {
      candidates = this.hybridFusionStep(candidates, query.text);
    }

    // ─── (1b) Source / facet / topic scope filter ─────────
    // The three-axis retrieval model: keep only candidates whose engram
    // declares the requested `metadata.source` / `metadata.facet` /
    // `metadata.topic`. When a filter is active, engrams that declare no
    // such metadata are out of scope and dropped. The topic axis
    // cross-cuts source: a single
    // topic tag can span notes AND papers. An engram may
    // declare a single `metadata.topic` string or a `metadata.topics`
    // array — the topic filter matches either shape (any-of for arrays).
    if (scopeFiltered) {
      candidates = candidates.filter((c) => {
        const md = c.engram.metadata;
        if (query.source !== undefined && md?.source !== query.source) return false;
        if (query.facet !== undefined && md?.facet !== query.facet) return false;
        if (query.topic !== undefined) {
          const single = md?.topic;
          const arr = (md?.topics as unknown) as string[] | undefined;
          const matches =
            (typeof single === 'string' && single === query.topic) ||
            (Array.isArray(arr) && arr.includes(query.topic));
          if (!matches) return false;
        }
        return true;
      });
    }

    // ─── (2) Ebbinghaus forgetting gate ──────────────────────────────────
    // Default (hard) behaviour: drop any non-critical candidate whose
    // retrieval probability falls below the gate threshold.
    //
    // Soft mode (CONNECTOME_SOFT_FORGETTING=on): do NOT drop
    // faded candidates. Keep them all and compute a per-engram down-rank
    // penalty, handed to compose so they sort below fresher peers but stay
    // retrievable (FadeMem "soft forgetting, never hard deletion"). This trades
    // the silent false-negative risk of a hard time-only cutoff for a
    // reversible ranking change. Flag OFF ⇒ byte-identical to the hard path.
    let softForgettingPenalties: Map<string, number> | undefined;
    if (process.env.CONNECTOME_SOFT_FORGETTING === 'on') {
      softForgettingPenalties = computeSoftForgettingPenalties(
        candidates.map((c) => c.engram),
      );
      // Diagnostics still report how many *would* have been hard-gated.
      if (diag) diag.forgettingFilteredCount = softForgettingPenalties.size;
    } else {
      const gateResult = applyForgettingGate(candidates.map((c) => c.engram));
      const keptIds = new Set(gateResult.kept.map((e) => e.id));
      candidates = candidates.filter((c) => keptIds.has(c.engram.id));
      if (diag) diag.forgettingFilteredCount = gateResult.filtered.length;
    }

    if (candidates.length === 0) return [];

    // ─── (3-4) Centrality + pre-activation ───────────────────────────────
    const centrality = readCentralityForCandidates(this.storage, candidates);
    const session = query.session_id ? this.sessions.get(query.session_id) : undefined;

    // ─── (4b) Cognitive-map locus passthrough ──────────────────
    // When CONNECTOME_GRAPH_RETRIEVAL=on, read stored per-candidate loci
    // from SQLite and derive a query locus from the top semantic hit.
    // These are passed into composeAll so composeOne's spatial factor
    // (already coded but never fed data for text queries) actually fires.
    // When the flag is off, both return empty / undefined → spatial factor
    // stays 1.0 for all candidates (byte-identical to the base engine).
    const loci = buildCandidateLociMap(this.storage, candidates);
    const queryLocus = deriveQueryLocus(this.storage, candidates);

    // ─── (5-6) Compose + truncate ────────────────────────────────────────
    // `composeLimit` == `limit` unless the cross-encoder rerank stage is
    // active, in which case it's the over-fetched pool size (truncated back
    // to `limit` by the rerank stage below).
    let composed = composeAll(candidates, composeLimit, {
      weights: this.config.weights,
      mood: query.mood,
      preActivation: session?.preActivation,
      centrality,
      queryLocus,
      loci: loci.size > 0 ? loci : undefined,
      forgettingPenalty:
        softForgettingPenalties && softForgettingPenalties.size > 0
          ? softForgettingPenalties
          : undefined,
    });

    // ─── (5b) Graph-distance rerank ─────────────────────────
    // When the query provides a seed engramId, use spreading-activation
    // proximity to blend graph adjacency into the final ordering.
    if (query.engramId && composed.length > 0) {
      composed = graphDistanceRerank(composed, this.storage, query.engramId);
    }

    // ─── (5c) Graph-aware rerank for text queries ──────────────
    // Multi-seed traversal (seeds from top-K semantic hits) + community
    // boost.  No-op when CONNECTOME_GRAPH_RETRIEVAL is off (default).
    // Runs after the engramId rerank so both can co-exist: engramId gives
    // a strong single-seed signal; multi-seed catches the broader graph
    // neighbourhood from the top hits.
    if (query.text && composed.length > 0) {
      composed = applyGraphAwareRerank(composed, this.storage);
    }

    // ─── (6b) Cross-encoder rerank ─────────
    // When CONNECTOME_RERANK=on and a reranker is wired + available, re-order
    // the over-fetched pool with the bge-reranker-v2-m3 cross-encoder, then
    // truncate to `limit`. Fail-soft: on any reranker error the composite
    // ordering is kept (truncated to `limit`). When the flag is off this is a
    // pure `composed.slice(0, limit)` over a pool that already equals `limit`,
    // so ordering is byte-identical to the pre-rerank path.
    // Runs BEFORE plasticity so the side-effecting passes (Hebbian, RIF,
    // reconsolidation) fire only on the final top-`limit` results, never on
    // the discarded tail of the over-fetched pool.
    if (rerankActive) {
      composed = await applyCrossEncoderRerank(
        composed,
        this.config.reranker,
        query.text,
        { limit },
      );
    } else if (composed.length > limit) {
      // Defensive: composeAll already truncates to composeLimit (== limit when
      // rerank is off), but guard the contract that retrieve() returns ≤ limit.
      composed = composed.slice(0, limit);
    }

    // ─── (7) Post-retrieval plasticity (only when session) ───────────────
    if (session && composed.length > 0) {
      const engrams = composed.map((r) => r.engram);

      // Hebbian retrieval-strengthening (activation += δ)
      const hebbApplied = hebbianStrengthenAll(this.storage, engrams);
      if (diag) diag.hebbianApplied = hebbApplied.size;

      // Reset forgetting-curve anchor + bump retrieval_count
      const now = Date.now();
      for (const engram of engrams) {
        recordRetrieval(this.storage, engram.id, now);
      }

      // Bump eligibility traces (Sutton & Barto temporal-difference)
      setEligibilityAll(this.storage, engrams.map((e) => e.id));

      // LTP + STDP (when plasticity enabled)
      if (!this.config.disablePlasticity) {
        const ltp = ltpCoActivate(this.storage, engrams);
        if (diag) diag.ltpEdges = ltp.pairsStrengthened;
      }

      // Record events in the session for downstream STDP / spreading
      for (const r of composed) {
        session.record({
          engramId: r.engram.id,
          engramType: r.engram.type,
          timestamp: now,
          contextTag: query.text?.slice(0, 64),
          score: r.score,
        });
      }
      // STDP pass over the FULL session log
      if (!this.config.disablePlasticity) {
        const stdp = stdpSessionPass(this.storage, session);
        if (diag) {
          diag.stdpStrengthened = stdp.pairsStrengthened;
          diag.stdpWeakened = stdp.pairsWeakened;
        }
      }

      // RIF inhibition of similar non-retrieved engrams
      if (!this.config.disableRif) {
        const rifResult = await applyRif(this.storage, engrams);
        if (diag) diag.rifInhibited = rifResult.inhibited.length;
      }

      // Mark each result labile for the reconsolidation window
      for (const engram of engrams) {
        this.reconsolidation.markLabile(engram.id, now);
      }
      if (diag) diag.reconsolidationLabile = engrams.length;

      // Pre-activate spreading targets so the next in-session query can
      // boost connected engrams (Collins & Loftus 1975).
      this.preActivateNeighbours(session, engrams);
    }

    return composed;
  }

  /**
   * Reciprocal-Rank Fusion of vector-search candidates with BM25 hits.
   *
   * RRF(d) = Σ 1 / (k + rank(d))   where k = 60 (standard Cormack 2009)
   *
   * The vector candidates already have a relevance in [0,1].
   * We convert both ranked lists to RRF scores, then merge and re-normalise
   * the relevance of any engram that appears in both lists.
   * Engrams found only in BM25 (not in vector list) are admitted with a
   * default 0.5 relevance so they can still pass the gate and be scored.
   */
  private hybridFusionStep(
    vectorCandidates: Candidate[],
    queryText: string,
  ): Candidate[] {
    if (!this.storage.sqlite.isFtsReady()) return vectorCandidates;

    const k = 60; // standard RRF k
    const bm25k = Math.max(vectorCandidates.length, 50);
    const bm25Hits = this.storage.sqlite.bm25Search(queryText, bm25k);
    if (bm25Hits.length === 0) return vectorCandidates;

    // Build RRF score from vector rank (1-indexed)
    const rrfVec = new Map<string, number>();
    for (let i = 0; i < vectorCandidates.length; i++) {
      rrfVec.set(vectorCandidates[i].engram.id, 1 / (k + i + 1));
    }

    // Build RRF score from BM25 rank
    const rrfBm25 = new Map<string, number>();
    for (let i = 0; i < bm25Hits.length; i++) {
      rrfBm25.set(bm25Hits[i].id, 1 / (k + i + 1));
    }

    // Build candidate map by id for fast lookup
    const byId = new Map<string, Candidate>(
      vectorCandidates.map((c) => [c.engram.id, c]),
    );

    // Admit any BM25-only engrams that aren't already candidates
    for (const hit of bm25Hits) {
      if (!byId.has(hit.id)) {
        const engram = this.storage.sqlite.get(hit.id);
        if (engram) {
          byId.set(hit.id, { engram, relevance: 0.5 });
        }
      }
    }

    // Compute fused RRF score and update relevance
    const fused: Array<{ id: string; rrf: number; candidate: Candidate }> = [];
    for (const [id, candidate] of byId) {
      const vecRrf = rrfVec.get(id) ?? 0;
      const bm25Rrf = rrfBm25.get(id) ?? 0;
      const combinedRrf = vecRrf + bm25Rrf;
      fused.push({ id, rrf: combinedRrf, candidate });
    }

    // Re-normalise RRF scores to [0,1] relevance
    const maxRrf = Math.max(...fused.map((f) => f.rrf));
    if (maxRrf === 0) return vectorCandidates;

    return fused
      .sort((a, b) => b.rrf - a.rrf)
      .map(({ candidate, rrf }) => ({
        ...candidate,
        relevance: rrf / maxRrf,
      }));
  }

  private preActivateNeighbours(session: RetrievalSession, retrieved: Engram[]): void {
    for (const e of retrieved) {
      if (e.type !== 'semantic') continue;
      try {
        const spread = this.storage.kuzu.spreadingActivation(e.id, 1);
        for (const s of spread) {
          // 0.1 boost per direct neighbour, decays with the session
          session.preActivate(s.id, Math.min(0.3, s.weight * 0.1));
        }
      } catch {
        // graph may be empty; non-fatal
      }
    }
  }

  /** Initialise a fresh diagnostics record. */
  static newDiagnostics(): RetrievalDiagnostics {
    return {
      candidatesByType: {},
      forgettingFilteredCount: 0,
      hebbianApplied: 0,
      ltpEdges: 0,
      stdpStrengthened: 0,
      stdpWeakened: 0,
      rifInhibited: 0,
      reconsolidationLabile: 0,
    };
  }
}
