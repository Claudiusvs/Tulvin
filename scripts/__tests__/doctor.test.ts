/**
 * Tests for tulvin doctor (scripts/doctor.ts).
 *
 * Tests that run against a live server are skipped by default (marked
 * with `@live`). Pass --env DOCTOR_LIVE=1 to include them.
 *
 * Run:  bun test scripts/__tests__/doctor.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runDoctor, summaryLine, type CheckResult } from '../doctor';

// ── helpers ──────────────────────────────────────────────────────────────────

function findCheck(checks: CheckResult[], id: string): CheckResult {
  const c = checks.find((x) => x.id === id);
  if (!c) throw new Error(`Check "${id}" not found`);
  return c;
}

// ── environment isolation ────────────────────────────────────────────────────

const origEnv: Record<string, string | undefined> = {};
const envKeys = [
  'CONNECTOME_MCP_HOST',
  'CONNECTOME_MCP_PORT',
  'CONNECTOME_MCP_TOKEN',
  'CONNECTOME_IDENTITY_SOMA_DIR',
  'TULVIN_SOMA_DIR',
  'CONNECTOME_OAUTH_ENABLED',
  'CONNECTOME_PUBLIC_URL',
];

function saveEnv() {
  for (const k of envKeys) origEnv[k] = process.env[k];
}
function clearEnv() {
  for (const k of envKeys) delete process.env[k];
  // Skip CLI spawning so tests don't hang waiting for the claude binary
  process.env.DOCTOR_SKIP_CLI = '1';
}
function restoreEnv() {
  for (const k of envKeys) {
    if (origEnv[k] === undefined) delete process.env[k];
    else process.env[k] = origEnv[k];
  }
  delete process.env.DOCTOR_SKIP_CLI;
}

// ── token check ───────────────────────────────────────────────────────────────

describe('checkTokenSet', () => {
  beforeAll(saveEnv);
  afterAll(restoreEnv);

  it('fails when token is not set', async () => {
    clearEnv();
    const { checks } = await runDoctor();
    const c = findCheck(checks, 'token_set');
    expect(c.status).toBe('fail');
    expect(c.hint).toContain('openssl rand');
  });

  it('fails when token is the placeholder', async () => {
    clearEnv();
    process.env.CONNECTOME_MCP_TOKEN = 'change-me';
    const { checks } = await runDoctor();
    const c = findCheck(checks, 'token_set');
    expect(c.status).toBe('fail');
    expect(c.hint).toContain('Replace it');
  });

  it('passes when token is set to a non-placeholder value', async () => {
    clearEnv();
    process.env.CONNECTOME_MCP_TOKEN = 'aaabbbccc111222';
    // server_up will fail (no server), but token_set should pass
    const { checks } = await runDoctor();
    const c = findCheck(checks, 'token_set');
    expect(c.status).toBe('pass');
  });
});

// ── server check skips when no token ─────────────────────────────────────────

describe('checkServerUp', () => {
  beforeAll(saveEnv);
  afterAll(restoreEnv);

  it('is unmeasured (never passed) when token is not configured', async () => {
    clearEnv();
    const { checks } = await runDoctor();
    const c = findCheck(checks, 'server_up');
    expect(c.status).toBe('unmeasured');
  });

  it('fails (not skips) when token set but server is not reachable', async () => {
    clearEnv();
    process.env.CONNECTOME_MCP_TOKEN = 'aaabbbccc111222';
    process.env.CONNECTOME_MCP_HOST = '127.0.0.1';
    process.env.CONNECTOME_MCP_PORT = '19999'; // unused port
    const { checks } = await runDoctor({ failFast: false });
    const c = findCheck(checks, 'server_up');
    expect(c.status).toBe('fail');
    expect(c.hint).toContain('connectome:start');
  });
});

// ── soma check ────────────────────────────────────────────────────────────────

describe('checkSomaFiles', () => {
  let tmpDir: string;

  beforeAll(() => {
    saveEnv();
    tmpDir = join(tmpdir(), `tulvin-doctor-test-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
  });

  afterAll(() => {
    restoreEnv();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('fails when soma dir does not exist', async () => {
    clearEnv();
    process.env.TULVIN_SOMA_DIR = join(tmpDir, 'nonexistent');
    const { checks } = await runDoctor();
    const c = findCheck(checks, 'soma_files');
    expect(c.status).toBe('fail');
    expect(c.hint).toContain('soma:interview');
  });

  it('fails when soma dir exists but has no .md files', async () => {
    clearEnv();
    process.env.TULVIN_SOMA_DIR = tmpDir;
    const { checks } = await runDoctor();
    const c = findCheck(checks, 'soma_files');
    expect(c.status).toBe('fail');
    expect(c.hint).toContain('soma:interview');
  });

  it('fails when required files are missing', async () => {
    clearEnv();
    writeFileSync(join(tmpDir, 'GOALS.md'), '# Goals\n');
    process.env.TULVIN_SOMA_DIR = tmpDir;
    const { checks } = await runDoctor();
    const c = findCheck(checks, 'soma_files');
    expect(c.status).toBe('fail');
    expect(c.detail).toContain('MISSION.md');
  });

  it('passes when all required files are present', async () => {
    clearEnv();
    for (const f of ['MISSION.md', 'GOALS.md', 'BELIEFS.md', 'STRATEGIES.md', 'NARRATIVES.md']) {
      writeFileSync(join(tmpDir, f), `# ${f}\n`);
    }
    process.env.TULVIN_SOMA_DIR = tmpDir;
    const { checks } = await runDoctor();
    const c = findCheck(checks, 'soma_files');
    expect(c.status).toBe('pass');
  });
});

// ── tailnet check ────────────────────────────────────────────────────────────

describe('checkTailnet', () => {
  beforeAll(saveEnv);
  afterAll(restoreEnv);

  it('passes when host is 127.0.0.1', async () => {
    clearEnv();
    process.env.CONNECTOME_MCP_HOST = '127.0.0.1';
    const { checks } = await runDoctor();
    const c = findCheck(checks, 'tailnet_listener');
    expect(c.status).toBe('pass');
  });

  it('fails when host is 0.0.0.0 without OAuth', async () => {
    clearEnv();
    process.env.CONNECTOME_MCP_HOST = '0.0.0.0';
    const { checks } = await runDoctor();
    const c = findCheck(checks, 'tailnet_listener');
    expect(c.status).toBe('fail');
    expect(c.hint).toContain('127.0.0.1');
  });

  it('passes when host is 0.0.0.0 with OAuth enabled', async () => {
    clearEnv();
    process.env.CONNECTOME_MCP_HOST = '0.0.0.0';
    process.env.CONNECTOME_OAUTH_ENABLED = 'on';
    process.env.CONNECTOME_PUBLIC_URL = 'https://example.test';
    const { checks } = await runDoctor();
    const c = findCheck(checks, 'tailnet_listener');
    expect(c.status).toBe('pass');
  });
});

// ── oauth check ───────────────────────────────────────────────────────────────

describe('checkOAuthListener', () => {
  beforeAll(saveEnv);
  afterAll(restoreEnv);

  it('is off when oauth is not enabled', async () => {
    clearEnv();
    const { checks } = await runDoctor();
    const c = findCheck(checks, 'oauth_listener');
    expect(c.status).toBe('off');
  });

  it('fails when OAuth is on but public url is missing', async () => {
    clearEnv();
    process.env.CONNECTOME_OAUTH_ENABLED = 'on';
    const { checks } = await runDoctor();
    const c = findCheck(checks, 'oauth_listener');
    expect(c.status).toBe('fail');
    expect(c.hint).toContain('CONNECTOME_PUBLIC_URL');
  });
});

// ── overall pass / fail ───────────────────────────────────────────────────────

describe('runDoctor overall', () => {
  beforeAll(saveEnv);
  afterAll(restoreEnv);

  it('returns pass=false when any check fails', async () => {
    clearEnv();
    const report = await runDoctor();
    expect(report.pass).toBe(false);
  });

  it('returns durationMs >= 0', async () => {
    clearEnv();
    const report = await runDoctor();
    expect(report.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('failFast stops after first failure', async () => {
    clearEnv();
    const report = await runDoctor({ failFast: true });
    const failIndex = report.checks.findIndex((c) => c.status === 'fail');
    expect(report.checks.length).toBe(failIndex + 1);
  });
});

// ── MCP checks against a stub server (streamable HTTP: SSE response) ───────────

describe('server_up / identity_loads against an MCP stub', () => {
  let stub: ReturnType<typeof Bun.serve>;
  let seenAccept = '';
  beforeAll(() => {
    saveEnv();
    stub = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: (req) => {
        seenAccept = req.headers.get('accept') ?? '';
        if (!seenAccept.includes('text/event-stream')) return new Response('Not Acceptable', { status: 406 });
        const result = { jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'No identity is configured for this account.' }], isError: true } };
        return new Response(`event: message\ndata: ${JSON.stringify(result)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
      },
    });
  });
  afterAll(() => {
    stub.stop(true);
    restoreEnv();
  });

  it('sends the MCP Accept header and reads an SSE tool error as a failed identity check', async () => {
    clearEnv();
    process.env.CONNECTOME_MCP_HOST = '127.0.0.1';
    process.env.CONNECTOME_MCP_PORT = String(stub.port);
    process.env.CONNECTOME_MCP_TOKEN = 'aaabbbccc111222';
    const { checks } = await runDoctor();
    expect(seenAccept).toContain('application/json');
    expect(findCheck(checks, 'server_up').status).toBe('pass');
    const id = findCheck(checks, 'identity_loads');
    expect(id.status).toBe('fail');
    expect(id.detail).toContain('No identity is configured');
  });

  it('skipCli reports the Claude Code checks as off without spawning the CLI', async () => {
    clearEnv();
    delete process.env.DOCTOR_SKIP_CLI;
    const { checks } = await runDoctor({ skipCli: true });
    expect(findCheck(checks, 'claude_code_mcp').status).toBe('off');
    expect(findCheck(checks, 'plugin_installed').status).toBe('off');
  });
});

// ── an unrun check never reads as a pass ─────────────────────────────────────

describe('unmeasured is never a pass', () => {
  let stub: ReturnType<typeof Bun.serve>;
  beforeAll(() => {
    saveEnv();
    // Answers the discover call, but 404s the tool call: identity is never verified.
    stub = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async (req) => {
        const body = await req.text();
        if (body.includes('tools/call')) return new Response('Not Found', { status: 404 });
        return new Response('{}', { headers: { 'Content-Type': 'application/json' } });
      },
    });
  });
  afterAll(() => {
    stub.stop(true);
    restoreEnv();
  });

  it('reports identity as unmeasured when the tool call is refused, and the report as incomplete', async () => {
    clearEnv();
    process.env.CONNECTOME_MCP_HOST = '127.0.0.1';
    process.env.CONNECTOME_MCP_PORT = String(stub.port);
    process.env.CONNECTOME_MCP_TOKEN = 'aaabbbccc111222';
    const report = await runDoctor({ skipCli: true });
    expect(findCheck(report.checks, 'server_up').status).toBe('pass');
    expect(findCheck(report.checks, 'identity_loads').status).toBe('unmeasured');
    expect(report.complete).toBe(false);
    expect(report.unmeasured).toContain('identity_loads');
    expect(summaryLine(report)).not.toContain('All checks passed');
    expect(summaryLine(report)).toContain('1 not checked');
  });

  it('reports identity as unmeasured when the server is unreachable', async () => {
    clearEnv();
    process.env.CONNECTOME_MCP_HOST = '127.0.0.1';
    process.env.CONNECTOME_MCP_PORT = '1'; // nothing listens here
    process.env.CONNECTOME_MCP_TOKEN = 'aaabbbccc111222';
    const report = await runDoctor({ skipCli: true });
    expect(findCheck(report.checks, 'server_up').status).toBe('fail');
    expect(findCheck(report.checks, 'identity_loads').status).toBe('unmeasured');
  });

  it('says "All checks passed" only when nothing failed or went unmeasured', () => {
    const base = { durationMs: 1, unmeasured: [] as string[] };
    expect(summaryLine({ ...base, pass: true, complete: true, checks: [
      { id: 'a', label: 'a', status: 'pass' }, { id: 'b', label: 'b', status: 'off' },
    ] })).toContain('All checks passed');
    expect(summaryLine({ ...base, pass: true, complete: false, checks: [
      { id: 'a', label: 'a', status: 'pass' }, { id: 'b', label: 'b', status: 'unmeasured' },
    ] })).not.toContain('All checks passed');
  });
});
