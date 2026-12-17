/**
 * Tulvin Ops safety, end to end: a real MCP client signs in to /ops/mcp over a
 * real socket with an admin token and calls a state-changing admin tool. The
 * tool must run only after the client's YES prompt (MCP elicitation) answers
 * yes, and must refuse when the person says no, cancels, or the client cannot
 * show a prompt at all.
 *
 * This is the same path claude.ai would take through the Tulvin Ops connector;
 * only the passkey sign-in is skipped (the token is issued directly).
 *
 * Run with: bun test packages/connectome/__tests__/ops_confirm_e2e.test.ts
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Connectome } from '../engram';
import { createConnectomeMcpServer, type ConnectomeMcpHandle } from '../mcp/server';
import { buildOAuthConfig, SCOPE_PROFILE, type OAuthConfig } from '../mcp/oauth/config';
import { createPublicListener, type PublicListener } from '../mcp/oauth/public';
import { OAuthStore } from '../mcp/oauth/store';
import type { EmbeddingAdapter } from '../storage/embedding';

const ISSUER = 'https://assistant.example.ts.net';
const OPS_RESOURCE = `${ISSUER}/ops/mcp`;

class MockEmbeddingAdapter implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock';
  async embed(): Promise<Float32Array> {
    return new Float32Array(1024).fill(0.01);
  }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return texts.map(() => new Float32Array(1024).fill(0.01));
  }
}

/** How many times each test tool's body actually ran. */
const ran = { admin: 0, delegate: 0, read: 0 };

let dir: string;
let connectome: Connectome;
let mcp: ConnectomeMcpHandle;
let pub: PublicListener;
let store: OAuthStore;
let server: ReturnType<typeof Bun.serve>;
let token: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'connectome-ops-e2e-'));
  connectome = new Connectome({
    sqlite: { path: ':memory:' },
    kuzu: { path: join(dir, 'kuzu') },
    embeddingAdapterOverride: new MockEmbeddingAdapter(),
    embeddingMode: 'eager',
  });
  connectome.init();
  mcp = await createConnectomeMcpServer(connectome, {
    auth: { token: 'static-tailnet-token-0123456789' },
    log: () => {},
    toolProviders: [
      (s) => {
        // Unknown name → needs `admin`, not read-only → must ask first.
        s.registerTool('zz_test_admin_write', { description: 'test admin write', inputSchema: { note: z.string() } }, async () => {
          ran.admin++;
          return { content: [{ type: 'text' as const, text: 'admin write done' }] };
        });
        // Same shape as the real delegate_start (scope `delegate`).
        s.registerTool('delegate_start', { description: 'test delegate start', inputSchema: { task: z.string() } }, async () => {
          ran.delegate++;
          return { content: [{ type: 'text' as const, text: 'delegate queued' }] };
        });
        // A read tool from the core list must not ask.
      },
    ],
  });
  const base = buildOAuthConfig({
    publicUrl: ISSUER,
    dbPath: ':memory:',
    subjects: [{ id: 'bruce', groupId: 'noesis-default', namespace: 'bruce' }],
    rateLimitPerMinute: 1000,
    authRateLimitPerMinute: 1000,
  });
  // Exactly how start.ts builds the Ops endpoint when CONNECTOME_OAUTH_OPS_ENABLED=on.
  const opsConfig: OAuthConfig = {
    ...base,
    resource: OPS_RESOURCE,
    grantableScopes: SCOPE_PROFILE['tulvin-ops'],
    defaultScopes: SCOPE_PROFILE['tulvin-ops'].filter((s) => s !== 'admin'),
    connectorProfile: 'tulvin-ops',
  };
  store = new OAuthStore(':memory:');
  pub = createPublicListener({ config: base, mcp, store, audit: () => {}, opsConfig });
  token = store.issueToken({
    kind: 'access',
    client_id: 'claude-ai-test',
    subject: 'bruce',
    scopes: [...SCOPE_PROFILE['tulvin-ops']],
    resource: OPS_RESOURCE,
    family_id: 'f',
    expires_at: Date.now() + 10 * 60_000,
  });
  // The public route sits behind a proxy that keeps the original Host; give
  // the listener the issuer's host so Origin/Host checks see what they do live.
  server = Bun.serve({ port: 0, fetch: (req, srv) => pub.fetch(req, srv) });
});

afterAll(async () => {
  server?.stop(true);
  pub?.close();
  await mcp?.close();
  await connectome?.close();
  rmSync(dir, { recursive: true, force: true });
});

type Answer = { action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> } | null;

/** A client that answers every YES prompt with `answer`; null = no prompt support. */
async function connect(answer: Answer, era: 'modern' | 'legacy' = 'modern') {
  const prompts: any[] = [];
  const client = new Client(
    { name: 'ops-e2e', version: '0' },
    {
      capabilities: answer ? { elicitation: { form: {} } } : {},
      ...(era === 'modern' ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {}),
    } as any,
  );
  if (answer) {
    client.setRequestHandler('elicitation/create', async (req: any) => {
      prompts.push(req.params);
      return answer as any;
    });
  }
  const transport = new StreamableHTTPClientTransport(new URL(`http://localhost:${server.port}/ops/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return { client, prompts };
}

const textOf = (r: any) => String(r?.content?.[0]?.text ?? '');

describe('Tulvin Ops over a real socket', () => {
  test('the Ops token sees admin tools', async () => {
    const { client } = await connect({ action: 'accept', content: { confirmed: true } });
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain('zz_test_admin_write');
    expect(names).toContain('connectome_decay');
    expect(names).toContain('connectome_purge_extraction_run');
    await client.close();
  });

  test('YES: the admin tool runs after the prompt says yes', async () => {
    const before = ran.admin;
    const { client, prompts } = await connect({ action: 'accept', content: { confirmed: true } });
    const r: any = await client.callTool({ name: 'zz_test_admin_write', arguments: { note: 'hello' } });
    expect(prompts).toHaveLength(1);
    expect(JSON.stringify(prompts[0])).toContain('zz_test_admin_write');
    expect(r.isError).toBeFalsy();
    expect(textOf(r)).toBe('admin write done');
    expect(ran.admin).toBe(before + 1);
    await client.close();
  });

  for (const [label, answer] of [
    ['unticked box', { action: 'accept', content: { confirmed: false } }],
    ['decline', { action: 'decline' }],
    ['cancel', { action: 'cancel' }],
  ] as const) {
    test(`NO (${label}): the admin tool does not run`, async () => {
      const before = ran.admin;
      const { client, prompts } = await connect(answer as Answer);
      const r: any = await client.callTool({ name: 'zz_test_admin_write', arguments: { note: 'x' } });
      expect(prompts).toHaveLength(1);
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain('refused');
      expect(ran.admin).toBe(before);
      await client.close();
    });
  }

  test('a 2025-era client cannot be asked over the stateless listener: fails closed', async () => {
    const before = ran.admin;
    const { client, prompts } = await connect({ action: 'accept', content: { confirmed: true } }, 'legacy');
    const r: any = await client.callTool({ name: 'zz_test_admin_write', arguments: { note: 'x' } });
    expect(prompts).toHaveLength(0);
    expect(r.isError).toBe(true);
    expect(ran.admin).toBe(before);
    await client.close();
  });

  test('no prompt support: fails closed', async () => {
    const before = ran.admin;
    const { client } = await connect(null);
    const r: any = await client.callTool({ name: 'zz_test_admin_write', arguments: { note: 'x' } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('cannot_show_the_confirmation_prompt');
    expect(ran.admin).toBe(before);
    await client.close();
  });

  test('a real core admin tool (connectome_decay) also asks first', async () => {
    const { client, prompts } = await connect({ action: 'decline' });
    const r: any = await client.callTool({ name: 'connectome_decay', arguments: {} });
    expect(prompts).toHaveLength(1);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('connectome_decay refused');
    await client.close();
  });

  test('delegate_start (hands a task to the agent harness) asks first', async () => {
    const before = ran.delegate;
    const { client, prompts } = await connect({ action: 'decline' });
    const r: any = await client.callTool({ name: 'delegate_start', arguments: { task: 'do something' } });
    expect(prompts).toHaveLength(1);
    expect(r.isError).toBe(true);
    expect(ran.delegate).toBe(before);
    await client.close();
  });

  test('read tools never ask', async () => {
    const { client, prompts } = await connect({ action: 'decline' });
    const r: any = await client.callTool({ name: 'connectome_status', arguments: {} });
    expect(prompts).toHaveLength(0);
    expect(r.isError).toBeFalsy();
    await client.close();
  });
});
