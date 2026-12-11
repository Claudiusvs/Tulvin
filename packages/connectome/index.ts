/**
 * Connectome — Tulvin's unified memory subsystem.
 *
 * The personal memory device (Bush 1945) for the Tulvin framework.
 * Stores typed Engrams (Episodic / EpisodicGroup / Semantic / Implicit /
 * Working / Prospective) with rich cognitive-neuroscience-grounded mechanisms
 * (Hebbian, LTP/LTD, decay, consolidation, reconsolidation, predictive
 * coding, etc.).
 */

// Type definitions
export type {
  EngramType,
  Priority,
  ImplicitSubtype,
  EpisodicGroupKind,
  SemanticSubtype,
  RecollectionMode,
  ProspectiveStatus,
  TriggerKind,
  ProvenanceKind,
  ReviewAlgorithm,
  ReviewDifficulty,
  CardKind,
  SourceProvenance,
  EmotionalValence,
  ReviewState,
  EngramBase,
  EpisodicContent,
  EpisodicGroupContent,
  SemanticContent,
  ImplicitContent,
  WorkingContent,
  ProspectiveContent,
  EpisodicEngram,
  EpisodicGroupEngram,
  SemanticEngram,
  ImplicitEngram,
  WorkingEngram,
  ProspectiveEngram,
  Engram,
} from './types';

// Constants
export {
  ENGRAM_TYPES,
  PRIORITIES,
  IMPLICIT_SUBTYPES,
  EPISODIC_GROUP_KINDS,
  SEMANTIC_SUBTYPES,
  MAX_ACTIVE_WORKING_PER_SESSION,
} from './types';

// Factory + validation helpers
export {
  createBaseEngram,
  isEpisodic,
  isEpisodicGroup,
  isSemantic,
  isImplicit,
  isWorking,
  isProspective,
  validateEngram,
} from './types';

// Storage layer
export { Storage } from './storage';
export type {
  StorageConfig,
  WriteResult,
  WriteEngramOptions,
  EmbeddingMode,
} from './storage';
export type { EmbeddingAdapter, EmbeddingAdapterConfig } from './storage/embedding';
export {
  WarmupAwareEmbeddingAdapter,
  EmbeddingNotReadyError,
  isEmbeddingNotReady,
  embedForRequest,
} from './storage/embedding-warmup';
export type { EmbeddingWarmupState, EmbeddingWarmupStatus, WarmupOptions } from './storage/embedding-warmup';

// Plugin API — the seam by which plugins
// extend the substrate without editing core: EngramWriter / ToolProvider /
// SourceRegistry / GraphSchemaRegistry.
export { SourceRegistry, BUILTIN_SOURCES, loadPlugins, GraphSchemaRegistry } from './plugin';
export type {
  EngramWriter,
  ToolProvider,
  SourceDescriptor,
  ConnectomePlugin,
  // Typed graph schema types
  GraphPartition,
  Cardinality,
  PropertyType,
  SchemaProperty,
  EntityKindDescriptor,
  EdgeKindDescriptor,
  TypedNode,
  TypedEdge,
  SchemaValidationResult,
} from './plugin';

// Per-type Engram APIs + Connectome facade
export {
  Connectome,
  EpisodicApi,
  EpisodicGroupApi,
  SemanticApi,
  ImplicitApi,
  WorkingApi,
  ProspectiveApi,
} from './engram';
export type {
  ConnectomeConfig,
  EpisodicAddInput,
  EpisodicGroupAddInput,
  SemanticAddInput,
  TraverseHit,
  ImplicitAddInput,
  ContextMatchHit,
  WorkingAddInput,
  ProspectiveAddInput,
  CheckHit,
  // Graph-enrichment pipeline
  BatchEmbedOptions,
  BatchEmbedResult,
  ExtractRecentOptions,
  ExtractRecentResult,
} from './engram';

// Cross-type transitions
export {
  Consolidator,
  Automatizer,
  Surfacer,
  ConwayAggregator,
  ProspectiveCompleter,
  OllamaSummarizer,
  MockSummarizer,
  ClaudeSummarizer,
  createLlmSummarizer,
  registerLlmProvider,
  unregisterLlmProvider,
} from './transitions';
export type {
  ConsolidationOptions,
  ConsolidationResult,
  AutomatizationOptions,
  AutomatizationResult,
  SurfacingOptions,
  SurfacingResult,
  ConwayAggregationOptions,
  ConwayAggregationResult,
  CompleteProspectiveInput,
  CompleteProspectiveResult,
  LlmSummarizer,
  LlmProviderFactory,
  OllamaSummarizerConfig,
  ClaudeSummarizerConfig,
} from './transitions';

// Markdown-folder ingest (one-shot importer + live watcher)
export {
  VaultEmbedIngester,
  VaultWatcher,
  vaultWatchEnabled,
  vaultExcludeSubstrings,
  chunkMarkdown,
  mapMarkdownChunkToSemantic,
} from './ingest';
export type {
  VaultEmbedConfig,
  VaultEmbedImportResult,
  VaultWatcherConfig,
  MarkdownChunk,
} from './ingest';

// Extraction pipeline — opt-in text → typed nodes + edges
export {
  EntityRelationExtractor,
  buildExtractionPrompt,
  parseExtractionResponse,
} from './extraction';
export type {
  ExtractionOptions,
  ExtractionResult,
  ExtractionError,
} from './extraction';

// Integration layer
export {
  CellAssembly,
  Workspace,
  WorkspaceManager,
  SchemaMeta,
  PredictiveModel,
  UncertaintySurfacer,
  CommunityDetection,
  CognitiveMapScheduler,
} from './integration';
export type {
  CellAssemblyOptions,
  CellAssemblyResult,
  OpenWorkspaceInput,
  BindingSnapshot,
  SchemaMetaValidationResult,
  PredictiveOptions,
  PrefetchHit,
  SurpriseResult,
  UncertaintySurfaceOptions,
  CommunityDetectionOptions,
  CommunityDetectionResult,
  CognitiveMapSchedulerOptions,
  CognitiveMapSchedulerResult,
} from './integration';

// Retrieval engine + plasticity + spacing + reconsolidation
export {
  RetrievalEngine,
  DEFAULT_SCORING_WEIGHTS,
  DEFAULT_DECAY_LAMBDAS,
  DEFAULT_HEBBIAN_DELTAS,
  applyForgettingGate,
  applyRif,
  retrievalProbability,
  recordRetrieval,
  hebbianStrengthen,
  hebbianStrengthenAll,
  ltpCoActivate,
  ltdFailureFeedback,
  antiHebbDecorrelate,
  stdpSessionPass,
  decayAll,
  computeDecayedActivation,
  applyReview,
  initialReviewState,
  sm2Update,
  fsrsUpdate,
  leitnerUpdate,
  reconsolidate,
  getVersionHistory,
  InMemoryReconsolidationTracker,
  RetrievalSession,
  SessionRegistry,
  composeOne,
  composeAll,
  setEligibility,
  setEligibilityAll,
  effectiveTrace,
  applyFeedback,
  decayEligibilityTraces,
} from './retrieval';
export type {
  RetrieveQuery,
  RetrieveResult,
  ScoringWeights,
  RetrievalEngineConfig,
  RetrievalDiagnostics,
  Candidate,
  ForgettingGateOptions,
  RifOptions,
  RifResult,
  DecayOptions,
  DecayResult,
  UpdateOptions,
  UpdateResult,
  ReconsolidationTracker,
  RetrievalEvent,
  EligibilityOptions,
  FeedbackOptions,
  FeedbackOutcome,
  FeedbackResult,
  GraphRerankOptions,
} from './retrieval';
export { graphDistanceRerank } from './retrieval';
// Graph-aware retrieval (flag-gated; CONNECTOME_GRAPH_RETRIEVAL=on)
export {
  isGraphRetrievalEnabled,
  buildCandidateLociMap,
  deriveQueryLocus,
  multiSeedGraphRerank,
  communityBoost,
  applyGraphAwareRerank,
  computeSpatialScores,
} from './retrieval';
export type { MultiSeedRerankOptions, CommunityBoostOptions } from './retrieval';

// Cross-encoder rerank stage (flag-gated; CONNECTOME_RERANK=on).
// Over-fetch → bge-reranker-v2-m3 cross-encode → re-order. Default OFF — a
// merge changes nothing until the flag is set and RERANKER_URL points at a
// cross-encoder service. See packages/connectome/retrieval/rerank.ts.
export {
  isRerankEnabled,
  rerankPoolSize,
  extractEngramText,
  mergeRerankScores,
  applyCrossEncoderRerank,
  RERANK_POOL,
  MAX_RERANK_POOL,
} from './retrieval';
export type { Reranker, RerankMergeOptions, CrossEncoderRerankOptions } from './retrieval';

// Cognitive Map layer (hippocampal place-cell / grid-code analogue)
export { computeLoci, spatialProximityScore, generateAtlasHTML } from './cognitive_map';
export type { Locus, LocusInput, AtlasNode } from './cognitive_map';
