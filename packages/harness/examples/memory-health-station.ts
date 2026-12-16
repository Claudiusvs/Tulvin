/**
 * memory-health-station.ts — Example station: Connectome reachability check.
 *
 * Pings the CONNECTOME_MCP_URL endpoint and writes a finding to the finding
 * store if the check fails. This is a neutral, copy-and-adapt starting point
 * for real health-check stations.
 *
 * Configuration via options or environment variables:
 *   CONNECTOME_MCP_URL — HTTP base URL of the Connectome MCP server
 *                         (default: http://localhost:8766)
 *   HARNESS_MEMORY_HEALTH_PATH — path probed on that server (default: /mcp)
 *   HARNESS_MEMORY_HEALTH_TIMEOUT_MS — probe timeout (default: 5000)
 *
 * Any HTTP answer below 500 counts as reachable: an unauthenticated probe of
 * the MCP endpoint gets 401, which still proves the server is up.
 *
 * Optional extras (pass via options):
 *   - `slowMs`: also stage a WARNING when the probe succeeds but is slower
 *   - `recoveryFile`: remember the last state and stage a RESOLVED finding
 *     when the server comes back after a failure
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

import * as fs from 'node:fs';
import * as path from 'node:path';

const DEFAULT_URL = 'http://localhost:8766';
const DEFAULT_PATH = '/mcp';
const TIMEOUT_MS = 5_000;

export interface MemoryHealthResult {
  reachable: boolean;
  url: string;
  durationMs: number;
  error?: string;
}

export interface MemoryHealthOptions {
  /** Base URL (default: CONNECTOME_MCP_URL or http://localhost:8766). */
  url?: string;
  /** Path probed (default: HARNESS_MEMORY_HEALTH_PATH or /mcp). */
  probePath?: string;
  /** Probe timeout in ms (default: HARNESS_MEMORY_HEALTH_TIMEOUT_MS or 5000). */
  timeoutMs?: number;
  /** Stage a WARNING when a successful probe takes longer than this. */
  slowMs?: number;
  /** JSON file remembering the last result, to report recovery once. */
  recoveryFile?: string;
  /** fetch override for tests. */
  fetchImpl?: typeof fetch;
}

function resolveOptions(opts: MemoryHealthOptions | string = {}): Required<Pick<MemoryHealthOptions, 'url' | 'probePath' | 'timeoutMs'>> & MemoryHealthOptions {
  const o = typeof opts === 'string' ? { url: opts } : opts;
  const envTimeout = Number.parseInt(process.env.HARNESS_MEMORY_HEALTH_TIMEOUT_MS ?? '', 10);
  return {
    ...o,
    url: (o.url ?? process.env.CONNECTOME_MCP_URL ?? DEFAULT_URL).replace(/\/+$/, ''),
    probePath: o.probePath ?? process.env.HARNESS_MEMORY_HEALTH_PATH ?? DEFAULT_PATH,
    timeoutMs: o.timeoutMs ?? (Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : TIMEOUT_MS),
  };
}

/** Probe the Connectome MCP server and return a health result. */
export async function checkMemoryHealth(
  opts: MemoryHealthOptions | string = {},
): Promise<MemoryHealthResult> {
  const { url, probePath, timeoutMs, fetchImpl = fetch } = resolveOptions(opts);
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    // Any HTTP answer proves the TCP + HTTP handshake works; 5xx means the
    // server is up but broken.
    const resp = await fetchImpl(`${url}${probePath.startsWith('/') ? '' : '/'}${probePath}`, { signal: controller.signal });
    await resp.body?.cancel().catch(() => {});
    clearTimeout(timer);
    return {
      reachable: resp.status < 500,
      url,
      durationMs: Date.now() - start,
      ...(resp.status >= 500 ? { error: `HTTP ${resp.status}` } : {}),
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

function readLastState(file: string | undefined): boolean | null {
  if (!file) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')).reachable === true;
  } catch {
    return null;
  }
}

function writeLastState(file: string | undefined, result: MemoryHealthResult): void {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ reachable: result.reachable, at: new Date().toISOString() }) + '\n');
  } catch (err) {
    console.error(`[memory-health] WARN: could not write ${file}:`, err);
  }
}

/**
 * Run a single memory-health check cycle.
 * Writes a WARNING finding to `store` on failure (and, with options, when
 * slow or when the server recovers). Returns the probe result.
 */
export async function runMemoryHealthStation(
  store: FindingStoreHandle,
  opts: MemoryHealthOptions = {},
): Promise<MemoryHealthResult> {
  const resolved = resolveOptions(opts);
  const result = await checkMemoryHealth(resolved);
  const previous = readLastState(resolved.recoveryFile);
  writeLastState(resolved.recoveryFile, result);

  if (result.reachable) {
    console.error(`[memory-health] Connectome reachable at ${result.url} (${result.durationMs}ms)`);
    if (previous === false) {
      store.write({
        slug: 'memory-health-recovered',
        frontmatter: { category: 'RESOLVED', source: 'memory-health-station', confidence: 'high' },
        body: `## Memory Health Recovered\n\n- URL: ${result.url}\n- Duration: ${result.durationMs}ms\n\nConnectome answers again after a failed check.\n`,
      });
    }
    if (resolved.slowMs !== undefined && result.durationMs > resolved.slowMs) {
      store.write({
        slug: 'memory-health-slow',
        frontmatter: { category: 'WARNING', source: 'memory-health-station', confidence: 'medium' },
        body: `## Memory Health Slow\n\n- URL: ${result.url}\n- Duration: ${result.durationMs}ms (threshold ${resolved.slowMs}ms)\n`,
      });
    }
    return result;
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
  return result;
}
