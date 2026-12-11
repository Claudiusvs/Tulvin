/**
 * OAuth scopes for the Connectome MCP endpoint, and the scope each tool needs.
 *
 *   identity:read   read the identity layer (load_identity, identity:// resources)
 *   memory:read     search and read memory
 *   memory:write    add to memory (remember, *_add, feedback, …)
 *   vault:read      read vault files and Batcave findings (gateway reads, phase 5.1)
 *   batcave:read    alias for vault:read sub-scope; both are required for Batcave finding reads
 *   delegate        dispatch jobs to Wayne Manor / Batcave (gateway delegate, phase 5.3)
 *   admin           maintenance: decay, backfills, purges, re-indexing, library management;
 *                   also required for Ops gateway tools (vault_write, vault_move, batcave_run)
 *
 * A tool that no rule names needs `admin`. Fail closed: a new tool is invisible
 * to app connectors until someone decides which scope it belongs to.
 */

export const SCOPES = ['identity:read', 'memory:read', 'memory:write', 'vault:read', 'batcave:read', 'delegate', 'admin'] as const;
export type Scope = (typeof SCOPES)[number];

export function isScope(s: string): s is Scope {
  return (SCOPES as readonly string[]).includes(s);
}

/** Parse a space-separated scope string, dropping unknown and duplicate values. */
export function parseScopes(raw: string | null | undefined): Scope[] {
  if (!raw) return [];
  const out: Scope[] = [];
  for (const s of raw.split(/\s+/)) if (isScope(s) && !out.includes(s)) out.push(s);
  return out;
}

export const SCOPE_DESCRIPTIONS: Record<Scope, string> = {
  'identity:read': 'Read your identity layer (Soma, persona, pinned memories, recent activity, lessons)',
  'memory:read': 'Search and read your memory',
  'memory:write': 'Add new memories',
  'vault:read': 'Read vault files and Batcave findings (read-only; confined to your vault root)',
  'batcave:read': 'Read Batcave findings (requires vault:read; confined to the findings directory)',
  delegate: 'Dispatch jobs to Wayne Manor / Batcave (creates async tasks)',
  admin: 'Run maintenance on your memory (decay, backfills, purges, library management); required for vault writes and Batcave run',
};

// Order matters: the first matching rule wins.
const RULES: Array<[RegExp, Scope]> = [
  // Identity
  [/^load_identity$/, 'identity:read'],
  [/^plugin_probe$/, 'identity:read'],

  // Writes
  [/^remember$/, 'memory:write'],
  [
    /^connectome_(episodic_add|episodic_group_add|episodic_group_add_episodic_member|episodic_group_add_group_member|semantic_add|semantic_supersede|implicit_add|prospective_add|prospective_mark_status|complete_prospective|working_add|working_bind|workspace_open|workspace_bind|workspace_unbind|workspace_close|feedback|update|review_enrol|review_update|surface_implicit)$/,
    'memory:write',
  ],

  // Quarantine management (admin only — Batcave/Bruce-side operations)
  [/^connectome_quarantine_(list|promote|reject)$/, 'admin'],

  // Gateway vault reads (phase 5.1)
  [/^vault_(search|read|list)$/, 'vault:read'],
  // Gateway Batcave reads (phase 5.1) — also require vault:read (enforced in tool impl)
  [/^batcave_finding_(read|list)$/, 'batcave:read'],
  [/^batcave_findings_list$/, 'batcave:read'],

  // Gateway ops — vault writes, batcave_run (phase 5.2); only on Ops profile
  [/^vault_(write|move)$/, 'admin'],
  [/^batcave_run$/, 'admin'],

  // Gateway upstream proxy (phase 5.2b) — unknown upstreams treated as admin
  // The proxy enforces its own tool-level scope; unknown ones default to admin below.

  // Gateway delegate — Wayne Manor jobs (phase 5.3)
  [/^alfred_(start|status|result)$/, 'delegate'],

  // Reads
  [
    /^connectome_(retrieve|prefetch|episodic_search|episodic_recent|episodic_timeline|episodic_by_parent_group|episodic_group_by_kind|episodic_group_walk_down|episodic_group_walk_up|semantic_search|semantic_by_subtype|semantic_traverse|semantic_valid_at|implicit_by_subtype|implicit_find_by_trigger|implicit_apply_to_context|surface_uncertainty|prospective_check|prospective_surface|history|meta_children|working_find_in_session|workspace_snapshot|review_due|review_stats|stats|status|ingestion_counts)$/,
    'memory:read',
  ],
  [/^cortex_(search|summarize|explore_graph)(_async_(start|status|results))?$/, 'memory:read'],
  [/^code_(search|explain|neighbors|path)$/, 'memory:read'],
  [/^myelin_(status|suggest)$/, 'memory:read'],
];

/** The scope a tool call needs. Unknown tools need `admin`. */
export function scopeForTool(name: string): Scope {
  for (const [re, scope] of RULES) if (re.test(name)) return scope;
  return 'admin';
}

/** The scope reading a resource needs. */
export function scopeForResource(uri: string): Scope {
  return uri.startsWith('identity://') ? 'identity:read' : 'admin';
}

/**
 * The scope a JSON-RPC message needs, or null when any valid token may send it
 * (initialize, list calls, ping, notifications, responses).
 */
export function scopeForRpc(message: unknown): Scope | null {
  if (!message || typeof message !== 'object') return null;
  const m = message as { method?: unknown; params?: { name?: unknown; uri?: unknown } };
  if (m.method === 'tools/call') return scopeForTool(String(m.params?.name ?? ''));
  if (m.method === 'resources/read') return scopeForResource(String(m.params?.uri ?? ''));
  return null;
}
