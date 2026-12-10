/**
 * Connectome MCP server.
 *
 * Composes McpServer + WebStandardStreamableHTTPServerTransport (works
 * on Bun's web-standard fetch API). Returns a single fetch handler that
 * can be passed to `Bun.serve`. Bearer-token auth is checked BEFORE the
 * MCP transport handles the request.
 *
 * Stateful mode by default — session ID is generated per init request +
 * required on subsequent requests.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { randomUUID } from 'node:crypto';
import type { Connectome } from '../engram';
import { registerAllTools } from './tools';
import { authorize, type AuthOptions } from './auth';
import type { ToolProvider } from '../plugin';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';

/**
 * Per-request context from an outer layer (the OAuth public listener): who is
 * calling, and which tools they may see. Tools read the caller from
 * `extra.authInfo`; tools the filter rejects are never registered on the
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
   * When true, run in stateless mode (no session id). Useful for tests
   * + tools that don't track conversation state. Default false (stateful).
   */
  stateless?: boolean;
  /**
   * Optional structured-log sink. When omitted, logs go to console.log.
   */
  log?: (entry: Record<string, unknown>) => void;
  /**
   * Plugin-contributed MCP tool providers (plugin API). Each is invoked
   * on every session's McpServer AFTER the built-in `connectome_*` tools, so a
   * plugin contributes tools without editing core. A provider that throws is
   * logged + skipped (failure isolation).
   */
  toolProviders?: ToolProvider[];
  /** Server instructions sent to clients in the initialize result. */
  instructions?: string;
}

export interface ConnectomeMcpHandle {
  /** Pass to Bun.serve({ fetch: handle.handler }). */
  handler: (request: Request) => Promise<Response>;
  /**
   * Serve an MCP request that an outer layer has already authenticated
   * (no static-token check). Always stateless: a fresh server per request,
   * registered with only the tools `ctx.allowTool` admits.
   */
  handleAuthenticated: (request: Request, ctx: McpRequestContext) => Promise<Response>;
  /** Close the underlying MCP server + transport. */
  close: () => Promise<void>;
  /** The McpServer instance (for diagnostics). */
  server: McpServer;
}

/**
 * Build a Connectome MCP server bound to the given Connectome instance. Returns a
 * single fetch handler suitable for Bun.serve.
 *
 * Per-session McpServer + transport pattern (the SDK's canonical
 * stateful design). Each new client (no `mcp-session-id` header) gets
 * a fresh McpServer + transport pair created inside an `initialize`
 * request; the transport's `onsessioninitialized` callback registers
 * the pair into the session map keyed by the generated session id.
 * Subsequent requests with that session id route to the same pair.
 *
 * Why per-session servers: the McpServer's init-state is per-instance
 * (each one accepts exactly one `initialize` handshake). Sharing one
 * server across all clients makes only the first client's init succeed
 * — every subsequent client gets "Server already initialized." A
 * one-server-per-session map is the only correct stateful topology.
 *
 * The `stateless` flag still exists for tests that don't want to deal
 * with session ids; it short-circuits to a fresh per-request pair.
 */
interface SessionEntry {
  server: McpServer;
  transport: WebStandardStreamableHTTPServerTransport;
}

export async function createConnectomeMcpServer(connectome: Connectome, config: ConnectomeMcpServerConfig = {}): Promise<ConnectomeMcpHandle> {
  const log = config.log ?? defaultLogger;
  const sessions = new Map<string, SessionEntry>();

  // Stateless mode MUST build a fresh transport per request. The MCP SDK's
  // WebStandardStreamableHTTPServerTransport sets _hasHandledRequest=true after
  // the first request and throws 'Stateless transport cannot be reused across
  // requests' on every later one. Per-request transport construction is the
  // SDK's contract for stateless mode.

  const handler = async (request: Request): Promise<Response> => {
    const requestId = randomUUID();
    const startTs = Date.now();
    log({ ts: startTs, level: 'info', requestId, msg: 'mcp.request', method: request.method, url: request.url });

    const auth = authorize(request, config.auth);
    if (!auth.ok) {
      const latency = Date.now() - startTs;
      log({ ts: Date.now(), level: 'warn', requestId, msg: 'mcp.unauthorized', latency_ms: latency });
      return auth.response!;
    }

    return serve(request, requestId, startTs, {});
  };

  const serve = async (request: Request, requestId: string, startTs: number, ctx: McpRequestContext, forceStateless = false): Promise<Response> => {
    let entry: SessionEntry;
    if (config.stateless || forceStateless) {
      // Build a fresh transport-server pair for THIS request. The McpServer
      // build is cheap; the transport's stateless flag short-circuits
      // session generation. ~5-15ms per request — acceptable overhead given
      // the SDK requires it.
      entry = await buildPair(connectome, undefined, undefined, config.toolProviders, ctx.allowTool, config.instructions);
    } else {
      const sessionId = request.headers.get('mcp-session-id');
      const existing = sessionId ? sessions.get(sessionId) : null;
      if (existing) {
        entry = existing;
      } else {
        // No session yet — assume this is an `initialize`. Build a fresh
        // pair; the transport's onsessioninitialized callback registers
        // the new session id against the map.
        entry = await buildPair(connectome, sessions, undefined, config.toolProviders, undefined, config.instructions);
      }
    }

    try {
      const response = await entry.transport.handleRequest(request, ctx.authInfo ? { authInfo: ctx.authInfo } : undefined);
      const latency = Date.now() - startTs;
      log({
        ts: Date.now(),
        level: 'info',
        requestId,
        msg: 'mcp.response',
        status: response.status,
        latency_ms: latency,
      });
      return response;
    } catch (err) {
      const latency = Date.now() - startTs;
      log({
        ts: Date.now(),
        level: 'error',
        requestId,
        msg: 'mcp.error',
        error: (err as Error).message,
        latency_ms: latency,
      });
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: (err as Error).message } }),
        { status: 500, headers: { 'content-type': 'application/json' } },
      );
    }
  };

  const handleAuthenticated = (request: Request, ctx: McpRequestContext): Promise<Response> =>
    serve(request, randomUUID(), Date.now(), ctx, true);

  return {
    handler,
    handleAuthenticated,
    server: new McpServer(SERVER_INFO), // diagnostics handle (no real per-instance server in stateless mode)
    close: async () => {
      for (const e of sessions.values()) {
        try { await e.transport.close(); } catch {}
        try { await e.server.close(); } catch {}
      }
      sessions.clear();
    },
  };
}

async function buildPair(
  connectome: Connectome,
  sessionMap: Map<string, SessionEntry> | undefined,
  presetSessionId: string | undefined,
  toolProviders: ToolProvider[] = [],
  allowTool?: (name: string) => boolean,
  instructions?: string,
): Promise<SessionEntry> {
  const server = new McpServer(SERVER_INFO, instructions ? { instructions } : undefined);
  const target = allowTool ? filteredServer(server, allowTool) : server;
  registerAllTools(target, connectome);
  // Plugin-contributed tools. Invoked after the built-in tools; a
  // provider that throws is logged + skipped so one bad plugin can't break
  // the server.
  for (const provider of toolProviders) {
    try {
      provider(target, connectome);
    } catch (err) {
      console.warn(`[connectome/mcp] tool provider failed — skipped: ${(err as Error).message}`);
    }
  }

  let registered: SessionEntry | null = null;
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: sessionMap ? () => randomUUID() : undefined,
    onsessioninitialized: sessionMap
      ? (sid: string) => {
          if (registered) sessionMap.set(sid, registered);
        }
      : undefined,
    onsessionclosed: sessionMap
      ? (sid: string) => {
          sessionMap.delete(sid);
        }
      : undefined,
  });
  await server.connect(transport);

  registered = { server, transport };
  return registered;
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
      if (prop === 'tool') {
        return (name: string, ...rest: unknown[]) =>
          allow(name) ? (target.tool as any).call(target, name, ...rest) : inert;
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

function defaultLogger(entry: Record<string, unknown>): void {
  // Single-line JSON for log aggregation.
  console.log(JSON.stringify(entry));
}
