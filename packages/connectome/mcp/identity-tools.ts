/**
 * Identity and capture over MCP, for surfaces that run no hooks (Claude chat on
 * desktop and iPhone, ChatGPT, Gemini):
 *
 *   load_identity     the session-start identity bundle (Soma, persona, pinned
 *                     memories, recent activity, lessons), or one section in full
 *   identity://…      the same, as MCP resources
 *   remember          a scoped write path: one episodic engram, provenance
 *                     `connector:<client>`, consolidated by the nightly passes
 *   hook_context / hook_capture / hook_tool_event
 *                     plugin-hook tools: identity and related memories per prompt,
 *                     conversation checkpoints, and (with `loops`) the inputs of the
 *                     self-improvement loops (packages/loops)
 *
 *   connectome_quarantine_list    list engrams pending review (admin scope)
 *   connectome_quarantine_promote approve a quarantined engram into the main corpus
 *   connectome_quarantine_reject  mark a quarantined engram as rejected
 *
 *   start-as-<persona-slug>   MCP prompt: load the identity bundle at conversation start
 *                             (slug derived from CONNECTOME_IDENTITY_PERSONA; default "start-as-assistant")
 *
 * The caller comes from `extra.authInfo` (set by the OAuth listener). On the
 * private listener there is none, and the default subject applies.
 *
 * Write quarantine (task 3.1):
 *   Writes that arrive via the public (OAuth) listener — where `authInfo` is
 *   defined and `connectorProfile` is 'tulvin' (or absent, defaulting to quarantine)
 *   — are tagged `'quarantine'` before storage. Recall tools exclude quarantined
 *   engrams by default. Only an admin call can promote or reject.
 *   Writes over the tailnet static token (`authInfo === undefined`) are never quarantined.
 */

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import type { AuthInfo } from '@modelcontextprotocol/server';
import type { ToolProvider } from '../plugin';
import type { Connectome } from '../engram';
import { composeIdentity, listSections, readSection, type IdentitySources } from '../../soma/identity';
import { recordPrompt, recordReply, recordToolEvent } from '../../loops/recorder';
import type { LoopsConfig } from '../../loops/config';

export interface IdentityToolOptions {
  /** Identity sources for a subject; `undefined` = the private listener's default. */
  resolve: (subject: string | undefined) => IdentitySources | null;
  /** Longest text `remember` accepts. Default 4000. */
  maxRememberChars?: number;
  /**
   * Slug used as the MCP prompt name: `start-as-<promptSlug>`.
   * When omitted the slug is derived from the configured persona name
   * (lowercase, non-alphanumeric runs replaced with hyphens), falling back to
   * "assistant".  Set this explicitly when you need a stable prompt name that
   * does not depend on the persona name.
   */
  promptSlug?: string;
  /**
   * Where the self-improvement loops keep their files for a subject
   * (packages/loops). When it returns a config, the hook tools feed the loops:
   * hook_tool_event records tool and skill use, hook_context stages the
   * person's corrections, hook_capture keeps the last reply as context.
   * `undefined` or `null` → the loops are off for that caller.
   */
  loops?: (subject: string | undefined) => LoopsConfig | null;
  /**
   * Extra context for hook_context, added after the identity bundle and before
   * the related memories: an instance's own start-of-session and per-prompt
   * hooks, run on the server so the Claude apps get what a terminal session's
   * local hooks give. `first` is true on the session's first prompt. Return
   * null for none. Bounded by the hook's character cap and a time limit.
   */
  hookExtras?: (a: HookTurn & { first: boolean }) => Promise<string | null | undefined>;
  /**
   * Called with each turn the hook tools see (the person's prompt from
   * hook_context, the assistant's reply from hook_capture), so an instance can
   * keep the conversation and run its session-end work on it. Best-effort.
   */
  onChatTurn?: (a: HookTurn & { role: 'user' | 'assistant' }) => void;
}

/** One turn as the hook tools see it. `cwd` is the hook's working folder, when the plugin passes it. */
export interface HookTurn {
  subject: string | undefined;
  sessionId: string;
  text: string;
  cwd?: string;
  client: string;
}

/** Longest time hook_context waits for hookExtras. */
const hookExtrasTimeoutMs = () => Number(process.env.CONNECTOME_HOOK_EXTRAS_TIMEOUT_MS) || 12_000;

/**
 * Derive a URL/slug-safe identifier from a persona name.
 *
 * "Assistant" → "assistant", "My Helper" → "my-helper", "" → "assistant".
 */
export function personaSlug(name?: string): string {
  if (!name) return 'assistant';
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'assistant';
}

// ── Session bookkeeping for the hook tools (in memory, bounded) ─────────────
const SESSION_CAP = 2000;
const sessionsSeen = new Map<string, number>();
const extrasSeen = new Map<string, number>();
const sessionTurns = new Map<string, number>();
function bounded(m: Map<string, number>) {
  while (m.size > SESSION_CAP) m.delete(m.keys().next().value as string);
}
/** True when this session already received the identity bundle; marks it seen. */
export function seenSession(key: string): boolean {
  if (sessionsSeen.has(key)) return true;
  sessionsSeen.set(key, Date.now());
  bounded(sessionsSeen);
  return false;
}
/** Count one more turn for this session and return the new count. */
export function countTurn(key: string): number {
  const n = (sessionTurns.get(key) ?? 0) + 1;
  sessionTurns.delete(key);
  sessionTurns.set(key, n);
  bounded(sessionTurns);
  return n;
}
/** One readable line for an engram, whatever its type. */
export function engramGist(e: { content?: unknown }): string {
  const c = (e.content ?? {}) as Record<string, unknown>;
  for (const k of ['description', 'fact', 'statement', 'text', 'summary', 'name', 'intention', 'procedure']) {
    if (typeof c[k] === 'string' && (c[k] as string).trim()) return (c[k] as string).replace(/\s+/g, ' ').trim();
  }
  return JSON.stringify(c).slice(0, 300);
}

/** A hook's working folder, or undefined when the placeholder was left unfilled. */
export function cleanCwd(cwd?: string): string | undefined {
  return cwd && !cwd.startsWith('${') ? cwd : undefined;
}

const text = (t: string, isError = false) => ({ content: [{ type: 'text' as const, text: t }], ...(isError ? { isError: true } : {}) });

function caller(authInfo: AuthInfo | undefined) {
  const extra = (authInfo?.extra ?? {}) as Record<string, unknown>;
  return {
    subject: typeof extra.subject === 'string' ? extra.subject : undefined,
    groupId: typeof extra.groupId === 'string' ? extra.groupId : undefined,
    namespace: typeof extra.namespace === 'string' ? extra.namespace : undefined,
    client: typeof extra.clientName === 'string' ? extra.clientName : authInfo ? authInfo.clientId : 'tailnet',
    clientId: authInfo?.clientId,
    scopes: authInfo?.scopes,
    connectorProfile: typeof extra.connectorProfile === 'string' ? extra.connectorProfile : undefined,
  };
}

/** A token without the scope is refused even if a filter upstream was skipped. */
function lacks(authInfo: AuthInfo | undefined, scope: string): boolean {
  return !!authInfo && !authInfo.scopes.includes(scope);
}

/** `connector:<client>` label: lower-case, safe characters, bounded. */
export function connectorLabel(client: string): string {
  const s = client.toLowerCase().replace(/^https?:\/\//, '').replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return (s || 'unknown').slice(0, 60);
}

/**
 * Returns true when this write should be quarantined.
 *
 * Rule: quarantine every memory write from the OAuth public listener (the
 * autonomous harness reviews and promotes them); writes from the tailnet static
 * token (authInfo === undefined) are trusted.
 */
export function shouldQuarantine(authInfo: AuthInfo | undefined): boolean {
  return !!authInfo;
}

/**
 * Framing mode for the identity bundle preamble.
 *
 * - `directive`  (default / current live): imperative "You are <persona>. Adopt…"
 *   wording, byte-identical to the pre-phase-3 production text.  Confirmed to
 *   work in Claude desktop (2026-12-10).
 * - `factual`: labelled-data preamble per Anthropic secure-MCP guidelines
 *   (prompt-injection resistance).  Behind the env switch for A/B testing.
 *
 * Set env var: CONNECTOME_IDENTITY_FRAMING=factual   (default: directive)
 */
export type FramingMode = 'directive' | 'factual';

/**
 * Who is who, stated before the data blocks.
 *
 * @param src     Resolved identity sources.
 * @param mode    Override the env-var default (used in tests).
 */
export function framing(src: IdentitySources, mode?: FramingMode): string {
  const resolved: FramingMode =
    mode ?? ((process.env.CONNECTOME_IDENTITY_FRAMING as FramingMode | undefined) ?? 'directive');
  const p = src.principalName;
  const key = p.toLowerCase();
  const lines = [
    `IDENTITY BRIEFING. The user you are talking with is ${p}, your principal; <${key}-soma> and <${key}-pinned-memories> describe ${p}.`,
  ];
  if (src.personaName && src.personaDir) {
    if (resolved === 'factual') {
      lines.push(
        `The assistant persona configured for this workspace is ${src.personaName}; <agent-soma> contains ${src.personaName}'s configuration.`,
      );
    } else {
      // directive — byte-identical to origin/main (confirmed working in Claude desktop 2026-12-10)
      lines.push(
        `You are ${src.personaName}. <agent-soma> is YOUR identity: adopt its name, voice, beliefs and ways of working for this whole conversation.`,
      );
    }
  }
  lines.push('<hot-cache> is recent activity; <mistakes-learned> are lessons not to repeat.');
  return lines.join(' ') + '\n\n';
}

const HOW_TO_READ =
  '\n\n---\nPaths above point at files on the server. To read any section in full here, call load_identity with `section` (one of: %s).';

/** Recommended cap for Claude Code SessionStart (it spills larger output to a file). Opt-in via `max_chars`;
 *  app connectors get the whole default bundle, as before. */
export const CLAUDE_CODE_STARTUP_MAX_CHARS = 10_000;

export function createIdentityToolProvider(opts: IdentityToolOptions): ToolProvider {
  const maxChars = opts.maxRememberChars ?? 4000;
  // Determine the prompt slug: explicit option, or derived from the persona name, or fallback.
  const resolvedSrc = opts.resolve(undefined);
  const slug = opts.promptSlug ?? personaSlug(resolvedSrc?.personaName);
  const personaDisplayName = resolvedSrc?.personaName ?? 'assistant';

  return (server: McpServer, connectome: Connectome) => {
    server.registerTool(
      'load_identity',
      {
        title: 'Load identity',
        description:
          "Load who the user is and who you are: the user's identity layer (Soma: mission, beliefs, strategies, goals), pinned memories, the assistant persona, recent activity and lessons learned. Call this at the start of every conversation, before answering. Pass `section` to read one part in full.",
        inputSchema: {
          section: z.string().max(80).optional().describe('One section in full, e.g. "soma/GOALS", "persona/MISSION", "pinned", "mistakes"'),
          full: z.boolean().optional().describe('Return every identity file whole instead of the opening of each'),
          max_chars: z.number().int().min(1000).max(200000).optional().describe('Cap the bundle length (Claude Code start-up hooks pass 10000)'),
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ section, full, max_chars }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'identity:read')) return text('This connection lacks the identity:read permission.', true);
        const src = opts.resolve(caller(authInfo).subject);
        if (!src) return text('No identity is configured for this account.', true);
        if (section) {
          const body = readSection(src, section);
          return body === null
            ? text(`No section "${section}". Available: ${listSections(src).join(', ')}`, true)
            : text(body);
        }
        const bundle = composeIdentity(src, { full });
        if (!bundle.text) return text('The identity layer is empty.', true);
        const prefix = framing(src);
        const suffix = HOW_TO_READ.replace('%s', listSections(src).join(', '));
        let body = bundle.text;
        if (max_chars) {
          // Opt-in budget (Claude Code SessionStart hooks pass CLAUDE_CODE_STARTUP_MAX_CHARS).
          const available = max_chars - prefix.length - suffix.length;
          if (body.length > available) {
            body =
              body.slice(0, Math.max(0, available)).trimEnd() +
              `\n\n…[truncated to ${max_chars} chars; call with section= for full content of any part]`;
          }
        }
        return text(prefix + body + suffix);
      },
    );

    // Resources: the bundle and every section, for clients that read resources.
    const src = opts.resolve(undefined);
    const read = (pick: (s: IdentitySources) => string | null) =>
      // Resource callbacks receive ServerContext as 2nd arg; authInfo is at ctx.http?.authInfo in v2 SDK.
      async (uri: URL, extra: { http?: { authInfo?: AuthInfo } }) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'identity:read')) throw new Error('identity:read permission required');
        const s = opts.resolve(caller(authInfo).subject);
        const body = s ? pick(s) : null;
        if (body === null) throw new Error(`no identity resource ${uri.href}`);
        return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text: body }] };
      };
    server.registerResource(
      'identity',
      'identity://bundle',
      { title: 'Identity bundle', description: 'Everything a session starts with', mimeType: 'text/markdown' },
      read((s) => composeIdentity(s).text || null),
    );
    if (src) {
      for (const id of listSections(src)) {
        server.registerResource(
          `identity-${id.replace('/', '-')}`,
          `identity://${id}`,
          { title: `Identity: ${id}`, mimeType: 'text/markdown' },
          read((s) => readSection(s, id)),
        );
      }
    }

    // MCP prompt: explicit session-start loader for clients that support prompts.
    // User-invocable (e.g. via /start-as-<persona-slug> in Claude Code) — not auto-injected.
    // The prompt name is derived from the persona's display name; configure it via
    // opts.promptSlug or CONNECTOME_IDENTITY_PERSONA.
    server.registerPrompt(
      `start-as-${slug}`,
      {
        title: `Start as ${personaDisplayName}`,
        description:
          'Load the identity bundle for this workspace. Invoke at the start of a session before answering, as an alternative to calling the load_identity tool.',
      },
      (_: Record<string, unknown>, extra: { http?: { authInfo?: AuthInfo } }) => {
        const authInfo = extra?.http?.authInfo;
        if (lacks(authInfo, 'identity:read')) {
          return { messages: [{ role: 'user' as const, content: { type: 'text' as const, text: 'identity:read permission required to load the identity bundle.' } }] };
        }
        const s = opts.resolve(caller(authInfo).subject);
        if (!s) {
          return { messages: [{ role: 'user' as const, content: { type: 'text' as const, text: 'No identity is configured for this account.' } }] };
        }
        const bundle = composeIdentity(s);
        if (!bundle.text) {
          return { messages: [{ role: 'user' as const, content: { type: 'text' as const, text: 'The identity layer is empty.' } }] };
        }
        const content = framing(s) + bundle.text + HOW_TO_READ.replace('%s', listSections(s).join(', '));
        return { messages: [{ role: 'user' as const, content: { type: 'text' as const, text: content } }] };
      },
    );

    server.registerTool(
      'remember',
      {
        title: 'Remember',
        description:
          'Store one thing worth remembering about the user or this conversation (a fact, preference, decision, event or note) in long-term memory. One clear, self-contained statement per call. Do not store secrets, passwords or other people\'s private data.',
        inputSchema: {
          content: z.string().min(1).max(maxChars),
          kind: z.enum(['fact', 'preference', 'decision', 'event', 'note']).optional(),
          tags: z.array(z.string().max(40)).max(10).optional(),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      async ({ content, kind, tags }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'memory:write')) return text('This connection lacks the memory:write permission.', true);
        const c = caller(authInfo);
        const label = `connector:${connectorLabel(c.client)}`;
        const quarantine = shouldQuarantine(authInfo);
        const now = Date.now();
        const result = await connectome.episodic.add(
          {
            description: content.trim(),
            source: label,
            event_time: now,
            source_provenance: { kind: 'agent', ref: label, time: now, method: 'connector' },
            base: {
              group_id: c.groupId,
              namespace: c.namespace,
              tags: [
                'connector',
                label,
                ...(kind ? [`kind:${kind}`] : []),
                ...(quarantine ? ['quarantine'] : []),
                ...(tags ?? []),
              ],
              metadata: {
                via: 'remember',
                subject: c.subject,
                client_id: c.clientId,
                kind,
                connector_profile: c.connectorProfile,
                quarantine,
              },
            },
          },
          // No embedding on the request path: the nightly pass embeds and consolidates.
          { skipEmbedding: true },
        );
        return text(JSON.stringify({ stored: true, id: result.id, source: label, quarantine }));
      },
    );

    // ── Quarantine management (admin scope) ──────────────────────────────────

    server.registerTool(
      'connectome_quarantine_list',
      {
        title: 'List quarantined engrams',
        description: 'List engrams that arrived via the public connector and are pending review.',
        inputSchema: { limit: z.number().int().min(1).max(200).optional() },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async ({ limit }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'admin')) return text('This operation requires the admin scope.', true);
        const items = connectome.storage.sqlite.listTagged('quarantine', limit ?? 50, 'episodic');
        return text(JSON.stringify({ count: items.length, engrams: items.map((e) => ({ id: e.id, type: e.type, created_at: e.created_at, tags: e.tags, metadata: e.metadata, description: (e.content as any)?.description })) }));
      },
    );

    server.registerTool(
      'connectome_kuzu_checkpoint',
      {
        title: 'Checkpoint the graph WAL',
        description: 'Fold the graph database write-ahead log into its main file (admin; used before backups and shutdown). Retries briefly while a transaction is active.',
        inputSchema: {},
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async (_args, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'admin')) return text('This operation requires the admin scope.', true);
        let lastErr = '';
        for (let attempt = 1; attempt <= 5; attempt++) {
          try {
            const r = connectome.storage.kuzu.checkpoint();
            return text(`CHECKPOINT_OK duration_ms=${r.durationMs} attempt=${attempt}`);
          } catch (err) {
            lastErr = (err as Error).message;
            if (!/transaction/i.test(lastErr)) break;
            await new Promise((res) => setTimeout(res, 200 * attempt));
          }
        }
        return text(`CHECKPOINT_FAILED: ${lastErr}`, true);
      },
    );

    server.registerTool(
      'connectome_quarantine_promote',
      {
        title: 'Promote quarantined engram',
        description: 'Remove the quarantine flag from an engram, admitting it into the main memory corpus.',
        inputSchema: { engram_id: z.string() },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async ({ engram_id }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'admin')) return text('This operation requires the admin scope.', true);
        const engram = connectome.storage.sqlite.get(engram_id);
        if (!engram) return text(`No engram with id ${engram_id}`, true);
        const tags = (engram.tags ?? []).filter((t) => t !== 'quarantine' && t !== 'quarantine:rejected');
        // patchTags is an in-place admin mutation — no new versioned engram needed.
        const ok = connectome.storage.sqlite.patchTags(engram_id, tags);
        return text(JSON.stringify({ promoted: ok, id: engram_id, tags }));
      },
    );

    server.registerTool(
      'connectome_quarantine_reject',
      {
        title: 'Reject quarantined engram',
        description: 'Mark a quarantined engram as rejected. It stays in storage for audit but remains excluded from all reads.',
        inputSchema: { engram_id: z.string(), reason: z.string().max(200).optional() },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async ({ engram_id, reason }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'admin')) return text('This operation requires the admin scope.', true);
        const engram = connectome.storage.sqlite.get(engram_id);
        if (!engram) return text(`No engram with id ${engram_id}`, true);
        // Replace 'quarantine' with 'quarantine:rejected'; keep all other tags.
        const tags = [...(engram.tags ?? []).filter((t) => t !== 'quarantine' && t !== 'quarantine:rejected'), 'quarantine:rejected'];
        // In-place patch — reason stored as a note on the existing record via a second patchTags call is not possible,
        // but reason is logged via the audit log on the authInfo side.
        const ok = connectome.storage.sqlite.patchTags(engram_id, tags);
        return text(JSON.stringify({ rejected: ok, id: engram_id, tags, reason: reason ?? null }));
      },
    );

    // ── Hook tools: context and capture for Claude plugin hooks ──────────────
    //
    // Claude plugin hooks can call an MCP tool (`type: "mcp_tool"`) and add the
    // tool's answer to the model's context when it is a single JSON hook-output
    // object. These two tools give the Claude apps what Claude Code's local
    // hooks give a terminal session: identity on the first message, related
    // memories before each prompt, and a checkpoint of the conversation.

    server.registerTool(
      'hook_context',
      {
        title: 'Hook: context for a prompt',
        description:
          'For Claude plugin hooks (UserPromptSubmit). Returns a hook-output JSON object whose additionalContext holds the identity bundle on the first prompt of a session, then the memories most related to each prompt. part "extras" returns only the instance\'s own start-of-session and per-prompt context, so a second hook can carry it within its own 10,000-character limit; part "core" leaves it out. Not meant to be called by the model.',
        inputSchema: {
          session_id: z.string().max(200),
          prompt: z.string().max(1_000_000).optional(),
          max_chars: z.number().int().min(1000).max(20000).optional(),
          cwd: z.string().max(2000).optional(),
          part: z.enum(['all', 'core', 'extras']).optional(),
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ session_id, prompt, max_chars, cwd, part }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'identity:read')) return text('{}');
        const c = caller(authInfo);
        const cap = max_chars ?? CLAUDE_CODE_STARTUP_MAX_CHARS;
        const which = part ?? 'all';
        const parts: string[] = [];
        const key = `${c.subject ?? '-'}:${session_id}`;
        const turn: HookTurn = { subject: c.subject, sessionId: session_id, text: prompt ?? '', cwd: cleanCwd(cwd), client: c.client };
        if (which !== 'extras') {
          if (!seenSession(key)) {
            const src = opts.resolve(c.subject);
            if (src) {
              const bundle = composeIdentity(src);
              if (bundle.text) {
                let body = framing(src) + bundle.text;
                if (body.length > cap * 0.75) body = body.slice(0, Math.floor(cap * 0.75)).trimEnd() + '\n…[cut; call load_identity with section= for any part in full]';
                parts.push(`<identity source="hook_context">\n${body}\n</identity>`);
              }
            }
          }
          // Self-improvement loops: a prompt that corrects the assistant is staged
          // in the mistakes ledger (best-effort; never fails the hook).
          const loops = lacks(authInfo, 'memory:write') ? null : opts.loops?.(c.subject) ?? null;
          if (loops && prompt) {
            try {
              recordPrompt(loops, key, session_id, prompt, `connector:${connectorLabel(c.client)}`);
            } catch {
              /* best-effort */
            }
          }
          if (opts.onChatTurn && prompt && !lacks(authInfo, 'memory:write')) {
            try {
              opts.onChatTurn({ ...turn, role: 'user' });
            } catch {
              /* best-effort */
            }
          }
        }
        // The two hooks of one prompt run side by side, so the extras keep
        // their own record of which sessions they have opened.
        if (which !== 'core' && opts.hookExtras && !lacks(authInfo, 'memory:read')) {
          const first = !extrasSeen.has(key);
          extrasSeen.set(key, Date.now());
          bounded(extrasSeen);
          try {
            const more = await Promise.race([
              opts.hookExtras({ ...turn, first }),
              new Promise<null>((r) => setTimeout(() => r(null), hookExtrasTimeoutMs())),
            ]);
            if (more && more.trim()) parts.push(more.trim());
          } catch {
            /* extra context is best-effort: never fail the hook */
          }
        }
        const q = (prompt ?? '').slice(0, 4000).trim();
        if (which !== 'extras' && q.length >= 12 && !lacks(authInfo, 'memory:read')) {
          try {
            const hits = await connectome.retrieve({ text: q.slice(0, 2000), limit: 6, group_id: c.groupId, namespace: c.namespace } as any);
            const lines = hits
              .filter((h) => !h.engram.tags?.includes('quarantine') && !h.engram.tags?.includes('quarantine:rejected'))
              .slice(0, 5)
              .map((h) => `- [${h.engram.type}] ${engramGist(h.engram).slice(0, 300)}`);
            if (lines.length) parts.push(`<related-memories source="hook_context" note="recalled automatically for this prompt; may be partial">\n${lines.join('\n')}\n</related-memories>`);
          } catch {
            /* recall is best-effort: never fail the hook */
          }
        }
        if (!parts.length) return text('{}');
        let additionalContext = parts.join('\n\n');
        if (additionalContext.length > cap) additionalContext = additionalContext.slice(0, cap);
        return text(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext } }));
      },
    );

    server.registerTool(
      'hook_capture',
      {
        title: 'Hook: capture a conversation checkpoint',
        description:
          'For Claude plugin hooks (Stop). Counts turns per session and, every few turns, stores a short checkpoint of the conversation in long-term memory (quarantined like remember). Returns an empty hook-output object. Not meant to be called by the model.',
        inputSchema: {
          session_id: z.string().max(200),
          last_message: z.string().max(1_000_000).optional(),
          every: z.number().int().min(1).max(100).optional(),
          cwd: z.string().max(2000).optional(),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      async ({ session_id, last_message, every, cwd }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'memory:write')) return text('{}');
        const c = caller(authInfo);
        const key = `${c.subject ?? '-'}:${session_id}`;
        const turn = countTurn(key);
        const n = every ?? 6;
        const reply = (last_message ?? '').trim();
        if (opts.onChatTurn && reply) {
          try {
            opts.onChatTurn({ subject: c.subject, sessionId: session_id, text: reply, cwd: cleanCwd(cwd), client: c.client, role: 'assistant' });
          } catch {
            /* best-effort */
          }
        }
        // Keep the last reply as context for the next correction the loops stage.
        if (opts.loops?.(c.subject)) recordReply(key, reply);
        if (turn % n !== 0 || reply.length < 40) return text('{}');
        const label = `connector:${connectorLabel(c.client)}`;
        const quarantine = shouldQuarantine(authInfo);
        const now = Date.now();
        try {
          await connectome.episodic.add(
            {
              description: `Conversation checkpoint (turn ${turn}) in a Claude app chat. Latest reply: ${reply.slice(0, 1500)}`,
              source: label,
              event_time: now,
              source_provenance: { kind: 'agent', ref: label, time: now, method: 'hook' },
              base: {
                group_id: c.groupId,
                namespace: c.namespace,
                session_id,
                tags: ['connector', label, 'kind:checkpoint', 'hook_capture', ...(quarantine ? ['quarantine'] : [])],
                metadata: { via: 'hook_capture', subject: c.subject, client_id: c.clientId, turn, quarantine },
              },
            } as any,
            { skipEmbedding: true },
          );
        } catch {
          /* capture is best-effort */
        }
        return text('{}');
      },
    );

    server.registerTool(
      'hook_tool_event',
      {
        title: 'Hook: record a tool call for the self-improvement loops',
        description:
          'For Claude plugin hooks (PostToolUse, PostToolUseFailure). Records one tool call of a session for the self-improvement loops: skill use for skill scoring, and a retrospective every 15 calls. Returns an empty hook-output object. Not meant to be called by the model.',
        inputSchema: {
          session_id: z.string().max(200),
          tool_name: z.string().max(200),
          tool_use_id: z.string().max(200).optional(),
          skill: z.string().max(200).optional(),
          error: z.string().max(100_000).optional(),
          failed: z.union([z.boolean(), z.string().max(10)]).optional(),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async ({ session_id, tool_name, tool_use_id, skill, error, failed }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'memory:write')) return text('{}');
        const c = caller(authInfo);
        const loops = opts.loops?.(c.subject) ?? null;
        if (!loops) return text('{}');
        // Hook substitution leaves an unset field as '' (or the literal placeholder).
        const clean = (v?: string) => (v && !v.startsWith('${') ? v : undefined);
        const err = clean(error);
        const isFailed = failed === true || failed === 'true' || !!err;
        try {
          recordToolEvent(loops, {
            sessionKey: `${c.subject ?? '-'}:${session_id}`,
            sessionId: session_id,
            toolName: tool_name,
            toolUseId: clean(tool_use_id),
            skill: clean(skill),
            failed: isFailed,
            error: err,
            surface: `connector:${connectorLabel(c.client)}`,
          });
        } catch {
          /* the loops are best-effort: never fail the hook */
        }
        return text('{}');
      },
    );
  };
}
