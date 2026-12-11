/**
 * Connectome retrieval-engine shared types.
 *
 * Defines the public query/result shapes + the tunable scoring weights
 * (defaults implement the composite-scoring formula).
 */

import type { Engram, EngramType, EmotionalValence } from '../types';

/**
 * A retrieval query. `text` triggers vector ANN search via bge-m3;
 * `engramId` triggers seed-based traversal; both can be combined.
 *
 * Most fields are optional — defaults match a "typical conversational
 * recall" use case (cross-type, top 10, current-time validity, no
 * affect filter).
 */
export interface RetrieveQuery {
  /** Free-text query — embedded via bge-m3 for ANN. */
  text?: string;
  /**
   * Pre-computed query embedding — set by the RetrievalEngine before
   * dispatching to per-type retrievers so the embed call is issued
   * exactly once per retrieve() call, not once per type (6×). Internal
   * use only; callers should set `text` and let the engine embed.
   */
  _queryVec?: Float32Array;
  /**
   * Set by the RetrievalEngine when no query vector could be had (embedding
   * model still warming up, or the embed failed): per-type retrievers skip
   * vector search instead of re-embedding, and BM25 carries the query.
   * Internal use only.
   */
  _vectorUnavailable?: boolean;
  /**
   * Pre-partitioned KNN hits — set by the RetrievalEngine (shared-scan optimisation)
   * so the 3 vector-typed retrievers (episodic / episodic_group / semantic)
   * share ONE global KNN scan instead of each issuing their own.
   * Internal use only; never set by external callers.
   *
   * The map key is the engram type; values are distance-ordered KNN hits
   * (at least k items for that type, falling back per-type when sparse).
   * When absent the per-type retrievers fall through to their own
   * `knnEngrams` call (serial baseline — always correct, just slower).
   */
  _knnHits?: Map<string, Array<{ engram: import('../types').Engram; distance: number }>>;
  /** Seed engram id — triggers spreading-activation pre-activation. */
  engramId?: string;
  /** Restrict to specific engram types. Default: all 6. */
  types?: readonly EngramType[];
  /** Top-N to return after composite scoring. Default 10. */
  limit?: number;
  /** Per-deployment scope. Default: any. */
  group_id?: string;
  /** Per-persona scope. Default: any. */
  namespace?: string;
  /**
   * Restrict to engrams from a registered `source` — the source axis of the
   * source / topic / facet retrieval model. Matched against
   * `metadata.source` (e.g. `vault`, `papers`). Default: any source.
   */
  source?: string;
  /**
   * Restrict to a `facet` within a source — the per-source sub-scope
   * (e.g. `primary` / `annotations`). Matched against
   * `metadata.facet`. Default: any facet.
   */
  facet?: string;
  /**
   * Restrict to engrams declaring a `topic` tag — the third axis of the
   * source / facet / topic retrieval model. Matched against
   * `metadata.topic` (a single tag string; engrams with a topics-array
   * are matched if any entry equals the requested topic). Cross-cuts
   * `source`: e.g. `topic: 'memory-science'` spans vault notes AND
   * papers tagged with that topic. Default: any topic.
   */
  topic?: string;
  /** Bi-temporal moment (Semantic engrams). Default: now. */
  asOf?: number;
  /** Mood signal — boosts engrams with congruent valence (Bower 1981). */
  mood?: EmotionalValence;
  /**
   * Session id. Required for in-session plasticity (LTP co-retrieval,
   * STDP timing, RIF in-session inhibition). When absent, retrievals
   * are stateless (read-only) and skip the side-effecting plasticity
   * passes.
   */
  session_id?: string;
}

/**
 * Per-result detail for `connectome.retrieve`. Surfaces both the raw engram
 * + the per-mechanism contributions to the composite score (so callers
 * can explain rankings / debug retrieval quality).
 */
export interface RetrieveResult {
  engram: Engram;
  /** Final composite score after all factors. */
  score: number;
  /** Raw vector-similarity / text-relevance score (0-1, normalised). */
  relevance: number;
  /** Recency boost factor (multiplicative). */
  recencyFactor: number;
  /** Hebbian activation contribution (1 + α × activation_strength). */
  activationFactor: number;
  /** Cell-assembly hub contribution (1 + β × centrality_score). */
  centralityFactor: number;
  /** Mood-congruence factor (when query.mood set). */
  emotionFactor: number;
  /** Uncertainty penalty (1 - γ × uncertainty). */
  uncertaintyFactor: number;
  /** Diversity penalty (suppresses near-dupes via parent_id chains). */
  diversityFactor: number;
  /**
   * Whether this engram passed the Ebbinghaus probabilistic-retrieval
   * gate. False results are filtered before scoring; the field is here
   * for diagnostics.
   */
  passedForgettingGate: boolean;
  /** True if this hit was pre-activated by spreading activation. */
  spreadingPreActivated: boolean;
}

/**
 * Tunable weights for the composite scoring formula. Defaults below;
 * each is overridable per-call via RetrieveOptions or globally via
 * CONNECTOME_SCORING_* env vars.
 */
export interface ScoringWeights {
  /** α in `(1 + α × activation_strength)`. Default 0.5. */
  activationAlpha: number;
  /** β in `(1 + β × centrality_score)`. Default 0.3. */
  centralityBeta: number;
  /** γ in `(1 - γ × uncertainty)`. Default 0.5. */
  uncertaintyGamma: number;
  /** Recency half-life in milliseconds. Default 7 days. */
  recencyHalfLifeMs: number;
  /** Per-type relevance weight (default = 1 for each type). */
  typeWeights: Partial<Record<EngramType, number>>;
  /** Mood-congruence boost when query.mood + engram.emotional_valence agree. */
  emotionBoost: number;
  /** Diversity penalty per shared parent_id ancestor in the result set. */
  diversityPenalty: number;
  /**
   * Hard cap on the number of results allowed from the same source file
   * (`metadata.source_file`). Once N results from a single file are in
   * the truncated top-K, additional candidates from that file are
   * skipped entirely — even if their post-diversity scores would
   * otherwise place them in the top-K. Default 3.
   *
   * Solves the over-clustering case where a single long file (daily
   * log, conversation transcript) contributes many highly-self-similar
   * chunks that all rank near the top of bge-m3 KNN. Pure soft
   * diversity penalties can't fully suppress this when the
   * alternatives are far weaker semantic matches.
   */
  maxResultsPerSourceFile: number;
  /**
   * Spatial proximity weight (cognitive map layer).
   * Multiplied into the composite when both the query engram locus and
   * candidate engram locus are available. When either is absent, the
   * factor is 1.0 (neutral). Default 0.07 — spatial proximity is a
   * hint, not a determinant.
   */
  spatialProximityWeight: number;
}

export const DEFAULT_SCORING_WEIGHTS: ScoringWeights = {
  activationAlpha: 0.5,
  centralityBeta: 0.3,
  uncertaintyGamma: 0.5,
  // Recency half-life (exp decay on time-since-last-access in compose.ts).
  // Was hardcoded to 7 DAYS — far too aggressive for a knowledge base: any
  // engram not accessed in ~2 weeks gets a recencyFactor ≈ 0, burying old-but-
  // highly-relevant literature (observed: highly relevant papers ranked
  // below recent reminders). Now env-tunable via CONNECTOME_RECENCY_HALF_LIFE_DAYS;
  // default stays 7 (no behavior change unless set). A/B candidate: ~60 days.
  recencyHalfLifeMs:
    (Number(process.env.CONNECTOME_RECENCY_HALF_LIFE_DAYS) || 7) *
    24 * 60 * 60 * 1000,
  typeWeights: {
    episodic: 1.0,
    episodic_group: 0.9,
    semantic: 1.1,
    implicit: 0.8,
    working: 1.2,
    prospective: 1.0,
  },
  emotionBoost: 0.2,
  diversityPenalty: 0.15,
  maxResultsPerSourceFile: 3,
  spatialProximityWeight: 0.07,
};

/**
 * Per-type decay rates (exponential λ in inverse milliseconds).
 *
 * Cognitive-science basis: Working fastest, Implicit slowest. Values
 * map roughly to: Working ≈ 1-hour half-life; Episodic ≈ 7-day;
 * Semantic ≈ 30-day; Implicit ≈ 6-month; Episodic-group ≈ Semantic;
 * Prospective ≈ Episodic.
 *
 * activation(t) = max(decay_floor,
 *                     activation_0 × exp(-λ × Δt))
 */
export const DEFAULT_DECAY_LAMBDAS: Record<EngramType, number> = {
  working: Math.log(2) / (1 * 60 * 60 * 1000),                 // 1 hour
  episodic: Math.log(2) / (7 * 24 * 60 * 60 * 1000),           // 7 days
  episodic_group: Math.log(2) / (30 * 24 * 60 * 60 * 1000),    // 30 days
  semantic: Math.log(2) / (30 * 24 * 60 * 60 * 1000),          // 30 days
  prospective: Math.log(2) / (7 * 24 * 60 * 60 * 1000),        // 7 days
  implicit: Math.log(2) / (180 * 24 * 60 * 60 * 1000),         // 180 days
};

/**
 * Hebbian retrieval-strengthening δ per type. Each retrieval increments
 * activation_strength by this much (subject to ceiling=1.0 to prevent
 * runaway accumulation; `decay` brings it back down).
 */
export const DEFAULT_HEBBIAN_DELTAS: Record<EngramType, number> = {
  working: 0.05,
  episodic: 0.10,
  episodic_group: 0.05,
  semantic: 0.08,
  implicit: 0.03,
  prospective: 0.05,
};
