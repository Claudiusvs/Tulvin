/**
 * OAuth scopes for the Connectome MCP endpoint, and the scope each tool needs.
 *
 *   identity:read   read the identity layer (load_identity, identity:// resources)
 *   memory:read     search and read memory
 *   memory:write    add to memory (remember, *_add, feedback, …)
 *   vault:read      read vault files and autonomous-harness findings (gateway reads, phase 5.1)
 *   vault:write     create, overwrite and move vault notes (vault_write, vault_move); every
 *                   overwrite is snapshotted first and every write is audited
 *   findings:read   sub-scope for findings-directory reads; both vault:read and findings:read required
 *   tools           call the outside tools this server connects to (gateway proxy, phase 5.2b);
 *                   each proxied tool is `<upstream>__<tool>`, and the proxy may set a
 *                   stricter scope for an upstream or a single tool
 *   delegate        dispatch jobs to the delegate harness (gateway delegate, phase 5.3)
 *   admin           maintenance: decay, backfills, purges, re-indexing, library management,
 *                   ops_run. Never granted over the public listener (see config.ts).
 *
 * A tool that no rule names needs `admin`. Fail closed: a new tool is invisible
 * to app connectors until someone decides which scope it belongs to.
 */

export const SCOPES = ['identity:read', 'memory:read', 'memory:write', 'vault:read', 'vault:write', 'findings:read', 'tools', 'delegate', 'admin'] as const;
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
  'vault:read': 'Read vault files and autonomous-harness findings (read-only; confined to your vault root)',
  'vault:write': 'Create, edit and move notes in your vault (overwrites are snapshotted first; every write is logged)',
  'findings:read': 'Read autonomous-harness findings (requires vault:read; confined to the findings directory)',
  tools: 'Use the outside tools this server connects to (for example research tools it runs privately)',
  delegate: 'Dispatch jobs to the delegate harness (creates async tasks)',
  admin: 'Run maintenance on your memory (decay, backfills, purges, library management, job queue). Local network only',
};

// Order matters: the first matching rule wins.
const RULES: Array<[RegExp, Scope]> = [
  // Identity
  [/^load_identity$/, 'identity:read'],
  [/^plugin_probe$/, 'identity:read'],
  // Hook tools: context needs identity:read (memory:read checked inside); capture writes like remember
  [/^hook_context$/, 'identity:read'],
  [/^hook_capture$/, 'memory:write'],
  // Self-improvement loop input (tool and skill use); writes loop files, not memories
  [/^hook_tool_event$/, 'memory:write'],
  // Setup guidance (setup-tools.ts; registered only when CONNECTOME_SETUP_TOOLS=on).
  // Named before the delegate rule below, whose /_status$/ would otherwise claim it.
  [/^setup_status$/, 'identity:read'],

  // Writes
  [/^remember$/, 'memory:write'],
  // Raw tools that create or rewrite durable memories. Over the public
  // listener these would bypass the quarantine that `remember` applies, so
  // they need `admin` (the Ops connector, or the local bearer token). The
  // standard connector stores new memories only through `remember`.
  [
    /^connectome_(episodic_add|episodic_group_add|episodic_group_add_episodic_member|episodic_group_add_group_member|semantic_add|semantic_supersede|implicit_add|prospective_add|update)$/,
    'admin',
  ],
  // Writes that change state rather than content: session working memory,
  // workspaces, task status, review scheduling and recall feedback.
  [
    /^connectome_(prospective_mark_status|complete_prospective|working_add|working_bind|workspace_open|workspace_bind|workspace_unbind|workspace_close|feedback|review_enrol|review_update|surface_implicit)$/,
    'memory:write',
  ],

  // Quarantine management (admin only — autonomous-harness / operator operations)
  [/^connectome_quarantine_(list|promote|reject)$/, 'admin'],

  // Gateway vault reads (phase 5.1)
  [/^vault_(search|read|list)$/, 'vault:read'],
  // Gateway findings reads (phase 5.1) — also require vault:read (enforced in tool impl)
  [/^findings_list$/, 'findings:read'],
  [/^finding_read$/, 'findings:read'],

  // Gateway vault writes (phase 5.2): reversible (snapshot before overwrite, no
  // move onto an existing file), so they need only vault:write.
  [/^vault_(write|move)$/, 'vault:write'],
  // The job queue stays admin, which the public listener never grants.
  [/^ops_run$/, 'admin'],

  // Gateway upstream proxy (phase 5.2b): proxied tools are registered at start-up
  // through registerProxyToolScope(); a `<upstream>__<tool>` name it never
  // registered falls through to admin below.

  // Reads
  [
    /^connectome_(retrieve|prefetch|episodic_search|episodic_recent|episodic_timeline|episodic_by_parent_group|episodic_group_by_kind|episodic_group_walk_down|episodic_group_walk_up|semantic_search|semantic_by_subtype|semantic_traverse|semantic_valid_at|implicit_by_subtype|implicit_find_by_trigger|implicit_apply_to_context|surface_uncertainty|prospective_check|prospective_surface|history|meta_children|working_find_in_session|workspace_snapshot|review_due|review_stats|stats|status|ingestion_counts)$/,
    'memory:read',
  ],
  [/^cortex_(search|summarize|explore_graph)(_async_(start|status|results))?$/, 'memory:read'],
  [/^code_(search|explain|neighbors|path)$/, 'memory:read'],
  [/^myelin_(status|suggest)$/, 'memory:read'],
];

/**
 * Gateway delegate tools (phase 5.3) are `<prefix>_start`, `<prefix>_status` and
 * `<prefix>_result`, with the prefix from CONNECTOME_DELEGATE_TOOL_PREFIX
 * (default "delegate"; same normalisation as gateway-delegate.ts). Matching the
 * exact prefix keeps `connectome_status` and the `*_async_start/_status` tools
 * out of the delegate scope; an earlier suffix-only rule swallowed them.
 */
function delegatePrefix(): string {
  const raw = process.env.CONNECTOME_DELEGATE_TOOL_PREFIX ?? '';
  return raw.toLowerCase().replace(/[^a-z0-9_]/g, '') || 'delegate';
}

/** Scopes of the tools the gateway proxy re-exports, by their `<upstream>__<tool>` name. */
const PROXY_TOOL_SCOPES = new Map<string, Scope>();

/**
 * Record the scope a proxied tool needs (gateway-proxy.ts calls this for every
 * tool it registers). Only `<upstream>__<tool>` names are accepted, so a proxy
 * config can never re-scope one of Connectome's own tools.
 */
export function registerProxyToolScope(name: string, scope: Scope): void {
  if (!/^[a-z0-9_-]+__[A-Za-z0-9_-]+$/.test(name)) throw new Error(`not a proxied tool name: "${name}"`);
  PROXY_TOOL_SCOPES.set(name, scope);
}

/** Test helper: forget every registered proxied tool. */
export function clearProxyToolScopes(): void {
  PROXY_TOOL_SCOPES.clear();
}

/** The scope a tool call needs. Unknown tools need `admin`. */
export function scopeForTool(name: string): Scope {
  const proxied = PROXY_TOOL_SCOPES.get(name);
  if (proxied) return proxied;
  for (const [re, scope] of RULES) if (re.test(name)) return scope;
  const prefix = delegatePrefix();
  if (name === `${prefix}_start` || name === `${prefix}_status` || name === `${prefix}_result`) return 'delegate';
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
