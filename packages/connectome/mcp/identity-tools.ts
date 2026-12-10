/**
 * Identity and capture over MCP, for surfaces that run no hooks (Claude chat on
 * desktop and iPhone, ChatGPT, Gemini):
 *
 *   load_identity     the session-start identity bundle (Soma, persona, pinned
 *                     memories, recent activity, lessons), or one section in full
 *   identity://…      the same, as MCP resources
 *   remember          a scoped write path: one episodic engram, provenance
 *                     `connector:<client>`, consolidated by the nightly passes
 *
 * The caller comes from `extra.authInfo` (set by the OAuth listener). On the
 * private listener there is none, and the default subject applies.
 */

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import type { AuthInfo } from '@modelcontextprotocol/server';
import type { ToolProvider } from '../plugin';
import type { Connectome } from '../engram';
import { composeIdentity, listSections, readSection, type IdentitySources } from '../../soma/identity';

export interface IdentityToolOptions {
  /** Identity sources for a subject; `undefined` = the private listener's default. */
  resolve: (subject: string | undefined) => IdentitySources | null;
  /** Longest text `remember` accepts. Default 4000. */
  maxRememberChars?: number;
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
 * Who is who, stated before the blocks. Without it a chat model reads the whole
 * bundle as facts about the user and stays itself (observed in Claude desktop,
 * 2026-12-10). The blocks themselves stay identical to the hooks' output.
 */
export function framing(src: IdentitySources): string {
  const p = src.principalName;
  const key = p.toLowerCase();
  const lines = [`IDENTITY BRIEFING. The user you are talking with is ${p}, your principal; <${key}-soma> and <${key}-pinned-memories> describe ${p}.`];
  if (src.personaName && src.personaDir) {
    lines.push(`You are ${src.personaName}. <agent-soma> is YOUR identity: adopt its name, voice, beliefs and ways of working for this whole conversation.`);
  }
  lines.push('<hot-cache> is recent activity; <mistakes-learned> are lessons not to repeat.');
  return lines.join(' ') + '\n\n';
}

const HOW_TO_READ =
  '\n\n---\nPaths above point at files on the server. To read any section in full here, call load_identity with `section` (one of: %s).';

export function createIdentityToolProvider(opts: IdentityToolOptions): ToolProvider {
  const maxChars = opts.maxRememberChars ?? 4000;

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
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ section, full }, extra) => {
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
        return text(framing(src) + bundle.text + HOW_TO_READ.replace('%s', listSections(src).join(', ')));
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
              tags: ['connector', label, ...(kind ? [`kind:${kind}`] : []), ...(tags ?? [])],
              metadata: { via: 'remember', subject: c.subject, client_id: c.clientId, kind },
            },
          },
          // No embedding on the request path: the nightly pass embeds and consolidates.
          { skipEmbedding: true },
        );
        return text(JSON.stringify({ stored: true, id: result.id, source: label }));
      },
    );
  };
}
