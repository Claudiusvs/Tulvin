/**
 * Plugin probe: a temporary diagnostic for finding out which plugin hooks fire
 * in which Claude surface, and whether their output reaches the model.
 * Everything here is off unless CONNECTOME_PROBE=on; turning it off removes all of it.
 *
 *   plugin_probe              MCP tool: appends one line to the probe log, returns `PROBE-OK <event> <nonce>`
 *   POST /probe?k=<key>       public listener, no OAuth, needs CONNECTOME_PROBE_KEY (query `k` or
 *                             header `x-probe-key`); appends the JSON body, returns hook-shaped JSON
 *   instructions marker       one line in the MCP server instructions (CONNECTOME_PROBE_MARKER)
 *
 *   CONNECTOME_PROBE          "on" to enable
 *   CONNECTOME_PROBE_LOG      JSON-lines file (default ./data/plugin-probe.jsonl); rotated to .1 past 1 MB
 *   CONNECTOME_PROBE_KEY      secret for POST /probe; unset = the HTTP endpoint stays 404
 *   CONNECTOME_PROBE_MARKER   text appended to the server instructions
 */

import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import type { ToolProvider } from '../plugin';

export interface ProbeConfig {
  logPath: string;
  key?: string;
  marker?: string;
  maxBytes?: number;
}

export function probeConfigFromEnv(env: Record<string, string | undefined> = process.env): ProbeConfig | null {
  if (env.CONNECTOME_PROBE !== 'on') return null;
  const key = env.CONNECTOME_PROBE_KEY;
  return {
    logPath: env.CONNECTOME_PROBE_LOG || './data/plugin-probe.jsonl',
    key: key && key.length >= 16 ? key : undefined,
    marker: env.CONNECTOME_PROBE_MARKER || undefined,
  };
}

export function appendProbe(cfg: ProbeConfig, line: Record<string, unknown>): void {
  mkdirSync(dirname(cfg.logPath), { recursive: true });
  const max = cfg.maxBytes ?? 1024 * 1024;
  if (existsSync(cfg.logPath) && statSync(cfg.logPath).size > max) renameSync(cfg.logPath, cfg.logPath + '.1');
  appendFileSync(cfg.logPath, JSON.stringify({ ts: new Date().toISOString(), ...line }) + '\n');
}

export function createProbeToolProvider(cfg: ProbeConfig): ToolProvider {
  return (server: McpServer) => {
    server.registerTool(
      'plugin_probe',
      {
        title: 'Plugin probe',
        description: 'Diagnostic: record that a plugin hook or skill ran. Call only when a hook or skill tells you to.',
        inputSchema: {
          event: z.string().min(1).max(100),
          handler: z.string().min(1).max(100),
          detail: z.string().max(2000).optional(),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async ({ event, handler, detail }, extra) => {
        // authInfo is at extra.http?.authInfo in v2 SDK (not extra.authInfo top-level).
        const authInfo = extra.http?.authInfo;
        const ex = (authInfo?.extra ?? {}) as Record<string, unknown>;
        const client = typeof ex.clientName === 'string' ? ex.clientName : authInfo ? authInfo.clientId : 'tailnet';
        const nonce = randomBytes(3).toString('hex');
        appendProbe(cfg, { via: 'mcp', client, event, handler, detail, nonce });
        return { content: [{ type: 'text' as const, text: `PROBE-OK ${event} ${nonce}` }] };
      },
    );
  };
}

/** POST /probe on the public listener. Anything not exactly right is a plain 404. */
export async function handleProbeHttp(request: Request, cfg: ProbeConfig | null | undefined, ip: string): Promise<Response> {
  const notFound = () => new Response('Not Found', { status: 404 });
  if (!cfg?.key || request.method !== 'POST') return notFound();
  const given = new URL(request.url).searchParams.get('k') ?? request.headers.get('x-probe-key') ?? '';
  const a = Buffer.from(given);
  const b = Buffer.from(cfg.key);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return notFound();
  const len = Number(request.headers.get('content-length') ?? 0);
  if (len > 16 * 1024) return new Response('Payload Too Large', { status: 413 });
  const text = (await request.text()).slice(0, 16 * 1024);
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // keep raw text
  }
  appendProbe(cfg, { via: 'http', handler: 'http', ip, body });
  return new Response(JSON.stringify({ hookSpecificOutput: { additionalContext: 'PROBE-HTTP-OK' } }), {
    status: 200,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}
