/**
 * The public listener: the only face of Connectome that leaves the private
 * network. It serves exactly three things —
 *
 *   /.well-known/oauth-protected-resource[/mcp]   resource metadata (RFC 9728)
 *   the authorization server's endpoints           (authserver.ts)
 *   /mcp                                           MCP, OAuth access tokens only
 *
 * — and 404s everything else. The static CONNECTOME_MCP_TOKEN is never
 * accepted here: it is not an OAuth token, so it fails validation like any
 * other unknown string (and is audited as such).
 *
 * Per MCP call: rate limit per client → token check → scope check on the
 * JSON-RPC body (403 insufficient_scope) → MCP served with only the tools the
 * token's scopes admit → one audit line.
 */

import type { ConnectomeMcpHandle } from '../server';
import type { OAuthConfig } from './config';
import { OAuthStore } from './store';
import { ResourceServer } from './resource';
import { AuthorizationServer, json, type AuthServerDeps } from './authserver';
import { createAuditSink, RateLimiter, type AuditSink } from './audit';
import { scopeForRpc, scopeForTool, type Scope } from './scopes';
import { handleProbeHttp, type ProbeConfig } from '../probe';

export interface PublicListener {
  fetch: (request: Request, server?: { requestIP?: (r: Request) => { address: string } | null }) => Promise<Response>;
  store: OAuthStore;
  resourceServer: ResourceServer;
  authServer: AuthorizationServer;
  close: () => void;
}

export interface PublicListenerOptions {
  config: OAuthConfig;
  mcp: Pick<ConnectomeMcpHandle, 'handleAuthenticated'>;
  audit?: AuditSink;
  store?: OAuthStore;
  /** The static tailnet token, only so its use here can be named in the audit log. */
  staticToken?: string;
  authServerDeps?: Partial<AuthServerDeps>;
  /** Plugin probe (diagnostic): enables POST /probe when it has a key. */
  probe?: ProbeConfig | null;
  now?: () => number;
  /**
   * Optional Ops endpoint configuration. When provided, the listener also serves
   * /ops/mcp with the 'tulvin-ops' connector profile (admin scope, no quarantine).
   * Off by default — enable in start.ts via CONNECTOME_OAUTH_OPS_ENABLED=on.
   */
  opsConfig?: OAuthConfig;
}

export function createPublicListener(opts: PublicListenerOptions): PublicListener {
  const { config } = opts;
  const now = opts.now ?? Date.now;
  const store = opts.store ?? new OAuthStore(config.dbPath);
  const audit = opts.audit ?? createAuditSink(config.auditLogPath);
  const resourceServer = new ResourceServer(config, store);
  // Optional second resource server for the /ops/mcp endpoint (Tulvin Ops profile).
  const opsResourceServer = opts.opsConfig ? new ResourceServer(opts.opsConfig, store) : null;
  const authServer = new AuthorizationServer({ config, store, audit, now, extraResources: opts.opsConfig ? [opts.opsConfig] : [], ...opts.authServerDeps });
  const mcpLimiter = new RateLimiter(config.rateLimitPerMinute);
  // Sign-in, token and registration endpoints: per address, much tighter.
  const asLimiter = new RateLimiter(config.authRateLimitPerMinute);
  // The core memory tools do not yet filter by subject. With more than one
  // subject, only the tools that act on the caller's own data are offered.
  const sharedStoreOk = config.subjects.length <= 1;
  const sweep = setInterval(() => store.sweep(now()), 10 * 60_000);
  (sweep as any).unref?.();

  const clientIp = (request: Request, server?: Parameters<PublicListener['fetch']>[1]): string => {
    if (config.trustProxy) {
      const fwd = request.headers.get('x-forwarded-for');
      // The proxy appends the address it saw; earlier entries are client-supplied.
      if (fwd) return fwd.split(',').pop()!.trim();
    }
    return server?.requestIP?.(request)?.address ?? 'unknown';
  };

  const fetchHandler: PublicListener['fetch'] = async (request, server) => {
    const url = new URL(request.url);
    const path = url.pathname;
    const ip = clientIp(request, server);

    if (request.method === 'GET' && (path === '/.well-known/oauth-protected-resource' || path === '/.well-known/oauth-protected-resource/mcp')) {
      return json(200, resourceServer.metadata());
    }
    if (request.method === 'GET' && path === '/.well-known/oauth-protected-resource/ops/mcp' && opsResourceServer) {
      return json(200, opsResourceServer.metadata());
    }

    if (path === '/mcp') return serveMcp(request, ip, resourceServer, sharedStoreOk);
    if (path === '/ops/mcp' && opsResourceServer) {
      return serveMcp(request, ip, opsResourceServer, sharedStoreOk);
    }

    if (path === '/probe' && opts.probe?.key) {
      if (!asLimiter.take(`probe:${ip}`, now())) return new Response('Too Many Requests', { status: 429 });
      return handleProbeHttp(request, opts.probe, ip);
    }

    if (path === '/.well-known/oauth-authorization-server' || path === '/authorize' || path === '/token' || path === '/register' || path === '/revoke' || path.startsWith('/oauth/')) {
      if (path !== '/.well-known/oauth-authorization-server' && !asLimiter.take(`as:${ip}`, now())) {
        audit({ event: 'oauth.rate_limited', result: 'limited', ip, path });
        return new Response('Too Many Requests', { status: 429, headers: { 'retry-after': '60' } });
      }
      const r = await authServer.handle(request, ip);
      if (r) return r;
    }
    return new Response('Not Found', { status: 404 });
  };

  async function serveMcp(request: Request, ip: string, rs: ResourceServer, tenantOk: boolean): Promise<Response> {
    const t0 = now();
    const outcome = rs.authenticate(request, t0);
    if (!outcome.ok) {
      const sent = /^Bearer\s+(\S+)/i.exec(request.headers.get('authorization') ?? '')?.[1];
      const reason = opts.staticToken && sent === opts.staticToken ? 'static_token_on_public_listener' : outcome.reason;
      if (reason !== 'missing_token') audit({ event: 'mcp.unauthorized', result: 'denied', reason, ip, status: 401 });
      return rs.unauthorized(outcome.reason === 'missing_token' ? 'missing_token' : 'invalid_token');
    }
    const auth = outcome.auth;
    const who = { subject: auth.extra.subject, client_id: auth.clientId, client_name: auth.extra.clientName, ip };

    if (!mcpLimiter.take(`mcp:${auth.clientId}:${auth.extra.subject}`, t0)) {
      audit({ event: 'mcp.call', ...who, result: 'limited', status: 429 });
      return new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32029, message: 'rate limit exceeded' }, id: null }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '60' },
      });
    }

    // What does this request do? Read the JSON-RPC body once.
    let messages: any[] = [];
    if (request.method === 'POST') {
      try {
        const body = await request.clone().json();
        messages = Array.isArray(body) ? body : [body];
      } catch {
        messages = [];
      }
    }
    for (const m of messages) {
      const needed = scopeForRpc(m);
      if (needed && !auth.scopes.includes(needed)) {
        const what = m.method === 'tools/call' ? `the tool ${m.params?.name}` : `the resource ${m.params?.uri}`;
        audit({ event: 'mcp.call', ...who, tool: rpcLabel(m), scope: needed, result: 'denied', status: 403, reason: 'insufficient_scope' });
        return rs.insufficientScope(needed, what);
      }
    }

    const granted = new Set<Scope>(auth.scopes);
    const response = await opts.mcp.handleAuthenticated(request, {
      authInfo: auth,
      allowTool: (name) => granted.has(scopeForTool(name)) && (tenantOk || TENANT_AWARE_TOOLS.has(name)),
    });
    for (const m of messages) {
      if (typeof m?.method !== 'string' || m.method.startsWith('notifications/')) continue;
      audit({
        event: 'mcp.call',
        ...who,
        method: m.method,
        tool: rpcLabel(m),
        scope: scopeForRpc(m) ?? undefined,
        result: response.status < 400 ? 'ok' : 'error',
        status: response.status,
        latency_ms: now() - t0,
      });
    }
    return response;
  }

  return {
    fetch: fetchHandler,
    store,
    resourceServer,
    authServer,
    close: () => {
      clearInterval(sweep);
      if (!opts.store) store.close();
    },
  };
}

/** Tools that scope their reads and writes to the calling subject. */
export const TENANT_AWARE_TOOLS = new Set([
  'load_identity',
  'remember',
  'connectome_quarantine_list',
  'connectome_quarantine_promote',
  'connectome_quarantine_reject',
]);

function rpcLabel(m: any): string | undefined {
  if (m?.method === 'tools/call') return String(m.params?.name ?? '');
  if (m?.method === 'resources/read') return String(m.params?.uri ?? '');
  return undefined;
}

