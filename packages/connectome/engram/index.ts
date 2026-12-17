/**
 * Connectome per-type Engram APIs.
 *
 * Six per-type wrappers around the unified Storage layer + a Connectome facade
 * that exposes them as `connectome.episodic` / `connectome.semantic` / etc. The
 * facade matches the MCP tool-namespace convention (every
 * engram type gets `connectome.<type>.add` / `.search` / type-specific ops).
 */

import { Storage, type StorageConfig } from '../storage';
import { EpisodicApi } from './episodic';
import { EpisodicGroupApi } from './episodic_group';
import { SemanticApi } from './semantic';
import { ImplicitApi } from './implicit';
import { WorkingApi } from './working';
import { ProspectiveApi } from './prospective';
import {
  RetrievalEngine,
  type RetrievalEngineConfig,
  type RetrieveQuery,
  type RetrieveResult,
  type RetrievalDiagnostics,
  applyReview,
  initialReviewState,
  reconsolidate as reconsolidateFn,
  getVersionHistory,
  decayAll,
  applyFeedback,
  decayEligibilityTraces,
  type DecayOptions,
  type DecayResult,
  type UpdateOptions,
  type UpdateResult,
  type FeedbackOptions,
  type FeedbackOutcome,
  type FeedbackResult,
} from '../retrieval';
import { maybeCreateReranker } from '../retrieval/reranker_provider';
import {
  Consolidator,
  Automatizer,
  Surfacer,
  ConwayAggregator,
  ProspectiveCompleter,
  OllamaSummarizer,
  createLlmSummarizer,
  type LlmSummarizer,
  type ConsolidationOptions,
  type ConsolidationResult,
  type AutomatizationOptions,
  type AutomatizationResult,
  type SurfacingOptions,
  type SurfacingResult,
  type ConwayAggregationOptions,
  type ConwayAggregationResult,
  type CompleteProspectiveInput,
  type CompleteProspectiveResult,
} from '../transitions';
import {
  CellAssembly,
  WorkspaceManager,
  SchemaMeta,
  PredictiveModel,
  UncertaintySurfacer,
  CommunityDetection,
  CognitiveMapScheduler,
  type CellAssemblyOptions,
  type CellAssemblyResult,
  type OpenWorkspaceInput,
  type Workspace,
  type SchemaMetaValidationResult,
  type PredictiveOptions,
  type PrefetchHit,
  type SurpriseResult,
  type UncertaintySurfaceOptions,
  type CommunityDetectionOptions,
  type CommunityDetectionResult,
  type CognitiveMapSchedulerOptions,
  type CognitiveMapSchedulerResult,
} from '../integration';
import type { Engram, SemanticEngram, ReviewDifficulty, ReviewAlgorithm } from '../types';
import { isSemantic, isEpisodic } from '../types';
import { EntityRelationExtractor } from '../extraction';
import { GraphSchemaRegistry } from '../plugin';

export {
  EpisodicApi,
  EpisodicGroupApi,
  SemanticApi,
  ImplicitApi,
  WorkingApi,
  ProspectiveApi,
};
export type { EpisodicAddInput } from './episodic';
export type { EpisodicGroupAddInput } from './episodic_group';
export type { SemanticAddInput, TraverseHit } from './semantic';
export type { ImplicitAddInput, ContextMatchHit } from './implicit';
export type { WorkingAddInput } from './working';
export type { ProspectiveAddInput, CheckHit } from './prospective';

/**
 * Connectome facade — what higher-level code (the MCP server, folder ingest,
 * recall skills) interacts with.
 *
 * Composes the Storage layer + the six per-type APIs. Lifecycle:
 *
 *   const connectome = new Connectome(config);
 *   connectome.init();                       // applies Kuzu schema; reads
 *                                       // existing Working sessions
 *   await connectome.episodic.add(...);
 *   await connectome.semantic.search(...);
 *   await connectome.close();
 */
export interface ConnectomeConfig extends StorageConfig {
  /** Retrieval engine config: scoring weights, plasticity toggles, etc. */
  retrieval?: RetrievalEngineConfig;
  /** Override LLM summarizer used by Consolidation + Surfacing. */
  llm?: LlmSummarizer;
  /** Predictive-coding config (prefetch + surprise). */
  predictive?: PredictiveOptions;
}

// ── Graph-enrichment pipeline types ──────────────────────────────

/** Options for the nightly batch-embed pass (Step 1 of graph-enrichment). */
export interface BatchEmbedOptions {
  /**
   * How far back to scan for un-embedded engrams (hours). Default 36 so a
   * missed nightly window is still covered.
   */
  lookbackHours?: number;
  /**
   * Max engrams to process per run. Default 500.  Pure local GPU cost (no
   * LLM tokens); adjust up if the Ollama bge-m3 server is fast.
   */
  batchSize?: number;
  /**
   * Milliseconds to sleep between each embed call to yield the event loop
   * and reduce contention with live recall requests.
   *
   * Reads CONNECTOME_ENRICH_THROTTLE_MS env var when unset; defaults to 0
   * (no throttle) to preserve existing behavior by default.
   *
   * PRAGMATIC MITIGATION NOTE: this inter-call yield reduces event-loop
   * starvation during the nightly embed pass so that live retrieval requests
   * can be served between embed units.  The full fix — moving heavy enrichment
   * into a separate worker/queue process — remains a separate future project.
   * Track as: "connectome: worker-process isolation for enrichment pipeline".
   */
  throttleMs?: number;
}

/** Result of the nightly batch-embed pass. */
export interface BatchEmbedResult {
  /** True when CONNECTOME_EMBED_SCHEDULE≠'on' and no work was done. */
  suppressed: boolean;
  scanned: number;
  embedded: number;
  errors: string[];
}

// ── Namespace filter defaults ─────────────────────────────────────────────────

/** High-value namespaces included by default when no override is provided. */
const DEFAULT_INCLUDE_NAMESPACES = ['vault', 'papers', 'semantic', 'projects'];

/** Low-value namespaces excluded by default (noise reduction). */
const DEFAULT_EXCLUDE_NAMESPACES = ['news', 'checkpoint', 'telemetry', 'session-debug', 'feed'];

/**
 * Resolve the effective include/exclude namespace lists.
 *
 * Resolution order (per axis):
 *   1. Explicit option param (highest priority)
 *   2. Env var (EXTRACT_INCLUDE_NAMESPACES / EXTRACT_EXCLUDE_NAMESPACES, comma-separated)
 *   3. Built-in default list
 */
function resolveNamespaceFilters(opts: {
  includeNamespaces?: string[];
  excludeNamespaces?: string[];
}): { include: string[]; exclude: string[] } {
  const include = opts.includeNamespaces ??
    (process.env.EXTRACT_INCLUDE_NAMESPACES
      ? process.env.EXTRACT_INCLUDE_NAMESPACES.split(',').map((s) => s.trim()).filter(Boolean)
      : DEFAULT_INCLUDE_NAMESPACES);

  const exclude = opts.excludeNamespaces ??
    (process.env.EXTRACT_EXCLUDE_NAMESPACES
      ? process.env.EXTRACT_EXCLUDE_NAMESPACES.split(',').map((s) => s.trim()).filter(Boolean)
      : DEFAULT_EXCLUDE_NAMESPACES);

  return { include, exclude };
}

/**
 * Test whether an engram's namespace passes the include/exclude filter.
 *
 * Rules:
 *   - If namespace is null/undefined: passes the include filter (counts as
 *     "unnamespaced" — high-value by convention).
 *   - Must appear in `include` (or `include` is empty, meaning "all allowed").
 *   - Must NOT appear in `exclude`.
 */
function passesNamespaceFilter(
  namespace: string | null | undefined,
  include: string[],
  exclude: string[],
): boolean {
  if (exclude.length > 0 && namespace != null && exclude.includes(namespace)) {
    return false;
  }
  if (include.length > 0 && namespace != null && !include.includes(namespace)) {
    return false;
  }
  return true;
}

/** Options for the nightly entity/relation extraction pass (Step 3). */
export interface ExtractRecentOptions {
  /**
   * How far back to scan for semantic engrams (hours). Default 36.
   */
  lookbackHours?: number;
  /**
   * Max engrams to process per run. Default 20 (each = one qwen3:8b call).
   * Raise deliberately once you know your schema + nightly LLM budget.
   */
  batchSize?: number;
  /** Context label passed to the extractor prompt. Default 'semantic memory'. */
  contextLabel?: string;
  /**
   * Namespaces to include in extraction. When set, only engrams whose
   * `namespace` matches one of these values are processed.
   * Defaults to EXTRACT_INCLUDE_NAMESPACES env var (comma-separated),
   * or the built-in high-value list when neither is set.
   */
  includeNamespaces?: string[];
  /**
   * Namespaces to exclude from extraction even when they match includeNamespaces.
   * Defaults to EXTRACT_EXCLUDE_NAMESPACES env var (comma-separated),
   * or the built-in low-value list when neither is set.
   */
  excludeNamespaces?: string[];
  /**
   * Milliseconds to sleep between each LLM extraction call to yield the event
   * loop and reduce contention with live recall requests.
   *
   * Reads CONNECTOME_ENRICH_THROTTLE_MS env var when unset; defaults to 0
   * (no throttle) to preserve existing behavior.
   *
   * PRAGMATIC MITIGATION NOTE: this inter-call yield reduces event-loop
   * starvation during the nightly extraction pass.  Full fix (worker/queue
   * isolation) is a separate future project.
   * Track as: "connectome: worker-process isolation for enrichment pipeline".
   */
  throttleMs?: number;
}

/** Result of the nightly entity/relation extraction pass. */
export interface ExtractRecentResult {
  /** True when CONNECTOME_EXTRACT_SCHEDULE≠'on'. */
  suppressed: boolean;
  /** True when the GraphSchemaRegistry has no entity/edge kinds registered. */
  noSchema: boolean;
  scanned: number;
  extracted: number;
  totalNodes: number;
  totalEdges: number;
  totalErrors: number;
  /** Number of engrams skipped due to namespace filter. */
  skippedByNamespace: number;
  /** Run-id applied to this extraction pass (for rollback). */
  runId?: string;
  /**
   * Up to 10 sample error messages from validation failures, LLM call errors,
   * or Kuzu write failures across the batch.  Surfaced so callers can diagnose
   * totalErrors without tailing container logs.
   *
   * Each entry is a human-readable string: `[<engram-id>] <message>`.
   * Populated whenever totalErrors > 0.
   */
  sampleErrors?: string[];
}

/**
 * Recent episodic/semantic engrams that have NO stored embedding.
 *
 * Exported so `__tests__/batch_embed_query.test.ts` can execute it directly:
 * this statement once named a non-existent table (`embeddings`), and no test
 * noticed because none ever ran the SQL.
 * The table is `engrams_vec` (storage/sqlite.ts:createVecTable).
 */
export const UNEMBEDDED_RECENT_SQL = `SELECT e.id FROM engrams e
         WHERE e.type IN ('episodic','semantic')
           AND e.created_at >= $cutoff
           AND e.id NOT IN (SELECT id FROM engrams_vec)
         ORDER BY e.created_at
         LIMIT $limit`;

export class Connectome {
  readonly storage: Storage;
  readonly engine: RetrievalEngine;
  readonly episodic: EpisodicApi;
  readonly episodic_group: EpisodicGroupApi;
  readonly semantic: SemanticApi;
  readonly implicit: ImplicitApi;
  readonly working: WorkingApi;
  readonly prospective: ProspectiveApi;

  // cross-type transitions + integration
  readonly llm: LlmSummarizer;
  readonly consolidator: Consolidator;
  readonly automatizer: Automatizer;
  readonly surfacer: Surfacer;
  readonly conway: ConwayAggregator;
  readonly prospectiveCompleter: ProspectiveCompleter;
  readonly cellAssemblies: CellAssembly;
  readonly communityDetection: CommunityDetection;
  readonly cognitiveMapScheduler: CognitiveMapScheduler;
  readonly workspaces: WorkspaceManager;
  readonly schemaMeta: SchemaMeta;
  readonly predictive: PredictiveModel;
  readonly uncertaintySurfacer: UncertaintySurfacer;
  // Graph-enrichment pipeline
  /** Schema registry for typed entity/edge kinds (populated by plugins). */
  readonly schemaRegistry: GraphSchemaRegistry;
  readonly extractor: EntityRelationExtractor;

  constructor(config: ConnectomeConfig = {}) {
    this.storage = new Storage(config);
    // Wire the flag-gated cross-encoder reranker. When
    // CONNECTOME_RERANK!=='on' this returns undefined and the engine's rerank
    // stage stays a no-op. A caller-supplied reranker (tests) takes precedence.
    const retrievalConfig: RetrievalEngineConfig = {
      ...config.retrieval,
      reranker: config.retrieval?.reranker ?? maybeCreateReranker(),
    };
    this.engine = new RetrievalEngine(this.storage, retrievalConfig);
    this.episodic = new EpisodicApi(this.storage);
    this.episodic_group = new EpisodicGroupApi(this.storage);
    this.semantic = new SemanticApi(this.storage);
    this.implicit = new ImplicitApi(this.storage);
    this.working = new WorkingApi(this.storage);
    this.prospective = new ProspectiveApi(this.storage);

    // Consolidation summarizer: uses CONNECTOME_LLM_PROVIDER to select
    // Claude (haiku) or Ollama (qwen3). config.llm overrides both for tests.
    this.llm = config.llm ?? createLlmSummarizer();
    this.consolidator = new Consolidator(this.storage, this.llm);
    this.automatizer = new Automatizer(this.storage);
    this.surfacer = new Surfacer(this.storage);
    this.conway = new ConwayAggregator(this.storage);
    this.prospectiveCompleter = new ProspectiveCompleter(this.storage);
    this.cellAssemblies = new CellAssembly(this.storage);
    this.communityDetection = new CommunityDetection(this.storage);
    this.cognitiveMapScheduler = new CognitiveMapScheduler(this.storage);
    this.workspaces = new WorkspaceManager(this.storage);
    this.schemaMeta = new SchemaMeta(this.storage);
    this.predictive = new PredictiveModel(this.storage, config.predictive);
    this.uncertaintySurfacer = new UncertaintySurfacer(this.storage);
    this.schemaRegistry = new GraphSchemaRegistry();
    // Extraction LLM: separate from consolidation so it can default to a
    // higher-quality model (claude-sonnet-5-5 vs haiku) when provider=claude.
    // config.llm still overrides both passes for tests.
    const extractLlm = config.llm ?? createLlmSummarizer({ useExtractModel: true });
    this.extractor = new EntityRelationExtractor(this.schemaRegistry, extractLlm);
  }

  init(): void {
    this.storage.init();
  }

  async close(): Promise<void> {
    await this.storage.close();
  }

  // ─── Top-level retrieve (composite + plasticity) ─────────────────────

  /**
   * Cross-type composite retrieval. See retrieval/types.ts:RetrieveQuery.
   * When `query.text` is supplied, the predictive model also records the
   * retrieval as a context→engram observation (powers `prefetch`).
   */
  async retrieve(query: RetrieveQuery, diag?: RetrievalDiagnostics): Promise<RetrieveResult[]> {
    const results = await this.engine.retrieve(query, diag);
    if (query.text && results.length > 0) {
      await this.predictive.recordSurprise(query.text, results.map((r) => r.engram));
    }
    return results;
  }

  // ─── cross-type transitions ───────────────────────────────

  /** Nightly: cluster recent Episodics → distill into Semantic engrams. */
  async consolidate(options?: ConsolidationOptions): Promise<ConsolidationResult> {
    return this.consolidator.run(options);
  }

  /** Nightly: derive Implicit engrams from frequently-retrieved Semantics. */
  async automatize(options?: AutomatizationOptions): Promise<AutomatizationResult> {
    return this.automatizer.run(options);
  }

  /** Periodic: surface high-firing Implicits as Episodic reflections. */
  async surfaceImplicit(options?: SurfacingOptions): Promise<SurfacingResult> {
    return this.surfacer.run(options);
  }

  /** Conway hierarchy: aggregate orphan leaf Episodics into general_event groups. */
  async aggregateLeaves(options?: ConwayAggregationOptions): Promise<ConwayAggregationResult> {
    return this.conway.aggregateLeafToGeneralEvent(options);
  }

  /** Conway hierarchy: aggregate one tier into the next-up tier. */
  async aggregateTier(
    fromKind: 'general_event' | 'lifetime_period' | 'theme',
    toKind: 'lifetime_period' | 'theme' | 'life_story',
    options?: ConwayAggregationOptions,
  ): Promise<ConwayAggregationResult> {
    return this.conway.aggregateGroupsToTier(fromKind, toKind, options);
  }

  /**
   * Mark a Prospective engram completed + emit the corresponding Episodic
   * record (Einstein & McDaniel completion lifecycle).
   */
  async completeProspective(input: CompleteProspectiveInput): Promise<CompleteProspectiveResult> {
    return this.prospectiveCompleter.complete(input);
  }

  // ─── integration layer ────────────────────────────────────

  /** Daily: PageRank centrality + reverberatory persistence for Working hubs. */
  async cellAssembly(options?: CellAssemblyOptions): Promise<CellAssemblyResult> {
    return this.cellAssemblies.run(options);
  }

  /** Daily: Louvain community detection over the Kuzu RELATED graph. Writes
   *  community_id back into SQLite engram metadata. */
  async detectCommunities(options?: CommunityDetectionOptions): Promise<CommunityDetectionResult> {
    return this.communityDetection.run(options);
  }

  /** Daily: recompute per-engram UMAP loci from bge-m3 embeddings. */
  async recomputeCognitiveMap(options?: CognitiveMapSchedulerOptions): Promise<CognitiveMapSchedulerResult> {
    return this.cognitiveMapScheduler.run(options);
  }

  // ─── Graph-enrichment pipeline ──────────────
  //
  // These two methods implement the prerequisite passes that feed the
  // existing nightly harvest (cell_assembly / community_detect / cognitive_map).
  //
  // Suggested nightly sequence (run by your scheduler through the MCP tools):
  //   Step 1 — batchEmbedRecent: embed unembedded episodics + semantics
  //   Step 2 — consolidate: cluster episodics → semantic engrams
  //   Step 3 — extractRecent: entity/relation extraction over recent semantics
  //   Step 4 — maintenance: cell_assembly + community + cognitive_map
  //
  // Both methods are flag-gated (CONNECTOME_EMBED_SCHEDULE / CONNECTOME_EXTRACT_SCHEDULE,
  // both default 'off'). They are fail-soft: errors are collected, not thrown.

  /**
   * Graph-enrichment Step 1: backfill bge-m3 embeddings for recent
   * episodic + semantic engrams that have no vector yet.
   *
   * Gated by CONNECTOME_EMBED_SCHEDULE=on (default: 'off').
   * Returns { suppressed, scanned, embedded, errors }.
   *
   * SCOPE NOTE: The SQL query uses `WHERE e.type IN ('episodic','semantic')`
   * with NO namespace filter.  This is intentional: session episodics written
   * with `namespace='sessions'` are type='episodic' and
   * are therefore FULLY INCLUDED.  The namespace filter (resolveNamespaceFilters /
   * passesNamespaceFilter) only applies to extractRecent (Step 3), not here —
   * embedding is namespace-agnostic because all engrams benefit from a vector
   * regardless of namespace.  Sessions are NOT write-only after this pass runs.
   */
  async batchEmbedRecent(options: BatchEmbedOptions = {}): Promise<BatchEmbedResult> {
    const enabled = process.env.CONNECTOME_EMBED_SCHEDULE === 'on';
    if (!enabled) {
      return { suppressed: true, scanned: 0, embedded: 0, errors: [] };
    }
    const lookbackHours = options.lookbackHours ?? 36;
    // Default 200 (env-overridable). On a CPU-only host an embed costs 10-30s
    // of wall time, so 500 of them would be 1.5-4 hours of full-tilt Ollama:
    // exactly the kind of sustained load a shared-CPU host throttles.
    // 200 is a bounded nightly bite; the 36h lookback keeps the real number
    // far smaller in steady state, and CONNECTOME_EMBED_BATCH_SIZE raises it
    // when a genuine backlog needs clearing under supervision.
    const batchSize =
      options.batchSize ?? (Number(process.env.CONNECTOME_EMBED_BATCH_SIZE) || 200);
    const cutoff = Date.now() - lookbackHours * 60 * 60 * 1000;

    // Resolve inter-embed throttle delay.
    // Priority: explicit option → CONNECTOME_ENRICH_THROTTLE_MS env var → 0 (no delay).
    const throttleMs =
      options.throttleMs ??
      (process.env.CONNECTOME_ENRICH_THROTTLE_MS
        ? Number(process.env.CONNECTOME_ENRICH_THROTTLE_MS)
        : 0);

    // Pull recent episodic + semantic rows that have no embedding.
    // NOTE: no namespace filter — sessions namespace episodics are intentionally
    // included (see SCOPE NOTE above).
    //
    // Embeddings live in the sqlite-vec virtual table `engrams_vec` (created in
    // storage/sqlite.ts:createVecTable); there is no `embeddings` table. The SQL
    // is exported and executed by __tests__/batch_embed_query.test.ts, because
    // this caller is fail-soft (errors are collected, not thrown): a broken
    // query would otherwise look exactly like a pass with nothing to do.
    //
    // `NOT IN (SELECT id FROM engrams_vec)` rather than a LEFT JOIN: `SELECT id
    // FROM engrams_vec` is the exact form already used by
    // SqliteStore.getAllEmbeddingIds(), whereas outer-joining a vec0 virtual
    // table is not a shape this codebase has anywhere else.
    const rows: Array<{ id: string }> = this.storage.sqlite.db
      .prepare(UNEMBEDDED_RECENT_SQL)
      .all({ $cutoff: cutoff, $limit: batchSize }) as Array<{ id: string }>;

    let embedded = 0;
    const errors: string[] = [];
    for (const row of rows) {
      const engram = await this.storage.getEngram(row.id);
      if (!engram) continue;
      try {
        await this.storage.ensureEmbedding(engram);
        embedded++;
      } catch (err) {
        errors.push(`${row.id}: ${(err as Error).message}`);
      }
      // Pragmatic event-loop yield between embed units.
      // Allows live retrieval requests to be served between heavy GPU calls.
      // throttleMs=0 (the default) skips the await entirely — no behavior change
      // unless CONNECTOME_ENRICH_THROTTLE_MS is set.
      if (throttleMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, throttleMs));
      }
    }
    return { suppressed: false, scanned: rows.length, embedded, errors };
  }

  /**
   * Graph-enrichment Step 3: run EntityRelationExtractor over recent
   * SemanticEngrams, creating typed entity nodes + relationship edges.
   *
   * Gated by CONNECTOME_EXTRACT_SCHEDULE=on (default: 'off').
   * Uses the Connectome's GraphSchemaRegistry — if no entity/edge kinds are
   * registered (empty registry), returns immediately with scanned=0 and a
   * note so callers know to register kinds first.
   *
   * Returns { suppressed, noSchema, scanned, extracted, totalNodes, totalEdges,
   *           totalErrors }.
   */
  async extractRecent(options: ExtractRecentOptions = {}): Promise<ExtractRecentResult> {
    const enabled = process.env.CONNECTOME_EXTRACT_SCHEDULE === 'on';
    if (!enabled) {
      return {
        suppressed: true,
        noSchema: false,
        scanned: 0,
        extracted: 0,
        totalNodes: 0,
        totalEdges: 0,
        totalErrors: 0,
        skippedByNamespace: 0,
        runId: undefined,
      };
    }

    // Guard: if schema is empty, nothing to extract
    if (
      this.schemaRegistry.listEntities().length === 0 &&
      this.schemaRegistry.listEdges().length === 0
    ) {
      return {
        suppressed: false,
        noSchema: true,
        scanned: 0,
        extracted: 0,
        totalNodes: 0,
        totalEdges: 0,
        totalErrors: 0,
        skippedByNamespace: 0,
        runId: undefined,
      };
    }

    // Generate stable run-id for this extraction pass (Item 6B)
    const runId = `extract_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const lookbackHours = options.lookbackHours ?? 36;
    const batchSize = options.batchSize ?? 20;   // conservative — each engram = 1 LLM call
    const contextLabel = options.contextLabel ?? 'semantic memory';
    const cutoff = Date.now() - lookbackHours * 60 * 60 * 1000;

    // Resolve inter-extraction throttle delay.
    // Priority: explicit option → CONNECTOME_ENRICH_THROTTLE_MS env var → 0 (no delay).
    const throttleMs =
      options.throttleMs ??
      (process.env.CONNECTOME_ENRICH_THROTTLE_MS
        ? Number(process.env.CONNECTOME_ENRICH_THROTTLE_MS)
        : 0);

    // Resolve namespace filters
    const { include: nsInclude, exclude: nsExclude } = resolveNamespaceFilters(options);

    // Best-effort SQL optimisation: if includeNamespaces is known and non-empty,
    // add a WHERE clause to reduce rows fetched from SQLite. The JS-level
    // passesNamespaceFilter() is the authoritative gate; this clause only
    // pre-filters to avoid pulling rows we know will be skipped.
    // Note: we always fetch with a generous limit so the JS filter can still
    // discard excluded rows from within the include list.
    const rows: Array<{ id: string; namespace: string | null }> = this.storage.sqlite.db
      .prepare(
        `SELECT id, namespace FROM engrams
         WHERE type = 'semantic'
           AND created_at >= $cutoff
         ORDER BY created_at DESC
         LIMIT $limit`,
      )
      .all({ $cutoff: cutoff, $limit: batchSize * 5 }) as Array<{ id: string; namespace: string | null }>;

    let extracted = 0;
    let totalNodes = 0;
    let totalEdges = 0;
    let totalErrors = 0;
    let skippedByNamespace = 0;
    let processed = 0;
    // Collect a bounded sample of error messages for the return value and
    // for diagnosing totalErrors without requiring access to container logs.
    const MAX_SAMPLE_ERRORS = 10;
    const sampleErrors: string[] = [];

    const recordError = (engramId: string, msg: string): void => {
      totalErrors++;
      const entry = `[${engramId}] ${msg}`;
      console.warn(`[connectome/extract] ${entry}`);
      if (sampleErrors.length < MAX_SAMPLE_ERRORS) {
        sampleErrors.push(entry);
      }
    };

    for (const row of rows) {
      if (processed >= batchSize) break;

      // Namespace filter (authoritative JS-level gate)
      if (!passesNamespaceFilter(row.namespace, nsInclude, nsExclude)) {
        skippedByNamespace++;
        continue;
      }

      const engram = await this.storage.getEngram(row.id);
      if (!engram || !isSemantic(engram)) continue;

      processed++;

      const text = [
        engram.content.subject,
        engram.content.predicate,
        engram.content.object,
      ].join(' ');

      try {
        const result = await this.extractor.extract(text, {
          enabled: true,
          context: contextLabel,
          sourceEngramIds: [engram.id],
          runId,
        });
        if (result.extracted) {
          extracted++;

          // ── Log + sample schema-validation errors from the extractor ─────
          for (const extractionErr of result.errors) {
            recordError(
              engram.id,
              `schema validation (${extractionErr.itemType}${extractionErr.kind ? '/' + extractionErr.kind : ''}): ${extractionErr.message}`,
            );
          }

          // ── Persist extracted nodes to Kuzu ──────────────────────────────
          // Only persist kinds that are registered in the schema.
          // Fail-soft per node: a bad write must not abort the batch.
          for (const node of result.nodes) {
            if (!this.schemaRegistry.hasEntity(node.kind)) {
              // Unregistered kind — no Kuzu table exists for it; skip.
              continue;
            }
            try {
              this.storage.kuzu.upsertTypedNode(node, this.schemaRegistry.tableFor(node.kind));
              totalNodes++;
            } catch (nodeErr) {
              recordError(
                engram.id,
                `upsertTypedNode kind=${node.kind} id=${node.id}: ${(nodeErr as Error).message}`,
              );
            }
          }

          // ── Persist extracted edges to Kuzu ──────────────────────────────
          // Edges require both endpoint nodes to already exist (we persisted
          // nodes above). Each endpoint's table comes from the kind of the
          // node it names in this extraction, so an edge whose kind allows
          // several endpoint kinds (PART_OF between brain regions, CITES from
          // a paper) lands between the right tables. An edge whose endpoint
          // is not in this extraction, or whose pair of kinds the edge kind
          // does not declare, is reported instead of silently dropped.
          // Fail-soft per edge.
          const nodeKindById = new Map<string, string>();
          for (const node of result.nodes) {
            if (this.schemaRegistry.hasEntity(node.kind)) nodeKindById.set(node.id, node.kind);
          }
          for (const edge of result.edges) {
            if (!this.schemaRegistry.hasEdge(edge.kind)) {
              continue;
            }
            const edgeDescriptor = this.schemaRegistry.getEdge(edge.kind);
            if (!edgeDescriptor) continue;
            const fromKind = nodeKindById.get(edge.fromId)
              ?? (edgeDescriptor.fromKinds.length === 1 ? edgeDescriptor.fromKinds[0] : undefined);
            const toKind = nodeKindById.get(edge.toId)
              ?? (edgeDescriptor.toKinds.length === 1 ? edgeDescriptor.toKinds[0] : undefined);
            const edgeLabel = `upsertTypedEdge kind=${edge.kind} from=${edge.fromId} to=${edge.toId}`;
            if (!fromKind || !toKind) {
              recordError(engram.id, `${edgeLabel}: endpoint node not found in this extraction`);
              continue;
            }
            if (!edgeDescriptor.fromKinds.includes(fromKind) || !edgeDescriptor.toKinds.includes(toKind)) {
              recordError(engram.id, `${edgeLabel}: ${fromKind} → ${toKind} is not a declared pair for ${edge.kind}`);
              continue;
            }
            try {
              const written = this.storage.kuzu.upsertTypedEdge(
                edge,
                this.schemaRegistry.tableFor(fromKind),
                this.schemaRegistry.tableFor(toKind),
              );
              if (written) {
                totalEdges++;
              } else {
                recordError(engram.id, `${edgeLabel}: endpoint node missing in the graph, no edge written`);
              }
            } catch (edgeErr) {
              recordError(
                engram.id,
                `${edgeLabel}: ${(edgeErr as Error).message}`,
              );
            }
          }
        }
      } catch (err) {
        // The extractor.extract() call itself threw — this is unexpected
        // (the method is designed to return errors, not throw them) but must
        // be caught so one bad engram doesn't abort the whole batch.
        recordError(engram.id, `extractor.extract threw: ${(err as Error).message ?? String(err)}`);
      }
      // Pragmatic event-loop yield between LLM extraction calls.
      // Allows live retrieval requests to be served between heavy qwen3:8b calls.
      // throttleMs=0 (the default) skips the await entirely — no behavior change
      // unless CONNECTOME_ENRICH_THROTTLE_MS is set.
      if (throttleMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, throttleMs));
      }
    }

    return {
      suppressed: false,
      noSchema: false,
      scanned: processed,
      extracted,
      totalNodes,
      totalEdges,
      totalErrors,
      skippedByNamespace,
      runId,
      sampleErrors: sampleErrors.length > 0 ? sampleErrors : undefined,
    };
  }

  /**
   * Roll back a bad extraction run by run-id.
   *
   * Deletes all entity nodes and relationship edges from Kuzu that were
   * tagged with `_extraction_run_id === runId` during a previous
   * extractRecent() call.  Returns the actual number of rows deleted.
   *
   * This is the rollback/kill-switch that makes extraction safely
   * reversible: a run that produced bad output (hallucinated entities,
   * wrong relations) can be wiped without touching any core engrams.
   *
   * Only operates on kinds registered in the schema at call time — the
   * same set that was available when the run wrote its nodes/edges.  Any
   * rows for kinds subsequently de-registered would be missed; that edge
   * case is acceptable (deregistration is a dev-time operation).
   *
   * Gated by CONNECTOME_EXTRACT_SCHEDULE is NOT required here — purge
   * must work even when the flag is off (to allow emergency cleanup after
   * turning extraction off).
   */
  purgeExtractionRun(runId: string): { purged: number } {
    const entityKinds = this.schemaRegistry.listEntities().map((d) => this.schemaRegistry.tableFor(d.kind));
    const edgeKinds   = this.schemaRegistry.listEdges().map((d) => d.kind);
    const purged = this.storage.kuzu.deleteExtractedByRunId(runId, entityKinds, edgeKinds);
    return { purged };
  }

  /** Open an Episodic Buffer workspace (creates the binding container). */
  async workspace(input: OpenWorkspaceInput): Promise<Workspace> {
    return this.workspaces.open(input);
  }

  /**
   * Validate that a Semantic engram doesn't violate the schema-meta
   * single-layer rule. Returns rejected=true when the write would create
   * a meta-of-meta. Callers should check this BEFORE writing the engram.
   */
  validateSchemaMeta(engram: SemanticEngram): SchemaMetaValidationResult {
    return this.schemaMeta.validateMetaWrite(engram);
  }

  /** Schema-meta-engrams pointing at `parentId` as their object. */
  metaChildren(parentId: string, limit = 100): SemanticEngram[] {
    return this.schemaMeta.metaChildren(parentId, limit);
  }

  /** Predictive coding: pre-activated engrams predicted for `context`. */
  prefetch(context: string, topN = 10): PrefetchHit[] {
    return this.predictive.prefetch(context, topN);
  }

  /** Manually record a retrieval against the predictive model (for callers
   *  routing around `retrieve()`). Returns surprise diagnostics. */
  async recordSurprise(context: string, retrieved: Engram[]): Promise<SurpriseResult> {
    return this.predictive.recordSurprise(context, retrieved);
  }

  /** Free-energy reduction: high-uncertainty engrams to surface for review. */
  surfaceUncertainty(options?: UncertaintySurfaceOptions): Engram[] {
    return this.uncertaintySurfacer.surface(options);
  }

  // ─── Eligibility-trace feedback (Sutton & Barto autonomy ↔ memory loop) ─

  /**
   * Apply a downstream outcome (PASS / FAIL) to engrams currently in the
   * eligibility window. Adjusts activation_strength weighted by each
   * engram's effective trace; strengthens (PASS) or weakens (FAIL) the
   * Kuzu edges between contributing Semantic-Semantic pairs.
   *
   * If `engramRefs` is supplied, only those engrams are adjusted (and
   * their traces are still applied). Otherwise every engram with
   * effective trace ≥ minTrace is selected automatically.
   */
  feedback(
    outcome: FeedbackOutcome,
    engramRefs?: readonly string[],
    options?: FeedbackOptions,
  ): FeedbackResult {
    return applyFeedback(this.storage, outcome, engramRefs, options);
  }

  /**
   * Decay all eligibility traces in batch. Intended to run periodically
   * (every minute or so). Optional — `effectiveTrace()` always returns
   * the right decayed value at read time, but persistent decay keeps
   * the column cheap to query.
   */
  decayTraces(options?: { traceHalfLifeMs?: number; now?: number }): { scanned: number; decayed: number } {
    return decayEligibilityTraces(this.storage, options, options?.now);
  }

  // ─── Spaced-repetition data layer ──────

  readonly review = {
    /** Engrams whose review is due as of `now`. */
    due: (now = Date.now(), limit = 100): Engram[] => {
      const rows = this.storage.sqlite.db
        .prepare(
          `SELECT * FROM engrams
           WHERE next_due IS NOT NULL AND next_due <= $now
           ORDER BY next_due ASC LIMIT $limit`,
        )
        .all({ $now: now, $limit: limit });
      return rows
        .map((row: any) => this.storage.sqlite.get(row.id))
        .filter((e: any): e is Engram => e !== null);
    },
    /** Apply a review (SM-2 / FSRS / Leitner) to an engram. */
    update: async (engramId: string, difficulty: ReviewDifficulty): Promise<Engram | null> => {
      const engram = this.storage.sqlite.get(engramId);
      if (!engram) return null;
      const state = engram.review_state ?? initialReviewState();
      const next = applyReview(state, difficulty);
      const updated: Engram = { ...engram, updated_at: Date.now(), review_state: next };
      await this.storage.writeEngram(updated, { skipEmbedding: true });
      return updated;
    },
    /** Stats: total cards on schedule + per-algorithm + due-now count. */
    stats: (now = Date.now()): {
      total: number;
      dueNow: number;
      byAlgorithm: Record<string, number>;
    } => {
      const rows = this.storage.sqlite.db
        .prepare(
          `SELECT review_state FROM engrams WHERE review_state IS NOT NULL`,
        )
        .all() as Array<{ review_state: string }>;
      const byAlgorithm: Record<string, number> = {};
      let dueNow = 0;
      for (const row of rows) {
        const state = JSON.parse(row.review_state);
        if (!state.enabled) continue;
        byAlgorithm[state.algorithm] = (byAlgorithm[state.algorithm] ?? 0) + 1;
        if (state.next_due <= now) dueNow += 1;
      }
      return { total: rows.length, dueNow, byAlgorithm };
    },
    /** Enrol an engram into the spaced-rep schedule. */
    enrol: async (engramId: string, algorithm: ReviewAlgorithm = 'sm2'): Promise<Engram | null> => {
      const engram = this.storage.sqlite.get(engramId);
      if (!engram) return null;
      const updated: Engram = {
        ...engram,
        updated_at: Date.now(),
        review_state: initialReviewState(algorithm),
      };
      await this.storage.writeEngram(updated, { skipEmbedding: true });
      return updated;
    },
  };

  // ─── Reconsolidation update API ─────────────────────────────────────

  /**
   * Apply a reconsolidation update — write a new versioned engram with
   * (when `priorId` is in its labile window) audit-trail linkage via
   * parent_id. See retrieval/reconsolidation.ts.
   */
  async update<T extends Engram>(
    priorId: string,
    contentOverrides: Partial<T['content']>,
    options: UpdateOptions = {},
  ): Promise<UpdateResult> {
    return reconsolidateFn(this.storage, this.engine.reconsolidation, priorId, contentOverrides, options);
  }

  /** Walk the audit-trail chain for an engram. */
  history(engramId: string): Engram[] {
    return getVersionHistory(this.storage, engramId);
  }

  // ─── Decay (background nightly task) ──────────────────────────────

  /**
   * Apply use-dependent decay across all engrams. Intended to run once
   * per day by a scheduled job; can be called manually for
   * tests via the `now` override in DecayOptions.
   */
  decay(options: DecayOptions = {}): DecayResult {
    return decayAll(this.storage, options);
  }
}
