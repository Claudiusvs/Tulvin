/**
 * Public OAuth listener: resource metadata, authorization server, passkey
 * sign-in, scope enforcement, token lifecycle, and the static token's refusal.
 *
 * Run with: bun test packages/connectome/__tests__/oauth.test.ts
 *
 * A software authenticator (P-256, real signatures) stands in for Face ID, so
 * the WebAuthn verification path runs for real.
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import { Connectome } from '../engram';
import { createConnectomeMcpServer, type ConnectomeMcpHandle } from '../mcp/server';
import { createIdentityToolProvider } from '../mcp/identity-tools';
import { buildOAuthConfig, SCOPE_PROFILE, type OAuthConfig } from '../mcp/oauth/config';
import { createPublicListener, type PublicListener } from '../mcp/oauth/public';
import { OAuthStore } from '../mcp/oauth/store';
import { isPrivateAddress } from '../mcp/oauth/authserver';
import { scopeForTool } from '../mcp/oauth/scopes';
import type { AuditEvent } from '../mcp/oauth/audit';
import type { EmbeddingAdapter } from '../storage/embedding';

const ISSUER = 'https://assistant.example.ts.net';
const RESOURCE = `${ISSUER}/mcp`;
const OPS_RESOURCE = `${ISSUER}/ops/mcp`;
const STATIC = 'static-tailnet-token-0123456789';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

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

// ─── Software authenticator ────────────────────────────────────────────────

const b64u = (b: Uint8Array | Buffer) => Buffer.from(b).toString('base64url');

class SoftAuthenticator {
  readonly credId = randomBytes(16);
  private key: { privateKey: KeyObject; publicKey: KeyObject } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  private counter = 0;
  constructor(private rpId: string, private origin: string) {}

  private authData(flags: number, attested?: Uint8Array): Buffer {
    const rpHash = createHash('sha256').update(this.rpId).digest();
    const cnt = Buffer.alloc(4);
    cnt.writeUInt32BE(this.counter);
    return Buffer.concat([rpHash, Buffer.from([flags]), cnt, ...(attested ? [Buffer.from(attested)] : [])]);
  }

  private clientData(type: string, challenge: string, origin = this.origin): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  register(challenge: string) {
    const jwk = this.key.publicKey.export({ format: 'jwk' }) as { x: string; y: string };
    const cose = new Map<number, number | Uint8Array>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(jwk.x, 'base64url')],
      [-3, Buffer.from(jwk.y, 'base64url')],
    ]);
    const coseBytes = isoCBOR.encode(cose as any);
    const len = Buffer.alloc(2);
    len.writeUInt16BE(this.credId.length);
    const attested = Buffer.concat([Buffer.alloc(16), len, this.credId, Buffer.from(coseBytes)]);
    const authData = this.authData(0x01 | 0x04 | 0x40, attested);
    const attObj = isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]) as any);
    return {
      id: b64u(this.credId),
      rawId: b64u(this.credId),
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64u(this.clientData('webauthn.create', challenge)),
        attestationObject: b64u(attObj),
        transports: ['internal'],
      },
    };
  }

  assert(challenge: string, opts: { origin?: string; uv?: boolean } = {}) {
    this.counter++;
    const authData = this.authData(0x01 | (opts.uv === false ? 0 : 0x04));
    const cd = this.clientData('webauthn.get', challenge, opts.origin);
    const sig = sign('sha256', Buffer.concat([authData, createHash('sha256').update(cd).digest()]), this.key.privateKey);
    return {
      id: b64u(this.credId),
      rawId: b64u(this.credId),
      type: 'public-key',
      clientExtensionResults: {},
      response: { clientDataJSON: b64u(cd), authenticatorData: b64u(authData), signature: b64u(sig) },
    };
  }
}

// ─── Harness ───────────────────────────────────────────────────────────────

interface H {
  dir: string;
  connectome: Connectome;
  mcp: ConnectomeMcpHandle;
  pub: PublicListener;
  store: OAuthStore;
  config: OAuthConfig;
  audit: AuditEvent[];
  clock: { t: number };
  authn: SoftAuthenticator;
  cimdDocs: Map<string, { status?: number; body: unknown }>;
}

let h: H;

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  return h.pub.fetch(new Request(ISSUER + path, init));
}

const form = (o: Record<string, string>) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(o).toString(),
});
const postJson = (o: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) });

function pkce() {
  const verifier = b64u(randomBytes(32));
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

async function enroll(subject = 'bruce', authn = h.authn) {
  const t = h.store.createEnrollment(subject);
  const page = await call(`/oauth/enroll?t=${t}`);
  expect(page.status).toBe(200);
  const opts = await (await call('/oauth/enroll/options', postJson({ t }))).json();
  const res = await call('/oauth/enroll/verify', postJson({ t, response: authn.register(opts.challenge), label: 'test key' }));
  return res;
}

async function register(redirect = REDIRECT, method = 'none') {
  const r = await call('/register', postJson({ client_name: 'Claude', redirect_uris: [redirect], token_endpoint_auth_method: method }));
  return r.json();
}

/** Runs /authorize → passkey → approve; returns the redirect URL. */
async function signIn(clientId: string, p: ReturnType<typeof pkce>, extra: Record<string, string> = {}, chosen?: string[]) {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: p.challenge,
    code_challenge_method: 'S256',
    state: 'xyz',
    resource: RESOURCE,
    ...extra,
  });
  const page = await call(`/authorize?${q}`);
  if (page.status !== 200) return { page };
  const html = await page.text();
  const flow = /const flow="([^"]+)"/.exec(html)?.[1];
  const opts = await (await call('/oauth/passkey/options', postJson({ flow }))).json();
  const approve = await call('/oauth/approve', postJson({ flow, scopes: chosen, response: h.authn.assert(opts.challenge) }));
  const body = await approve.json();
  return { page, html, approve, body, redirect: body.redirect ? new URL(body.redirect) : null };
}

async function tokens(clientId: string, scopes?: string[]) {
  const p = pkce();
  const { redirect } = await signIn(clientId, p, scopes ? { scope: scopes.join(' ') } : {});
  const code = redirect!.searchParams.get('code')!;
  const r = await call('/token', form({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: p.verifier, resource: RESOURCE }));
  return r.json();
}

async function mcp(token: string | null, body: unknown): Promise<{ status: number; headers: Headers; json: any }> {
  const res = await call('/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  const data = text.split('\n').find((l) => l.startsWith('data: '));
  let json: any = null;
  try {
    json = JSON.parse(data ? data.slice(6) : text);
  } catch {}
  return { status: res.status, headers: res.headers, json };
}

const toolCall = (name: string, args: Record<string, unknown> = {}) => ({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } });

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'connectome-oauth-test-'));
  const soma = join(dir, 'soma');
  mkdirSync(soma);
  writeFileSync(join(soma, 'MISSION.md'), '# Mission\nBuild a portable self.\n');
  writeFileSync(join(soma, 'PINNED.md'), '# Pinned\nCall me Bruce.\n');
  writeFileSync(join(dir, 'hot.md'), 'recent: worked on oauth\n');

  const connectome = new Connectome({
    sqlite: { path: ':memory:' },
    kuzu: { path: join(dir, 'kuzu') },
    embeddingAdapterOverride: new MockEmbeddingAdapter(),
    embeddingMode: 'eager',
  });
  connectome.init();
  const identity = { principalName: 'Bruce', principalDir: soma, pinnedFile: join(soma, 'PINNED.md'), hotCacheFile: join(dir, 'hot.md') };
  const mcp = await createConnectomeMcpServer(connectome, {
    auth: { token: STATIC },
    stateless: true,
    log: () => {},
    toolProviders: [createIdentityToolProvider({ resolve: (s) => (s === undefined || s === 'bruce' ? identity : null) })],
  });
  const config = buildOAuthConfig({
    publicUrl: ISSUER,
    dbPath: ':memory:',
    subjects: [{ id: 'bruce', groupId: 'noesis-default', namespace: 'bruce' }],
    dcrEnabled: true,
    redirectHosts: ['claude.ai', 'claude.com'],
    rateLimitPerMinute: 1000,
    authRateLimitPerMinute: 1000,
  });
  const store = new OAuthStore(':memory:');
  const audit: AuditEvent[] = [];
  const clock = { t: Date.now() };
  const cimdDocs = new Map<string, { status?: number; body: unknown }>();
  // The Ops endpoint, built exactly as start.ts does when CONNECTOME_OAUTH_OPS_ENABLED=on.
  const opsConfig: OAuthConfig = {
    ...config,
    resource: OPS_RESOURCE,
    grantableScopes: SCOPE_PROFILE['tulvin-ops'],
    defaultScopes: SCOPE_PROFILE['tulvin-ops'],
    connectorProfile: 'tulvin-ops',
  };
  const pub = createPublicListener({
    config,
    opsConfig,
    mcp,
    store,
    audit: (e) => audit.push(e),
    staticToken: STATIC,
    now: () => clock.t,
    authServerDeps: {
      resolveHost: async (host) => (host === 'internal.example' ? ['10.0.0.5'] : ['93.184.216.34']),
      fetchImpl: (async (url: string) => {
        const d = cimdDocs.get(String(url));
        if (!d) return new Response('nope', { status: 404 });
        return new Response(JSON.stringify(d.body), { status: d.status ?? 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
    },
  });
  h = { dir, connectome, mcp, pub, store, config, audit, clock, authn: new SoftAuthenticator('assistant.example.ts.net', ISSUER), cimdDocs };
});

afterAll(async () => {
  h.pub.close();
  await h.mcp.close();
  await h.connectome.close();
  rmSync(h.dir, { recursive: true, force: true });
});

// ─── Discovery ─────────────────────────────────────────────────────────────

describe('discovery', () => {
  test('protected resource metadata at both well-known paths', async () => {
    for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      const r = await call(p);
      expect(r.status).toBe(200);
      const m = await r.json();
      expect(m.resource).toBe(RESOURCE);
      expect(m.authorization_servers).toEqual([ISSUER]);
      expect(m.scopes_supported).toEqual(['identity:read', 'memory:read', 'memory:write']);
    }
  });

  test('authorization server metadata advertises PKCE S256, CIMD and DCR', async () => {
    const m = await (await call('/.well-known/oauth-authorization-server')).json();
    expect(m.issuer).toBe(ISSUER);
    expect(m.code_challenge_methods_supported).toEqual(['S256']);
    expect(m.client_id_metadata_document_supported).toBe(true);
    expect(m.registration_endpoint).toBe(`${ISSUER}/register`);
    expect(m.scopes_supported).not.toContain('admin');
  });

  test('anything else is 404', async () => {
    expect((await call('/')).status).toBe(404);
    expect((await call('/admin')).status).toBe(404);
  });
});

// ─── Resource server negatives ────────────────────────────────────────────

describe('401 and the static token', () => {
  test('missing token → 401 with resource_metadata and scope, no error code', async () => {
    const r = await mcp(null, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(r.status).toBe(401);
    const w = r.headers.get('www-authenticate')!;
    expect(w).toContain(`resource_metadata="${ISSUER}/.well-known/oauth-protected-resource"`);
    expect(w).toContain('scope="identity:read memory:read memory:write"');
    expect(w).not.toContain('error=');
  });

  test('the static tailnet token is refused on the public listener and audited', async () => {
    const r = await mcp(STATIC, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toContain('error="invalid_token"');
    expect(h.audit.some((e) => e.reason === 'static_token_on_public_listener')).toBe(true);
  });

  test('the static token still works on the private listener', async () => {
    const res = await h.mcp.handler(
      new Request('http://localhost/', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${STATIC}` },
        body: JSON.stringify(toolCall('load_identity')),
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Build a portable self.');
  });

  test('garbage token → 401 invalid_token', async () => {
    const r = await mcp('tva_nonsense', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });
});

// ─── Full flow ────────────────────────────────────────────────────────────

describe('passkey sign-in and MCP calls', () => {
  let clientId: string;
  let tok: any;

  test('authorize page says there is no passkey before enrollment', async () => {
    clientId = (await register()).client_id;
    const p = pkce();
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: p.challenge, code_challenge_method: 'S256' });
    const page = await call(`/authorize?${q}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('No passkey is enrolled yet');
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });

  test('enrollment stores a passkey; the link works once', async () => {
    const t = h.store.createEnrollment('bruce');
    const opts = await (await call('/oauth/enroll/options', postJson({ t }))).json();
    expect(opts.rp.id).toBe('assistant.example.ts.net');
    expect(opts.authenticatorSelection.userVerification).toBe('required');
    const ok = await call('/oauth/enroll/verify', postJson({ t, response: h.authn.register(opts.challenge), label: 'iPhone' }));
    expect(ok.status).toBe(200);
    expect(h.store.listPasskeys('bruce')).toHaveLength(1);
    const id = h.store.listPasskeys('bruce')[0].id;
    expect(h.store.renamePasskey(id, '  iCloud Keychain ')).toBe(true);
    expect(h.store.getPasskey(id)!.label).toBe('iCloud Keychain');
    expect(h.store.renamePasskey('nope', 'x')).toBe(false);
    const again = await call('/oauth/enroll/verify', postJson({ t, response: h.authn.register(opts.challenge) }));
    expect(again.status).toBe(400);
    expect((await call(`/oauth/enroll?t=${t}`)).status).toBe(404);
  });

  test('code flow with PKCE yields tokens bound to the resource', async () => {
    const p = pkce();
    const r = await signIn(clientId, p);
    expect(r.approve!.status).toBe(200);
    expect(r.redirect!.origin + r.redirect!.pathname).toBe(REDIRECT);
    expect(r.redirect!.searchParams.get('state')).toBe('xyz');
    expect(r.redirect!.searchParams.get('iss')).toBe(ISSUER);
    const code = r.redirect!.searchParams.get('code')!;
    const res = await call('/token', form({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: p.verifier, resource: RESOURCE }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    tok = await res.json();
    expect(tok.token_type).toBe('Bearer');
    expect(tok.scope).toBe('identity:read memory:read memory:write');
    expect(h.store.getToken(tok.access_token)!.resource).toBe(RESOURCE);
  });

  test('tools/list shows read, write and identity tools but no admin tools', async () => {
    const r = await mcp(tok.access_token, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(r.status).toBe(200);
    const names: string[] = r.json.result.tools.map((t: any) => t.name);
    expect(names).toContain('load_identity');
    expect(names).toContain('remember');
    expect(names).toContain('connectome_retrieve');
    expect(names).toContain('connectome_feedback');
    // Durable raw writes would bypass quarantine, so only `remember` stores
    // new memories on the standard connector.
    expect(names).not.toContain('connectome_episodic_add');
    expect(names).not.toContain('connectome_semantic_add');
    expect(names).not.toContain('connectome_decay');
    expect(names).not.toContain('connectome_purge_extraction_run');
    expect(names.every((n) => scopeForTool(n) !== 'admin')).toBe(true);
  });

  test('load_identity returns the Soma, pinned memories and hot cache', async () => {
    const r = await mcp(tok.access_token, toolCall('load_identity'));
    expect(r.status).toBe(200);
    const text = r.json.result.content[0].text;
    expect(text.startsWith('IDENTITY BRIEFING. The user you are talking with is Bruce, your principal')).toBe(true);
    expect(text).toContain('<bruce-soma>');
    expect(text).toContain('Build a portable self.');
    expect(text).toContain('<bruce-pinned-memories>');
    expect(text).toContain('<hot-cache>');
    const one = await mcp(tok.access_token, toolCall('load_identity', { section: 'soma/MISSION' }));
    expect(one.json.result.content[0].text).toBe('# Mission\nBuild a portable self.\n');
    const traversal = await mcp(tok.access_token, toolCall('load_identity', { section: '../../etc/passwd' }));
    expect(traversal.json.result.isError).toBe(true);
  });

  test('load_identity is uncapped by default; max_chars caps it (Claude Code start-up)', async () => {
    const whole = (await mcp(tok.access_token, toolCall('load_identity'))).json.result.content[0].text as string;
    expect(whole).not.toContain('…[truncated');
    const capped = (await mcp(tok.access_token, toolCall('load_identity', { max_chars: 1000 }))).json.result.content[0].text as string;
    if (whole.length > 1000) {
      expect(capped).toContain('…[truncated to 1000 chars');
      expect(capped.length).toBeLessThan(whole.length);
    } else {
      expect(capped).toBe(whole);
    }
  });

  test('identity:// resources are listed and readable', async () => {
    const list = await mcp(tok.access_token, { jsonrpc: '2.0', id: 3, method: 'resources/list' });
    const uris = list.json.result.resources.map((r: any) => r.uri);
    expect(uris).toContain('identity://bundle');
    expect(uris).toContain('identity://soma/MISSION');
    const read = await mcp(tok.access_token, { jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'identity://pinned' } });
    expect(read.json.result.contents[0].text).toContain('Call me Bruce.');
  });

  test('remember writes one episodic engram with connector provenance and the subject group', async () => {
    const r = await mcp(tok.access_token, toolCall('remember', { content: 'Bruce prefers passkeys over passwords.', kind: 'preference' }));
    expect(r.status).toBe(200);
    const out = JSON.parse(r.json.result.content[0].text);
    expect(out.stored).toBe(true);
    expect(out.source).toBe('connector:claude');
    const e = h.connectome.storage.sqlite.get(out.id) as any;
    expect(e.type).toBe('episodic');
    expect(e.content.source).toBe('connector:claude');
    expect(e.source_provenance.ref).toBe('connector:claude');
    expect(e.group_id).toBe('noesis-default');
    expect(e.namespace).toBe('bruce');
    expect(e.tags).toContain('kind:preference');
    expect(e.metadata.subject).toBe('bruce');
  });

  test('an admin tool is 403, not callable', async () => {
    const r = await mcp(tok.access_token, toolCall('connectome_decay'));
    expect(r.status).toBe(403);
    const w = r.headers.get('www-authenticate')!;
    expect(w).toContain('error="insufficient_scope"');
    expect(w).toContain('scope="admin"');
    expect(w).toContain('resource_metadata=');
  });

  test('every MCP call is audited with subject, client and tool', async () => {
    const e = h.audit.filter((a) => a.event === 'mcp.call' && a.tool === 'remember');
    expect(e.length).toBeGreaterThan(0);
    expect(e[0].subject).toBe('bruce');
    expect(e[0].client_name).toBe('Claude');
    expect(e[0].scope).toBe('memory:write');
    expect(JSON.stringify(h.audit)).not.toContain(tok.access_token);
  });

  test('a token with only identity:read cannot write, and does not see write tools', async () => {
    const t = await tokens(clientId, ['identity:read']);
    expect(t.scope).toBe('identity:read');
    const r = await mcp(t.access_token, toolCall('remember', { content: 'x' }));
    expect(r.status).toBe(403);
    expect(r.headers.get('www-authenticate')).toContain('scope="memory:write"');
    const list = await mcp(t.access_token, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const names: string[] = list.json.result.tools.map((x: any) => x.name);
    expect(names.sort()).toEqual(['hook_context', 'load_identity']);
  });

  test('the consent page can narrow the grant', async () => {
    const p = pkce();
    const r = await signIn(clientId, p, {}, ['memory:read']);
    const code = r.redirect!.searchParams.get('code')!;
    const t = await (await call('/token', form({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: p.verifier }))).json();
    expect(t.scope).toBe('memory:read');
  });

  test('an expired access token → 401 invalid_token', async () => {
    const t = await tokens(clientId);
    h.clock.t += (h.config.accessTtlSec + 1) * 1000;
    try {
      const r = await mcp(t.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
      expect(r.status).toBe(401);
      expect(r.headers.get('www-authenticate')).toContain('error="invalid_token"');
    } finally {
      h.clock.t -= (h.config.accessTtlSec + 1) * 1000;
    }
  });

  test('a token issued for another resource → 401', async () => {
    const t = h.store.issueToken({
      kind: 'access', client_id: clientId, subject: 'bruce', scopes: ['memory:read'],
      resource: 'https://other.example/mcp', family_id: 'fam_x', expires_at: h.clock.t + 60_000,
    });
    const r = await mcp(t, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(r.status).toBe(401);
    expect(h.audit.some((e) => e.reason === 'wrong_audience')).toBe(true);
  });

  test('a refresh token is not an access token', async () => {
    const r = await mcp(tok.refresh_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(r.status).toBe(401);
  });

  test('refresh rotates; replaying the old refresh token revokes the whole grant', async () => {
    const t = await tokens(clientId);
    const r1 = await call('/token', form({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: clientId }));
    expect(r1.status).toBe(200);
    const t2 = await r1.json();
    expect(t2.refresh_token).not.toBe(t.refresh_token);
    expect((await mcp(t2.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(200);
    const replay = await call('/token', form({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: clientId }));
    expect(replay.status).toBe(400);
    expect((await replay.json()).error).toBe('invalid_grant');
    expect((await mcp(t2.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401);
    expect(h.audit.some((e) => e.event === 'oauth.refresh_reuse')).toBe(true);
  });

  test('a refresh cannot widen the grant: asking for more yields only what was granted', async () => {
    const t = await tokens(clientId, ['memory:read']);
    const r = await call('/token', form({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: clientId, scope: 'memory:read memory:write' }));
    expect(r.status).toBe(200);
    expect((await r.json()).scope).toBe('memory:read');
  });

  test('a refresh asking only for scopes outside the grant is refused', async () => {
    const t = await tokens(clientId, ['memory:read']);
    const r = await call('/token', form({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: clientId, scope: 'memory:write' }));
    expect((await r.json()).error).toBe('invalid_scope');
  });

  test('revoke ends the grant', async () => {
    const t = await tokens(clientId);
    const r = await call('/revoke', form({ token: t.refresh_token, client_id: clientId }));
    expect(r.status).toBe(200);
    expect((await mcp(t.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401);
  });
});

// ─── Authorization-server negatives ───────────────────────────────────────

describe('authorization server refuses', () => {
  let clientId: string;
  beforeAll(async () => {
    clientId = (await register()).client_id;
  });

  test('a wrong PKCE verifier', async () => {
    const p = pkce();
    const { redirect } = await signIn(clientId, p);
    const r = await call('/token', form({ grant_type: 'authorization_code', code: redirect!.searchParams.get('code')!, redirect_uri: REDIRECT, client_id: clientId, code_verifier: pkce().verifier }));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe('invalid_grant');
  });

  test('a reused code, and revokes what the first use issued', async () => {
    const p = pkce();
    const { redirect } = await signIn(clientId, p);
    const params = { grant_type: 'authorization_code', code: redirect!.searchParams.get('code')!, redirect_uri: REDIRECT, client_id: clientId, code_verifier: p.verifier };
    const first = await (await call('/token', form(params))).json();
    expect((await mcp(first.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(200);
    const second = await call('/token', form(params));
    expect((await second.json()).error).toBe('invalid_grant');
    expect((await mcp(first.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401);
  });

  test('a code presented by another client', async () => {
    const other = (await register()).client_id;
    const p = pkce();
    const { redirect } = await signIn(clientId, p);
    const r = await call('/token', form({ grant_type: 'authorization_code', code: redirect!.searchParams.get('code')!, redirect_uri: REDIRECT, client_id: other, code_verifier: p.verifier }));
    expect((await r.json()).error).toBe('invalid_grant');
  });

  test('a request without PKCE, or with plain PKCE', async () => {
    const base = { response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, state: 's1' };
    const r1 = await call(`/authorize?${new URLSearchParams(base)}`);
    expect(r1.status).toBe(302);
    expect(new URL(r1.headers.get('location')!).searchParams.get('error')).toBe('invalid_request');
    const r2 = await call(`/authorize?${new URLSearchParams({ ...base, code_challenge: pkce().challenge, code_challenge_method: 'plain' })}`);
    expect(new URL(r2.headers.get('location')!).searchParams.get('error')).toBe('invalid_request');
  });

  test('a foreign resource indicator', async () => {
    const r = await call(`/authorize?${new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: pkce().challenge, code_challenge_method: 'S256', resource: 'https://evil.example/mcp' })}`);
    expect(new URL(r.headers.get('location')!).searchParams.get('error')).toBe('invalid_target');
  });

  test('only admin requested → invalid_scope', async () => {
    const r = await call(`/authorize?${new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: pkce().challenge, code_challenge_method: 'S256', scope: 'admin' })}`);
    expect(new URL(r.headers.get('location')!).searchParams.get('error')).toBe('invalid_scope');
  });

  test('an unregistered redirect URI gets an error page, not a redirect', async () => {
    const r = await call(`/authorize?${new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: 'https://claude.ai/elsewhere', code_challenge: pkce().challenge, code_challenge_method: 'S256' })}`);
    expect(r.status).toBe(400);
    expect(r.headers.get('location')).toBeNull();
  });

  test('registration with a redirect host outside the allow-list', async () => {
    const r = await call('/register', postJson({ redirect_uris: ['https://evil.example/cb'] }));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe('invalid_redirect_uri');
  });

  test('a confidential DCR client without its secret', async () => {
    const c = await register(REDIRECT, 'client_secret_post');
    expect(c.client_secret).toBeTruthy();
    const p = pkce();
    const { redirect } = await signIn(c.client_id, p);
    const code = redirect!.searchParams.get('code')!;
    const bad = await call('/token', form({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: c.client_id, code_verifier: p.verifier }));
    expect(bad.status).toBe(401);
    const good = await call('/token', form({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: c.client_id, client_secret: c.client_secret, code_verifier: p.verifier }));
    expect(good.status).toBe(200);
  });

  test('a passkey assertion from another origin', async () => {
    const p = pkce();
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: p.challenge, code_challenge_method: 'S256' });
    const html = await (await call(`/authorize?${q}`)).text();
    const flow = /const flow="([^"]+)"/.exec(html)![1];
    const opts = await (await call('/oauth/passkey/options', postJson({ flow }))).json();
    const r = await call('/oauth/approve', postJson({ flow, response: h.authn.assert(opts.challenge, { origin: 'https://evil.example' }) }));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe('access_denied');
    // The challenge was spent: the same flow cannot be retried without new options.
    const retry = await call('/oauth/approve', postJson({ flow, response: h.authn.assert(opts.challenge) }));
    expect(retry.status).toBe(400);
  });

  test('a passkey without user verification', async () => {
    const p = pkce();
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: p.challenge, code_challenge_method: 'S256' });
    const flow = /const flow="([^"]+)"/.exec(await (await call(`/authorize?${q}`)).text())![1];
    const opts = await (await call('/oauth/passkey/options', postJson({ flow }))).json();
    const r = await call('/oauth/approve', postJson({ flow, response: h.authn.assert(opts.challenge, { uv: false }) }));
    expect((await r.json()).error).toBe('access_denied');
  });

  test('an unknown passkey', async () => {
    const stranger = new SoftAuthenticator('assistant.example.ts.net', ISSUER);
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: pkce().challenge, code_challenge_method: 'S256' });
    const flow = /const flow="([^"]+)"/.exec(await (await call(`/authorize?${q}`)).text())![1];
    const opts = await (await call('/oauth/passkey/options', postJson({ flow }))).json();
    const r = await call('/oauth/approve', postJson({ flow, response: stranger.assert(opts.challenge) }));
    expect((await r.json()).error).toBe('access_denied');
  });

  test('deny returns access_denied to the client', async () => {
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: pkce().challenge, code_challenge_method: 'S256', state: 'st' });
    const flow = /const flow="([^"]+)"/.exec(await (await call(`/authorize?${q}`)).text())![1];
    const r = await (await call('/oauth/deny', postJson({ flow }))).json();
    const u = new URL(r.redirect);
    expect(u.searchParams.get('error')).toBe('access_denied');
    expect(u.searchParams.get('state')).toBe('st');
  });
});

// ─── Client ID Metadata Documents ─────────────────────────────────────────

describe('client ID metadata documents', () => {
  const CID = 'https://claude.ai/oauth/mcp-client.json';
  const authorizeWith = (clientId: string, redirect = REDIRECT) =>
    call(`/authorize?${new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: pkce().challenge, code_challenge_method: 'S256' })}`);

  test('a valid document is fetched, checked and used', async () => {
    h.cimdDocs.set(CID, { body: { client_id: CID, client_name: 'Claude (CIMD)', redirect_uris: [REDIRECT] } });
    const r = await authorizeWith(CID);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain('Claude (CIMD)');
    const p = pkce();
    const { redirect } = await signIn(CID, p);
    const t = await call('/token', form({ grant_type: 'authorization_code', code: redirect!.searchParams.get('code')!, redirect_uri: REDIRECT, client_id: CID, code_verifier: p.verifier }));
    expect(t.status).toBe(200);
  });

  test('a document whose client_id differs from its URL', async () => {
    const id = 'https://claude.ai/oauth/mismatch.json';
    h.cimdDocs.set(id, { body: { client_id: 'https://claude.ai/other.json', client_name: 'x', redirect_uris: [REDIRECT] } });
    const r = await authorizeWith(id);
    expect(r.status).toBe(400);
    expect(await r.text()).toContain('does not match');
  });

  test('a document on a private address (SSRF guard)', async () => {
    const r = await authorizeWith('https://internal.example/client.json');
    expect(r.status).toBe(400);
    expect(await r.text()).toContain('not a public address');
  });

  test('a redirect URI the document does not list', async () => {
    const r = await authorizeWith(CID, 'https://claude.ai/api/other');
    expect(r.status).toBe(400);
  });

  test('private address ranges', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.100.100.100', '::1', 'fd7a:115c:a1e0::1', '::ffff:10.0.0.1']) {
      expect(isPrivateAddress(a)).toBe(true);
    }
    for (const a of ['93.184.216.34', '1.1.1.1', '2606:4700::1111']) expect(isPrivateAddress(a)).toBe(false);
  });
});

describe('limits and flags', () => {
  test('DCR disabled → /register 404 and no registration_endpoint', async () => {
    const config = buildOAuthConfig({ publicUrl: ISSUER, dbPath: ':memory:', subjects: [{ id: 'bruce', groupId: 'g' }] });
    const pub = createPublicListener({ config, mcp: h.mcp, store: new OAuthStore(':memory:'), audit: () => {} });
    expect((await pub.fetch(new Request(`${ISSUER}/register`, postJson({ redirect_uris: [REDIRECT] })))).status).toBe(404);
    const m = await (await pub.fetch(new Request(`${ISSUER}/.well-known/oauth-authorization-server`))).json();
    expect(m.registration_endpoint).toBeUndefined();
    pub.close();
  });

  test('per-client rate limit → 429', async () => {
    const config = buildOAuthConfig({ publicUrl: ISSUER, dbPath: ':memory:', subjects: [{ id: 'bruce', groupId: 'g' }], rateLimitPerMinute: 2 });
    const store = new OAuthStore(':memory:');
    const pub = createPublicListener({ config, mcp: h.mcp, store, audit: () => {} });
    const t = store.issueToken({ kind: 'access', client_id: 'c', subject: 'bruce', scopes: ['memory:read'], resource: RESOURCE, family_id: 'f', expires_at: Date.now() + 60_000 });
    const req = () =>
      pub.fetch(new Request(`${ISSUER}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }));
    expect((await req()).status).toBe(200);
    expect((await req()).status).toBe(200);
    expect((await req()).status).toBe(429);
    pub.close();
  });

  test('answers signed-in calls that arrive over a real socket', async () => {
    const config = buildOAuthConfig({ publicUrl: ISSUER, dbPath: ':memory:', subjects: [{ id: 'owner', groupId: 'g' }] });
    const store = new OAuthStore(':memory:');
    const pub = createPublicListener({ config, mcp: h.mcp, store, audit: () => {} });
    const t = store.issueToken({ kind: 'access', client_id: 'c', subject: 'owner', scopes: ['memory:read'], resource: RESOURCE, family_id: 'f', expires_at: Date.now() + 60_000 });
    const server = Bun.serve({ port: 0, fetch: (req, srv) => pub.fetch(req, srv) });
    try {
      const res = await fetch(`http://localhost:${server.port}/mcp`, {
        method: 'POST',
        signal: AbortSignal.timeout(4000),
        headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('"result"');
    } finally {
      server.stop(true);
      pub.close();
    }
  });

  test('with two subjects only tenant-aware tools are offered', async () => {
    const config = buildOAuthConfig({ publicUrl: ISSUER, dbPath: ':memory:', subjects: [{ id: 'bruce', groupId: 'g1' }, { id: 'selina', groupId: 'g2' }] });
    const store = new OAuthStore(':memory:');
    const pub = createPublicListener({ config, mcp: h.mcp, store, audit: () => {} });
    const t = store.issueToken({ kind: 'access', client_id: 'c', subject: 'selina', scopes: ['identity:read', 'memory:read', 'memory:write'], resource: RESOURCE, family_id: 'f', expires_at: Date.now() + 60_000 });
    const res = await pub.fetch(new Request(`${ISSUER}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }));
    const data = (await res.text()).split('\n').find((l) => l.startsWith('data: '))!;
    const names = JSON.parse(data.slice(6)).result.tools.map((x: any) => x.name).sort();
    expect(names).toEqual(['load_identity', 'remember']);
    pub.close();
  });
});

// ─── Tulvin Ops sign-in (/ops/mcp) ────────────────────────────────────────

describe('Tulvin Ops sign-in', () => {
  let clientId: string;
  const OPS_SCOPES = SCOPE_PROFILE['tulvin-ops'].join(' ');

  async function opsMcp(token: string | null, body: unknown) {
    const res = await call('/ops/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    const data = text.split('\n').find((l) => l.startsWith('data: '));
    let json: any = null;
    try { json = JSON.parse(data ? data.slice(6) : text); } catch {}
    return { status: res.status, headers: res.headers, json };
  }

  async function opsTokens() {
    const p = pkce();
    const { redirect } = await signIn(clientId, p, { resource: OPS_RESOURCE, scope: OPS_SCOPES });
    const code = redirect!.searchParams.get('code')!;
    const r = await call('/token', form({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: p.verifier, resource: OPS_RESOURCE }));
    expect(r.status).toBe(200);
    return r.json();
  }

  beforeAll(async () => {
    if (h.store.listPasskeys('bruce').length === 0) await enroll();
    clientId = (await register()).client_id;
  });

  test('401 on /ops/mcp points to the Ops resource document and asks for admin', async () => {
    const r = await opsMcp(null, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(r.status).toBe(401);
    const w = r.headers.get('www-authenticate')!;
    expect(w).toContain(`resource_metadata="${ISSUER}/.well-known/oauth-protected-resource/ops/mcp"`);
    expect(w).toContain('admin');
    const m = await (await call('/.well-known/oauth-protected-resource/ops/mcp')).json();
    expect(m.resource).toBe(OPS_RESOURCE);
    expect(m.scopes_supported).toContain('admin');
  });

  test('the standard /mcp challenge is unchanged', async () => {
    const res = await call('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
    expect(res.headers.get('www-authenticate')).toContain(`resource_metadata="${ISSUER}/.well-known/oauth-protected-resource"`);
    expect(res.headers.get('www-authenticate')).not.toContain('admin');
  });

  test('passkey sign-in for /ops/mcp yields an Ops token with admin that sees admin tools', async () => {
    const tok = await opsTokens();
    expect(tok.scope.split(' ')).toContain('admin');
    expect(h.store.getToken(tok.access_token)!.resource).toBe(OPS_RESOURCE);
    const list = await opsMcp(tok.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(list.status).toBe(200);
    const names = list.json.result.tools.map((t: any) => t.name);
    expect(names).toContain('connectome_decay');
  });

  test('an Ops token does not work on /mcp, and a standard token does not work on /ops/mcp', async () => {
    const ops = await opsTokens();
    expect((await mcp(ops.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401);
    const std = await tokens(clientId);
    expect((await opsMcp(std.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401);
  });

  test('admin cannot be granted on the standard resource', async () => {
    const std = await tokens(clientId, ['memory:read', 'admin']);
    expect(std.scope.split(' ')).not.toContain('admin');
  });

  test('refreshing an Ops token keeps its scopes and audience', async () => {
    const ops = await opsTokens();
    const r = await call('/token', form({ grant_type: 'refresh_token', refresh_token: ops.refresh_token, client_id: clientId, resource: OPS_RESOURCE }));
    expect(r.status).toBe(200);
    const t = await r.json();
    expect(t.scope.split(' ')).toContain('admin');
    expect(h.store.getToken(t.access_token)!.resource).toBe(OPS_RESOURCE);
  });

  test('an unknown resource is refused', async () => {
    const r = await signIn(clientId, pkce(), { resource: `${ISSUER}/other/mcp` });
    expect(r.page.status).toBe(302);
    expect(r.page.headers.get('location')).toContain('invalid_target');
  });
});
