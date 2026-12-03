/**
 * mcp-client.ts — A tiny, dependency-free MCP HTTP client for the recall-eval
 * harness's `--via-mcp` mode.
 *
 * ── WHY THIS FILE EXISTS (the Kuzu single-writer problem) ──────────
 *
 * `scripts/recall-eval.ts`, in its default mode, constructs its OWN `Connectome`
 * instance — which opens the SQLite store AND the Kuzu graph DB. Kuzu is
 * SINGLE-WRITER: when the running Connectome server already holds the
 * write lock, a second open fails hard with:
 *
 *     Could not set lock on file: connectome-kuzu
 *
 * so the harness is un-runnable against the live store while the daemon is up.
 *
 * `--via-mcp` mode fixes this by running retrieval THROUGH the daemon over its
 * MCP HTTP endpoint — calling the `connectome_retrieve` tool. The daemon owns
 * the one-and-only Kuzu connection; this client opens NO database of any kind.
 * It is a thin JSON-RPC-over-HTTP caller, nothing more.
 *
 * ── WHY IT'S PURE (zero runtime deps) ────────────────────────────────────────
 *
 * This module imports ONLY `type Engram` (an `import type`, erased at runtime)
 * and the global `fetch`. It does NOT import `../engram` (the Connectome class),
 * so it drags in none of the native deps (ollama / sqlite-vec / kuzu) that are
 * absent from a local/CI checkout. That keeps the parsing helpers
 * (`parseSseJson`, `parseRetrieveResult`) unit-testable with hand-built fixtures
 * and no live server — mirroring the `eval/metrics.ts` pure-helper pattern.
 *
 * ── THE WIRE PROTOCOL ─────────────────────────────────────────────────────────
 *
 * The Connectome MCP server speaks Streamable HTTP (the MCP SDK's
 * `WebStandardStreamableHTTPServerTransport`). Concretely:
 *
 *   1. POST an `initialize` request. The response MAY carry an `mcp-session-id`
 *      header (stateful mode) or MAY NOT (a stateless daemon does not). Either
 *      is fine — we thread the header back on subsequent requests when present.
 *   2. POST a `notifications/initialized` (only needed in stateful mode; the
 *      daemon tolerates it being skipped, but we send it when we have a session).
 *   3. POST a `tools/call` for `connectome_retrieve`.
 *
 * Responses come back SSE-framed (`text/event-stream`): the JSON-RPC payload is
 * on the first `data:` line. `connectome_retrieve` returns a `CallToolResult`
 * whose `content[0].text` is the JSON-stringified `RetrieveResult[]` (each item
 * `{ engram, score, ... }`). We parse it back and hand the engrams + scores to
 * the same pure scoring functions the default mode uses — identical metrics,
 * different transport.
 */

import type { Engram } from '../types';

// ─── Config resolution ─────────────────────────────────────────────────────

export interface McpClientConfig {
  /** MCP HTTP endpoint. Default: $CONNECTOME_MCP_URL or http://localhost:8766/. */
  url: string;
  /** Bearer token. Default: $CONNECTOME_MCP_TOKEN (omitted if unset). */
  token?: string;
  /** Per-request timeout (ms). Default 30_000. */
  timeoutMs: number;
}

/**
 * Resolve the MCP client config from explicit overrides + env, matching the
 * idiom of `connectome-mcp-functional.ts` (the live health check):
 *   CONNECTOME_MCP_URL   (default http://localhost:8766/)
 *   CONNECTOME_MCP_TOKEN (optional bearer)
 */
export function resolveMcpClientConfig(
  overrides: { url?: string; token?: string; timeoutMs?: number } = {},
  env: Record<string, string | undefined> = process.env,
): McpClientConfig {
  return {
    url: overrides.url ?? env.CONNECTOME_MCP_URL ?? 'http://localhost:8766/',
    token: overrides.token ?? env.CONNECTOME_MCP_TOKEN,
    timeoutMs: overrides.timeoutMs ?? 30_000,
  };
}

// ─── Pure parsing helpers (unit-testable, no I/O) ────────────────────────────

/**
 * Parse a Streamable-HTTP / SSE response body into the JSON-RPC payload.
 *
 * The MCP transport frames responses as SSE: one or more `data:` lines carry the
 * JSON. We take the FIRST `data:` line (the JSON-RPC response object). If the
 * body is already plain JSON (some transports answer non-SSE for simple
 * requests), we fall back to parsing the whole body.
 *
 * Throws a descriptive Error if neither shape parses — never returns undefined.
 */
export function parseSseJson(body: string): any {
  const dataLine = body
    .split('\n')
    .map((l) => l.trimEnd())
    .find((l) => l.startsWith('data:'));
  if (dataLine) {
    const json = dataLine.slice('data:'.length).trim();
    try {
      return JSON.parse(json);
    } catch (err) {
      throw new Error(`failed to parse SSE data payload as JSON: ${(err as Error).message}`);
    }
  }
  // Fallback: maybe the whole body is plain JSON.
  const trimmed = body.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`failed to parse response body as JSON: ${(err as Error).message}`);
    }
  }
  throw new Error(`no SSE data line and body is not JSON (got: ${body.slice(0, 120)})`);
}

/**
 * Extract `RetrieveResult[]` (as `{ engram, score }[]`) from a `tools/call`
 * JSON-RPC response for `connectome_retrieve`.
 *
 * Shape: the result is a `CallToolResult` whose `content[0].text` is the
 * JSON-stringified array the tool returned (see `ok()` in `mcp/tools.ts`). This
 * helper validates the envelope, surfaces a JSON-RPC `error` as a thrown Error,
 * and returns the parsed engram+score pairs.
 */
export function parseRetrieveResult(
  rpc: any,
): Array<{ engram: Engram; score: number }> {
  if (rpc && rpc.error) {
    const e = rpc.error;
    throw new Error(`MCP error ${e.code ?? '?'}: ${e.message ?? JSON.stringify(e)}`);
  }
  const text = rpc?.result?.content?.[0]?.text;
  if (typeof text !== 'string') {
    // Some servers may return structuredContent directly.
    const sc = rpc?.result?.structuredContent;
    if (Array.isArray(sc)) return normalizeResults(sc);
    throw new Error(
      `unexpected tools/call result shape (no content[0].text): ${JSON.stringify(rpc?.result ?? rpc).slice(0, 200)}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`failed to parse connectome_retrieve payload: ${(err as Error).message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`connectome_retrieve payload is not an array: ${String(text).slice(0, 120)}`);
  }
  return normalizeResults(parsed);
}

/** Coerce an array of RetrieveResult-ish objects to { engram, score }[]. */
function normalizeResults(arr: unknown[]): Array<{ engram: Engram; score: number }> {
  return arr.map((r) => {
    const obj = (r ?? {}) as Record<string, unknown>;
    const engram = obj.engram as Engram | undefined;
    if (!engram || typeof engram !== 'object') {
      throw new Error(`retrieve result item missing .engram: ${JSON.stringify(r).slice(0, 120)}`);
    }
    const score = typeof obj.score === 'number' ? obj.score : 0;
    return { engram, score };
  });
}

// ─── Live MCP retrieval (the I/O — exercised only against a real daemon) ─────

/**
 * Arguments mirror the relevant subset of the engine's `RetrieveQuery` that the
 * `connectome_retrieve` MCP tool accepts. NOTE: deliberately NO `session_id` —
 * retrieval stays stateless (read-only; no plasticity side effects on the DB),
 * exactly as the default-mode harness intends.
 */
export interface ViaMcpRetrieveArgs {
  text: string;
  limit: number;
  types?: string[];
}

/**
 * Run ONE `connectome_retrieve` call through the daemon's MCP endpoint and
 * return the engrams + scores. Opens NO Kuzu / SQLite connection — the daemon
 * owns the single-writer graph lock; this is pure HTTP.
 *
 * `session` carries the optional `mcp-session-id` handed back at init; pass it
 * through so stateful daemons route to the same MCP session.
 */
export async function retrieveViaMcp(
  cfg: McpClientConfig,
  args: ViaMcpRetrieveArgs,
  session: { id?: string } = {},
  reqId = Math.floor(Math.random() * 1e9),
): Promise<Array<{ engram: Engram; score: number }>> {
  const rpc = await postRpc(
    cfg,
    {
      jsonrpc: '2.0',
      id: reqId,
      method: 'tools/call',
      params: {
        name: 'connectome_retrieve',
        arguments: {
          text: args.text,
          limit: args.limit,
          ...(args.types ? { types: args.types } : {}),
          // No session_id → stateless retrieval, no plasticity side effects.
        },
      },
    },
    session.id,
  );
  return parseRetrieveResult(rpc);
}

/**
 * Perform the MCP `initialize` handshake. Returns the optional session id (a
 * stateless daemon returns none — that's fine). Throws on a non-2xx
 * or unreachable endpoint with a clear, actionable message.
 */
export async function initMcpSession(cfg: McpClientConfig): Promise<{ id?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  let res: Response;
  try {
    res = await fetch(cfg.url, {
      method: 'POST',
      headers: rpcHeaders(cfg),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'recall-eval-via-mcp', version: '0.1.0' },
        },
      }),
      signal: controller.signal,
    });
  } catch (err) {
    throw new Error(
      `MCP init failed — could not reach ${cfg.url} (is the daemon up?): ${(err as Error).message}`,
    );
  } finally {
    clearTimeout(timer);
  }
  if (res.status >= 400) {
    const hint = res.status === 401 ? ' (check CONNECTOME_MCP_TOKEN)' : '';
    throw new Error(`MCP init returned HTTP ${res.status}${hint} from ${cfg.url}`);
  }
  const sessionId = res.headers.get('mcp-session-id') ?? undefined;
  // Stateful daemons want a notifications/initialized before tool calls; send it
  // when we have a session. Stateless daemons return no id → skip (harmless).
  if (sessionId) {
    const c2 = new AbortController();
    const t2 = setTimeout(() => c2.abort(), cfg.timeoutMs);
    try {
      await fetch(cfg.url, {
        method: 'POST',
        headers: { ...rpcHeaders(cfg), 'mcp-session-id': sessionId },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        signal: c2.signal,
      });
    } catch {
      // notifications/initialized is best-effort; ignore transport hiccups.
    } finally {
      clearTimeout(t2);
    }
  }
  return { id: sessionId };
}

// ─── Internal HTTP plumbing ──────────────────────────────────────────────────

function rpcHeaders(cfg: McpClientConfig): Record<string, string> {
  return {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}),
  };
}

async function postRpc(cfg: McpClientConfig, body: unknown, sessionId?: string): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  let res: Response;
  try {
    res = await fetch(cfg.url, {
      method: 'POST',
      headers: { ...rpcHeaders(cfg), ...(sessionId ? { 'mcp-session-id': sessionId } : {}) },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    throw new Error(`MCP request failed — ${cfg.url} unreachable: ${(err as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
  if (res.status >= 400) {
    const txt = await res.text().catch(() => '');
    throw new Error(`MCP request returned HTTP ${res.status} from ${cfg.url}: ${txt.slice(0, 200)}`);
  }
  return parseSseJson(await res.text());
}
