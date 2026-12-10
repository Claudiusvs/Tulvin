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
 * Host/Origin validation per MCP spec security guidance:
 * - localhost-class hosts always allowed
 * - optional publicHost for the deployment's configured public endpoint
 *
 * OAuthError instances are caught and converted to 401 (not 500).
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

/**
 * Per-request context from an outer layer (the OAuth public listener): who is
 * calling, and which tools they may see. Tools read the caller from
 * `extra.http?.authInfo` (v2 SDK location); tools the filter rejects are never registered on the
 * request's server, so they are absent from tools/list and cannot be called.
 */
export interface McpRequestContext {
  authInfo?: AuthInfo;
  allowTool?: (name: string) => boolean;
}

const SERVER_INFO = {
  name: 'connectome',
  version: '0.1.0',
  title: 'Connectome — Tulvin unified memory subsystem',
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
   * Host / Origin validation. When omitted, only localhost-class hosts are
   * accepted.
   */
  publicHost?: string;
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
 */
const _allowToolMap = new Map<string, (name: string) => boolean>();
const ALLOW_TOOL_HEADER = 'x-connectome-request-id';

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

  // Host/Origin allowlists — localhost always allowed; publicHost added when configured.
  const allowedHosts = [...localhostAllowedHostnames(), ...(config.publicHost ? [config.publicHost] : [])];
  const allowedOrigins = [...localhostAllowedOrigins(), ...(config.publicHost ? [`https://${config.publicHost}`] : [])];

  const mcpHandler = createMcpHandler(({ authInfo, requestInfo }: SdkMcpRequestContext) => {
    // Retrieve per-request allowTool via the custom header the SDK clones.
    // We cannot use WeakMap<Request> because createLegacyStatelessFallback calls
    // request.clone() before passing `requestInfo` to this factory; the clone is
    // a different object. The header is preserved by clone(), so a string-keyed
    // Map survives the indirection.
    const reqId = requestInfo?.headers.get(ALLOW_TOOL_HEADER);
    const allowTool = reqId ? _allowToolMap.get(reqId) : undefined;

    const server = new McpServer(SERVER_INFO, config.instructions ? { instructions: config.instructions } : undefined);
    // filteredServer skips registrations for disallowed tools; autoAnnotate injects
    // title + annotations + _meta from the central TOOL_ANNOTATIONS table.
    const target0 = allowTool ? filteredServer(server, allowTool) : server;
    const target = autoAnnotate(target0, TOOL_ANNOTATIONS);

    registerAllTools(target, connectome);

    for (const provider of config.toolProviders ?? []) {
      try {
        provider(target, connectome);
      } catch (err) {
        console.warn(`[connectome/mcp] tool provider failed — skipped: ${(err as Error).message}`);
      }
    }

    return server;
  });

  /** Check Host and Origin headers; returns a Response on rejection, undefined on pass. */
  const checkHostOrigin = (request: Request): Response | undefined => {
    // If the Host header is absent (common in in-process / test-harness calls where the
    // Request is constructed programmatically without an explicit Host), fall back to the
    // URL's hostname. Browsers always send Host; absence implies a non-browser caller.
    if (!request.headers.get('host')) {
      try {
        const hostname = new URL(request.url).hostname;
        if (allowedHosts.includes(hostname)) return undefined;
      } catch { /* fall through to SDK validation */ }
    }
    const hostRejected = hostHeaderValidationResponse(request, allowedHosts);
    if (hostRejected) return hostRejected;
    return originValidationResponse(request, allowedOrigins);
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

    return _dispatch(request, requestId, startTs, undefined);
  };

  const handleAuthenticated = async (request: Request, ctx: McpRequestContext): Promise<Response> => {
    const requestId = randomUUID();
    const startTs = Date.now();
    log({ ts: startTs, level: 'info', requestId, msg: 'mcp.request', method: request.method, url: request.url });
    // No host/origin check here: handleAuthenticated is called by an already-authenticated
    // outer layer (e.g., the OAuth public listener) which is responsible for host security.
    // DNS-rebinding protection for the direct static-token path lives in handler() above.

    // Inject a unique request ID as a header so the factory can retrieve allowTool
    // even after the SDK clones the Request internally (clone preserves headers).
    let dispatchRequest = request;
    if (ctx.allowTool) {
      _allowToolMap.set(requestId, ctx.allowTool);
      dispatchRequest = new Request(request, {
        headers: new Headers({ ...Object.fromEntries(request.headers), [ALLOW_TOOL_HEADER]: requestId }),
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
        log({ ts: Date.now(), level: 'warn', requestId, msg: 'mcp.oauth_error', code: err.code, latency_ms: latency });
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

function defaultLogger(entry: Record<string, unknown>): void {
  console.log(JSON.stringify(entry));
}
