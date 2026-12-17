#!/usr/bin/env bun
/**
 * tulvin doctor — checks that every configured component is working.
 *
 * Usage:
 *   bun run doctor            # human-readable output with ✓ / ✗
 *   bun run doctor --json     # machine-readable: {"pass":true,"checks":[...]}
 *   bun run doctor --fail-fast  # exit on the first ✗
 *
 * Exit code: 0 if all checks pass, 1 if any fail.
 *
 * Environment (inherits from .env if loaded by Bun):
 *   CONNECTOME_MCP_HOST, CONNECTOME_MCP_PORT, CONNECTOME_MCP_TOKEN
 *   CONNECTOME_IDENTITY_SOMA_DIR (optional)
 *   CONNECTOME_OAUTH_ENABLED, CONNECTOME_PUBLIC_URL (optional)
 */

import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// ── types ────────────────────────────────────────────────────────────────────

export type CheckStatus = 'pass' | 'fail' | 'skip';

export interface CheckResult {
  id: string;
  label: string;
  status: CheckStatus;
  detail?: string;
  hint?: string;
}

export interface DoctorReport {
  pass: boolean;
  checks: CheckResult[];
  durationMs: number;
}

// ── config (read lazily so tests can override env vars before each call) ─────

function getConfig() {
  return {
    host: process.env.CONNECTOME_MCP_HOST ?? '127.0.0.1',
    port: Number(process.env.CONNECTOME_MCP_PORT ?? 8766),
    token: process.env.CONNECTOME_MCP_TOKEN,
    somaDir:
      process.env.CONNECTOME_IDENTITY_SOMA_DIR ??
      process.env.TULVIN_SOMA_DIR ??
      join(homedir(), '.tulvin', 'soma'),
    oauthEnabled: process.env.CONNECTOME_OAUTH_ENABLED === 'on',
    publicUrl: process.env.CONNECTOME_PUBLIC_URL ?? '',
  };
}

// ── helpers ──────────────────────────────────────────────────────────────────

async function fetchWithTimeout(
  url: string,
  options: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const { timeoutMs = 5000, ...rest } = options;
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...rest, signal: controller.signal });
  } finally {
    clearTimeout(id);
  }
}

/** MCP streamable HTTP requires clients to accept both JSON and SSE. */
const MCP_ACCEPT = 'application/json, text/event-stream';

/** Parse an MCP response body that is either plain JSON or a single SSE `data:` event. */
function parseMcpBody(body: string): unknown {
  const trimmed = body.trim();
  if (trimmed.startsWith('{')) return JSON.parse(trimmed);
  const data = trimmed.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
  return JSON.parse(data || '{}');
}

function pass(id: string, label: string, detail?: string): CheckResult {
  return { id, label, status: 'pass', detail };
}
function fail(id: string, label: string, detail: string, hint: string): CheckResult {
  return { id, label, status: 'fail', detail, hint };
}
function skip(id: string, label: string, detail?: string): CheckResult {
  return { id, label, status: 'skip', detail };
}

// ── checks ───────────────────────────────────────────────────────────────────

async function checkTokenSet(): Promise<CheckResult> {
  const { token } = getConfig();
  const id = 'token_set';
  const label = 'Bearer token set';
  if (!token) {
    return fail(id, label, 'CONNECTOME_MCP_TOKEN is not set', 'Set it in .env: CONNECTOME_MCP_TOKEN=$(openssl rand -hex 32)');
  }
  if (token === 'change-me') {
    return fail(id, label, 'Token is still the placeholder', 'Replace it: CONNECTOME_MCP_TOKEN=$(openssl rand -hex 32)');
  }
  return pass(id, label, `length=${token.length}`);
}

async function checkServerUp(): Promise<CheckResult> {
  const { host, port, token } = getConfig();
  const id = 'server_up';
  const label = `Server reachable at ${host}:${port}`;
  if (!token || token === 'change-me') {
    return skip(id, label, 'token not configured');
  }
  try {
    const res = await fetchWithTimeout(`http://${host}:${port}/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: MCP_ACCEPT },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'server/discover', id: 1 }),
    });
    if (res.status === 401) {
      return fail(id, label, 'HTTP 401 — wrong token', 'Check CONNECTOME_MCP_TOKEN matches the running server');
    }
    if (res.status >= 500) {
      const body = await res.text().catch(() => '');
      return fail(id, label, `HTTP ${res.status}: ${body.slice(0, 120)}`, 'Check server logs: docker compose logs connectome');
    }
    return pass(id, label, `HTTP ${res.status}`);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    return fail(id, label, `Connection failed: ${msg}`, 'Start the server: bun run connectome:start  or  docker compose up -d');
  }
}

async function checkIdentityLoads(): Promise<CheckResult> {
  const { host, port, token } = getConfig();
  const id = 'identity_loads';
  const label = 'Identity (load_identity) responds';
  if (!token || token === 'change-me') {
    return skip(id, label, 'token not configured');
  }
  const payload = JSON.stringify({
    jsonrpc: '2.0',
    method: 'tools/call',
    id: 2,
    params: { name: 'load_identity', arguments: {} },
  });
  try {
    const res = await fetchWithTimeout(`http://${host}:${port}/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: MCP_ACCEPT },
      body: payload,
    });
    if (res.status === 404 || res.status === 405) {
      return pass(id, label, `HTTP ${res.status} — server up (tool call path may need 2026 era)`);
    }
    if (res.status >= 400) {
      return fail(id, label, `HTTP ${res.status}`, 'Check CONNECTOME_IDENTITY_SOMA_DIR points to a readable folder');
    }
    const json = parseMcpBody(await res.text()) as { result?: { content?: Array<{ text?: string }>; isError?: boolean }; error?: { message?: string } };
    if (json.error) {
      if (json.error.message?.includes('No identity configured')) {
        return fail(id, label, 'No identity configured', 'Set CONNECTOME_IDENTITY_SOMA_DIR in .env and run bun run soma:interview');
      }
      return fail(id, label, json.error.message ?? 'tool error', 'Check server logs');
    }
    if (json.result?.isError) {
      const msg = json.result.content?.[0]?.text ?? 'tool error';
      return fail(id, label, msg, 'Set CONNECTOME_IDENTITY_SOMA_DIR in .env and run bun run soma:interview');
    }
    return pass(id, label, 'tool responded');
  } catch {
    return skip(id, label, 'server not reachable — skipping');
  }
}

async function checkSomaFiles(): Promise<CheckResult> {
  const { somaDir } = getConfig();
  const id = 'soma_files';
  const label = `Soma files present`;
  if (!existsSync(somaDir)) {
    return fail(id, label, `Directory not found: ${somaDir}`, `Run: bun run soma:interview  (writes to ${somaDir})`);
  }
  const files = readdirSync(somaDir).filter((f) => f.endsWith('.md') && f !== 'README.md');
  if (files.length === 0) {
    return fail(id, label, `No .md files in ${somaDir}`, 'Run: bun run soma:interview');
  }
  const required = ['MISSION.md', 'GOALS.md', 'BELIEFS.md'];
  const missing = required.filter((f) => !files.includes(f));
  if (missing.length > 0) {
    return fail(id, label, `Missing: ${missing.join(', ')}`, 'Run: bun run soma:interview --overwrite');
  }
  return pass(id, label, `${files.length} file(s): ${files.join(', ')}`);
}

async function checkClaudeCodeMCP(): Promise<CheckResult> {
  const { host, port } = getConfig();
  const id = 'claude_code_mcp';
  const label = 'Claude Code MCP registered';
  // Skip in test environments to avoid spawning the claude CLI
  if (process.env.DOCTOR_SKIP_CLI === '1') {
    return skip(id, label, 'DOCTOR_SKIP_CLI set');
  }
  try {
    const proc = Bun.spawn(['claude', 'mcp', 'list'], { stdout: 'pipe', stderr: 'pipe' });
    // Add a timeout: claude CLI might hang if not installed correctly
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000));
    const output = await Promise.race([new Response(proc.stdout).text(), timeout]);
    proc.kill();
    if (!output) return skip(id, label, 'claude CLI timed out');
    const out = output.toLowerCase();
    if (out.includes('connectome')) {
      return pass(id, label, 'found in claude mcp list');
    }
    return fail(
      id, label,
      'connectome not found in claude mcp list',
      `Run: claude mcp add --transport http connectome http://${host}:${port}/mcp --header "Authorization: Bearer $CONNECTOME_MCP_TOKEN"`,
    );
  } catch {
    return skip(id, label, 'claude CLI not found — install Claude Code to use this check');
  }
}

async function checkPlugin(): Promise<CheckResult> {
  const id = 'plugin_installed';
  const label = 'Claude Code plugin installed';
  if (process.env.DOCTOR_SKIP_CLI === '1') {
    return skip(id, label, 'DOCTOR_SKIP_CLI set');
  }
  try {
    const proc = Bun.spawn(['claude', 'plugin', 'list'], { stdout: 'pipe', stderr: 'pipe' });
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000));
    const output = await Promise.race([new Response(proc.stdout).text(), timeout]);
    proc.kill();
    if (!output) return skip(id, label, 'claude CLI timed out');
    const out = output.toLowerCase();
    if (out.includes('tulvin') || out.includes('connectome')) {
      return pass(id, label, 'found in claude plugin list');
    }
    return fail(
      id, label,
      'tulvin plugin not found',
      'If this checkout ships the plugin (.claude-plugin/marketplace.json): claude plugin marketplace add ./ && claude plugin install tulvin@tulvin',
    );
  } catch {
    return skip(id, label, 'claude CLI not found');
  }
}

async function checkOAuthListener(): Promise<CheckResult> {
  const { oauthEnabled, publicUrl } = getConfig();
  const id = 'oauth_listener';
  const label = 'Public OAuth listener reachable';
  if (!oauthEnabled) {
    return skip(id, label, 'CONNECTOME_OAUTH_ENABLED not set to "on"');
  }
  if (!publicUrl) {
    return fail(id, label, 'CONNECTOME_PUBLIC_URL not set', 'Set CONNECTOME_PUBLIC_URL=https://your-host in .env');
  }
  try {
    const res = await fetchWithTimeout(`${publicUrl}/.well-known/oauth-authorization-server`, {
      timeoutMs: 8000,
    });
    if (res.ok) {
      return pass(id, label, `${publicUrl} returned HTTP ${res.status}`);
    }
    return fail(id, label, `HTTP ${res.status}`, 'Check the public listener is reachable and HTTPS is configured');
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    return fail(id, label, `Connection failed: ${msg}`, 'Check CONNECTOME_PUBLIC_URL and your firewall / proxy');
  }
}

async function checkTailnet(): Promise<CheckResult> {
  const { host, oauthEnabled } = getConfig();
  const id = 'tailnet_listener';
  const label = 'Tailnet listener is local-only';
  const bindAll = host === '0.0.0.0' || host === '::';
  // Inside a container 0.0.0.0 is the container's own interface; the compose file
  // publishes the port on 127.0.0.1 only, which this check cannot see from inside.
  if (bindAll && existsSync('/.dockerenv')) {
    return skip(id, label, `host=${host} inside a container: check the host's published port is 127.0.0.1-bound`);
  }
  if (bindAll) {
    if (oauthEnabled) {
      return pass(id, label, `host=${host} (token-protected, OAuth listener is the public surface)`);
    }
    return fail(
      id, label,
      `CONNECTOME_MCP_HOST=${host} — server binds to all interfaces`,
      'Set CONNECTOME_MCP_HOST=127.0.0.1 or use a Tailscale IP. Only expose publicly with CONNECTOME_OAUTH_ENABLED=on.',
    );
  }
  return pass(id, label, `host=${host}`);
}

async function checkBackups(): Promise<CheckResult> {
  const id = 'backups';
  const label = 'Backup configuration present';
  const paths = [
    join(process.cwd(), 'scripts', 'backup.sh'),
    join(homedir(), '.tulvin', 'backup.sh'),
    '/etc/cron.d/tulvin-backup',
    '/usr/local/sbin/tulvin-backup.sh',
  ];
  const found = paths.find((p) => existsSync(p));
  if (found) {
    return pass(id, label, `found: ${found}`);
  }
  // A reminder, not a failure: a fresh install has nothing to back up yet.
  return skip(id, label, 'No backup script found yet. Create scripts/backup.sh (or a cron job) to back up ./data/; see docs/setup/.');
}

// ── runner ───────────────────────────────────────────────────────────────────

export async function runDoctor(opts: { failFast?: boolean; skipCli?: boolean } = {}): Promise<DoctorReport> {
  const start = Date.now();

  const checkFns = [
    checkTokenSet,
    checkServerUp,
    checkIdentityLoads,
    checkSomaFiles,
    ...(opts.skipCli
      ? [
          async () => skip('claude_code_mcp', 'Claude Code MCP registered', 'run `bun run doctor` on the machine with Claude Code'),
          async () => skip('plugin_installed', 'Claude Code plugin installed', 'run `bun run doctor` on the machine with Claude Code'),
        ]
      : [checkClaudeCodeMCP, checkPlugin]),
    checkOAuthListener,
    checkTailnet,
    checkBackups,
  ];

  const checks: CheckResult[] = [];
  for (const fn of checkFns) {
    const result = await fn();
    checks.push(result);
    if (opts.failFast && result.status === 'fail') break;
  }

  const allPass = checks.every((c) => c.status !== 'fail');
  return { pass: allPass, checks, durationMs: Date.now() - start };
}

function printHuman(report: DoctorReport) {
  console.log('\n── tulvin doctor ──────────────────────────────────────────────────\n');
  for (const c of report.checks) {
    const icon = c.status === 'pass' ? '✓' : c.status === 'fail' ? '✗' : '·';
    const line = `${icon}  ${c.label}`;
    console.log(line);
    if (c.detail) console.log(`     ${c.detail}`);
    if (c.status === 'fail' && c.hint) console.log(`     → Fix: ${c.hint}`);
  }
  const failCount = report.checks.filter((c) => c.status === 'fail').length;
  const passCount = report.checks.filter((c) => c.status === 'pass').length;
  console.log(`\n${failCount === 0 ? 'All checks passed' : `${failCount} check(s) failed`} · ${passCount} passed · ${report.durationMs}ms\n`);
}

// ── CLI entry ─────────────────────────────────────────────────────────────────

if (import.meta.main) {
  const jsonMode = process.argv.includes('--json');
  const failFast = process.argv.includes('--fail-fast');
  const report = await runDoctor({ failFast });
  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printHuman(report);
  }
  process.exit(report.pass ? 0 : 1);
}
