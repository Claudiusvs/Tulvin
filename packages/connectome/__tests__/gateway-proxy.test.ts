/**
 * Gateway upstream proxy (phase 5.2b) against a real, stateful MCP server over
 * Streamable HTTP: tool discovery, calls, session re-open after an upstream
 * restart, include/exclude, name sanitising and per-tool scopes.
 */

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { McpServer, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import type { AuthInfo } from '@modelcontextprotocol/server';
import { createGatewayProxyProviders, proxyToolName, type ProxyConfig } from '../mcp/gateway-proxy';
import { clearProxyToolScopes, registerProxyToolScope, scopeForTool } from '../mcp/oauth/scopes';
import { checkTaint } from '../mcp/gateway-ops';

// ─── A stateful upstream: needs initialize + Mcp-Session-Id ───────────────────

let sessions = new Map<string, WebStandardStreamableHTTPServerTransport>();
let seenAuth: string[] = [];
let upstream: ReturnType<typeof Bun.serve>;

function buildUpstreamServer(): McpServer {
  const s = new McpServer({ name: 'fake-upstream', version: '1.0.0' });
  s.registerTool('echo', { description: 'Echo text back', inputSchema: { text: z.string() } }, async ({ text }) => ({
    content: [{ type: 'text' as const, text: `echo:${text}` }],
  }));
  s.registerTool('fail', { description: 'Always fails', inputSchema: {} }, async () => ({
    content: [{ type: 'text' as const, text: 'nope' }],
    isError: true,
  }));
  s.registerTool('dotted.name', { description: 'A name Claude would refuse', inputSchema: {} }, async () => ({
    content: [{ type: 'text' as const, text: 'dotted' }],
  }));
  s.registerTool('secret', { description: 'Must never be proxied', inputSchema: {} }, async () => ({
    content: [{ type: 'text' as const, text: 'secret' }],
  }));
  return s;
}

async function handle(req: Request): Promise<Response> {
  seenAuth.push(req.headers.get('authorization') ?? '');
  const sid = req.headers.get('mcp-session-id');
  if (sid) {
    const t = sessions.get(sid);
    if (!t) return new Response('unknown session', { status: 404 });
    return t.handleRequest(req);
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (id) => {
      sessions.set(id, transport);
    },
  });
  await buildUpstreamServer().connect(transport);
  return transport.handleRequest(req);
}

beforeAll(() => {
  upstream = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: handle, idleTimeout: 30 });
});
afterAll(() => upstream.stop(true));
afterEach(() => clearProxyToolScopes());

function config(extra: Partial<ProxyConfig['upstreams'][number]> = {}): ProxyConfig {
  return {
    upstreams: [
      {
        name: 'fake',
        url: `http://127.0.0.1:${upstream.port}/mcp`,
        token: 'upstream-token',
        allowlist: ['127.0.0.1'],
        exclude: ['secret'],
        ...extra,
      },
    ],
  };
}

/** Register a provider on a capturing server; return tool names and handlers. */
function capture(provider: (server: McpServer, c: any) => void) {
  const tools = new Map<string, { cfg: any; cb: (...a: any[]) => Promise<any> }>();
  const fake = {
    registerTool(name: string, cfg: any, cb: (...a: any[]) => Promise<any>) {
      tools.set(name, { cfg, cb });
      return { enable() {}, disable() {}, remove() {}, update() {}, enabled: true };
    },
  } as unknown as McpServer;
  provider(fake, {} as any);
  return tools;
}

const auth = (clientId = 'c-proxy', subject = 'bruce'): AuthInfo =>
  ({ token: 't', clientId, scopes: ['tools'], extra: { subject } }) as unknown as AuthInfo;

describe('gateway proxy against a stateful upstream', () => {
  test('discovers tools, sanitises names, honours exclude, sends its own token', async () => {
    seenAuth = [];
    const providers = await createGatewayProxyProviders(config());
    expect(providers).toHaveLength(1);
    const tools = capture(providers[0]);
    expect([...tools.keys()].sort()).toEqual(['fake__dotted_name', 'fake__echo', 'fake__fail']);
    expect(seenAuth.every((a) => a === 'Bearer upstream-token')).toBe(true);
    expect(tools.get('fake__echo')!.cfg.description).toContain('"text"');
  });

  test('forwards a call and passes the content through', async () => {
    const tools = capture((await createGatewayProxyProviders(config()))[0]);
    const r = await tools.get('fake__echo')!.cb({ args: { text: 'hi' } }, { http: { authInfo: auth() } });
    expect(r.content[0].text).toBe('echo:hi');
    expect(r.isError).toBeUndefined();
    const d = await tools.get('fake__dotted_name')!.cb({ args: {} }, { http: { authInfo: auth() } });
    expect(d.content[0].text).toBe('dotted');
  });

  test('an upstream error stays an error', async () => {
    const tools = capture((await createGatewayProxyProviders(config()))[0]);
    const r = await tools.get('fake__fail')!.cb({ args: {} }, { http: { authInfo: auth() } });
    expect(r.isError).toBe(true);
  });

  test('re-opens the session after the upstream forgets it', async () => {
    const tools = capture((await createGatewayProxyProviders(config()))[0]);
    sessions = new Map(); // upstream "restart": every old session id now 404s
    const r = await tools.get('fake__echo')!.cb({ args: { text: 'again' } }, { http: { authInfo: auth() } });
    expect(r.content[0].text).toBe('echo:again');
  });

  test('include limits the tools', async () => {
    const tools = capture((await createGatewayProxyProviders(config({ include: ['echo'] })))[0]);
    expect([...tools.keys()]).toEqual(['fake__echo']);
  });

  test('scopes: tools by default, upstream then tool overrides', async () => {
    await createGatewayProxyProviders(config({ scope: 'memory:read', tools: { fail: { scope: 'admin' } } }));
    expect(scopeForTool('fake__echo')).toBe('memory:read');
    expect(scopeForTool('fake__fail')).toBe('admin');
    clearProxyToolScopes();
    await createGatewayProxyProviders(config());
    expect(scopeForTool('fake__echo')).toBe('tools');
    expect(scopeForTool('fake__secret')).toBe('admin'); // excluded, so never registered
  });

  test('an unknown scope in the config is refused', async () => {
    await expect(createGatewayProxyProviders(config({ scope: 'everything' }))).rejects.toThrow(/unknown scope/);
  });

  test('returnsTaint on the upstream taints the session', async () => {
    const tools = capture((await createGatewayProxyProviders(config({ returnsTaint: true })))[0]);
    await tools.get('fake__echo')!.cb({ args: { text: 'x' } }, { http: { authInfo: auth('c-taint', 'bruce') } });
    expect(checkTaint('c-taint', 'bruce')?.reason).toBe('proxy:fake__echo');
  });

  test('an upstream in a private range without allowlist is skipped', async () => {
    const providers = await createGatewayProxyProviders(config({ allowlist: [] }));
    expect(providers).toHaveLength(0);
  });
});

describe('proxy names and scope registry', () => {
  test('proxyToolName replaces characters and caps the length', () => {
    expect(proxyToolName('tu', 'a.b/c')).toBe('tu__a_b_c');
    expect(proxyToolName('tu', 'x'.repeat(100))).toHaveLength(64);
  });

  test("a proxy config can never re-scope Connectome's own tools", () => {
    expect(() => registerProxyToolScope('vault_write', 'tools')).toThrow();
    expect(scopeForTool('vault_write')).toBe('vault:write');
  });
});

describe('discovery retries', () => {
  test('an upstream that comes up late is found on a later try', async () => {
    let up = false;
    const late = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (r) => (up ? handle(r) : new Response('starting', { status: 503 })) });
    setTimeout(() => (up = true), 150);
    process.env.CONNECTOME_PROXY_DISCOVERY_ATTEMPTS = '5';
    process.env.CONNECTOME_PROXY_DISCOVERY_RETRY_MS = '100';
    try {
      const providers = await createGatewayProxyProviders({
        upstreams: [{ name: 'late', url: `http://127.0.0.1:${late.port}/mcp`, allowlist: ['127.0.0.1'] }],
      });
      expect(providers).toHaveLength(1);
    } finally {
      delete process.env.CONNECTOME_PROXY_DISCOVERY_ATTEMPTS;
      delete process.env.CONNECTOME_PROXY_DISCOVERY_RETRY_MS;
      late.stop(true);
    }
  });
});
