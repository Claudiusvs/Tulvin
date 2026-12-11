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
 *           "browser_navigate": { "returnsTaint": true, "scope": "memory:read" },
 *           "browser_snapshot": { "returnsTaint": true, "scope": "memory:read" }
 *         }
 *       }
 *     ]
 *   }
 */

import { z } from 'zod';
import { readFileSync, existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import type { McpServer } from '@modelcontextprotocol/server';
import type { AuthInfo } from '@modelcontextprotocol/server';
import type { ToolProvider } from '../plugin';
import type { Connectome } from '../engram';
import { setTaint } from './gateway-ops';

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

// ─── MCP client (minimal; calls upstream tools/list + tools/call) ─────────────

interface McpToolDef {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

async function fetchUpstreamTools(upstreamUrl: string, token?: string, allowlist?: string[]): Promise<McpToolDef[]> {
  const ssrfErr = checkSsrf(upstreamUrl, allowlist);
  if (ssrfErr) throw new Error(ssrfErr);

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  if (token) headers.authorization = `Bearer ${token}`;

  // Try stateless (2026-07-28) first: no session header needed.
  const listRes = await fetch(upstreamUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  if (!listRes.ok) throw new Error(`upstream tools/list failed: ${listRes.status}`);
  const ct = listRes.headers.get('content-type') ?? '';
  let body: string;
  if (ct.includes('text/event-stream')) {
    // SSE stream: collect the first data line.
    const text = await listRes.text();
    const match = text.match(/^data:\s*(.+)$/m);
    body = match ? match[1] : '{}';
  } else {
    body = await listRes.text();
  }
  const rpc = JSON.parse(body) as { result?: { tools?: McpToolDef[] } };
  return rpc.result?.tools ?? [];
}

async function callUpstreamTool(
  upstreamUrl: string,
  toolName: string,
  args: unknown,
  token?: string,
  allowlist?: string[],
): Promise<unknown> {
  const ssrfErr = checkSsrf(upstreamUrl, allowlist);
  if (ssrfErr) throw new Error(ssrfErr);

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  if (token) headers.authorization = `Bearer ${token}`;

  const callRes = await fetch(upstreamUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: toolName, arguments: args } }),
  });
  if (!callRes.ok) throw new Error(`upstream tools/call failed: ${callRes.status}`);
  const ct = callRes.headers.get('content-type') ?? '';
  let body: string;
  if (ct.includes('text/event-stream')) {
    const rawText = await callRes.text();
    const match = rawText.match(/^data:\s*(.+)$/m);
    body = match ? match[1] : '{}';
  } else {
    body = await callRes.text();
  }
  const rpc = JSON.parse(body) as { result?: unknown; error?: { message: string } };
  if (rpc.error) throw new Error(`upstream tool error: ${rpc.error.message}`);
  return rpc.result;
}

// ─── Tool provider ────────────────────────────────────────────────────────────

const text = (t: string, isError = false) => ({
  content: [{ type: 'text' as const, text: t }],
  ...(isError ? { isError: true } : {}),
});

/**
 * Create a ToolProvider that proxies tools from the configured upstream servers.
 * Tool names are `<upstream.name>__<tool_name>`.
 *
 * Since we cannot know the upstream tools at import time (they come from a
 * live fetch), this provider is `async` — it must be awaited before the server
 * starts accepting connections. The server startup code in start.ts must await
 * `createGatewayProxyProviders()`.
 */
export async function createGatewayProxyProviders(cfg: ProxyConfig): Promise<ToolProvider[]> {
  const providers: ToolProvider[] = [];

  for (const upstream of cfg.upstreams) {
    // Fetch tool list at startup. Failure is non-fatal: log and skip this upstream.
    let upstreamTools: McpToolDef[];
    try {
      upstreamTools = await fetchUpstreamTools(upstream.url, upstream.token, upstream.allowlist);
    } catch (err) {
      console.warn(`[gateway-proxy] upstream "${upstream.name}" tool discovery failed: ${(err as Error).message}. Skipping.`);
      continue;
    }

    // Capture upstream in closure.
    const up = upstream;
    const tools = upstreamTools;

    providers.push((server: McpServer, _connectome: Connectome) => {
      for (const tool of tools) {
        const proxyName = `${up.name}__${tool.name}`;
        const toolCfg = up.tools?.[tool.name] ?? {};
        const annotations = {
          ...DEFAULT_PROXY_ANNOTATIONS,
          ...toolCfg.annotations,
        };

        server.registerTool(
          proxyName,
          {
            title: `[${up.name}] ${tool.name}`,
            description: tool.description
              ? `[Proxied from ${up.name}] ${tool.description}`
              : `[Proxied from ${up.name}]`,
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
              result = await callUpstreamTool(up.url, tool.name, args, up.token, up.allowlist);
            } catch (err) {
              return text(`Upstream tool "${proxyName}" failed: ${(err as Error).message}`, true);
            }

            // Taint tracking: if this tool is marked as returning untrusted content.
            if (toolCfg.returnsTaint) {
              const authInfo = extra.http?.authInfo as AuthInfo | undefined;
              if (authInfo) {
                const extraInfo = (authInfo.extra ?? {}) as Record<string, unknown>;
                const clientId = authInfo.clientId ?? 'unknown';
                const subject = typeof extraInfo.subject === 'string' ? extraInfo.subject : 'unknown';
                setTaint(clientId, subject, `proxy:${proxyName}`);
              }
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
