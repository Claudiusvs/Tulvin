/**
 * MCP tool registry.
 *
 * Registers ~50 tools on the McpServer for the full Connectome surface:
 *   - 6 per-type families (episodic / episodic_group / semantic /
 *     implicit / working / prospective): add + the type-specific queries
 *   - Composite + plasticity: retrieve / prefetch / update / history /
 *     feedback / decay / decay_traces
 *   - Spaced-rep data: review_due / review_update / review_stats / review_enrol
 *   - Cross-type transitions: consolidate / automatize / surface_implicit /
 *     aggregate_leaves / aggregate_tier / complete_prospective / cell_assembly /
 *     batch_embed_recent / extract_recent
 *   - Integration: workspace_open / workspace_bind / workspace_unbind /
 *     workspace_snapshot / workspace_close / validate_schema_meta /
 *     meta_children / surface_uncertainty
 *   - Status: status / stats
 *
 * Schemas are defined inline with zod. Tool callbacks return MCP
 * `CallToolResult` shapes — JSON-stringified payload for now. Errors
 * thrown from a callback bubble up as MCP errors.
 */

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { queryRows } from '../storage/kuzu-result';
import type { Connectome } from '../engram';
import type {
  EngramType,
  EpisodicGroupKind,
  ImplicitSubtype,
  SemanticSubtype,
  ReviewAlgorithm,
  ReviewDifficulty,
  ProspectiveStatus,
  RecollectionMode,
  TriggerKind,
  SourceProvenance,
} from '../types';
import { ENGRAM_TYPES, isEpisodic, isSemantic } from '../types';
import { RetrievalEngine } from '../retrieval/engine';
import { isEmbeddingNotReady } from '../storage/embedding-warmup';
import { randomUUID } from 'node:crypto';
import {
  runEdgeBootstrap,
  readThrottleMs as readEdgeBootstrapThrottleMs,
  progressPct as edgeBootstrapProgressPct,
  edgeBootstrapTaskStore,
  type EdgeBootstrapTaskState,
} from '../integration/semantic-edge-bootstrap';

// ─── Shared schemas ────────────────────────────────────────────────────────

const sourceProvenance = z.object({
  kind: z.enum(['user', 'agent', 'document', 'inferred', 'consolidation']),
  ref: z.string(),
  time: z.number().int(),
  method: z.string(),
});

const baseOverrides = z.object({
  id: z.string().optional(),
  group_id: z.string().optional(),
  namespace: z.string().optional(),
  tags: z.array(z.string()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  activation_strength: z.number().min(0).max(1).optional(),
  decay_rate: z.number().optional(),
  decay_floor: z.number().min(0).max(1).optional(),
  content_confidence: z.number().min(0).max(1).optional(),
  source_confidence: z.number().min(0).max(1).optional(),
  uncertainty: z.number().min(0).max(1).optional(),
  priority: z.enum(['critical', 'normal', 'low']).optional(),
  salience_score: z.number().min(0).max(1).optional(),
  identity_relevance_score: z.number().min(0).max(1).optional(),
  emotional_valence: z
    .object({ polarity: z.number().min(-1).max(1), intensity: z.number().min(0).max(1) })
    .optional(),
  parent_id: z.string().optional(),
}).partial();

const ok = (data: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data, jsonReplacer, 2) }],
});

/**
 * A result served without vector search because the embedding model was not
 * ready (or the embed failed). Same content shape as `ok`; the degradation is
 * reported in the result's `_meta` so clients can tell lexical-only results
 * from full hybrid ones.
 */
const lexicalOnly = (data: unknown, connectome: Connectome, reason: string, error?: string) => ({
  ...ok(data),
  _meta: {
    'connectome/retrieval': {
      mode: 'lexical_only',
      reason,
      ...(error ? { error } : {}),
      embedding_warmup: connectome.storage.embeddingWarmupStatus(),
    },
  },
});

/**
 * Lexical fallback for the *_search tools while the embedding model warms up:
 * BM25 hits of the requested type, in rank order, with `distance: null` (no
 * vector distance exists for them).
 */
function lexicalHits(connectome: Connectome, query: string, k: number, keep: (e: any) => boolean) {
  return connectome.storage
    .lexicalSearch(query, k * 3)
    .filter(keep)
    .slice(0, k)
    .map((engram) => ({ engram, distance: null }));
}

function jsonReplacer(_key: string, value: unknown): unknown {
  if (value instanceof Float32Array) return Array.from(value);
  if (typeof value === 'bigint') return Number(value);
  return value;
}

// ─── Registration ──────────────────────────────────────────────────────────

export function registerAllTools(server: McpServer, connectome: Connectome): void {
  registerEpisodicTools(server, connectome);
  registerEpisodicGroupTools(server, connectome);
  registerSemanticTools(server, connectome);
  registerImplicitTools(server, connectome);
  registerWorkingTools(server, connectome);
  registerProspectiveTools(server, connectome);
  registerCompositeTools(server, connectome);
  registerReviewTools(server, connectome);
  registerTransitionTools(server, connectome);
  registerIntegrationTools(server, connectome);
  registerEdgeBootstrapTools(server, connectome);
  registerStatusTools(server, connectome);
}

// ─── Episodic ─────────────────────────────────────────────────────────────

function registerEpisodicTools(server: McpServer, connectome: Connectome): void {
  server.registerTool(
    'connectome_episodic_add',
    {
      description: 'Add an Episodic Engram (Tulving 1972). Use `basic=true` for the cheap-write fast path (zero embedding).',
      inputSchema: {
        description: z.string(),
        source: z.string(),
        event_time: z.number().int().optional(),
        conversation_ref: z.string().optional(),
        recollection_mode: z.enum(['remember', 'know']).optional(),
        parent_group_id: z.string().optional(),
        source_provenance: sourceProvenance,
        base: baseOverrides.optional(),
        basic: z.boolean().optional(),
      },
    },
    async (args) => {
      const result = args.basic
        ? await connectome.episodic.addBasic(args.description, args.source, args.source_provenance as SourceProvenance)
        : await connectome.episodic.add({
            description: args.description,
            source: args.source,
            event_time: args.event_time,
            conversation_ref: args.conversation_ref,
            recollection_mode: args.recollection_mode as RecollectionMode | undefined,
            parent_group_id: args.parent_group_id,
            source_provenance: args.source_provenance as SourceProvenance,
            base: args.base,
          });
      return ok(result);
    },
  );

  server.registerTool(
    'connectome_episodic_search',
    {
      description: 'KNN search over episodic engrams via bge-m3. Quarantined engrams are excluded by default.',
      inputSchema: {
        query: z.string(),
        k: z.number().int().min(1).max(100).optional(),
        include_quarantine: z.boolean().optional().describe('Include quarantined engrams (admin use only; default false)'),
      },
    },
    async ({ query, k, include_quarantine }) => {
      let results: Array<{ engram: { tags?: string[] }; distance: number | null }>;
      let notReady: Error | null = null;
      try {
        results = await connectome.episodic.search(query, k ?? 10);
      } catch (err) {
        if (!isEmbeddingNotReady(err)) throw err;
        notReady = err;
        results = lexicalHits(connectome, query, k ?? 10, isEpisodic);
      }
      const filtered = include_quarantine ? results : results.filter((r) => !r.engram.tags?.includes('quarantine') && !r.engram.tags?.includes('quarantine:rejected'));
      return notReady ? lexicalOnly(filtered, connectome, 'embedding_not_ready', notReady.message) : ok(filtered);
    },
  );

  server.registerTool(
    'connectome_episodic_timeline',
    {
      description: 'Episodics in a time range, most recent first.',
      inputSchema: { from: z.number().int(), to: z.number().int().optional(), limit: z.number().int().optional() },
    },
    async ({ from, to, limit }) => ok(connectome.episodic.timeline(from, to, limit)),
  );

  server.registerTool(
    'connectome_episodic_recent',
    {
      description: 'N most-recently-created Episodics. Quarantined engrams are excluded by default.',
      inputSchema: {
        limit: z.number().int().min(1).max(100).optional(),
        include_quarantine: z.boolean().optional().describe('Include quarantined engrams (admin use only; default false)'),
      },
    },
    async ({ limit, include_quarantine }) => {
      const results = connectome.episodic.recent(limit);
      const filtered = include_quarantine ? results : results.filter((e) => !e.tags?.includes('quarantine') && !e.tags?.includes('quarantine:rejected'));
      return ok(filtered);
    },
  );

  server.registerTool(
    'connectome_episodic_by_parent_group',
    {
      description: 'Episodics belonging to a Conway general_event group.',
      inputSchema: { group_id: z.string(), limit: z.number().int().optional() },
    },
    async ({ group_id, limit }) => ok(connectome.episodic.byParentGroup(group_id, limit)),
  );
}

// ─── EpisodicGroup ────────────────────────────────────────────────────────

function registerEpisodicGroupTools(server: McpServer, connectome: Connectome): void {
  server.registerTool(
    'connectome_episodic_group_add',
    {
      description: 'Add an EpisodicGroup engram (Conway 2005 hierarchy tier).',
      inputSchema: {
        kind: z.enum(['general_event', 'lifetime_period', 'theme', 'life_story']),
        title: z.string(),
        description: z.string(),
        member_engram_ids: z.array(z.string()).optional(),
        parent_group_id: z.string().optional(),
        time_range: z.object({ start: z.number().int(), end: z.number().int().optional() }).optional(),
        source_provenance: sourceProvenance,
        base: baseOverrides.optional(),
        basic: z.boolean().optional(),
      },
    },
    async (args) => {
      const input = {
        kind: args.kind as EpisodicGroupKind,
        title: args.title,
        description: args.description,
        member_engram_ids: args.member_engram_ids,
        parent_group_id: args.parent_group_id,
        time_range: args.time_range,
        source_provenance: args.source_provenance as SourceProvenance,
        base: args.base,
      };
      return ok(args.basic ? await connectome.episodic_group.addBasic(input) : await connectome.episodic_group.add(input));
    },
  );

  server.registerTool(
    'connectome_episodic_group_walk_up',
    {
      description: 'Walk Conway hierarchy upward from a leaf episodic.',
      inputSchema: { episodic_id: z.string() },
    },
    async ({ episodic_id }) => ok(connectome.episodic_group.walkUp(episodic_id)),
  );

  server.registerTool(
    'connectome_episodic_group_walk_down',
    {
      description: 'Walk Conway hierarchy downward from a higher-tier group.',
      inputSchema: { group_id: z.string() },
    },
    async ({ group_id }) => ok(connectome.episodic_group.walkDown(group_id)),
  );

  server.registerTool(
    'connectome_episodic_group_by_kind',
    {
      description: 'List EpisodicGroup engrams by Conway tier.',
      inputSchema: {
        kind: z.enum(['general_event', 'lifetime_period', 'theme', 'life_story']),
        limit: z.number().int().optional(),
      },
    },
    async ({ kind, limit }) => ok(connectome.episodic_group.byKind(kind as EpisodicGroupKind, limit)),
  );

  server.registerTool(
    'connectome_episodic_group_add_episodic_member',
    {
      description: 'Add a leaf episodic to a Conway group (AGGREGATES_INTO edge).',
      inputSchema: { group_id: z.string(), episodic_id: z.string(), strength: z.number().optional() },
    },
    async ({ group_id, episodic_id, strength }) => {
      connectome.episodic_group.addEpisodicMember(group_id, episodic_id, strength ?? 1.0);
      return ok({ ok: true });
    },
  );

  server.registerTool(
    'connectome_episodic_group_add_group_member',
    {
      description: 'Add a child Conway group to a parent (GROUP_AGGREGATES_INTO edge).',
      inputSchema: { parent_id: z.string(), child_id: z.string(), strength: z.number().optional() },
    },
    async ({ parent_id, child_id, strength }) => {
      connectome.episodic_group.addGroupMember(parent_id, child_id, strength ?? 1.0);
      return ok({ ok: true });
    },
  );
}

// ─── Semantic ─────────────────────────────────────────────────────────────

function registerSemanticTools(server: McpServer, connectome: Connectome): void {
  server.registerTool(
    'connectome_semantic_add',
    {
      description: 'Add a Semantic Engram (Tulving 1972 + Renoult 2012/2016 Personal Semantics).',
      inputSchema: {
        subject: z.string(),
        predicate: z.string(),
        object: z.string(),
        subtype: z.enum(['general', 'conceptual_self', 'autobiographical_fact', 'repeated_personal_event']),
        valid_from: z.number().int().optional(),
        valid_to: z.number().int().optional(),
        expired_at: z.number().int().optional(),
        valid_until: z.number().int().optional(),
        assertion_confidence: z.number().min(0).max(1).optional(),
        sources: z.array(z.string()).optional(),
        source_provenance: sourceProvenance,
        base: baseOverrides.optional(),
        basic: z.boolean().optional(),
      },
    },
    async (args) => {
      const result = args.basic
        ? await connectome.semantic.addBasic(
            args.subject,
            args.predicate,
            args.object,
            args.subtype as SemanticSubtype,
            args.source_provenance as SourceProvenance,
          )
        : await connectome.semantic.add({
            subject: args.subject,
            predicate: args.predicate,
            object: args.object,
            subtype: args.subtype as SemanticSubtype,
            valid_from: args.valid_from,
            valid_to: args.valid_to,
            expired_at: args.expired_at,
            valid_until: args.valid_until,
            assertion_confidence: args.assertion_confidence,
            sources: args.sources,
            source_provenance: args.source_provenance as SourceProvenance,
            base: args.base,
          });
      return ok(result);
    },
  );

  server.registerTool(
    'connectome_semantic_search',
    {
      description: 'KNN search over Semantic engrams via bge-m3. Quarantined engrams are excluded by default.',
      inputSchema: {
        query: z.string(),
        k: z.number().int().min(1).max(100).optional(),
        include_quarantine: z.boolean().optional().describe('Include quarantined engrams (admin use only; default false)'),
      },
    },
    async ({ query, k, include_quarantine }) => {
      let results: Array<{ engram: { tags?: string[] }; distance: number | null }>;
      let notReady: Error | null = null;
      try {
        results = await connectome.semantic.search(query, k ?? 10);
      } catch (err) {
        if (!isEmbeddingNotReady(err)) throw err;
        notReady = err;
        results = lexicalHits(connectome, query, k ?? 10, isSemantic);
      }
      const filtered = include_quarantine ? results : results.filter((r) => !r.engram.tags?.includes('quarantine') && !r.engram.tags?.includes('quarantine:rejected'));
      return notReady ? lexicalOnly(filtered, connectome, 'embedding_not_ready', notReady.message) : ok(filtered);
    },
  );

  server.registerTool(
    'connectome_semantic_traverse',
    {
      description: 'Spreading activation from a seed Semantic via Kuzu (Collins & Loftus 1975).',
      inputSchema: {
        seed_id: z.string(),
        hops: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
        falloff: z.number().optional(),
      },
    },
    async ({ seed_id, hops, falloff }) =>
      ok(connectome.semantic.traverse(seed_id, (hops ?? 2) as 1 | 2 | 3, falloff ?? 0.5)),
  );

  server.registerTool(
    'connectome_semantic_by_subtype',
    {
      description: 'Filter Semantic engrams by Renoult subtype.',
      inputSchema: {
        subtype: z.enum(['general', 'conceptual_self', 'autobiographical_fact', 'repeated_personal_event']),
        limit: z.number().int().optional(),
      },
    },
    async ({ subtype, limit }) => ok(connectome.semantic.bySubtype(subtype as SemanticSubtype, limit)),
  );

  server.registerTool(
    'connectome_semantic_valid_at',
    {
      description: 'Bi-temporal: Semantic engrams valid at the given moment.',
      inputSchema: { timestamp: z.number().int(), limit: z.number().int().optional() },
    },
    async ({ timestamp, limit }) => ok(connectome.semantic.validAt(timestamp, limit)),
  );

  server.registerTool(
    'connectome_semantic_supersede',
    {
      description: 'Supersede a prior Semantic with a new version (sets valid_to + writes successor).',
      inputSchema: {
        prior_id: z.string(),
        subject: z.string(),
        predicate: z.string(),
        object: z.string(),
        subtype: z.enum(['general', 'conceptual_self', 'autobiographical_fact', 'repeated_personal_event']),
        assertion_confidence: z.number().min(0).max(1).optional(),
        sources: z.array(z.string()).optional(),
        source_provenance: sourceProvenance,
      },
    },
    async (args) =>
      ok(
        await connectome.semantic.supersede(args.prior_id, {
          subject: args.subject,
          predicate: args.predicate,
          object: args.object,
          subtype: args.subtype as SemanticSubtype,
          assertion_confidence: args.assertion_confidence,
          sources: args.sources,
          source_provenance: args.source_provenance as SourceProvenance,
        }),
      ),
  );
}

// ─── Implicit ─────────────────────────────────────────────────────────────

function registerImplicitTools(server: McpServer, connectome: Connectome): void {
  server.registerTool(
    'connectome_implicit_add',
    {
      description: 'Add an Implicit Engram (Squire 1986 nondeclarative taxonomy).',
      inputSchema: {
        subtype: z.enum(['procedural', 'priming', 'conditioning', 'habituation']),
        trigger_pattern: z.string(),
        action: z.string(),
        learning_source: z.string(),
        weight: z.number().min(0).max(1).optional(),
        source_provenance: sourceProvenance,
        base: baseOverrides.optional(),
        basic: z.boolean().optional(),
      },
    },
    async (args) => {
      const input = {
        subtype: args.subtype as ImplicitSubtype,
        trigger_pattern: args.trigger_pattern,
        action: args.action,
        learning_source: args.learning_source,
        weight: args.weight,
        source_provenance: args.source_provenance as SourceProvenance,
        base: args.base,
      };
      return ok(args.basic
        ? await connectome.implicit.addBasic(
            args.subtype as ImplicitSubtype,
            args.trigger_pattern,
            args.action,
            args.learning_source,
            args.source_provenance as SourceProvenance,
          )
        : await connectome.implicit.add(input));
    },
  );

  server.registerTool(
    'connectome_implicit_find_by_trigger',
    {
      description: 'Substring match on trigger_pattern.',
      inputSchema: { substring: z.string(), limit: z.number().int().optional() },
    },
    async ({ substring, limit }) => ok(connectome.implicit.findByTrigger(substring, limit)),
  );

  server.registerTool(
    'connectome_implicit_apply_to_context',
    {
      description: 'Token-overlap match — return ranked Implicit hits whose triggers fire for the context.',
      inputSchema: { context: z.string(), min_score: z.number().min(0).max(1).optional() },
    },
    async ({ context, min_score }) => ok(connectome.implicit.applyToContext(context, min_score)),
  );

  server.registerTool(
    'connectome_implicit_by_subtype',
    {
      description: 'Filter Implicit engrams by Squire subtype.',
      inputSchema: {
        subtype: z.enum(['procedural', 'priming', 'conditioning', 'habituation']),
        limit: z.number().int().optional(),
      },
    },
    async ({ subtype, limit }) => ok(connectome.implicit.bySubtype(subtype as ImplicitSubtype, limit)),
  );
}

// ─── Working ──────────────────────────────────────────────────────────────

function registerWorkingTools(server: McpServer, connectome: Connectome): void {
  server.registerTool(
    'connectome_working_add',
    {
      description: 'Add a Working Engram (Cowan-bounded; Baddeley & Hitch 1974). `basic=true` for cheap-write.',
      inputSchema: {
        session_id: z.string(),
        content: z.string(),
        consolidation_score: z.number().min(0).max(1).optional(),
        expires_at: z.number().int().optional(),
        binding_refs: z.array(z.string()).optional(),
        source_provenance: sourceProvenance,
        base: baseOverrides.optional(),
        basic: z.boolean().optional(),
      },
    },
    async (args) => {
      if (args.basic) {
        return ok(await connectome.working.addBasic(args.session_id, args.content, args.source_provenance as SourceProvenance));
      }
      return ok(
        await connectome.working.add({
          session_id: args.session_id,
          content: args.content,
          consolidation_score: args.consolidation_score,
          expires_at: args.expires_at,
          binding_refs: args.binding_refs,
          source_provenance: args.source_provenance as SourceProvenance,
          base: args.base,
        }),
      );
    },
  );

  server.registerTool(
    'connectome_working_find_in_session',
    {
      description: 'Active Working engrams in a session, sorted by activation_strength desc.',
      inputSchema: { session_id: z.string(), limit: z.number().int().optional() },
    },
    async ({ session_id, limit }) => ok(connectome.working.findInSession(session_id, limit)),
  );

  server.registerTool(
    'connectome_working_prune',
    {
      description: 'Drop expired Working engrams (optionally scoped to a session).',
      inputSchema: { session_id: z.string().optional(), as_of: z.number().int().optional() },
    },
    async ({ session_id, as_of }) => ok({ removed: connectome.working.prune(session_id, as_of) }),
  );

  server.registerTool(
    'connectome_working_bind',
    {
      description: 'Append IDs to a Working engram\'s binding_refs (Episodic Buffer multimodal binding).',
      inputSchema: { working_id: z.string(), refs: z.array(z.string()) },
    },
    async ({ working_id, refs }) => ok(await connectome.working.bind(working_id, refs)),
  );
}

// ─── Prospective ──────────────────────────────────────────────────────────

function registerProspectiveTools(server: McpServer, connectome: Connectome): void {
  server.registerTool(
    'connectome_prospective_add',
    {
      description: 'Add a Prospective Engram (Einstein & McDaniel future-intention).',
      inputSchema: {
        trigger_pattern: z.string(),
        trigger_kind: z.enum(['temporal', 'event']),
        intended_action: z.string(),
        completion_criteria: z.string(),
        trigger_time: z.number().int().optional(),
        trigger_context: z.string().optional(),
        completion_status: z.enum(['pending', 'triggered', 'completed', 'expired', 'cancelled']).optional(),
        source_provenance: sourceProvenance,
        base: baseOverrides.optional(),
        basic: z.boolean().optional(),
      },
    },
    async (args) => {
      const input = {
        trigger_pattern: args.trigger_pattern,
        trigger_kind: args.trigger_kind as TriggerKind,
        intended_action: args.intended_action,
        completion_criteria: args.completion_criteria,
        trigger_time: args.trigger_time,
        trigger_context: args.trigger_context,
        completion_status: args.completion_status as ProspectiveStatus | undefined,
        source_provenance: args.source_provenance as SourceProvenance,
        base: args.base,
      };
      return ok(args.basic ? await connectome.prospective.addBasic(input) : await connectome.prospective.add(input));
    },
  );

  server.registerTool(
    'connectome_prospective_check',
    {
      description: 'Return Prospective engrams whose triggers fire for the given context + time.',
      inputSchema: { context: z.string(), current_time: z.number().int().optional() },
    },
    async ({ context, current_time }) => ok(connectome.prospective.check(context, current_time)),
  );

  server.registerTool(
    'connectome_prospective_surface',
    {
      description: 'Overdue + due-soon temporal-trigger Prospectives.',
      inputSchema: {
        now: z.number().int().optional(),
        due_soon_window_ms: z.number().int().optional(),
      },
    },
    async ({ now, due_soon_window_ms }) => ok(connectome.prospective.surface(now, due_soon_window_ms)),
  );

  server.registerTool(
    'connectome_prospective_mark_status',
    {
      description: 'Update a Prospective\'s completion_status (pending → triggered → completed | expired | cancelled).',
      inputSchema: {
        prospective_id: z.string(),
        status: z.enum(['pending', 'triggered', 'completed', 'expired', 'cancelled']),
      },
    },
    async ({ prospective_id, status }) =>
      ok(await connectome.prospective.markStatus(prospective_id, status as ProspectiveStatus)),
  );
}

// ─── Composite + plasticity ───────────────────────────────────────────────

function registerCompositeTools(server: McpServer, connectome: Connectome): void {
  server.registerTool(
    'connectome_retrieve',
    {
      description: 'Composite cross-type retrieval. Runs the full plasticity + decay + scoring pipeline. Quarantined engrams are excluded by default.',
      inputSchema: {
        text: z.string().optional(),
        engramId: z.string().optional(),
        types: z.array(z.enum(ENGRAM_TYPES as unknown as [EngramType, ...EngramType[]])).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        group_id: z.string().optional(),
        namespace: z.string().optional(),
        source: z.string().optional(),
        facet: z.string().optional(),
        topic: z.string().optional(),
        asOf: z.number().int().optional(),
        mood: z.object({ polarity: z.number().min(-1).max(1), intensity: z.number().min(0).max(1) }).optional(),
        session_id: z.string().optional(),
        include_quarantine: z.boolean().optional().describe('Include quarantined engrams (admin use only; default false)'),
      },
    },
    async ({ include_quarantine, ...args }) => {
      const diag = RetrievalEngine.newDiagnostics();
      const results = await connectome.retrieve(args as any, diag);
      const filtered = include_quarantine ? results : results.filter((e) => !e.engram.tags?.includes('quarantine') && !e.engram.tags?.includes('quarantine:rejected'));
      if (diag.vectorSearch === 'not_ready' || diag.vectorSearch === 'embed_failed') {
        return lexicalOnly(
          filtered,
          connectome,
          diag.vectorSearch === 'not_ready' ? 'embedding_not_ready' : 'embed_failed',
          diag.vectorSearchError,
        );
      }
      return ok(filtered);
    },
  );

  server.registerTool(
    'connectome_prefetch',
    {
      description: 'Predictive coding: pre-activated engrams predicted for `context`.',
      inputSchema: { context: z.string(), top_n: z.number().int().min(1).max(50).optional() },
    },
    async ({ context, top_n }) => ok(connectome.prefetch(context, top_n ?? 10)),
  );

  server.registerTool(
    'connectome_update',
    {
      description: 'Reconsolidation update: in-window updates create a new versioned engram with parent_id audit linkage.',
      inputSchema: {
        prior_id: z.string(),
        content_overrides: z.record(z.string(), z.unknown()),
        force_audit_linkage: z.boolean().optional(),
        skip_embedding: z.boolean().optional(),
      },
    },
    async ({ prior_id, content_overrides, force_audit_linkage, skip_embedding }) =>
      ok(
        await connectome.update(prior_id, content_overrides as any, {
          forceAuditLinkage: force_audit_linkage,
          skipEmbedding: skip_embedding,
        }),
      ),
  );

  server.registerTool(
    'connectome_history',
    {
      description: 'Walk an engram\'s parent_id audit chain back to root.',
      inputSchema: { engram_id: z.string() },
    },
    async ({ engram_id }) => ok(connectome.history(engram_id)),
  );

  server.registerTool(
    'connectome_feedback',
    {
      description: 'Apply a downstream PASS/FAIL outcome to engrams in the eligibility window. Closes autonomy ↔ memory loop.',
      inputSchema: {
        outcome: z.enum(['pass', 'fail']),
        engram_refs: z.array(z.string()).optional(),
        delta: z.number().optional(),
        edge_delta: z.number().optional(),
        min_trace: z.number().optional(),
      },
    },
    async ({ outcome, engram_refs, delta, edge_delta, min_trace }) =>
      ok(connectome.feedback(outcome, engram_refs, { delta, edgeDelta: edge_delta, minTrace: min_trace })),
  );

  server.registerTool(
    'connectome_decay',
    {
      description: 'Run use-dependent decay across all engrams (run nightly from a scheduler).',
      inputSchema: {
        types: z.array(z.enum(ENGRAM_TYPES as unknown as [EngramType, ...EngramType[]])).optional(),
        dry_run: z.boolean().optional(),
        now: z.number().int().optional(),
      },
    },
    async ({ types, dry_run, now }) =>
      ok(connectome.decay({ types, dryRun: dry_run, now })),
  );

  server.registerTool(
    'connectome_decay_traces',
    {
      description: 'Decay all eligibility traces by the half-life rule (periodic task).',
      inputSchema: { trace_half_life_ms: z.number().int().optional(), now: z.number().int().optional() },
    },
    async ({ trace_half_life_ms, now }) =>
      ok(connectome.decayTraces({ traceHalfLifeMs: trace_half_life_ms, now })),
  );
}

// ─── Spaced-rep data layer (consumed by ) ─────────────────────────────

function registerReviewTools(server: McpServer, connectome: Connectome): void {
  server.registerTool(
    'connectome_review_due',
    {
      description: 'Engrams whose review is due as of `now`.',
      inputSchema: { now: z.number().int().optional(), limit: z.number().int().optional() },
    },
    async ({ now, limit }) => ok(connectome.review.due(now, limit)),
  );

  server.registerTool(
    'connectome_review_update',
    {
      description: 'Apply a review (SM-2 / FSRS / Leitner) to an engram.',
      inputSchema: {
        engram_id: z.string(),
        difficulty: z.enum(['again', 'hard', 'good', 'easy']),
      },
    },
    async ({ engram_id, difficulty }) => ok(await connectome.review.update(engram_id, difficulty as ReviewDifficulty)),
  );

  server.registerTool(
    'connectome_review_stats',
    {
      description: 'Spaced-rep stats: total enrolled, due-now, by algorithm.',
      inputSchema: { now: z.number().int().optional() },
    },
    async ({ now }) => ok(connectome.review.stats(now)),
  );

  server.registerTool(
    'connectome_review_enrol',
    {
      description: 'Enrol an engram into the spaced-rep schedule.',
      inputSchema: {
        engram_id: z.string(),
        algorithm: z.enum(['sm2', 'fsrs', 'leitner']).optional(),
      },
    },
    async ({ engram_id, algorithm }) => ok(await connectome.review.enrol(engram_id, algorithm as ReviewAlgorithm | undefined)),
  );
}

// ─── Cross-type transitions ───────────────────────────────────────────────

function registerTransitionTools(server: McpServer, connectome: Connectome): void {
  server.registerTool(
    'connectome_consolidate',
    {
      description: 'Episodic→Semantic consolidation: cluster recent events and summarize them into facts (run nightly from a scheduler).',
      inputSchema: {
        window_days: z.number().int().optional(),
        cluster_threshold: z.number().optional(),
        min_cluster_size: z.number().int().optional(),
        max_clusters: z.number().int().optional(),
        skip_llm: z.boolean().optional(),
        now: z.number().int().optional(),
      },
    },
    async (args) =>
      ok(
        await connectome.consolidate({
          windowDays: args.window_days,
          clusterThreshold: args.cluster_threshold,
          minClusterSize: args.min_cluster_size,
          maxClusters: args.max_clusters,
          skipLlm: args.skip_llm,
          now: args.now,
        }),
      ),
  );

  server.registerTool(
    'connectome_automatize',
    {
      description: 'Sem→Implicit automatization (Schneider & Shiffrin 1977).',
      inputSchema: {
        access_threshold: z.number().int().optional(),
        max_per_run: z.number().int().optional(),
      },
    },
    async ({ access_threshold, max_per_run }) =>
      ok(await connectome.automatize({ accessThreshold: access_threshold, maxPerRun: max_per_run })),
  );

  server.registerTool(
    'connectome_surface_implicit',
    {
      description: 'Surface high-firing Implicits as Episodic reflections.',
      inputSchema: {
        firing_threshold: z.number().int().optional(),
        cooldown_days: z.number().int().optional(),
        max_per_run: z.number().int().optional(),
      },
    },
    async ({ firing_threshold, cooldown_days, max_per_run }) =>
      ok(
        await connectome.surfaceImplicit({
          firingThreshold: firing_threshold,
          cooldownDays: cooldown_days,
          maxPerRun: max_per_run,
        }),
      ),
  );

  server.registerTool(
    'connectome_aggregate_leaves',
    {
      description: 'Conway: aggregate orphan leaf episodics into general_event groups.',
      inputSchema: {
        lookback_days: z.number().int().optional(),
        bin_window_hours: z.number().int().optional(),
        cluster_threshold: z.number().optional(),
        min_cluster_size: z.number().int().optional(),
      },
    },
    async (args) =>
      ok(
        await connectome.aggregateLeaves({
          lookbackDays: args.lookback_days,
          binWindowHours: args.bin_window_hours,
          clusterThreshold: args.cluster_threshold,
          minClusterSize: args.min_cluster_size,
        }),
      ),
  );

  server.registerTool(
    'connectome_aggregate_tier',
    {
      description: 'Conway: aggregate one tier into the next (general_event → lifetime_period → theme → life_story).',
      inputSchema: {
        from_kind: z.enum(['general_event', 'lifetime_period', 'theme']),
        to_kind: z.enum(['lifetime_period', 'theme', 'life_story']),
        lookback_days: z.number().int().optional(),
      },
    },
    async ({ from_kind, to_kind, lookback_days }) =>
      ok(await connectome.aggregateTier(from_kind as any, to_kind as any, { lookbackDays: lookback_days })),
  );

  server.registerTool(
    'connectome_complete_prospective',
    {
      description: 'Mark a Prospective completed + emit Episodic record (Einstein & McDaniel completion).',
      inputSchema: {
        prospective_id: z.string(),
        outcome_description: z.string(),
        completed_at: z.number().int().optional(),
        parent_group_id: z.string().optional(),
      },
    },
    async ({ prospective_id, outcome_description, completed_at, parent_group_id }) =>
      ok(
        await connectome.completeProspective({
          prospectiveId: prospective_id,
          outcomeDescription: outcome_description,
          completedAt: completed_at,
          parent_group_id,
        }),
      ),
  );

  server.registerTool(
    'connectome_cell_assembly',
    {
      description: 'Daily PageRank centrality + reverberatory persistence.',
      inputSchema: {
        damping: z.number().optional(),
        iterations: z.number().int().optional(),
        top_n: z.number().int().optional(),
        reverberatory_extension_ms: z.number().int().optional(),
      },
    },
    async ({ damping, iterations, top_n, reverberatory_extension_ms }) =>
      ok(
        await connectome.cellAssembly({
          damping,
          iterations,
          topN: top_n,
          reverberatoryExtensionMs: reverberatory_extension_ms,
        }),
      ),
  );

  server.registerTool(
    'connectome_community_detect',
    {
      description:
        'Daily Louvain community detection over the Kuzu RELATED graph. ' +
        'Writes community_id back into SQLite engram metadata for each SemanticEngram. ' +
        'Runs entirely in-process (querySync only — Bun+Kuzu async segfaults). ' +
        'Safe to run while the Connectome service is up (single-writer SQLite path).',
      inputSchema: {
        max_iterations: z.number().int().optional(),
        resolution: z.number().optional(),
      },
    },
    async ({ max_iterations, resolution }) =>
      ok(
        await connectome.detectCommunities({
          maxIterations: max_iterations,
          resolution,
        }),
      ),
  );

  server.registerTool(
    'connectome_cognitive_map_recompute',
    {
      description:
        'Daily UMAP locus recompute over all engrams that have a bge-m3 embedding. ' +
        'Persists per-engram (x,y) loci into the SQLite locus column for the cognitive atlas. ' +
        'Idempotent — re-running overwrites existing loci safely. ' +
        'Suppressed when CONNECTOME_COGNITIVE_MAP_SCHEDULE=off (returns suppressed:true). ' +
        'Use dry_run:true to count engrams without running UMAP.',
      inputSchema: {
        dry_run: z.boolean().optional(),
      },
    },
    async ({ dry_run }) =>
      ok(
        await connectome.recomputeCognitiveMap({
          dryRun: dry_run,
        }),
      ),
  );

  // ── Step 1: Batch-embed unembedded recent engrams ─────────────────────
  //
  // Gated by CONNECTOME_EMBED_SCHEDULE (default: 'off').
  // Processes episodic + semantic engrams written in the last `lookback_hours`
  // that have no embedding yet.  Each embedElm call writes the vector into
  // SQLite so it becomes visible to cosine-search and the consolidation pass.
  //
  // Cost: one Ollama bge-m3 embed call per unembedded engram; pure local GPU
  // cost, no LLM tokens.  Risk: none (write-once, idempotent; existing
  // embeddings are skipped).
  server.registerTool(
    'connectome_batch_embed_recent',
    {
      description:
        'Graph-enrichment pipeline Step 1. ' +
        'Embeds recent episodic + semantic engrams that have no bge-m3 vector yet, ' +
        'making them visible to cosine-similarity search and the consolidation pass. ' +
        'Idempotent — engrams that already have a vector are skipped. ' +
        'Gated by CONNECTOME_EMBED_SCHEDULE env flag (default: "off"). ' +
        'Returns { suppressed, scanned, embedded, errors }.',
      inputSchema: {
        lookback_hours: z.number().int().positive().optional(),
        batch_size: z.number().int().positive().optional(),
      },
    },
    async ({ lookback_hours, batch_size }) =>
      ok(await connectome.batchEmbedRecent({ lookbackHours: lookback_hours, batchSize: batch_size })),
  );

  // ── Step 3: Entity/Relation extraction over recently-ingested semantics ──
  //
  // Gated by CONNECTOME_EXTRACT_SCHEDULE (default: 'off').
  // Runs EntityRelationExtractor over SemanticEngrams written/promoted in the
  // last `lookback_hours`. Uses the registered GraphSchemaRegistry to discover
  // entity/edge kinds.  Each extracted node/edge is persisted via
  // Storage.writeEngram (nodes) and kuzu edge writes (edges).
  //
  // Cost: one Ollama qwen3:8b call per engram processed — potentially high.
  // Default batch_size=20 caps nightly cost at ~20 LLM calls.
  // Risk: LLM mutation of graph.  Flag default OFF deliberately.
  server.registerTool(
    'connectome_extract_recent',
    {
      description:
        'Graph-enrichment pipeline Step 3. ' +
        'Runs entity/relation extraction (EntityRelationExtractor) over recent ' +
        'SemanticEngrams, creating typed entity nodes and relationship edges in ' +
        'the Connectome graph. ' +
        'Gated by CONNECTOME_EXTRACT_SCHEDULE env flag (default: "off"). ' +
        'batch_size caps LLM calls per run (default 20). ' +
        'Returns { suppressed, scanned, extracted, nodes, edges, errors }.',
      inputSchema: {
        lookback_hours: z.number().int().positive().optional(),
        batch_size: z.number().int().positive().optional(),
        context_label: z.string().optional(),
      },
    },
    async ({ lookback_hours, batch_size, context_label }) =>
      ok(
        await connectome.extractRecent({
          lookbackHours: lookback_hours,
          batchSize: batch_size,
          contextLabel: context_label,
        }),
      ),
  );

  // ── Kill-switch: purge a bad extraction run by run-id ──────────────────
  server.registerTool(
    'connectome_purge_extraction_run',
    {
      description:
        'Roll back a bad extraction run by run-id. ' +
        'Purges all entity nodes and relationship edges tagged with the given run_id. ' +
        'The run_id is returned by connectome_extract_recent in its result. ' +
        'Currently removes in-memory items; persistent graph purge requires the run_id ' +
        'to be indexed on the graph layer (future work). ' +
        'Safe to call; returns { purged: N } where N may be 0 if run has already been ' +
        'purged or never persisted.',
      inputSchema: { run_id: z.string() },
    },
    async ({ run_id }) => ok(connectome.purgeExtractionRun(run_id)),
  );
}

// ─── Integration: workspace / schema-meta / uncertainty ───────────────────

function registerIntegrationTools(server: McpServer, connectome: Connectome): void {
  server.registerTool(
    'connectome_workspace_open',
    {
      description: 'Open an Episodic Buffer workspace (creates a Working engram as the binding container).',
      inputSchema: {
        session_id: z.string(),
        description: z.string().optional(),
        initial_refs: z.array(z.string()).optional(),
        expires_at: z.number().int().optional(),
        source_provenance: sourceProvenance,
      },
    },
    async (args) => {
      const ws = await connectome.workspace({
        session_id: args.session_id,
        description: args.description,
        initialRefs: args.initial_refs,
        expires_at: args.expires_at,
        source_provenance: args.source_provenance as SourceProvenance,
      });
      return ok({ working_engram_id: ws.workingEngramId, session_id: ws.session_id });
    },
  );

  server.registerTool(
    'connectome_workspace_bind',
    {
      description: 'Append refs to a workspace.',
      inputSchema: { working_id: z.string(), refs: z.array(z.string()) },
    },
    async ({ working_id, refs }) => {
      const ws = connectome.workspaces.get(working_id);
      if (!ws) throw new Error(`workspace not found: ${working_id}`);
      return ok({ refs: await ws.bind(refs) });
    },
  );

  server.registerTool(
    'connectome_workspace_unbind',
    {
      description: 'Remove specific refs from a workspace.',
      inputSchema: { working_id: z.string(), refs: z.array(z.string()) },
    },
    async ({ working_id, refs }) => {
      const ws = connectome.workspaces.get(working_id);
      if (!ws) throw new Error(`workspace not found: ${working_id}`);
      return ok({ refs: await ws.unbind(refs) });
    },
  );

  server.registerTool(
    'connectome_workspace_snapshot',
    {
      description: 'Snapshot a workspace: resolved bound engrams.',
      inputSchema: { working_id: z.string() },
    },
    async ({ working_id }) => {
      const ws = connectome.workspaces.get(working_id);
      if (!ws) throw new Error(`workspace not found: ${working_id}`);
      return ok(await ws.snapshot());
    },
  );

  server.registerTool(
    'connectome_workspace_close',
    {
      description: 'Close a workspace (deletes the binding container Working engram).',
      inputSchema: { working_id: z.string() },
    },
    async ({ working_id }) => ok({ closed: await connectome.workspaces.close(working_id) }),
  );

  server.registerTool(
    'connectome_validate_schema_meta',
    {
      description: 'Validate a Semantic engram for the schema-meta single-layer rule.',
      inputSchema: { engram_id: z.string() },
    },
    async ({ engram_id }) => {
      const engram = connectome.storage.sqlite.get(engram_id);
      if (!engram || engram.type !== 'semantic') {
        throw new Error(`engram ${engram_id} is not a Semantic`);
      }
      return ok(connectome.validateSchemaMeta(engram as any));
    },
  );

  server.registerTool(
    'connectome_meta_children',
    {
      description: 'Schema-meta-engrams referencing a parent Semantic.',
      inputSchema: { parent_id: z.string(), limit: z.number().int().optional() },
    },
    async ({ parent_id, limit }) => ok(connectome.metaChildren(parent_id, limit)),
  );

  server.registerTool(
    'connectome_surface_uncertainty',
    {
      description: 'Free-energy reduction: high-uncertainty engrams to surface for review.',
      inputSchema: {
        threshold: z.number().min(0).max(1).optional(),
        limit: z.number().int().optional(),
        types: z.array(z.enum(ENGRAM_TYPES as unknown as [EngramType, ...EngramType[]])).optional(),
        group_id: z.string().optional(),
      },
    },
    async (args) =>
      ok(
        connectome.surfaceUncertainty({
          threshold: args.threshold,
          limit: args.limit,
          types: args.types,
          group_id: args.group_id,
        }),
      ),
  );
}

// ─── Semantic edge bootstrap (kNN RELATED-edge construction) ────────────────
//
// A large semantic graph can hold hundreds of thousands of nodes but only a
// handful of RELATED edges, so spreading-activation / PageRank / Louvain are degenerate. This async
// triplet seeds RELATED edges offline from the embeddings already in sqlite-vec
// (HippoRAG-style ANN synonym edges). Modeled EXACTLY on code_crosslink_backfill:
// daemon-side, chunked + throttled, single Kuzu writer (connectome.storage.kuzu.conn),
// idempotent (MERGE + RETURN count(r)), resumable (sorted seeds + start_offset).
//
// HEAVY: a full pass seeds every semantic engram. Run as a DELIBERATE one-off; it does NOT run automatically.
// The nightly lookback refresh is the "keep functional" path and is itself
// gated behind CONNECTOME_EDGE_REFRESH_SCHEDULE (default off).

function registerEdgeBootstrapTools(server: McpServer, connectome: Connectome): void {
  server.registerTool(
    'connectome_semantic_edge_bootstrap_async_start',
    {
      description:
        'Start a chunked+throttled kNN RELATED-edge bootstrap over SemanticEngram nodes. ' +
        'For each seed engram, finds its top-K nearest semantic neighbors (sqlite-vec) and ' +
        'MERGEs a RELATED{edge_type:"similarity"} edge for neighbors above a cosine floor. ' +
        'Idempotent (MERGE) and resumable (sorted seeds + start_offset). Uses the daemon\'s ' +
        'existing Kuzu connection (single-writer-safe). Returns a task_id immediately; poll ' +
        'connectome_semantic_edge_bootstrap_async_status. HEAVY — a full pass seeds every semantic engram; ' +
        'run as a deliberate one-off. Scope a run with seed_ids (allow-list) or start_offset/limit.',
      inputSchema: {
        k: z.number().int().min(1).max(50).optional()
          .describe('Nearest semantic neighbors per seed. Default 8.'),
        cosine_floor: z.number().min(-1).max(1).optional()
          .describe('Minimum TRUE cosine similarity to write an edge. Default 0.6.'),
        edge_type: z.string().optional()
          .describe('edge_type stored on RELATED edges. Default "similarity".'),
        chunk_size: z.number().int().min(1).max(5000).optional()
          .describe('Seeds processed per chunk before yielding the event loop. Default 200.'),
        start_offset: z.number().int().min(0).optional()
          .describe('Resume from this index into the sorted seed list. Default 0.'),
        limit: z.number().int().min(1).optional()
          .describe('Process at most this many seeds (for resumable batching). Default: all.'),
        seed_ids: z.array(z.string()).optional()
          .describe('Explicit seed allow-list. When set, ONLY these ids are processed as seeds.'),
        lookback_hours: z.number().int().min(1).optional()
          .describe('Scope to semantic engrams created within the last N hours (the nightly ' +
            'bounded-refresh path). Ignored when seed_ids is set. Default: unset (full corpus).'),
        lookback_limit: z.number().int().min(1).optional()
          .describe('Max recent seeds when lookback_hours is used. Default 2000.'),
      },
    },
    async (args: {
      k?: number;
      cosine_floor?: number;
      edge_type?: string;
      chunk_size?: number;
      start_offset?: number;
      limit?: number;
      seed_ids?: string[];
      lookback_hours?: number;
      lookback_limit?: number;
    }) => {
      const k = args.k ?? 8;
      const cosineFloor = args.cosine_floor ?? 0.6;
      const edgeType = args.edge_type ?? 'similarity';
      const chunkSize = args.chunk_size ?? 200;
      const startOffset = args.start_offset ?? 0;
      const limit = args.limit ?? null;
      const throttleMs = readEdgeBootstrapThrottleMs();
      const taskId = randomUUID();

      const taskState: EdgeBootstrapTaskState = {
        taskId,
        status: 'running',
        seedsTotal: 0,
        seedsProcessed: 0,
        edgesWritten: 0,
        mergesSkipped: 0,
        belowFloor: 0,
        k,
        cosineFloor,
        chunkSize,
        throttleMs,
        startOffset,
        errors: [],
        startedAt: new Date().toISOString(),
        completedAt: null,
        errorMessage: null,
      };
      edgeBootstrapTaskStore.set(taskId, taskState);

      const sqlite = connectome.storage.sqlite;
      const conn = connectome.storage.kuzu.conn;

      // Fire-and-forget — non-blocking.
      void runEdgeBootstrap(
        {
          // The runner issues single Cypher statements. Rows are read and the
          // QueryResult closed here, so no result pins the buffer pool (#112).
          kuzuQuerySync: (cypher: string) => {
            const rows = queryRows(conn, cypher);
            return { getAllSync: () => rows };
          },
          getEmbedding: (id: string) => sqlite.getEmbedding(id),
          knn: (vec: Float32Array, kk: number) => sqlite.knn(vec, kk),
          getAllEmbeddingIds: () => sqlite.getAllEmbeddingIds(),
          recentSemanticIds: (cutoffMs: number, lim: number) =>
            (sqlite.db
              .prepare(
                `SELECT id FROM engrams
                 WHERE type = 'semantic' AND created_at >= $cutoff
                 ORDER BY created_at LIMIT $limit`,
              )
              .all({ $cutoff: cutoffMs, $limit: lim }) as Array<{ id: string }>)
              .map((r) => r.id),
        },
        taskState,
        {
          k,
          cosineFloor,
          edgeType,
          startOffset,
          limit,
          seedIds: args.seed_ids,
          lookbackHours: args.lookback_hours,
          lookbackLimit: args.lookback_limit,
        },
      ).catch((err: unknown) => {
        taskState.status = 'failed';
        taskState.errorMessage = (err as Error).message;
        taskState.completedAt = new Date().toISOString();
      });

      return ok({
        task_id: taskId,
        status: 'running',
        message:
          'Semantic edge bootstrap started. Poll connectome_semantic_edge_bootstrap_async_status with task_id.',
        k,
        cosine_floor: cosineFloor,
        edge_type: edgeType,
        chunk_size: chunkSize,
        throttle_ms: throttleMs,
        start_offset: startOffset,
        limit,
        scoped: Array.isArray(args.seed_ids) && args.seed_ids.length > 0,
      });
    },
  );

  server.registerTool(
    'connectome_semantic_edge_bootstrap_async_status',
    {
      description:
        'Poll a running connectome_semantic_edge_bootstrap task. Returns progress counters ' +
        'and status ("running" | "completed" | "failed").',
      inputSchema: { task_id: z.string() },
    },
    async ({ task_id }: { task_id: string }) => {
      const s = edgeBootstrapTaskStore.get(task_id);
      if (!s) return ok({ error: 'task not found', task_id });
      return ok({
        task_id: s.taskId,
        status: s.status,
        seeds_processed: s.seedsProcessed,
        seeds_total: s.seedsTotal,
        edges_written: s.edgesWritten,
        merges_skipped: s.mergesSkipped,
        below_floor: s.belowFloor,
        k: s.k,
        cosine_floor: s.cosineFloor,
        chunk_size: s.chunkSize,
        throttle_ms: s.throttleMs,
        start_offset: s.startOffset,
        started_at: s.startedAt,
        completed_at: s.completedAt,
        error_message: s.errorMessage,
        error_count: s.errors.length,
        progress_pct: edgeBootstrapProgressPct(s.seedsProcessed, s.seedsTotal),
      });
    },
  );

  server.registerTool(
    'connectome_semantic_edge_bootstrap_async_results',
    {
      description:
        'Retrieve the final results of a completed connectome_semantic_edge_bootstrap task, ' +
        'including per-seed errors. Returns an error object if not found or still running.',
      inputSchema: { task_id: z.string() },
    },
    async ({ task_id }: { task_id: string }) => {
      const s = edgeBootstrapTaskStore.get(task_id);
      if (!s) return ok({ error: 'task not found', task_id });
      if (s.status === 'running') {
        return ok({
          error: 'task not completed',
          task_id,
          status: 'running',
          seeds_processed: s.seedsProcessed,
          seeds_total: s.seedsTotal,
          progress_pct: edgeBootstrapProgressPct(s.seedsProcessed, s.seedsTotal),
        });
      }
      return ok({
        task_id: s.taskId,
        status: s.status,
        seeds_processed: s.seedsProcessed,
        seeds_total: s.seedsTotal,
        edges_written: s.edgesWritten,
        merges_skipped: s.mergesSkipped,
        below_floor: s.belowFloor,
        k: s.k,
        cosine_floor: s.cosineFloor,
        chunk_size: s.chunkSize,
        throttle_ms: s.throttleMs,
        start_offset: s.startOffset,
        started_at: s.startedAt,
        completed_at: s.completedAt,
        error_message: s.errorMessage,
        error_count: s.errors.length,
        errors: s.errors,
        progress_pct: edgeBootstrapProgressPct(s.seedsProcessed, s.seedsTotal),
      });
    },
  );
}

// ─── Status / stats ───────────────────────────────────────────────────────

function registerStatusTools(server: McpServer, connectome: Connectome): void {
  server.registerTool(
    'connectome_status',
    {
      description: 'Health snapshot: vector index, engram count, embedding model and warm-up state, SQLite WAL size.',
      inputSchema: {},
    },
    async () =>
      ok({
        ok: true,
        vector_index_loaded: connectome.storage.sqlite.isVectorReady(),
        engram_count: connectome.storage.sqlite.count(),
        embedding_model: connectome.storage.embedding.model,
        embedding_mode: connectome.storage.embeddingMode,
        embedding_warmup: connectome.storage.embeddingWarmupStatus(),
        pattern_separation_threshold: connectome.storage.patternSeparationThreshold,
        wal: connectome.storage.walStatus(),
      }),
  );

  server.registerTool(
    'connectome_stats',
    {
      description: 'Per-type engram counts + uncertainty/review aggregates.',
      inputSchema: {},
    },
    async () => {
      const perType: Record<string, number> = {};
      for (const t of ENGRAM_TYPES) perType[t] = connectome.storage.sqlite.countByType(t);
      return ok({
        engrams_by_type: perType,
        review: connectome.review.stats(),
        uncertainty: connectome.uncertaintySurfacer.stats(),
      });
    },
  );

  server.registerTool(
    'connectome_ingestion_counts',
    {
      description:
        'Read-only: engrams written after `since_ms` (Unix ms), grouped by ' +
        'source_provenance.method. Used by the ingestion-health-canary to ' +
        'measure true per-pipeline activity without relying on the broken ' +
        'metadata.source filter path in connectome_retrieve.',
      inputSchema: {
        since_ms: z.number().int().describe('Unix timestamp in milliseconds — only engrams with created_at >= since_ms are counted.'),
      },
    },
    async ({ since_ms }) => {
      const rows = connectome.storage.sqlite.countByProvenanceMethodSince(since_ms);
      return ok({ since_ms, counts_by_method: rows });
    },
  );
}
