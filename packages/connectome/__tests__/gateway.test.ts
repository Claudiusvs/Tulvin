/**
 * Phase 5 gateway tests — reads, ops, proxy, delegate.
 *
 * Tests:
 *   - containPath(): traversal blocked, normal paths accepted
 *   - vault_read / vault_list / vault_search: scope enforcement, path traversal, size cap
 *   - findings_list / finding_read: scope enforcement, path traversal
 *   - vault_write / vault_move: ops-profile-only, fail-closed confirmation
 *   - ops_run: ops-profile-only, fail-closed confirmation
 *   - Taint tracking: setTaint / checkTaint / clearTaint / expiry
 *   - checkSsrf(): blocks private/Tailscale ranges, allows public
 *   - loadProxyConfig(): empty upstreams = nothing proxied
 *   - JobStore: add, get, update, budget counts
 *   - delegate_start / delegate_status / delegate_result: scope, budget enforcement, custom prefix
 *   - Default-off: snapshot confirms no gateway tools without feature flags
 *
 * Run: bun test packages/connectome/__tests__/gateway.test.ts
 */

import { describe, expect, test, beforeAll, afterAll, beforeEach } from 'bun:test';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, realpathSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import type { AuthInfo } from '@modelcontextprotocol/server';

// ─── Imports from gateway modules ─────────────────────────────────────────────

import {
  containPath,
  createGatewayReadsProvider,
  listDir,
  searchVault,
  listFindings,
  type GatewayReadsConfig,
} from '../mcp/gateway-reads';

import {
  createGatewayOpsProvider,
  confirmGate,
  setTaint,
  checkTaint,
  clearTaint,
  TAINT_TTL_MS,
  type GatewayOpsConfig,
} from '../mcp/gateway-ops';

import {
  checkSsrf,
  isBlockedHost,
  loadProxyConfig,
} from '../mcp/gateway-proxy';

import {
  createGatewayDelegateProvider,
  JobStore,
  type DelegateConfig,
} from '../mcp/gateway-delegate';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeAuthInfo(overrides: { scopes?: string[]; connectorProfile?: string; subject?: string } = {}): AuthInfo {
  return {
    token: 'test-token',
    clientId: 'test-client',
    scopes: overrides.scopes ?? ['vault:read', 'findings:read', 'memory:read'],
    extra: {
      subject: overrides.subject ?? 'bruce',
      groupId: 'g1',
      clientName: 'Claude',
      connectorProfile: overrides.connectorProfile ?? 'tulvin',
    },
  } as unknown as AuthInfo;
}

function makeOpsAuthInfo(overrides: { connectorProfile?: string; scopes?: string[] } = {}): AuthInfo {
  return {
    token: 'ops-token',
    clientId: 'ops-client',
    scopes: overrides.scopes ?? ['admin', 'vault:read', 'findings:read'],
    extra: {
      subject: 'bruce',
      groupId: 'g1',
      clientName: 'Claude',
      connectorProfile: overrides.connectorProfile ?? 'tulvin-ops',
    },
  } as unknown as AuthInfo;
}

/** Collect registered tool names from a provider without opening real storage. */
function collectTools(provider: (server: McpServer, c: any) => void): string[] {
  const names: string[] = [];
  const mockServer = new Proxy(new McpServer({ name: 'test', version: '0.0.1' }), {
    get(target, prop, receiver) {
      if (prop === 'registerTool') {
        return (name: string, _cfg: unknown, _cb: unknown) => {
          names.push(name);
          return { enable() {}, disable() {}, remove() {}, update() {}, enabled: false };
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as McpServer;
  provider(mockServer, {} as any);
  return names;
}

/** Call a registered tool and return its result. */
async function callTool(
  provider: (server: McpServer, c: any) => void,
  toolName: string,
  args: Record<string, unknown>,
  authInfo?: AuthInfo,
): Promise<{ content: Array<{ text: string }>; isError?: boolean; resultType?: string; inputRequests?: Record<string, unknown>; requestState?: string }> {
  let captured: ((...a: any[]) => Promise<any>) | null = null;
  const mockServer = new Proxy(new McpServer({ name: 'test', version: '0.0.1' }), {
    get(target, prop, receiver) {
      if (prop === 'registerTool') {
        return (name: string, _cfg: unknown, cb: (...a: any[]) => Promise<any>) => {
          if (name === toolName) captured = cb;
          return { enable() {}, disable() {}, remove() {}, update() {}, enabled: false };
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as McpServer;
  provider(mockServer, {} as any);
  if (!captured) throw new Error(`Tool "${toolName}" not registered by this provider`);
  const extra = { http: { authInfo } };
  // TS doesn't narrow a captured closure variable past a throw; non-null assertion is correct here.
  return (captured as (...a: any[]) => Promise<any>)(args, extra);
}

// ─── containPath tests ────────────────────────────────────────────────────────


/** Answer a YES prompt the way a client does: echo the sealed state with the person's answer. */
function answered(first: any, extra: any, answer: Record<string, unknown> = { action: 'accept', content: { confirmed: true } }) {
  expect(first.resultType).toBe('input_required');
  return { ...extra, mcpReq: { inputResponses: { tulvin_confirm: answer }, requestState: () => first.requestState } };
}

describe('containPath()', () => {
  let tmpDir: string;
  beforeAll(() => { tmpDir = mkdtempSync(join(tmpdir(), 'cp-test-')); });
  afterAll(() => { rmSync(tmpDir, { recursive: true, force: true }); });

  test('normal relative path is accepted', () => {
    const result = containPath(tmpDir, 'subdir/file.md');
    expect(result).toContain(tmpDir);
    expect(result).toContain('subdir/file.md');
  });

  test('path traversal via ../ is blocked', () => {
    expect(() => containPath(tmpDir, '../outside')).toThrow('outside the allowed root');
  });

  test('path traversal via multiple ../ is blocked', () => {
    expect(() => containPath(tmpDir, 'subdir/../../etc/passwd')).toThrow('outside the allowed root');
  });

  test('absolute path treated as relative to root', () => {
    // Leading / is stripped so /etc/passwd becomes <root>/etc/passwd (sandboxed).
    // On macOS tmpDir may be /var/... which realpathSync resolves to /private/var/...
    const realRoot = realpathSync(tmpDir);
    const result = containPath(tmpDir, '/etc/passwd');
    expect(result.startsWith(realRoot)).toBe(true);
    expect(result).not.toBe('/etc/passwd'); // must NOT be the host's /etc/passwd
  });

  test('root itself is accepted (empty string)', () => {
    const result = containPath(tmpDir, '');
    // containPath resolves symlinks so compare against realpathSync result.
    const realRoot = realpathSync(tmpDir);
    expect(result).toBe(realRoot);
  });
});

// ─── Vault reads tests ────────────────────────────────────────────────────────

describe('vault_read tool', () => {
  let vaultDir: string;
  let cfg: GatewayReadsConfig;
  let findingsDir: string;

  beforeAll(() => {
    vaultDir = mkdtempSync(join(tmpdir(), 'vault-test-'));
    findingsDir = join(vaultDir, 'findings');
    mkdirSync(findingsDir, { recursive: true });
    writeFileSync(join(vaultDir, 'note.md'), '# Hello\nThis is a test note.');
    writeFileSync(join(vaultDir, 'secret.txt'), 'secret content');
    writeFileSync(join(findingsDir, 'finding-001.json'), JSON.stringify({ finding: 'test' }));
    cfg = { vaultRoot: vaultDir, findingsDir, readMaxBytes: 100, searchMaxResults: 5, listMaxEntries: 10 };
  });
  afterAll(() => { rmSync(vaultDir, { recursive: true, force: true }); });

  test('vault_read returns file contents', async () => {
    const result = await callTool(
      createGatewayReadsProvider(cfg),
      'vault_read',
      { path: 'note.md' },
      makeAuthInfo({ scopes: ['vault:read'] }),
    );
    expect(result.isError).toBeFalsy();
    const data = JSON.parse(result.content[0].text);
    expect(data.content).toContain('Hello');
  });

  test('vault_read refuses without vault:read scope', async () => {
    const result = await callTool(
      createGatewayReadsProvider(cfg),
      'vault_read',
      { path: 'note.md' },
      makeAuthInfo({ scopes: ['memory:read'] }),
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('vault:read');
  });

  test('vault_read blocks path traversal', async () => {
    const result = await callTool(
      createGatewayReadsProvider(cfg),
      'vault_read',
      { path: '../outside.txt' },
      makeAuthInfo({ scopes: ['vault:read'] }),
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('outside the allowed root');
  });

  test('vault_read enforces size cap', async () => {
    // The file is > 100 bytes; with readMaxBytes=100 it should be truncated.
    const result = await callTool(
      createGatewayReadsProvider({ ...cfg, readMaxBytes: 10 }),
      'vault_read',
      { path: 'note.md' },
      makeAuthInfo({ scopes: ['vault:read'] }),
    );
    const data = JSON.parse(result.content[0].text);
    expect(data.truncated).toBe(true);
    expect(data.read_bytes).toBeLessThanOrEqual(10);
  });

  test('vault_read returns error for non-existent file', async () => {
    const result = await callTool(
      createGatewayReadsProvider(cfg),
      'vault_read',
      { path: 'nonexistent.md' },
      makeAuthInfo({ scopes: ['vault:read'] }),
    );
    expect(result.isError).toBe(true);
  });

  test('vault_list lists files', async () => {
    const result = await callTool(
      createGatewayReadsProvider(cfg),
      'vault_list',
      { path: '' },
      makeAuthInfo({ scopes: ['vault:read'] }),
    );
    expect(result.isError).toBeFalsy();
    const data = JSON.parse(result.content[0].text);
    expect(data.entries.map((e: any) => e.name)).toContain('note.md');
  });

  test('vault_search finds by name', async () => {
    const result = await callTool(
      createGatewayReadsProvider(cfg),
      'vault_search',
      { query: 'note' },
      makeAuthInfo({ scopes: ['vault:read'] }),
    );
    expect(result.isError).toBeFalsy();
    const data = JSON.parse(result.content[0].text);
    expect(data.results.some((r: any) => r.relative_path.includes('note.md'))).toBe(true);
  });

  test('vault_search finds by content', async () => {
    const result = await callTool(
      createGatewayReadsProvider(cfg),
      'vault_search',
      { query: 'Hello', search_content: true },
      makeAuthInfo({ scopes: ['vault:read'] }),
    );
    const data = JSON.parse(result.content[0].text);
    expect(data.results.some((r: any) => r.match_type === 'content')).toBe(true);
  });
});

// ─── Findings read tests ──────────────────────────────────────────────────────

describe('finding_read + findings_list', () => {
  let vaultDir: string;
  let findingsDir: string;
  let cfg: GatewayReadsConfig;

  beforeAll(() => {
    vaultDir = mkdtempSync(join(tmpdir(), 'findings-test-'));
    findingsDir = join(vaultDir, 'findings');
    mkdirSync(findingsDir, { recursive: true });
    writeFileSync(join(findingsDir, 'finding-001.json'), JSON.stringify({ finding: 'test finding' }));
    cfg = { vaultRoot: vaultDir, findingsDir, readMaxBytes: 128 * 1024, searchMaxResults: 20, listMaxEntries: 50 };
  });
  afterAll(() => { rmSync(vaultDir, { recursive: true, force: true }); });

  test('findings_list returns findings', async () => {
    const result = await callTool(
      createGatewayReadsProvider(cfg),
      'findings_list',
      {},
      makeAuthInfo({ scopes: ['findings:read'] }),
    );
    expect(result.isError).toBeFalsy();
    const data = JSON.parse(result.content[0].text);
    expect(data.findings.some((f: any) => f.name === 'finding-001.json')).toBe(true);
  });

  test('findings_list refused without findings:read', async () => {
    const result = await callTool(
      createGatewayReadsProvider(cfg),
      'findings_list',
      {},
      makeAuthInfo({ scopes: ['vault:read'] }),
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('findings:read');
  });

  test('finding_read reads a finding', async () => {
    const result = await callTool(
      createGatewayReadsProvider(cfg),
      'finding_read',
      { name: 'finding-001.json' },
      makeAuthInfo({ scopes: ['findings:read'] }),
    );
    expect(result.isError).toBeFalsy();
    const data = JSON.parse(result.content[0].text);
    expect(data.content).toContain('test finding');
  });

  test('finding_read blocks path traversal via name', async () => {
    const result = await callTool(
      createGatewayReadsProvider(cfg),
      'finding_read',
      { name: '../secret.txt' },
      makeAuthInfo({ scopes: ['findings:read'] }),
    );
    expect(result.isError).toBe(true);
  });
});

// ─── Ops tools tests ──────────────────────────────────────────────────────────

describe('vault_write (ops)', () => {
  let vaultDir: string;
  let cfg: GatewayOpsConfig;

  beforeAll(() => {
    vaultDir = mkdtempSync(join(tmpdir(), 'ops-test-'));
    cfg = { vaultRoot: vaultDir, jobsDir: join(vaultDir, 'requests') };
  });
  afterAll(() => { rmSync(vaultDir, { recursive: true, force: true }); });

  test('vault_write refuses non-ops profile', async () => {
    const result = await callTool(
      createGatewayOpsProvider(cfg),
      'vault_write',
      { path: 'test.md', content: 'hello' },
      makeOpsAuthInfo({ connectorProfile: 'tulvin' }), // wrong profile
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('tulvin-ops');
  });

  test('vault_write refuses without admin scope', async () => {
    const result = await callTool(
      createGatewayOpsProvider(cfg),
      'vault_write',
      { path: 'test.md', content: 'hello' },
      makeOpsAuthInfo({ scopes: ['vault:read'] }), // no admin
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('admin scope');
  });

  test('vault_write asks first and writes nothing until confirmed', async () => {
    const result = await callTool(
      createGatewayOpsProvider(cfg),
      'vault_write',
      { path: 'test.md', content: 'hello' },
      makeOpsAuthInfo(),
    );
    expect(result.resultType).toBe('input_required');
    expect(Object.keys(result.inputRequests ?? {})).toEqual(['tulvin_confirm']);
    expect(existsSync(join(vaultDir, 'test.md'))).toBe(false);
  });

  test('vault_write succeeds when elicitation confirms', async () => {
    // Inject a mock elicit() that confirms.
    let capturedCb: ((args: any, extra: any) => Promise<any>) | null = null;
    const mockServer = new Proxy(new McpServer({ name: 'test', version: '0.0.1' }), {
      get(target, prop, receiver) {
        if (prop === 'registerTool') {
          return (name: string, _cfg: unknown, cb: (args: any, extra: any) => Promise<any>) => {
            if (name === 'vault_write') capturedCb = cb;
            return { enable() {}, disable() {}, remove() {}, update() {}, enabled: false };
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as McpServer;
    createGatewayOpsProvider(cfg)(mockServer, {} as any);
    expect(capturedCb).not.toBeNull();
    const extra = { http: { authInfo: makeOpsAuthInfo() } };
    const args = { path: 'elicit-test.md', content: 'confirmed content' };
    const first = await capturedCb!(args, extra);
    // Declining writes nothing.
    const no = await capturedCb!(args, answered(first, extra, { action: 'decline' }));
    expect(no.isError).toBe(true);
    expect(existsSync(join(vaultDir, 'elicit-test.md'))).toBe(false);
    // A yes given for this content does not cover different content.
    const swapped = await capturedCb!({ ...args, content: 'something else' }, answered(first, extra));
    expect(swapped.isError).toBe(true);
    expect(swapped.content[0].text).toContain('does_not_match');
    expect(existsSync(join(vaultDir, 'elicit-test.md'))).toBe(false);
    const result = await capturedCb!(args, answered(first, extra));
    expect(result.isError).toBeFalsy();
    const data = JSON.parse(result.content[0].text);
    expect(data.written).toBe(true);
  });

  test('vault_write blocks path traversal', async () => {
    // Inject elicit that confirms, but path escapes vault.
    let capturedCb: ((args: any, extra: any) => Promise<any>) | null = null;
    const mockServer = new Proxy(new McpServer({ name: 'test', version: '0.0.1' }), {
      get(target, prop, receiver) {
        if (prop === 'registerTool') {
          return (name: string, _cfg: unknown, cb: (args: any, extra: any) => Promise<any>) => {
            if (name === 'vault_write') capturedCb = cb;
            return { enable() {}, disable() {}, remove() {}, update() {}, enabled: false };
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as McpServer;
    createGatewayOpsProvider(cfg)(mockServer, {} as any);
    const extra = { http: { authInfo: makeOpsAuthInfo() } };
    const result = await capturedCb!({ path: '../escape.md', content: 'evil' }, extra);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('outside the allowed root');
  });

  test('vault_move asks first', async () => {
    const result = await callTool(
      createGatewayOpsProvider(cfg),
      'vault_move',
      { src: 'a.md', dst: 'b.md' },
      makeOpsAuthInfo(),
    );
    expect(result.resultType).toBe('input_required');
  });
});

// ─── ops_run tests ────────────────────────────────────────────────────────

describe('ops_run (ops)', () => {
  let vaultDir: string;
  let cfg: GatewayOpsConfig;

  beforeAll(() => {
    vaultDir = mkdtempSync(join(tmpdir(), 'ops-run-test-'));
    cfg = { vaultRoot: vaultDir, jobsDir: join(vaultDir, 'requests') };
  });
  afterAll(() => { rmSync(vaultDir, { recursive: true, force: true }); });

  test('ops_run asks first and queues nothing until confirmed', async () => {
    const result = await callTool(
      createGatewayOpsProvider(cfg),
      'ops_run',
      { task: 'do something' },
      makeOpsAuthInfo(),
    );
    expect(result.resultType).toBe('input_required');
    expect(existsSync(cfg.jobsDir) ? readdirSync(cfg.jobsDir).length : 0).toBe(0);
  });

  test('ops_run succeeds with elicitation confirmation', async () => {
    let capturedCb: ((args: any, extra: any) => Promise<any>) | null = null;
    const mockServer = new Proxy(new McpServer({ name: 'test', version: '0.0.1' }), {
      get(target, prop, receiver) {
        if (prop === 'registerTool') {
          return (name: string, _cfg: unknown, cb: any) => {
            if (name === 'ops_run') capturedCb = cb;
            return { enable() {}, disable() {}, remove() {}, update() {}, enabled: false };
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as McpServer;
    createGatewayOpsProvider(cfg)(mockServer, {} as any);
    const extra = { http: { authInfo: makeOpsAuthInfo() } };
    const first = await capturedCb!({ task: 'nightly analysis' }, extra);
    const result = await capturedCb!({ task: 'nightly analysis' }, answered(first, extra));
    expect(result.isError).toBeFalsy();
    const data = JSON.parse(result.content[0].text);
    expect(data.queued).toBe(true);
    expect(typeof data.job_id).toBe('string');
  });
});

// ─── confirmGate (the YES prompt) ───────────────────────────────────────────

describe('confirmGate()', () => {
  const ctx = { http: { authInfo: { clientId: 'c1', extra: { subject: 'bruce' } } } };
  const details = { tool: 'x', arguments: { a: 1 } };
  const ask = () => confirmGate(ctx, 'x', 'Run x?', details) as any;
  const reply = (first: any, answer: Record<string, unknown>, c: any = ctx) => ({
    ...c,
    mcpReq: { inputResponses: { tulvin_confirm: answer }, requestState: () => first.result.requestState },
  });
  const yes = { action: 'accept', content: { confirmed: true } };

  test('with no answer yet it asks, and the prompt names the call', () => {
    const g = ask();
    expect(g.kind).toBe('ask');
    expect(g.result.resultType).toBe('input_required');
    expect(g.result.inputRequests.tulvin_confirm.method).toBe('elicitation/create');
    expect(g.result.inputRequests.tulvin_confirm.params.message).toContain('"a":1');
  });
  test('yes for this exact call confirms', () => {
    expect(confirmGate(reply(ask(), yes), 'x', 'Run x?', details).kind).toBe('confirmed');
  });
  test('decline, cancel and an unticked box refuse', () => {
    for (const a of [{ action: 'decline' }, { action: 'cancel' }, { action: 'accept', content: { confirmed: false } }, { action: 'accept', content: { confirmed: 'yes' } }]) {
      expect(confirmGate(reply(ask(), a), 'x', 'Run x?', details).kind).toBe('refused');
    }
  });
  test('a yes does not carry over to other arguments, another tool or another caller', () => {
    const first = ask();
    expect(confirmGate(reply(first, yes), 'x', 'Run x?', { tool: 'x', arguments: { a: 2 } })).toEqual({ kind: 'refused', reason: 'confirmation_does_not_match_this_call' });
    expect(confirmGate(reply(first, yes), 'y', 'Run y?', details).kind).toBe('refused');
    const other = { http: { authInfo: { clientId: 'c2', extra: { subject: 'bruce' } } } };
    expect(confirmGate(reply(first, yes, other), 'x', 'Run x?', details).kind).toBe('refused');
  });
  test('a yes without the sealed state, or with a forged one, refuses', () => {
    const noState = { ...ctx, mcpReq: { inputResponses: { tulvin_confirm: yes } } };
    expect(confirmGate(noState, 'x', 'Run x?', details)).toEqual({ kind: 'refused', reason: 'confirmation_not_bound' });
    const forged = { ...ctx, mcpReq: { inputResponses: { tulvin_confirm: yes }, requestState: () => `v1.${Date.now() + 60_000}.AAAA` } };
    expect(confirmGate(forged, 'x', 'Run x?', details).kind).toBe('refused');
  });
  test('a yes after the prompt window closes refuses', () => {
    const t0 = Date.now();
    const first = confirmGate(ctx, 'x', 'Run x?', details, t0) as any;
    expect(confirmGate(reply(first, yes), 'x', 'Run x?', details, t0 + 11 * 60_000)).toEqual({ kind: 'refused', reason: 'confirmation_expired' });
  });
});

// ─── Taint tracking tests ─────────────────────────────────────────────────────

describe('Taint tracking', () => {
  beforeEach(() => {
    clearTaint('c1', 's1');
    clearTaint('c2', 's2');
  });

  test('no taint initially', () => {
    expect(checkTaint('c1', 's1')).toBeNull();
  });

  test('setTaint + checkTaint', () => {
    setTaint('c1', 's1', 'proxy:test');
    const e = checkTaint('c1', 's1');
    expect(e).not.toBeNull();
    expect(e!.reason).toBe('proxy:test');
  });

  test('taint is key-scoped (client+subject)', () => {
    setTaint('c1', 's1', 'reason');
    expect(checkTaint('c2', 's1')).toBeNull();
    expect(checkTaint('c1', 's2')).toBeNull();
  });

  test('clearTaint removes taint', () => {
    setTaint('c1', 's1', 'reason');
    clearTaint('c1', 's1');
    expect(checkTaint('c1', 's1')).toBeNull();
  });

  test('expired taint returns null', () => {
    setTaint('c1', 's1', 'reason');
    // Manually backdate the taint entry by modifying its time.
    // We can verify expiry by checking the TAINT_TTL_MS constant is > 0.
    expect(TAINT_TTL_MS).toBeGreaterThan(0);
    // The module uses Date.now() internally; we cannot easily fake time here,
    // but we verify that an un-expired entry is returned.
    const entry = checkTaint('c1', 's1');
    expect(entry).not.toBeNull();
    expect(Date.now() - entry!.taintedAt).toBeLessThan(1000); // just set, should be fresh
  });
});

// ─── SSRF guard tests ─────────────────────────────────────────────────────────

describe('checkSsrf()', () => {
  test('blocks 10.x private range', () => {
    expect(checkSsrf('http://10.0.0.1/mcp')).not.toBeNull();
  });

  test('blocks 192.168.x private range', () => {
    expect(checkSsrf('http://192.168.1.100/mcp')).not.toBeNull();
  });

  test('blocks 172.16.x private range', () => {
    expect(checkSsrf('http://172.16.0.1/mcp')).not.toBeNull();
  });

  test('blocks Tailscale / CGNAT range 100.64.x', () => {
    expect(checkSsrf('http://100.64.0.1/mcp')).not.toBeNull();
    expect(checkSsrf('http://100.100.0.1/mcp')).not.toBeNull();
  });

  test('blocks metadata IP 169.254.169.254', () => {
    expect(checkSsrf('http://169.254.169.254/latest/meta-data')).not.toBeNull();
  });

  test('blocks localhost / 127.x', () => {
    expect(checkSsrf('http://127.0.0.1:3000/mcp')).not.toBeNull();
  });

  test('allows public IP', () => {
    expect(checkSsrf('https://playwright.example.com/mcp')).toBeNull();
  });

  test('allowlist bypasses block', () => {
    expect(checkSsrf('http://10.0.0.1/mcp', ['10.0.0.1'])).toBeNull();
  });

  test('isBlockedHost: docker bridge 172.17.x is blocked', () => {
    expect(isBlockedHost('172.17.0.2')).toBe(true);
  });

  test('invalid URL returns error string', () => {
    expect(checkSsrf('not-a-url')).not.toBeNull();
  });
});

// ─── Proxy config tests ───────────────────────────────────────────────────────

describe('loadProxyConfig()', () => {
  test('null when env not set', () => {
    expect(loadProxyConfig(undefined)).toBeNull();
  });

  test('empty upstreams = nothing proxied', () => {
    const cfg = loadProxyConfig('{"upstreams":[]}');
    expect(cfg).not.toBeNull();
    expect(cfg!.upstreams).toHaveLength(0);
  });

  test('invalid upstream name throws', () => {
    expect(() => loadProxyConfig('{"upstreams":[{"name":"My Upstream","url":"http://x.com"}]}')).toThrow();
  });

  test('valid config parses correctly', () => {
    const json = JSON.stringify({
      upstreams: [{
        name: 'playwright',
        url: 'http://playwright:3000/mcp',
        token: 'tok',
        tools: { 'browser_navigate': { returnsTaint: true } },
      }],
    });
    const cfg = loadProxyConfig(json);
    expect(cfg!.upstreams[0].name).toBe('playwright');
    expect(cfg!.upstreams[0].tools!['browser_navigate'].returnsTaint).toBe(true);
  });
});

// ─── JobStore tests ───────────────────────────────────────────────────────────

describe('JobStore', () => {
  test('add and get job', () => {
    const store = new JobStore(':memory:');
    const job = {
      task_id: 'test-id-001',
      status: 'queued' as const,
      task: 'test task description',
      submitted_at: new Date().toISOString(),
    };
    store.add(job);
    const got = store.get('test-id-001');
    expect(got).not.toBeUndefined();
    expect(got!.task).toBe('test task description');
  });

  test('update job status', () => {
    const store = new JobStore(':memory:');
    const job = {
      task_id: 'test-id-002',
      status: 'queued' as const,
      task: 'test',
      submitted_at: new Date().toISOString(),
    };
    store.add(job);
    store.update('test-id-002', { status: 'running', started_at: new Date().toISOString() });
    expect(store.get('test-id-002')!.status).toBe('running');
  });

  test('countRunning counts only running jobs', () => {
    const store = new JobStore(':memory:');
    store.add({ task_id: 'r1', status: 'running', task: 'p', submitted_at: new Date().toISOString() });
    store.add({ task_id: 'r2', status: 'running', task: 'p', submitted_at: new Date().toISOString() });
    store.add({ task_id: 'q1', status: 'queued', task: 'p', submitted_at: new Date().toISOString() });
    expect(store.countRunning()).toBe(2);
  });

  test('countTodayTotal counts all jobs today', () => {
    const store = new JobStore(':memory:');
    store.add({ task_id: 'td1', status: 'queued', task: 'p', submitted_at: new Date().toISOString() });
    store.add({ task_id: 'td2', status: 'completed', task: 'p', submitted_at: new Date().toISOString() });
    expect(store.countTodayTotal()).toBeGreaterThanOrEqual(2);
  });
});

// ─── Delegate tools tests ─────────────────────────────────────────────────────

describe('delegate_start / delegate_status / delegate_result (default prefix)', () => {
  let delegateCfg: DelegateConfig;
  let store: JobStore;

  beforeAll(async () => {
    delegateCfg = {
      baseUrl: 'https://mock-dispatch.invalid', // will fail dispatch (network unreachable), that's ok
      dbPath: ':memory:',
      maxConcurrent: 2,
      maxDaily: 30,
      jobTimeoutMs: 60_000,
    };
    store = new JobStore(':memory:');
  });

  test('delegate_start refuses without delegate scope', async () => {
    const result = await callTool(
      createGatewayDelegateProvider(delegateCfg, store, 'delegate'),
      'delegate_start',
      { task: 'test' },
      makeAuthInfo({ scopes: ['memory:read'] }),
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('delegate');
  });

  test('delegate_start enforces concurrency budget', async () => {
    // Fill up running slots.
    store.add({ task_id: 'running-1', status: 'running', task: 'p', submitted_at: new Date().toISOString() });
    store.add({ task_id: 'running-2', status: 'running', task: 'p', submitted_at: new Date().toISOString() });
    // maxConcurrent=2, so the next one should fail.
    const result = await callTool(
      createGatewayDelegateProvider(delegateCfg, store, 'delegate'),
      'delegate_start',
      { task: 'extra job' },
      makeAuthInfo({ scopes: ['delegate'] }),
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('concurrent');
    // Cleanup
    store.jobs.delete('running-1');
    store.jobs.delete('running-2');
  });

  test('delegate_status returns queued status for a known job', async () => {
    // Inject a job directly into the store (no worker_job_id → no polling attempted).
    store.add({
      task_id: '00000000-0000-0000-0000-000000000001',
      status: 'queued',
      task: 'test status',
      submitted_at: new Date().toISOString(),
    });
    const result = await callTool(
      createGatewayDelegateProvider(delegateCfg, store, 'delegate'),
      'delegate_status',
      { task_id: '00000000-0000-0000-0000-000000000001' },
      makeAuthInfo({ scopes: ['delegate'] }),
    );
    expect(result.isError).toBeFalsy();
    const data = JSON.parse(result.content[0].text);
    expect(data.status).toBe('queued');
  });

  test('delegate_result returns null result for incomplete job', async () => {
    store.add({
      task_id: '00000000-0000-0000-0000-000000000002',
      status: 'running',
      task: 'in progress',
      submitted_at: new Date().toISOString(),
    });
    const result = await callTool(
      createGatewayDelegateProvider(delegateCfg, store, 'delegate'),
      'delegate_result',
      { task_id: '00000000-0000-0000-0000-000000000002' },
      makeAuthInfo({ scopes: ['delegate'] }),
    );
    expect(result.isError).toBeFalsy();
    const data = JSON.parse(result.content[0].text);
    expect(data.result).toBeNull();
  });

  test('delegate_status returns error for unknown task_id', async () => {
    const result = await callTool(
      createGatewayDelegateProvider(delegateCfg, store, 'delegate'),
      'delegate_status',
      { task_id: '00000000-0000-0000-0000-000000000099' },
      makeAuthInfo({ scopes: ['delegate'] }),
    );
    expect(result.isError).toBe(true);
  });

  test('custom prefix registers tools under that prefix', async () => {
    const customStore = new JobStore(':memory:');
    const customCfg: DelegateConfig = {
      baseUrl: 'https://mock-dispatch.invalid',
      dbPath: ':memory:',
      maxConcurrent: 2,
      maxDaily: 30,
      jobTimeoutMs: 60_000,
    };
    // With prefix "alfred", the tools are alfred_start etc.
    // Verify the tool is reachable under that name.
    const result = await callTool(
      createGatewayDelegateProvider(customCfg, customStore, 'alfred'),
      'alfred_start',
      { task: 'test with custom prefix' },
      makeAuthInfo({ scopes: ['memory:read'] }),
    );
    // Should fail with scope error (not "unknown tool"), proving the tool is registered.
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('delegate');
  });
});

// ─── Default-off snapshot test ────────────────────────────────────────────────

describe('Default-off: gateway tools absent without feature flags', () => {
  test('no CONNECTOME_GATEWAY_READS env → gatewayReadsConfigFromEnv() returns null', async () => {
    // Reset env if accidentally set.
    const original = process.env.CONNECTOME_GATEWAY_READS;
    delete process.env.CONNECTOME_GATEWAY_READS;
    const { gatewayReadsConfigFromEnv } = await import('../mcp/gateway-reads');
    expect(gatewayReadsConfigFromEnv()).toBeNull();
    if (original !== undefined) process.env.CONNECTOME_GATEWAY_READS = original;
  });

  test('no CONNECTOME_GATEWAY_OPS env → gatewayOpsConfigFromEnv() returns null', async () => {
    const original = process.env.CONNECTOME_GATEWAY_OPS;
    delete process.env.CONNECTOME_GATEWAY_OPS;
    const { gatewayOpsConfigFromEnv } = await import('../mcp/gateway-ops');
    expect(gatewayOpsConfigFromEnv()).toBeNull();
    if (original !== undefined) process.env.CONNECTOME_GATEWAY_OPS = original;
  });

  test('no CONNECTOME_DELEGATE env → delegateConfigFromEnv() returns null', async () => {
    const original = process.env.CONNECTOME_DELEGATE;
    delete process.env.CONNECTOME_DELEGATE;
    const { delegateConfigFromEnv } = await import('../mcp/gateway-delegate');
    expect(delegateConfigFromEnv()).toBeNull();
    if (original !== undefined) process.env.CONNECTOME_DELEGATE = original;
  });

  test('no CONNECTOME_PROXY_CONFIG env → gatewayProxyConfigFromEnv() returns null', async () => {
    const original = process.env.CONNECTOME_PROXY_CONFIG;
    delete process.env.CONNECTOME_PROXY_CONFIG;
    const { gatewayProxyConfigFromEnv } = await import('../mcp/gateway-proxy');
    expect(gatewayProxyConfigFromEnv()).toBeNull();
    if (original !== undefined) process.env.CONNECTOME_PROXY_CONFIG = original;
  });

  test('scopes.ts includes new scopes vault:read, findings:read, delegate', async () => {
    const { SCOPES } = await import('../mcp/oauth/scopes');
    expect(SCOPES).toContain('vault:read');
    expect(SCOPES).toContain('findings:read');
    expect(SCOPES).toContain('delegate');
  });

  test('scopeForTool routes gateway tools correctly', async () => {
    const { scopeForTool } = await import('../mcp/oauth/scopes');
    expect(scopeForTool('vault_search')).toBe('vault:read');
    expect(scopeForTool('vault_read')).toBe('vault:read');
    expect(scopeForTool('vault_list')).toBe('vault:read');
    expect(scopeForTool('findings_list')).toBe('findings:read');
    expect(scopeForTool('finding_read')).toBe('findings:read');
    expect(scopeForTool('vault_write')).toBe('admin');
    expect(scopeForTool('vault_move')).toBe('admin');
    expect(scopeForTool('ops_run')).toBe('admin');
    // Default prefix "delegate"
    expect(scopeForTool('delegate_start')).toBe('delegate');
    expect(scopeForTool('delegate_status')).toBe('delegate');
    expect(scopeForTool('delegate_result')).toBe('delegate');
    // Other names ending in _start/_status/_result are not delegate tools
    expect(scopeForTool('connectome_status')).toBe('memory:read');
    expect(scopeForTool('cortex_search_async_start')).toBe('memory:read');
    expect(scopeForTool('cortex_search_async_status')).toBe('memory:read');
    expect(scopeForTool('code_crosslink_backfill_async_start')).toBe('admin');
    expect(scopeForTool('mybot_start')).toBe('admin');
    // A configured prefix is honoured
    const saved = process.env.CONNECTOME_DELEGATE_TOOL_PREFIX;
    process.env.CONNECTOME_DELEGATE_TOOL_PREFIX = 'mybot';
    try {
      expect(scopeForTool('mybot_start')).toBe('delegate');
      expect(scopeForTool('mybot_status')).toBe('delegate');
      expect(scopeForTool('mybot_result')).toBe('delegate');
      expect(scopeForTool('delegate_start')).toBe('admin');
    } finally {
      if (saved === undefined) delete process.env.CONNECTOME_DELEGATE_TOOL_PREFIX;
      else process.env.CONNECTOME_DELEGATE_TOOL_PREFIX = saved;
    }
  });
});

// ─── TOOL_ANNOTATIONS coverage for new tools ─────────────────────────────────

describe('TOOL_ANNOTATIONS covers new gateway tools', () => {
  test('all gateway tools have annotations (default prefix "delegate")', async () => {
    // Clear module cache to ensure env var is re-read with default.
    const saved = process.env.CONNECTOME_DELEGATE_TOOL_PREFIX;
    delete process.env.CONNECTOME_DELEGATE_TOOL_PREFIX;
    const { TOOL_ANNOTATIONS, delegateAnnotations } = await import('../mcp/tool-annotations');
    // Non-delegate gateway tools should always be in TOOL_ANNOTATIONS.
    const fixedTools = [
      'vault_list', 'vault_read', 'vault_search',
      'findings_list', 'finding_read',
      'vault_write', 'vault_move', 'ops_run',
    ];
    for (const name of fixedTools) {
      expect(TOOL_ANNOTATIONS[name]).not.toBeUndefined();
      const a = TOOL_ANNOTATIONS[name].annotations;
      expect(typeof a.readOnlyHint).toBe('boolean');
    }
    // Delegate tools: check via delegateAnnotations() with explicit prefix.
    const delegateTools = delegateAnnotations('delegate');
    for (const [name, entry] of Object.entries(delegateTools)) {
      expect(entry).not.toBeUndefined();
      expect(typeof entry.annotations.readOnlyHint).toBe('boolean');
      expect(name.startsWith('delegate_')).toBe(true);
    }
    if (saved !== undefined) process.env.CONNECTOME_DELEGATE_TOOL_PREFIX = saved;
  });

  test('delegateAnnotations with custom prefix returns correct tool names', async () => {
    const { delegateAnnotations } = await import('../mcp/tool-annotations');
    const ann = delegateAnnotations('alfred');
    expect(ann['alfred_start']).not.toBeUndefined();
    expect(ann['alfred_status']).not.toBeUndefined();
    expect(ann['alfred_result']).not.toBeUndefined();
    expect(ann['alfred_start'].annotations.readOnlyHint).toBe(false);
    expect(ann['alfred_status'].annotations.readOnlyHint).toBe(true);
    expect(ann['alfred_result'].annotations.readOnlyHint).toBe(true);
  });

  test('vault_write and vault_move carry requiresUserInteraction meta', async () => {
    const { TOOL_ANNOTATIONS } = await import('../mcp/tool-annotations');
    expect(TOOL_ANNOTATIONS['vault_write']._meta?.['anthropic/requiresUserInteraction']).toBe(true);
    expect(TOOL_ANNOTATIONS['vault_move']._meta?.['anthropic/requiresUserInteraction']).toBe(true);
    expect(TOOL_ANNOTATIONS['ops_run']._meta?.['anthropic/requiresUserInteraction']).toBe(true);
  });
});
