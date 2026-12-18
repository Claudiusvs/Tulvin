/**
 * Vault staging: while a connector session is tainted (it used an open-web tool
 * in the last 30 minutes), vault_write stages instead of writing; new notes are
 * promoted by promoteStaged(), replacements are held, moves are refused.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { McpServer, AuthInfo } from '@modelcontextprotocol/server';
import { clearTaint, createGatewayOpsProvider, setTaint, type GatewayOpsConfig } from '../mcp/gateway-ops';
import { hasHiddenChars, inDotFolder, listStaged, promoteStaged, stageWrite } from '../mcp/vault-staging';

const CLIENT = 'claude-ai-client';
const auth = (): AuthInfo =>
  ({ token: 't', clientId: CLIENT, scopes: ['vault:read', 'vault:write'], extra: { subject: 'bruce' } }) as unknown as AuthInfo;

async function call(cfg: GatewayOpsConfig, tool: string, args: Record<string, unknown>) {
  let cb: ((...a: any[]) => Promise<any>) | null = null;
  const fake = {
    registerTool(name: string, _c: unknown, f: (...a: any[]) => Promise<any>) {
      if (name === tool) cb = f;
      return {};
    },
  } as unknown as McpServer;
  createGatewayOpsProvider(cfg)(fake, {} as any);
  return (await cb!(args, { http: { authInfo: auth() } })) as { content: Array<{ text: string }>; isError?: boolean };
}

let base: string, vault: string, staging: string, cfg: GatewayOpsConfig;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'staging-test-'));
  vault = join(base, 'vault');
  staging = join(base, 'staging');
  mkdirSync(vault);
  cfg = { vaultRoot: vault, jobsDir: join(base, 'jobs'), snapshotDir: join(base, 'snap'), auditLogPath: join(base, 'audit.jsonl'), stagingDir: staging };
  writeFileSync(join(vault, 'live.md'), 'live text');
});
afterEach(() => {
  clearTaint(CLIENT, 'bruce');
  rmSync(base, { recursive: true, force: true });
});

describe('tainted vault_write', () => {
  test('untainted writes go straight to the vault', async () => {
    const r = await call(cfg, 'vault_write', { path: 'a.md', content: 'x' });
    expect(JSON.parse(r.content[0].text).written).toBe(true);
    expect(readFileSync(join(vault, 'a.md'), 'utf-8')).toBe('x');
  });

  test('a proxied open-web tool taints the caller: new notes are staged, not written', async () => {
    setTaint(CLIENT, 'bruce', 'proxy:paper-search__search_arxiv');
    const r = await call(cfg, 'vault_write', { path: 'papers/new.md', content: 'summary' });
    const body = JSON.parse(r.content[0].text);
    expect(body.staged).toBe(true);
    expect(body.kind).toBe('create');
    expect(existsSync(join(vault, 'papers/new.md'))).toBe(false);
    const staged = listStaged(staging);
    expect(staged).toHaveLength(1);
    expect(staged[0].meta.taint_reason).toBe('proxy:paper-search__search_arxiv');
    expect(readFileSync(join(base, 'audit.jsonl'), 'utf-8')).toContain('vault_write_staged');
  });

  test('a replacement of a live note is staged and the live note is untouched', async () => {
    setTaint(CLIENT, 'bruce', 'proxy:annas__search');
    const r = await call(cfg, 'vault_write', { path: 'live.md', content: 'injected' });
    expect(JSON.parse(r.content[0].text).kind).toBe('overwrite');
    expect(readFileSync(join(vault, 'live.md'), 'utf-8')).toBe('live text');
  });

  test('a second staged write to the same path replaces the pending one', async () => {
    setTaint(CLIENT, 'bruce', 'proxy:x__y');
    await call(cfg, 'vault_write', { path: 'n.md', content: 'v1' });
    await call(cfg, 'vault_write', { path: 'n.md', content: 'v2' });
    const staged = listStaged(staging);
    expect(staged).toHaveLength(1);
    expect(readFileSync(join(staged[0].dir, 'content'), 'utf-8')).toBe('v2');
  });

  test('moves are refused while tainted', async () => {
    setTaint(CLIENT, 'bruce', 'proxy:x__y');
    const r = await call(cfg, 'vault_move', { src: 'live.md', dst: 'moved.md' });
    expect(r.isError).toBe(true);
    expect(existsSync(join(vault, 'live.md'))).toBe(true);
  });

  test('without a staging folder a tainted write is refused', async () => {
    setTaint(CLIENT, 'bruce', 'proxy:x__y');
    const r = await call({ ...cfg, stagingDir: undefined }, 'vault_write', { path: 'b.md', content: 'x' });
    expect(r.isError).toBe(true);
    expect(existsSync(join(vault, 'b.md'))).toBe(false);
  });
});

describe('promoteStaged', () => {
  const stage = (target: string, content: string, kind: 'create' | 'overwrite' = 'create') =>
    stageWrite(staging, { target, content, kind, subject: 'bruce', client_id: CLIENT, taint_reason: 'proxy:x__y' });

  test('promotes new notes, holds replacements, taken paths, dot folders and hidden text', () => {
    stage('ok/new.md', 'fine');
    stage('live.md', 'replacement', 'overwrite');
    stage('taken.md', 'late');
    writeFileSync(join(vault, 'taken.md'), 'someone else got here first');
    stage('.obsidian/x.md', 'hidden folder');
    stage('hidden.md', 'looks fine\u200Bbut is not');

    const r = promoteStaged({ vaultRoot: vault, stagingDir: staging, auditLogPath: join(base, 'audit.jsonl') });
    expect(r.promoted.map((m) => m.target)).toEqual(['ok/new.md']);
    expect(readFileSync(join(vault, 'ok/new.md'), 'utf-8')).toBe('fine');
    expect(r.held.map((h) => h.meta.target).sort()).toEqual(['.obsidian/x.md', 'hidden.md', 'live.md', 'taken.md']);
    expect(readFileSync(join(vault, 'live.md'), 'utf-8')).toBe('live text');
    expect(readFileSync(join(vault, 'taken.md'), 'utf-8')).toBe('someone else got here first');
    expect(listStaged(staging)).toHaveLength(4); // promoted entry removed, held ones kept
    expect(readFileSync(join(base, 'audit.jsonl'), 'utf-8')).toContain('vault_staging_promote');
  });

  test('dry run promotes nothing', () => {
    stage('d.md', 'x');
    const r = promoteStaged({ vaultRoot: vault, stagingDir: staging, dryRun: true });
    expect(r.promoted).toHaveLength(1);
    expect(existsSync(join(vault, 'd.md'))).toBe(false);
    expect(listStaged(staging)).toHaveLength(1);
  });

  test('path escapes are held', () => {
    stage('../outside.md', 'x');
    const r = promoteStaged({ vaultRoot: vault, stagingDir: staging });
    expect(r.held).toHaveLength(1);
    expect(existsSync(join(base, 'outside.md'))).toBe(false);
  });

  test('helpers', () => {
    expect(hasHiddenChars('a\u202Eb')).toBe(true);
    expect(hasHiddenChars('plain – text, ü')).toBe(false);
    expect(inDotFolder('a/.git/b.md')).toBe(true);
    expect(inDotFolder('a/b.md')).toBe(false);
  });
});
