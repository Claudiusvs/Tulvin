/**
 * Connectome retrieval module.
 *
 * Public surface: import { RetrievalEngine, ... } from './retrieval'.
 */

export { RetrievalEngine } from './engine';
export type { RetrievalEngineConfig, RetrievalDiagnostics } from './engine';
export type { RetrieveQuery, RetrieveResult, ScoringWeights } from './types';
export {
  DEFAULT_SCORING_WEIGHTS,
  DEFAULT_DECAY_LAMBDAS,
  DEFAULT_HEBBIAN_DELTAS,
} from './types';
export { decayAll, computeDecayedActivation } from './decay';
export type { DecayResult, DecayOptions } from './decay';
export {
  applyForgettingGate,
  applyRif,
  retrievalProbability,
  recordRetrieval,
  softForgettingPenalty,
  computeSoftForgettingPenalties,
  DEFAULT_FORGETTING_THRESHOLD,
  DEFAULT_SOFT_FORGETTING_FLOOR,
} from './forgetting';
export type {
  ForgettingGateOptions,
  RifOptions,
  RifResult,
  SoftForgettingOptions,
} from './forgetting';
export {
  hebbianStrengthen,
  hebbianStrengthenAll,
  ltpCoActivate,
  ltdFailureFeedback,
  antiHebbDecorrelate,
  stdpSessionPass,
} from './plasticity';
export {
  applyReview,
  initialReviewState,
  sm2Update,
  fsrsUpdate,
  leitnerUpdate,
} from './spacing';
export {
  reconsolidate,
  getVersionHistory,
  InMemoryReconsolidationTracker,
} from './reconsolidation';
export type { UpdateOptions, UpdateResult, ReconsolidationTracker } from './reconsolidation';
export { RetrievalSession, SessionRegistry } from './session';
export type { RetrievalEvent } from './session';
export { retrievePerType } from './per-type';
export type { Candidate } from './per-type';
export { composeOne, composeAll, readCentralityForCandidates } from './compose';
export {
  setEligibility,
  setEligibilityAll,
  effectiveTrace,
  applyFeedback,
  decayEligibilityTraces,
} from './eligibility';
export type {
  EligibilityOptions,
  FeedbackOptions,
  FeedbackResult,
  FeedbackOutcome,
} from './eligibility';
export { graphDistanceRerank } from './graph_rerank';
export type { GraphRerankOptions } from './graph_rerank';
// Flag-gated cross-encoder rerank stage (CONNECTOME_RERANK).
export {
  isRerankEnabled,
  rerankPoolSize,
  extractEngramText,
  mergeRerankScores,
  applyCrossEncoderRerank,
  RERANK_POOL,
  MAX_RERANK_POOL,
} from './rerank';
export type {
  Reranker,
  RerankMergeOptions,
  CrossEncoderRerankOptions,
} from './rerank';
// Graph-aware retrieval (flag-gated; CONNECTOME_GRAPH_RETRIEVAL=on)
export {
  isGraphRetrievalEnabled,
  buildCandidateLociMap,
  deriveQueryLocus,
  multiSeedGraphRerank,
  communityBoost,
  applyGraphAwareRerank,
  computeSpatialScores,
} from './graph_retrieval';
export type { MultiSeedRerankOptions, CommunityBoostOptions } from './graph_retrieval';
