#!/usr/bin/env bun
/**
 * Myelin nightly — fires `myelin_suggest` + `myelin_sync` against the
 * live Connectome MCP. Intended for use as a scheduled station in the
 * harness scheduler (packages/harness) or as a standalone CLI script (launchd / cron).
 *
 * No MCP-stopped window needed — Myelin doesn't write engrams (only
 * metadata annotations) and the suggestion / sync paths use the MCP
 * directly, so it runs alongside the live MCP.
 *
 * Each tool call is wrapped in its own try/catch — a missing tool
 * (e.g. `myelin_sync` before Phase 3 ships) is logged but does not
 * fail the run.
 *
 * Environment:
 *   CONNECTOME_MCP_URL       MCP endpoint (default: http://localhost:8766/)
 *   CONNECTOME_MCP_TOKEN     Bearer token (omit for local experiments without auth)
 *   MYELIN_NIGHTLY_LIMIT     Max suggestions per nightly run (default: 10)
 *   MYELIN_ANKIWEB_SYNC      "on" or "true" to sync Anki with AnkiWeb after the pass
 *                            (default: off). Anki's profile must be signed in to AnkiWeb.
 *   MYELIN_ANKICONNECT_URL   AnkiConnect endpoint for that sync (default: http://localhost:8765)
 */

import { AnkiClient } from './anki-client';

const MCP_URL = process.env.CONNECTOME_MCP_URL ?? 'http://localhost:8766/';
const SUGGEST_LIMIT = Number(process.env.MYELIN_NIGHTLY_LIMIT ?? 10);
const MCP_TOKEN = process.env.CONNECTOME_MCP_TOKEN;

/** Read the AnkiWeb-sync switch; accepts "on" or "true" like the other Myelin flags. */
export function ankiWebSyncEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const v = (env.MYELIN_ANKIWEB_SYNC ?? '').trim().toLowerCase();
  return v === 'on' || v === 'true';
}

export interface MyelinNightlyOptions {
  /** Sync Anki with AnkiWeb after suggest + sync. Defaults to MYELIN_ANKIWEB_SYNC. */
  ankiWebSync?: boolean;
  /** Anki client for the AnkiWeb sync; injectable for tests. */
  anki?: Pick<AnkiClient, 'syncAnkiWeb'>;
}

const log = (msg: string, data: Record<string, unknown> = {}): void => {
  console.log(JSON.stringify({ ts: Date.now(), level: 'info', msg, ...data }));
};

const fail = (msg: string, err: unknown): void => {
  console.error(
    JSON.stringify({
      ts: Date.now(),
      level: 'warn',
      msg,
      error: err instanceof Error ? err.message : String(err),
    }),
  );
};

/**
 * Call a Connectome MCP tool via the SDK's StreamableHTTPClientTransport.
 *
 * Uses the stateless MCP pattern (no session-id required) — mirrors the
 * approach used by the session-to-connectome hook.
 *
 * Returns the raw text of the first content block, or throws on failure.
 */
async function mcpCall(toolName: string, args: Record<string, unknown> = {}): Promise<string> {
  let Client: typeof import('@modelcontextprotocol/sdk/client/index.js').Client;
  let StreamableHTTPClientTransport: typeof import('@modelcontextprotocol/sdk/client/streamableHttp.js').StreamableHTTPClientTransport;
  try {
    ({ Client } = await import('@modelcontextprotocol/sdk/client/index.js'));
    ({ StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js'));
  } catch (err) {
    throw new Error(`MCP SDK unavailable: ${(err as Error).message}`);
  }

  const authedFetch = (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    if (MCP_TOKEN) headers.set('authorization', `Bearer ${MCP_TOKEN}`);
    return fetch(input, { ...(init ?? {}), headers, signal: AbortSignal.timeout(60_000) });
  };

  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    fetch: authedFetch as any,
  });
  const client = new Client({ name: 'myelin-nightly', version: '1.0.0' });

  try {
    await client.connect(transport);
    const result = await client.callTool({ name: toolName, arguments: args });
    const content = result.content;
    if (Array.isArray(content) && content.length > 0) {
      const first = content[0] as { type?: string; text?: string };
      return first.text ?? JSON.stringify(result);
    }
    return JSON.stringify(result);
  } finally {
    try { await client.close(); } catch { /* ignore */ }
    try { await transport.close(); } catch { /* ignore */ }
  }
}

/**
 * Run the Myelin nightly pass — `myelin_suggest` + `myelin_sync` against the
 * live Connectome MCP, then (when enabled) an AnkiWeb sync. Exported so callers (a scheduler or unit tests)
 * can invoke it directly.
 */
export async function runMyelinNightly(options: MyelinNightlyOptions = {}): Promise<void> {
  const ankiWebSync = options.ankiWebSync ?? ankiWebSyncEnabled();
  log('myelin.nightly.start', { mcp_url: MCP_URL, suggest_limit: SUGGEST_LIMIT, ankiweb_sync: ankiWebSync });

  try {
    const res = await mcpCall('myelin_suggest', { limit: SUGGEST_LIMIT });
    log('myelin.nightly.suggest.done', { snippet: res.slice(0, 240) });
  } catch (err) {
    fail('myelin.nightly.suggest.failed', err);
  }

  try {
    const res = await mcpCall('myelin_sync', {});
    log('myelin.nightly.sync.done', { snippet: res.slice(0, 240) });
  } catch (err) {
    fail('myelin.nightly.sync.failed', err);
  }

  // Last, so the cards added above go up in the same run. AnkiConnect only
  // acknowledges the request; the sync finishes in the background.
  if (ankiWebSync) {
    try {
      const anki = options.anki ?? new AnkiClient({ url: process.env.MYELIN_ANKICONNECT_URL || undefined });
      await anki.syncAnkiWeb();
      log('myelin.nightly.ankiweb.accepted');
    } catch (err) {
      fail('myelin.nightly.ankiweb.failed', err);
    }
  }

  log('myelin.nightly.done');
}

// Standalone-CLI dual-use: `bun packages/myelin/nightly.ts` works as before,
// but importing this module does NOT auto-run.
if (import.meta.main) {
  runMyelinNightly().catch((err) => {
    console.error(
      JSON.stringify({
        ts: Date.now(),
        level: 'fatal',
        msg: 'myelin.nightly.fatal',
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    process.exit(1);
  });
}
