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
import { runDoctor, type CheckResult } from '../doctor';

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

  it('skips when token is not configured', async () => {
    clearEnv();
    const { checks } = await runDoctor();
    const c = findCheck(checks, 'server_up');
    expect(c.status).toBe('skip');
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

  it('skips when oauth is not enabled', async () => {
    clearEnv();
    const { checks } = await runDoctor();
    const c = findCheck(checks, 'oauth_listener');
    expect(c.status).toBe('skip');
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
