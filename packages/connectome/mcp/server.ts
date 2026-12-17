/**
 * Connectome MCP server — SDK v2 (createMcpHandler, dual-era).
 *
 * Serves BOTH MCP protocol eras from the same URL:
 *   - 2026-07-28 "modern" era: stateless, server/discover
 *   - 2025 "legacy" era: session-based, initialize handshake (default: 'stateless' fallback)
 *
 * Uses @modelcontextprotocol/server 2.5.0 createMcpHandler() which natively handles
 * both eras. The factory is called once per HTTP request and returns a fresh McpServer.
 *
 * Host/Origin validation — per MCP spec §security:
 *
 *   DNS rebinding requires a browser. Browsers always send an Origin header on
 *   cross-origin requests. Server-to-server callers (the interactive harness → Connectome via
 *   Docker hostname, Mac Claude Code → Connectome via tailnet) never send Origin and
 *   are not rebinding targets. Therefore:
 *
 *   - Origin validation is ALWAYS applied when an Origin header is present.
 *     This is the primary browser-side protection.
 *
 *   - Host validation is applied ONLY when an explicit allowlist is configured
 *     (config.allowedHosts / env CONNECTOME_ALLOWED_HOSTS, or config.publicHost).
 *     Without an explicit allowlist the tailnet/static-token listener accepts any
 *     Host on bearer-authenticated requests — the bearer token is the security
 *     boundary for server-to-server callers. With an explicit list, only those
 *     hosts plus localhost-class addresses are accepted.
 *
 * OAuthError instances are caught and converted to 401 (not 500).
 *
 * allowTool header hardening:
 *   The x-connectome-request-id header is Connectome-internal. Any client-supplied
 *   copy is stripped before dispatch in both handler() and handleAuthenticated() so
 *   a caller can never point the factory at another request's allowTool map entry.
 *   The factory fails closed (no tools registered) when the header is present but
 *   the map has no matching entry — this guards against any unexpected path where
 *   the header survives to the factory without a valid map entry.
 */

import {
  McpServer,
  createMcpHandler,
  OAuthError,
  hostHeaderValidationResponse,
  originValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
} from '@modelcontextprotocol/server';
import type { AuthInfo, McpRequestContext as SdkMcpRequestContext } from '@modelcontextprotocol/server';
import { randomUUID } from 'node:crypto';
import type { Connectome } from '../engram';
import { registerAllTools } from './tools';
import { authorize, type AuthOptions } from './auth';
import type { ToolProvider } from '../plugin';
import { autoAnnotate, TOOL_ANNOTATIONS } from './tool-annotations';
import { scopeForTool } from './oauth/scopes';
import { confirmGate } from './confirm';

/**
 * Per-request context from an outer layer (the OAuth public listener): who is
 * calling, and which tools they may see. Tools read the caller from
 * `extra.http?.authInfo` (v2 SDK location); tools the filter rejects are never
 * registered on the request's server, so they are absent from tools/list and
 * cannot be called.
 */
export interface McpRequestContext {
  authInfo?: AuthInfo;
  allowTool?: (name: string) => boolean;
}

const SERVER_INFO = {
  // Apps that add a connector by URL suggest this as its name, so it is the
  // product name. Connectome stays the name of the memory engine inside.
  name: 'Tulvin',
  version: '0.1.0',
  title: 'Tulvin — memory and identity (Connectome)',
};

export interface ConnectomeMcpServerConfig {
  auth?: AuthOptions;
  /**
   * Kept for compatibility — in SDK v2 all requests are inherently per-request
   * (factory-based); this flag no longer changes server behavior but is accepted
   * silently so callers need not change.
   */
  stateless?: boolean;
  /**
   * Optional structured-log sink. When omitted, logs go to console.log.
   */
  log?: (entry: Record<string, unknown>) => void;
  /**
   * Plugin-contributed MCP tool providers (plugin API). Each is invoked on
   * the server instance created for every request AFTER the built-in
   * `connectome_*` tools, so a plugin contributes tools without editing core.
   * A provider that throws is logged + skipped (failure isolation).
   */
  toolProviders?: ToolProvider[];
  /** Server instructions sent to clients in the initialize result. */
  instructions?: string;
  /**
   * Hostname of the public endpoint (e.g. "connectome.example.com") for
   * Origin and Host validation on the public OAuth listener.
   */
  publicHost?: string;
  /**
   * Additional hostnames to accept on the tailnet/static-token listener, beyond
   * localhost-class addresses. When this list is empty AND publicHost is not set,
   * Host validation is skipped for bearer-authenticated requests (Origin is still
   * checked when present). Set via env CONNECTOME_ALLOWED_HOSTS (comma-separated).
   *
   * Example VPS Docker callers that need this only if strict Host validation is
   * wanted: "connectome", "connectome:8766". Without this list, those callers
   * already work because Host validation is opt-in.
   */
  allowedHosts?: string[];
}

export interface ConnectomeMcpHandle {
  /** Pass to Bun.serve({ fetch: handle.handler }). */
  handler: (request: Request) => Promise<Response>;
  /**
   * Serve an MCP request that an outer layer has already authenticated
   * (no static-token check). The factory creates a per-request server
   * registered with only the tools `ctx.allowTool` admits.
   */
  handleAuthenticated: (request: Request, ctx: McpRequestContext) => Promise<Response>;
  /** Close the underlying MCP handler (tears down in-flight modern exchanges). */
  close: () => Promise<void>;
  /**
   * A diagnostic McpServer instance (not connected to any transport).
   * In SDK v2 the real servers are per-request; this is provided solely
   * for callers that check `handle.server` for diagnostics.
   */
  server: McpServer;
}

/**
 * Map used to pass an allowTool predicate from handleAuthenticated() into
 * the createMcpHandler factory.
 *
 * The v2 SDK's createLegacyStatelessFallback calls request.clone() internally
 * and passes the CLONE as `requestInfo` to the factory — a WeakMap keyed on the
 * original Request therefore returns undefined in the factory. We inject a unique
 * per-request ID as a custom header before dispatch; since clone() copies headers,
 * the factory can read the same header from the clone and look up this Map.
 *
 * Security: x-connectome-request-id is stripped from any client-supplied request
 * before we inject our own, so a caller can never forge this header to gain another
 * request's tool scope.
 */
const _allowToolMap = new Map<string, (name: string) => boolean>();
const ALLOW_TOOL_HEADER = 'x-connectome-request-id';

/** Strip the internal allowTool header from a client-supplied request. */
function stripAllowToolHeader(request: Request): Request {
  if (!request.headers.has(ALLOW_TOOL_HEADER)) return request;
  const headers = new Headers(request.headers);
  headers.delete(ALLOW_TOOL_HEADER);
  return new Request(request, { headers });
}

/**
 * Build a Connectome MCP server bound to the given Connectome instance.
 * Returns a single fetch handler suitable for Bun.serve.
 *
 * Uses createMcpHandler() — the v2 SDK's canonical HTTP entry-point that
 * natively serves both MCP protocol eras ('stateless' fallback for 2025 legacy
 * traffic, full 2026-07-28 for modern clients) from the same URL.
 */
export async function createConnectomeMcpServer(connectome: Connectome, config: ConnectomeMcpServerConfig = {}): Promise<ConnectomeMcpHandle> {
  const log = config.log ?? defaultLogger;

  // Origin allowlist: always enforced when Origin header is present.
  const allowedOrigins = [
    ...localhostAllowedOrigins(),
    ...(config.publicHost ? [`https://${config.publicHost}`] : []),
  ];

  // Host allowlist: only enforced when an explicit list is configured.
  // Without publicHost or allowedHosts the tailnet listener skips Host validation
  // so Docker hostnames (connectome:8766) and tailnet IPs work without configuration.
  const extraHosts = config.allowedHosts ?? [];
  const strictHostNames = [
    ...localhostAllowedHostnames(),
    ...(config.publicHost ? [config.publicHost] : []),
    ...extraHosts,
  ];
  const strictHostValidation = extraHosts.length > 0 || !!config.publicHost;

  const mcpHandler = createMcpHandler(({ authInfo, requestInfo }: SdkMcpRequestContext) => {
    // Retrieve per-request allowTool via the custom header the SDK clones.
    // We cannot use WeakMap<Request> because createLegacyStatelessFallback calls
    // request.clone() before passing `requestInfo` to this factory; the clone is
    // a different object. The header is preserved by clone(), so a string-keyed
    // Map survives the indirection.
    //
    // Security: handler() always strips the header from client-supplied requests
    // before dispatch, so this header is only present when handleAuthenticated()
    // injected it. If present but missing from the map (unexpected), fail CLOSED:
    // return a server with no tools rather than granting all tools.
    const reqId = requestInfo?.headers.get(ALLOW_TOOL_HEADER) ?? null;

    const server = new McpServer(SERVER_INFO, config.instructions ? { instructions: config.instructions } : undefined);

    if (reqId !== null) {
      // Header present: this request came through handleAuthenticated().
      const allowTool = _allowToolMap.get(reqId);
      if (!allowTool) {
        // Map entry missing — fail CLOSED: return server with no tools registered.
        // This guards against any unexpected path where the header survives to the
        // factory without a valid map entry (e.g. if the finally block fires too
        // early due to a future refactor).
        log({ ts: Date.now(), level: 'error', msg: 'mcp.factory_fail_closed', reqId });
        return server;
      }
      // filteredServer skips registrations for disallowed tools; autoAnnotate injects
      // title + annotations + _meta from the central TOOL_ANNOTATIONS table.
      const target0 = filteredServer(server, allowTool);
      // Over the internet, every admin tool that changes state asks the person
      // first (MCP elicitation), and fails closed where the client can't ask.
      const target1 = confirmingServer(target0, needsPublicConfirmation);
      const target = autoAnnotate(target1, TOOL_ANNOTATIONS);
      registerAllTools(target, connectome);
      for (const provider of config.toolProviders ?? []) {
        try { provider(target, connectome); } catch (err) {
          console.warn(`[connectome/mcp] tool provider failed — skipped: ${(err as Error).message}`);
        }
      }
      return server;
    }

    // No header: static-token / unauthenticated path — register all tools.
    const target = autoAnnotate(server, TOOL_ANNOTATIONS);
    registerAllTools(target, connectome);
    for (const provider of config.toolProviders ?? []) {
      try { provider(target, connectome); } catch (err) {
        console.warn(`[connectome/mcp] tool provider failed — skipped: ${(err as Error).message}`);
      }
    }
    return server;
  });

  /**
   * Check Host and Origin headers for the tailnet/static-token listener.
   *
   * Per MCP spec §security:
   *   - Origin is ALWAYS validated when present (primary DNS-rebinding defense).
   *     Browsers always send Origin on cross-origin requests.
   *   - Host is validated ONLY when strictHostValidation is true (opt-in).
   *     Server-to-server callers like the interactive harness (connectome:8766) or tailnet IPs
   *     never send Origin and are not rebinding targets; bearer token is sufficient.
   */
  const checkHostOrigin = (request: Request): Response | undefined => {
    // Always check Origin when present — primary DNS-rebinding defense.
    const originRejected = originValidationResponse(request, allowedOrigins);
    if (originRejected) return originRejected;

    // Host validation is opt-in: skip unless an explicit allowlist is configured.
    if (!strictHostValidation) return undefined;

    // With strict host validation: absent Host header → check URL hostname.
    // Browsers always send Host; absence implies a non-browser (in-process) caller.
    if (!request.headers.get('host')) {
      try {
        const hostname = new URL(request.url).hostname;
        if (strictHostNames.includes(hostname)) return undefined;
      } catch { /* fall through to SDK validation */ }
    }
    return hostHeaderValidationResponse(request, strictHostNames);
  };

  const handler = async (request: Request): Promise<Response> => {
    const requestId = randomUUID();
    const startTs = Date.now();
    log({ ts: startTs, level: 'info', requestId, msg: 'mcp.request', method: request.method, url: request.url });

    const hostErr = checkHostOrigin(request);
    if (hostErr) {
      log({ ts: Date.now(), level: 'warn', requestId, msg: 'mcp.host_rejected', status: hostErr.status });
      return hostErr;
    }

    const auth = authorize(request, config.auth);
    if (!auth.ok) {
      const latency = Date.now() - startTs;
      log({ ts: Date.now(), level: 'warn', requestId, msg: 'mcp.unauthorized', latency_ms: latency });
      return auth.response!;
    }

    // Strip any client-supplied x-connectome-request-id before dispatch.
    // A malicious caller must not be able to point the factory at another
    // request's allowTool map entry.
    return _dispatch(stripAllowToolHeader(request), requestId, startTs, undefined);
  };

  const handleAuthenticated = async (request: Request, ctx: McpRequestContext): Promise<Response> => {
    const requestId = randomUUID();
    const startTs = Date.now();
    log({ ts: startTs, level: 'info', requestId, msg: 'mcp.request', method: request.method, url: request.url });
    // No host/origin check here: handleAuthenticated is called by an already-authenticated
    // outer layer (e.g., the OAuth public listener) which is responsible for host security.
    // DNS-rebinding protection for the direct static-token path lives in handler() above.

    // Strip any client-supplied x-connectome-request-id BEFORE injecting our own.
    // This ensures the factory always reads the UUID we set, never one the client
    // may have pre-injected to try to alias another request's allowTool entry.
    //
    // Read the body into memory first. The public listener has already cloned this request,
    // and under Bun 1.3.13 re-wrapping a cloned socket request leaves a body that never ends.
    const body = request.body ? await request.text() : undefined;
    let dispatchRequest = stripAllowToolHeader(
      new Request(request.url, { method: request.method, headers: request.headers, body, signal: request.signal }),
    );
    if (ctx.allowTool) {
      _allowToolMap.set(requestId, ctx.allowTool);
      dispatchRequest = new Request(dispatchRequest, {
        headers: new Headers({ ...Object.fromEntries(dispatchRequest.headers), [ALLOW_TOOL_HEADER]: requestId }),
      });
    }
    try {
      return await _dispatch(dispatchRequest, requestId, startTs, ctx.authInfo);
    } finally {
      _allowToolMap.delete(requestId);
    }
  };

  const _dispatch = async (request: Request, requestId: string, startTs: number, authInfo: AuthInfo | undefined): Promise<Response> => {
    try {
      const response = await mcpHandler.fetch(request, authInfo ? { authInfo } : undefined);
      const latency = Date.now() - startTs;
      log({ ts: Date.now(), level: 'info', requestId, msg: 'mcp.response', status: response.status, latency_ms: latency });
      return response;
    } catch (err) {
      const latency = Date.now() - startTs;
      // OAuthError → 401 (spec says invalid tokens must yield 401, not 500)
      if (err instanceof OAuthError) {
        log({ ts: Date.now(), level: 'warn', requestId, msg: 'mcp.oauth_error', code: (err as any).code, latency_ms: latency });
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: err.message }, id: null }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        );
      }
      log({ ts: Date.now(), level: 'error', requestId, msg: 'mcp.error', error: (err as Error).message, latency_ms: latency });
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: (err as Error).message } }),
        { status: 500, headers: { 'content-type': 'application/json' } },
      );
    }
  };

  return {
    handler,
    handleAuthenticated,
    server: new McpServer(SERVER_INFO),
    close: async () => { mcpHandler.close(); },
  };
}

/**
 * A view of an McpServer whose registerTool skips tools the filter rejects.
 * The skipped registration returns an inert handle, so code that enables,
 * disables or updates its tool keeps working.
 */
function filteredServer(server: McpServer, allow: (name: string) => boolean): McpServer {
  const inert = { enable() {}, disable() {}, remove() {}, update() {}, enabled: false };
  return new Proxy(server, {
    get(target, prop, receiver) {
      if (prop === 'registerTool') {
        return (name: string, ...rest: unknown[]) =>
          allow(name) ? (target.registerTool as any).call(target, name, ...rest) : inert;
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

/** Admin tools that already ask for confirmation themselves (gateway-ops.ts). */
const SELF_CONFIRMING = new Set(['vault_write', 'vault_move', 'ops_run']);

/**
 * True when a tool reached over the public listener must be confirmed by the
 * person before it runs: it needs the `admin` or `delegate` scope (delegate
 * hands a task to the agent harness, which can act on its own), changes state
 * (not readOnlyHint) and does not confirm on its own. A tool missing from the
 * annotation table counts as changing state.
 */
export function needsPublicConfirmation(name: string): boolean {
  if (SELF_CONFIRMING.has(name)) return false;
  const scope = scopeForTool(name);
  // Delegate tools carry a deployment-chosen prefix (e.g. alfred_*), so judge
  // them by suffix: only <prefix>_start changes anything.
  if (scope === 'delegate') return name.endsWith('_start');
  if (scope !== 'admin') return false;
  return TOOL_ANNOTATIONS[name]?.annotations?.readOnlyHint !== true;
}

/**
 * Wrap the handler of each tool `needs` names: before it runs, ask the person
 * through the YES prompt (./confirm.ts), and refuse when they decline, when the
 * answer does not match this exact call, or when the client cannot ask.
 */
export function confirmingServer(server: McpServer, needs: (name: string) => boolean): McpServer {
  return new Proxy(server, {
    get(target, prop, receiver) {
      if (prop === 'registerTool') {
        return (name: string, ...rest: unknown[]) => {
          if (needs(name) && typeof rest[rest.length - 1] === 'function') {
            const handler = rest[rest.length - 1] as (...a: any[]) => unknown;
            rest[rest.length - 1] = async (...a: any[]) => {
              const extra = a[a.length - 1] ?? {};
              const args = a.length > 1 ? a[0] : {};
              const gate = confirmGate(extra, name, `Run the admin tool ${name} on your memory?`, { tool: name, arguments: args ?? {} });
              if (gate.kind === 'ask') return gate.result;
              if (gate.kind === 'refused') {
                return {
                  content: [{ type: 'text' as const, text: `${name} refused: ${gate.reason}. This admin tool runs over the internet only after you confirm it in the prompt.` }],
                  isError: true,
                };
              }
              return handler(...a);
            };
          }
          return (target.registerTool as any).call(target, name, ...rest);
        };
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

function defaultLogger(entry: Record<string, unknown>): void {
  console.log(JSON.stringify(entry));
}
