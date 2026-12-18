/**
 * Upstream MCP proxy module — phase 5.2b
 *
 * Re-exports tools from a configured list of upstream MCP servers as
 * `<server_name>__<tool_name>` on the Connectome endpoint.
 *
 * Security properties:
 *   - No token passthrough: the proxy uses its own per-upstream credentials,
 *     never the client's OAuth token. The client's token never leaves the VPS.
 *   - SSRF guard: upstream URLs are checked against a blocklist of private and
 *     Tailscale ranges before each call. Allowlisted hosts bypass the block.
 *     Blocked ranges: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 127.0.0.0/8,
 *     ::1, 169.254.0.0/16 (link-local), 100.64.0.0/10 (Tailscale / CGNAT),
 *     and the metadata IP 169.254.169.254.
 *   - Curated annotations: each upstream entry in the config table carries its
 *     own annotation overrides; unknown upstream tools default to
 *     { readOnlyHint: false, destructiveHint: true, openWorldHint: true }.
 *   - Taint: when a proxied tool returns and the tool is marked `returnsTaint`
 *     in its config, the session is flagged tainted (ops tools require re-confirmation).
 *   - Scopes: every proxied tool needs `tools` unless its upstream or the tool
 *     names another scope; the scope is registered with the OAuth layer, which
 *     refuses `<upstream>__<tool>` names it never saw (they fall to admin).
 *   - Sessions: the SDK client keeps one MCP session per upstream and re-opens
 *     it once when the upstream has forgotten it (a restart).
 *   - Default config is empty: nothing is proxied unless the operator configures it.
 *
 * Config (env):
 *   CONNECTOME_PROXY_CONFIG   path to a JSON file (or a JSON literal) with the
 *                             proxy config (see ProxyConfig below). Default: none.
 *
 * Example config JSON:
 *   {
 *     "upstreams": [
 *       {
 *         "name": "playwright",
 *         "url": "http://playwright:3000/mcp",
 *         "token": "...",
 *         "allowlist": [],
 *         "tools": {
 *           "browser_navigate": { "returnsTaint": true },
 *           "browser_snapshot": { "returnsTaint": true }
 *         }
 *       }
 *     ]
 *   }
 */

import { z } from 'zod';
import { readFileSync, existsSync } from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/server';
import type { AuthInfo } from '@modelcontextprotocol/server';
import type { ToolProvider } from '../plugin';
import type { Connectome } from '../engram';
import { setTaint } from './gateway-ops';
import { isScope, registerProxyToolScope } from './oauth/scopes';

// ─── SSRF guard ───────────────────────────────────────────────────────────────

/**
 * RFC1918 + loopback + link-local + Tailscale / CGNAT + metadata IP ranges.
 * Any URL whose resolved hostname is in these ranges is blocked unless it
 * appears in the per-upstream `allowlist`.
 */
const BLOCKED_PREFIXES: Array<[string, number]> = [
  // IPv4 private / loopback / link-local / Tailscale (100.64/10) / metadata
  ['10.', 8],
  ['172.16.', 12],
  ['172.17.', 12],
  ['172.18.', 12],
  ['172.19.', 12],
  ['172.20.', 12],
  ['172.21.', 12],
  ['172.22.', 12],
  ['172.23.', 12],
  ['172.24.', 12],
  ['172.25.', 12],
  ['172.26.', 12],
  ['172.27.', 12],
  ['172.28.', 12],
  ['172.29.', 12],
  ['172.30.', 12],
  ['172.31.', 12],
  ['192.168.', 16],
  ['127.', 8],
  ['169.254.', 16],
  ['100.64.', 10],
  ['100.65.', 10],
  ['100.66.', 10],
  ['100.67.', 10],
  ['100.68.', 10],
  ['100.69.', 10],
  ['100.70.', 10],
  ['100.71.', 10],
  ['100.72.', 10],
  ['100.73.', 10],
  ['100.74.', 10],
  ['100.75.', 10],
  ['100.76.', 10],
  ['100.77.', 10],
  ['100.78.', 10],
  ['100.79.', 10],
  ['100.80.', 10],
  ['100.81.', 10],
  ['100.82.', 10],
  ['100.83.', 10],
  ['100.84.', 10],
  ['100.85.', 10],
  ['100.86.', 10],
  ['100.87.', 10],
  ['100.88.', 10],
  ['100.89.', 10],
  ['100.90.', 10],
  ['100.91.', 10],
  ['100.92.', 10],
  ['100.93.', 10],
  ['100.94.', 10],
  ['100.95.', 10],
  ['100.96.', 10],
  ['100.97.', 10],
  ['100.98.', 10],
  ['100.99.', 10],
  ['100.100.', 10],
  ['100.101.', 10],
  ['100.102.', 10],
  ['100.103.', 10],
  ['100.104.', 10],
  ['100.105.', 10],
  ['100.106.', 10],
  ['100.107.', 10],
  ['100.108.', 10],
  ['100.109.', 10],
  ['100.110.', 10],
  ['100.111.', 10],
  ['100.112.', 10],
  ['100.113.', 10],
  ['100.114.', 10],
  ['100.115.', 10],
  ['100.116.', 10],
  ['100.117.', 10],
  ['100.118.', 10],
  ['100.119.', 10],
  ['100.120.', 10],
  ['100.121.', 10],
  ['100.122.', 10],
  ['100.123.', 10],
  ['100.124.', 10],
  ['100.125.', 10],
  ['100.126.', 10],
  ['100.127.', 10],
];

// IPv6 blocked: loopback and link-local
const BLOCKED_IPV6_PREFIXES = ['::1', 'fe80:', 'fc00:', 'fd'];

/** Returns true when the hostname is in a blocked IP range. */
export function isBlockedHost(hostname: string): boolean {
  // Strip brackets from IPv6
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  // Exact block: metadata IP
  if (h === '169.254.169.254') return true;
  // IPv4 checks
  for (const [prefix] of BLOCKED_PREFIXES) {
    if (h.startsWith(prefix)) return true;
  }
  // IPv6 checks
  for (const p of BLOCKED_IPV6_PREFIXES) {
    if (h === p || h.startsWith(p)) return true;
  }
  return false;
}

/**
 * Returns an error string when the URL should be blocked, null when it is safe.
 * Allowlisted hostnames bypass the IP check.
 */
export function checkSsrf(url: string, allowlist: string[] = []): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return `Invalid URL: "${url}"`;
  }
  const hostname = parsed.hostname;
  if (allowlist.includes(hostname)) return null; // explicitly allow-listed
  if (isBlockedHost(hostname)) {
    return `SSRF blocked: "${hostname}" is in a private/Tailscale address range. Add it to the upstream allowlist if this is intentional.`;
  }
  return null;
}

// ─── Config types ─────────────────────────────────────────────────────────────

export interface ProxyToolConfig {
  /** Override the auto-detected scope for this tool. */
  scope?: string;
  /** If true, calling this tool marks the session as tainted. */
  returnsTaint?: boolean;
  /** Override annotations for this tool. */
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

export interface UpstreamConfig {
  /** Short name used as the prefix: `<name>__<tool>`. Must match [a-z0-9_-]+. */
  name: string;
  /** HTTP URL of the upstream MCP server. */
  url: string;
  /** Bearer token to send to the upstream (never the client's token). */
  token?: string;
  /** Hostnames to allow even if they are in blocked IP ranges. */
  allowlist?: string[];
  /** Per-tool config overrides. Tools not listed get default safe annotations. */
  tools?: Record<string, ProxyToolConfig>;
  /** Scope every tool of this upstream needs unless the tool names its own (default `tools`). */
  scope?: string;
  /** Mark every tool of this upstream as returning untrusted content. */
  returnsTaint?: boolean;
  /** Annotations for every tool of this upstream (a tool's own win). */
  annotations?: ProxyToolConfig['annotations'];
  /** Only re-export these upstream tools. */
  include?: string[];
  /** Never re-export these upstream tools. */
  exclude?: string[];
}

export interface ProxyConfig {
  upstreams: UpstreamConfig[];
}

/** Default annotations for proxied tools: treat as potentially destructive and open-world. */
const DEFAULT_PROXY_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};

// ─── Config loading ───────────────────────────────────────────────────────────

export function loadProxyConfig(envValue?: string): ProxyConfig | null {
  if (!envValue) return null;
  let raw: string;
  if (envValue.startsWith('{')) {
    // Inline JSON literal
    raw = envValue;
  } else if (existsSync(envValue)) {
    raw = readFileSync(envValue, 'utf-8');
  } else {
    throw new Error(`CONNECTOME_PROXY_CONFIG: file not found: "${envValue}"`);
  }
  try {
    const cfg = JSON.parse(raw) as ProxyConfig;
    for (const up of cfg.upstreams ?? []) {
      if (!/^[a-z0-9_-]+$/.test(up.name)) {
        throw new Error(`Upstream name must be [a-z0-9_-]: "${up.name}"`);
      }
    }
    return cfg;
  } catch (e) {
    throw new Error(`CONNECTOME_PROXY_CONFIG: invalid JSON: ${(e as Error).message}`);
  }
}

// ─── MCP client (SDK; one connection per upstream, re-opened on failure) ─────

interface McpToolDef {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

type SdkClient = import('@modelcontextprotocol/client').Client;

const UPSTREAM_TIMEOUT_MS = Number(process.env.CONNECTOME_PROXY_TIMEOUT_MS ?? 120_000);

/**
 * A live MCP session with one upstream. Uses the SDK's Streamable HTTP client,
 * so upstreams that need `initialize` and an `Mcp-Session-Id` header work, as do
 * stateless ones. The SSRF guard runs inside the fetch, before every request.
 */
export class UpstreamSession {
  private client: SdkClient | null = null;
  private connecting: Promise<SdkClient> | null = null;

  constructor(private readonly up: UpstreamConfig) {}

  private guardedFetch(): typeof fetch {
    const { token, allowlist } = this.up;
    return ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
      const ssrfErr = checkSsrf(url, allowlist);
      if (ssrfErr) return Promise.reject(new Error(ssrfErr));
      const headers = new Headers(init?.headers);
      if (token) headers.set('authorization', `Bearer ${token}`);
      return fetch(input as RequestInfo, { ...(init ?? {}), headers, signal: init?.signal ?? AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
    }) as unknown as typeof fetch;
  }

  private async connect(): Promise<SdkClient> {
    if (this.client) return this.client;
    if (!this.connecting) {
      this.connecting = (async () => {
        const ssrfErr = checkSsrf(this.up.url, this.up.allowlist);
        if (ssrfErr) throw new Error(ssrfErr);
        const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
        const transport = new StreamableHTTPClientTransport(new URL(this.up.url), { fetch: this.guardedFetch() });
        const client = new Client({ name: `connectome-proxy-${this.up.name}`, version: '1.0.0' });
        await client.connect(transport);
        this.client = client;
        return client;
      })().finally(() => {
        this.connecting = null;
      });
    }
    return this.connecting;
  }

  /** Drop the session so the next call opens a fresh one. */
  async reset(): Promise<void> {
    const c = this.client;
    this.client = null;
    if (c) await c.close().catch(() => {});
  }

  private async withRetry<T>(fn: (c: SdkClient) => Promise<T>): Promise<T> {
    try {
      return await fn(await this.connect());
    } catch (err) {
      // A restarted upstream forgets our session: reconnect once and retry.
      await this.reset();
      if (checkSsrf(this.up.url, this.up.allowlist)) throw err;
      return fn(await this.connect());
    }
  }

  async listTools(): Promise<McpToolDef[]> {
    return this.withRetry(async (c) => {
      const tools: McpToolDef[] = [];
      let cursor: string | undefined;
      do {
        const page = await c.listTools(cursor ? { cursor } : {});
        tools.push(...(page.tools as McpToolDef[]));
        cursor = page.nextCursor;
      } while (cursor);
      return tools;
    });
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    return this.withRetry((c) => c.callTool({ name, arguments: args }, { timeout: UPSTREAM_TIMEOUT_MS }));
  }
}

/**
 * The name a proxied tool gets: `<upstream>__<tool>`, with characters Claude does
 * not accept in tool names replaced and the whole cut to 64 characters.
 */
export function proxyToolName(upstream: string, tool: string): string {
  return `${upstream}__${tool.replace(/[^A-Za-z0-9_-]/g, '_')}`.slice(0, 64);
}

// ─── Tool provider ────────────────────────────────────────────────────────────

const text = (t: string, isError = false) => ({
  content: [{ type: 'text' as const, text: t }],
  ...(isError ? { isError: true } : {}),
});

/** Describe a proxied tool, including the upstream's argument schema (cut to fit). */
function describeTool(upName: string, tool: McpToolDef): string {
  const head = tool.description ? `[${upName}] ${tool.description}` : `[${upName}]`;
  if (!tool.inputSchema) return head;
  const schema = JSON.stringify(tool.inputSchema);
  const cut = schema.length > 1500 ? `${schema.slice(0, 1500)}…` : schema;
  return `${head}\n\nPass the tool's arguments inside "args". Their JSON schema: ${cut}`;
}

/**
 * Create a ToolProvider that proxies tools from the configured upstream servers.
 * Tool names are `<upstream.name>__<tool_name>`.
 *
 * Since we cannot know the upstream tools at import time (they come from a
 * live fetch), this provider is `async` — it must be awaited before the server
 * starts accepting connections. The server startup code in start.ts must await
 * `createGatewayProxyProviders()`.
 *
 * Each proxied tool needs the scope its config names (tool, then upstream),
 * else `tools`; the scope is registered with the OAuth layer here.
 */
export async function createGatewayProxyProviders(cfg: ProxyConfig): Promise<ToolProvider[]> {
  const providers: ToolProvider[] = [];

  // Discover every upstream at once; an upstream that is still starting gets a
  // few more tries (CONNECTOME_PROXY_DISCOVERY_ATTEMPTS, spaced by _RETRY_MS).
  const attempts = Math.max(1, Number(process.env.CONNECTOME_PROXY_DISCOVERY_ATTEMPTS ?? 1));
  const retryMs = Math.max(0, Number(process.env.CONNECTOME_PROXY_DISCOVERY_RETRY_MS ?? 10_000));
  const discovered = await Promise.all(
    cfg.upstreams.map(async (upstream) => {
      const session = new UpstreamSession(upstream);
      for (let i = 1; ; i++) {
        try {
          return { upstream, session, tools: await session.listTools() };
        } catch (err) {
          await session.reset();
          const blocked = checkSsrf(upstream.url, upstream.allowlist) !== null;
          if (blocked || i >= attempts) {
            // Non-fatal: log and skip this upstream.
            console.warn(`[gateway-proxy] upstream "${upstream.name}" tool discovery failed: ${(err as Error).message}. Skipping.`);
            return null;
          }
          await new Promise((r) => setTimeout(r, retryMs));
        }
      }
    }),
  );

  for (const found of discovered) {
    if (!found) continue;
    const { upstream, session } = found;
    const upstreamTools = found.tools;

    const up = upstream;
    const only = up.include ? new Set(up.include) : null;
    const tools = upstreamTools.filter((t) => (!only || only.has(t.name)) && !(up.exclude ?? []).includes(t.name));

    for (const tool of tools) {
      const toolCfg = up.tools?.[tool.name] ?? {};
      const scope = toolCfg.scope ?? up.scope ?? 'tools';
      if (!isScope(scope)) throw new Error(`CONNECTOME_PROXY_CONFIG: unknown scope "${scope}" for ${up.name}/${tool.name}`);
      registerProxyToolScope(proxyToolName(up.name, tool.name), scope);
    }

    providers.push((server: McpServer, _connectome: Connectome) => {
      for (const tool of tools) {
        const proxyName = proxyToolName(up.name, tool.name);
        const toolCfg = up.tools?.[tool.name] ?? {};
        const annotations = {
          ...DEFAULT_PROXY_ANNOTATIONS,
          ...up.annotations,
          ...toolCfg.annotations,
        };

        server.registerTool(
          proxyName,
          {
            title: `[${up.name}] ${tool.name}`,
            description: describeTool(up.name, tool),
            inputSchema: { args: z.record(z.string(), z.unknown()).optional().describe('Arguments forwarded to the upstream tool') },
            annotations,
          },
          async ({ args = {} }, extra) => {
            // SSRF re-check on every call (URL might be injected via config reload in future).
            const ssrfErr = checkSsrf(up.url, up.allowlist);
            if (ssrfErr) return text(ssrfErr, true);

            // Forward to upstream with the upstream's own token.
            let result: unknown;
            try {
              result = await session.callTool(tool.name, args);
            } catch (err) {
              return text(`Upstream tool "${proxyName}" failed: ${(err as Error).message}`, true);
            }

            // Taint tracking: if this tool is marked as returning untrusted content.
            if (toolCfg.returnsTaint ?? up.returnsTaint) {
              const authInfo = extra.http?.authInfo as AuthInfo | undefined;
              if (authInfo) {
                const extraInfo = (authInfo.extra ?? {}) as Record<string, unknown>;
                const clientId = authInfo.clientId ?? 'unknown';
                const subject = typeof extraInfo.subject === 'string' ? extraInfo.subject : 'unknown';
                setTaint(clientId, subject, `proxy:${proxyName}`);
              }
            }

            // Pass the upstream's content blocks through as they are.
            const r = result as { content?: unknown[]; isError?: boolean; structuredContent?: unknown } | undefined;
            if (r && Array.isArray(r.content)) {
              return { content: r.content, ...(r.isError ? { isError: true } : {}) } as ReturnType<typeof text>;
            }
            return text(JSON.stringify({ upstream: up.name, tool: tool.name, result }));
          },
        );
      }
    });
  }

  return providers;
}

/** Config from env — returns null when CONNECTOME_PROXY_CONFIG is not set. */
export function gatewayProxyConfigFromEnv(): ProxyConfig | null {
  return loadProxyConfig(process.env.CONNECTOME_PROXY_CONFIG);
}
