/**
 * memory-health-station.ts — Example station: Connectome reachability check.
 *
 * Pings the CONNECTOME_MCP_URL endpoint and writes a finding to the finding
 * store if the check fails. This is a neutral, copy-and-adapt starting point
 * for real health-check stations.
 *
 * Configuration via environment variables:
 *   CONNECTOME_MCP_URL — HTTP base URL of the Connectome MCP server
 *                         (default: http://localhost:8766)
 *
 * Usage: register with a scheduler.
 * ```ts
 * scheduler.registerDailyTask(
 *   'memory-health',
 *   6, 0,
 *   () => runMemoryHealthStation(store),
 * );
 * ```
 */

import type { FindingStoreHandle } from '../finding-store.js';

const DEFAULT_URL = 'http://localhost:8766';
const TIMEOUT_MS = 5_000;

export interface MemoryHealthResult {
  reachable: boolean;
  url: string;
  durationMs: number;
  error?: string;
}

/** Probe the Connectome MCP server and return a health result. */
export async function checkMemoryHealth(
  url: string = process.env.CONNECTOME_MCP_URL ?? DEFAULT_URL,
): Promise<MemoryHealthResult> {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    // The MCP SSE endpoint responds immediately with a 200 on the event-stream
    // path; we just need a successful TCP + HTTP handshake.
    const resp = await fetch(`${url}/sse`, { signal: controller.signal });
    clearTimeout(timer);
    return {
      reachable: resp.status < 500,
      url,
      durationMs: Date.now() - start,
    };
  } catch (err) {
    clearTimeout(timer);
    const msg = err instanceof Error ? err.message : String(err);
    return {
      reachable: false,
      url,
      durationMs: Date.now() - start,
      error: msg,
    };
  }
}

/**
 * Run a single memory-health check cycle.
 * Writes a WARNING finding to `store` on failure; silent on success.
 */
export async function runMemoryHealthStation(store: FindingStoreHandle): Promise<void> {
  const result = await checkMemoryHealth();

  if (result.reachable) {
    console.error(`[memory-health] Connectome reachable at ${result.url} (${result.durationMs}ms)`);
    return;
  }

  const body =
    `## Memory Health Check Failed\n\n` +
    `- URL: ${result.url}\n` +
    `- Error: ${result.error ?? 'non-200 response'}\n` +
    `- Duration: ${result.durationMs}ms\n\n` +
    `The Connectome MCP server did not respond. Check that the service is running.\n`;

  store.write({
    slug: 'memory-health-failure',
    frontmatter: {
      category: 'WARNING',
      source: 'memory-health-station',
      confidence: 'high',
    },
    body,
  });

  console.error(`[memory-health] WARN: Connectome unreachable at ${result.url} — finding staged`);
}
