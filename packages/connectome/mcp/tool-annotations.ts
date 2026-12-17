/**
 * Canonical annotation classification table for every MCP tool Connectome registers.
 *
 * Rules (MCP spec §Tool annotations):
 *   readOnlyHint  — true  when the tool never mutates persistent state
 *   destructiveHint — true when the tool irreversibly deletes or corrupts data
 *   idempotentHint  — true when repeating the same call has the same net effect
 *   openWorldHint   — true when the tool fetches from external services / the internet
 *   title           — short, human-readable label shown in Claude's tool chooser
 *
 * Anthropic Claude-Code vendor key:
 *   _meta["anthropic/requiresUserInteraction"]: true
 *   Forces a user confirmation step even in auto/bypass permission mode.
 *   Applied to any tool whose side effects are truly irreversible.
 *
 * This module is imported by registerAllTools (tools.ts), createIdentityTools
 * (identity-tools.ts) and createProbeToolProvider (probe.ts). The annotation
 * coverage test (mcp.annotations.test.ts) verifies that every registered tool
 * has an entry here.
 */

import type { ToolAnnotations } from '@modelcontextprotocol/server';
import type { McpServer } from '@modelcontextprotocol/server';

/** Annotation payload attached to a single tool registration. */
export interface ToolAnnotationEntry {
  title?: string;
  annotations: ToolAnnotations;
  _meta?: Record<string, unknown>;
}

// ─── Delegate tool annotations (prefix-aware) ────────────────────────────────

/**
 * Returns annotation entries for the three delegate tools using the configured
 * tool name prefix (CONNECTOME_DELEGATE_TOOL_PREFIX, default "delegate").
 *
 * Called at module initialisation so TOOL_ANNOTATIONS is fully populated at
 * import time, whatever the prefix is.
 */
export function delegateAnnotations(prefix?: string): Record<string, ToolAnnotationEntry> {
  const raw = prefix ?? (typeof process !== 'undefined' ? process.env.CONNECTOME_DELEGATE_TOOL_PREFIX ?? '' : '');
  const p = raw.toLowerCase().replace(/[^a-z0-9_]/g, '') || 'delegate';
  return {
    [`${p}_start`]: {
      title: 'Start delegated job',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    [`${p}_status`]: {
      title: 'Delegated job status',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    [`${p}_result`]: {
      title: 'Delegated job result',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  };
}

// ─── Classification table ────────────────────────────────────────────────────

export const TOOL_ANNOTATIONS: Record<string, ToolAnnotationEntry> = {
  // ── Episodic ──────────────────────────────────────────────────────────────
  connectome_episodic_add: {
    title: 'Add Episodic memory',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  connectome_episodic_search: {
    title: 'Search Episodic memory',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_episodic_timeline: {
    title: 'Episodic timeline',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_episodic_recent: {
    title: 'Recent Episodics',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_episodic_by_parent_group: {
    title: 'Episodics by parent group',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // ── EpisodicGroup ─────────────────────────────────────────────────────────
  connectome_episodic_group_add: {
    title: 'Add EpisodicGroup',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  connectome_episodic_group_add_episodic_member: {
    title: 'Add episodic member to group',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_episodic_group_add_group_member: {
    title: 'Add group member to group',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_episodic_group_by_kind: {
    title: 'EpisodicGroups by kind',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_episodic_group_walk_down: {
    title: 'Walk group hierarchy down',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_episodic_group_walk_up: {
    title: 'Walk group hierarchy up',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // ── Semantic ──────────────────────────────────────────────────────────────
  connectome_semantic_add: {
    title: 'Add Semantic engram',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  connectome_semantic_search: {
    title: 'Search Semantic memory',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_semantic_by_subtype: {
    title: 'Semantics by subtype',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_semantic_supersede: {
    title: 'Supersede Semantic engram',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_semantic_traverse: {
    title: 'Traverse Semantic graph',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_semantic_valid_at: {
    title: 'Semantics valid at time',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_semantic_edge_bootstrap_async_start: {
    title: 'Bootstrap semantic edges (start)',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  connectome_semantic_edge_bootstrap_async_status: {
    title: 'Bootstrap semantic edges (status)',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_semantic_edge_bootstrap_async_results: {
    title: 'Bootstrap semantic edges (results)',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // ── Implicit ──────────────────────────────────────────────────────────────
  connectome_implicit_add: {
    title: 'Add Implicit memory',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  connectome_implicit_by_subtype: {
    title: 'Implicits by subtype',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_implicit_find_by_trigger: {
    title: 'Find Implicit by trigger',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_implicit_apply_to_context: {
    title: 'Apply Implicit to context',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // ── Working memory ────────────────────────────────────────────────────────
  connectome_working_add: {
    title: 'Add Working memory',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  connectome_working_find_in_session: {
    title: 'Find Working memory in session',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_working_bind: {
    title: 'Bind Working memory to workspace',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_working_prune: {
    title: 'Prune expired Working memory',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    _meta: { 'anthropic/requiresUserInteraction': true },
  },

  // ── Workspace ─────────────────────────────────────────────────────────────
  connectome_workspace_open: {
    title: 'Open Workspace',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_workspace_close: {
    title: 'Close Workspace',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_workspace_bind: {
    title: 'Bind engram to Workspace',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_workspace_unbind: {
    title: 'Unbind engram from Workspace',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_workspace_snapshot: {
    title: 'Workspace snapshot',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // ── Prospective ───────────────────────────────────────────────────────────
  connectome_prospective_add: {
    title: 'Add Prospective task',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  connectome_prospective_check: {
    title: 'Check Prospective tasks',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_prospective_surface: {
    title: 'Surface due Prospectives',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_prospective_mark_status: {
    title: 'Mark Prospective status',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  connectome_complete_prospective: {
    title: 'Complete Prospective task',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // ── Review ────────────────────────────────────────────────────────────────
  connectome_review_enrol: {
    title: 'Enrol engram in spaced-repetition',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_review_due: {
    title: 'List due reviews',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_review_update: {
    title: 'Update review record',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_review_stats: {
    title: 'Spaced-repetition statistics',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // ── Composite retrieval ───────────────────────────────────────────────────
  connectome_retrieve: {
    title: 'Retrieve memory',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_history: {
    title: 'Memory history',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_prefetch: {
    title: 'Prefetch context memories',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // ── Feedback ──────────────────────────────────────────────────────────────
  connectome_feedback: {
    title: 'Record memory feedback',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  connectome_update: {
    title: 'Update engram',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // ── Surface / uncertainty ─────────────────────────────────────────────────
  connectome_surface_implicit: {
    title: 'Surface implicit patterns',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_surface_uncertainty: {
    title: 'Surface uncertainties',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // ── Status / stats ────────────────────────────────────────────────────────
  connectome_status: {
    title: 'Connectome status',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_stats: {
    title: 'Connectome statistics',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_ingestion_counts: {
    title: 'Ingestion counts',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_meta_children: {
    title: 'Meta children of engram',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_validate_schema_meta: {
    title: 'Validate schema metadata',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // ── Maintenance ───────────────────────────────────────────────────────────
  connectome_decay: {
    title: 'Run memory decay',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_decay_traces: {
    title: 'Decay activation traces',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_batch_embed_recent: {
    title: 'Batch-embed recent engrams',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_automatize: {
    title: 'Run automatization pass',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_extract_recent: {
    title: 'Extract recent engrams',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  connectome_consolidate: {
    title: 'Consolidate memory',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // ── Graph / cognitive map ─────────────────────────────────────────────────
  connectome_aggregate_leaves: {
    title: 'Aggregate leaf engrams',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_aggregate_tier: {
    title: 'Aggregate tier',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_cell_assembly: {
    title: 'Build cell assembly',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_community_detect: {
    title: 'Detect communities',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_cognitive_map_recompute: {
    title: 'Recompute cognitive map',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // ── Destructive (irreversible) ────────────────────────────────────────────
  connectome_purge_extraction_run: {
    title: 'Purge extraction run',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    _meta: { 'anthropic/requiresUserInteraction': true },
  },

  // ── Identity / Remember / Quarantine ─────────────────────────────────────
  load_identity: {
    title: 'Load identity',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  remember: {
    title: 'Remember (write to identity)',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  hook_context: {
    title: 'Hook: context for a prompt',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  hook_capture: {
    title: 'Hook: capture a conversation checkpoint',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  hook_tool_event: {
    title: 'Hook: record a tool call for the self-improvement loops',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_quarantine_list: {
    title: 'List quarantined engrams',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_kuzu_checkpoint: {
    title: 'Checkpoint the graph WAL',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_quarantine_promote: {
    title: 'Promote quarantined engram',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  connectome_quarantine_reject: {
    title: 'Reject quarantined engram',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // ── Probe ─────────────────────────────────────────────────────────────────
  plugin_probe: {
    title: 'Plugin probe (diagnostic)',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },

  // ── Setup (setup-tools.ts; CONNECTOME_SETUP_TOOLS=on) ────────────────────
  setup_status: {
    title: 'Setup status',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // ── Gateway reads (phase 5.1) ─────────────────────────────────────────────
  vault_list: {
    title: 'List vault directory',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  vault_read: {
    title: 'Read vault file',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  vault_search: {
    title: 'Search vault',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  findings_list: {
    title: 'List findings',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  finding_read: {
    title: 'Read finding',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },

  // ── Gateway ops (phase 5.2) ───────────────────────────────────────────────
  vault_write: {
    title: 'Write vault file',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    _meta: { 'anthropic/requiresUserInteraction': true },
  },
  vault_move: {
    title: 'Move / rename vault file',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    _meta: { 'anthropic/requiresUserInteraction': true },
  },
  ops_run: {
    title: 'Queue autonomous job',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: { 'anthropic/requiresUserInteraction': true },
  },

  // ── Gateway delegate jobs (phase 5.3) ────────────────────────────────────
  // Entries keyed by the configured tool prefix (CONNECTOME_DELEGATE_TOOL_PREFIX,
  // default "delegate"). The autoAnnotate proxy looks up tools by exact name, so
  // the entries must match the prefix used at registration time.
  ...delegateAnnotations(),
};

// ─── Annotation-injecting proxy ───────────────────────────────────────────────

/**
 * Wraps an McpServer with a proxy that automatically injects annotations (title,
 * annotations, _meta) from TOOL_ANNOTATIONS when `registerTool` is called.
 *
 * TypeScript still sees the original McpServer type, so type inference for
 * callback arguments is preserved. The proxy is transparent to all other McpServer
 * methods.
 *
 * Usage: `const target = autoAnnotate(server, TOOL_ANNOTATIONS);`
 */
export function autoAnnotate(server: McpServer, annotations: Record<string, ToolAnnotationEntry>): McpServer {
  return new Proxy(server, {
    get(target, prop, receiver) {
      if (prop === 'registerTool') {
        return (name: string, config: Record<string, unknown>, cb: unknown) => {
          const ann = annotations[name];
          const enriched = ann
            ? {
                title: ann.title,
                ...config,
                annotations: { ...(config.annotations as object | undefined), ...ann.annotations },
                ...(ann._meta ? { _meta: { ...(config._meta as object | undefined), ...ann._meta } } : {}),
              }
            : config;
          return (target.registerTool as (...args: unknown[]) => unknown).call(target, name, enriched, cb);
        };
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}
