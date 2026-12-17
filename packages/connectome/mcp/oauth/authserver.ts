/**
 * A small OAuth 2.1 authorization server for the Connectome MCP endpoint
 * (MCP authorization spec 2026-07-28):
 *
 *   GET  /.well-known/oauth-authorization-server   RFC 8414 metadata
 *   GET  /authorize                                 code flow, PKCE S256 only
 *   POST /token                                     authorization_code, refresh_token (rotating)
 *   POST /register                                  Dynamic Client Registration (RFC 7591), only when enabled
 *   POST /revoke                                    RFC 7009
 *   GET  /oauth/enroll?t=…                          one-time passkey enrollment page
 *
 * Clients identify themselves with a Client ID Metadata Document (an https URL
 * as client_id, fetched and checked here) or, when enabled, by registering.
 * The person approving signs in with a passkey (WebAuthn, discoverable
 * credential, user verification required); there are no passwords.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { OAuthConfig } from './config';
import { isLoopbackHost } from './config';
import { type ClientRecord, type OAuthStore, randomToken, sha256 } from './store';
import { parseScopes, type Scope } from './scopes';
import { consentPage, enrollPage, errorPage } from './pages';
import type { AuditSink } from './audit';

export interface AuthServerDeps {
  config: OAuthConfig;
  /**
   * Further protected resources this server issues tokens for, each with its
   * own scope profile (e.g. the Tulvin Ops endpoint at /ops/mcp). A token is
   * bound to exactly one resource, so an Ops grant never works on /mcp and a
   * standard grant never reaches /ops/mcp.
   */
  extraResources?: OAuthConfig[];
  store: OAuthStore;
  audit: AuditSink;
  /** Injected for tests; default global fetch. */
  fetchImpl?: typeof fetch;
  /** Injected for tests; default DNS lookup. Returns every address of a host. */
  resolveHost?: (host: string) => Promise<string[]>;
  now?: () => number;
}

const FLOW_TTL_MS = 10 * 60_000;
const CIMD_MAX_BYTES = 64 * 1024;
const MAX_JSON_BODY = 64 * 1024;

export class AuthorizationServer {
  private config: OAuthConfig;
  private resources: OAuthConfig[];
  private store: OAuthStore;
  private audit: AuditSink;
  private fetchImpl: typeof fetch;
  private resolveHost: (host: string) => Promise<string[]>;
  private now: () => number;
  readonly rpID: string;

  constructor(deps: AuthServerDeps) {
    this.config = deps.config;
    this.resources = [deps.config, ...(deps.extraResources ?? [])];
    this.store = deps.store;
    this.audit = deps.audit;
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.resolveHost =
      deps.resolveHost ?? (async (h) => (await dnsLookup(h, { all: true, verbatim: true })).map((a) => a.address));
    this.now = deps.now ?? Date.now;
    this.rpID = new URL(this.config.issuer).hostname;
  }

  metadata(): Record<string, unknown> {
    const i = this.config.issuer;
    return {
      issuer: i,
      authorization_endpoint: `${i}/authorize`,
      token_endpoint: `${i}/token`,
      revocation_endpoint: `${i}/revoke`,
      ...(this.config.dcrEnabled ? { registration_endpoint: `${i}/register` } : {}),
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: this.config.dcrEnabled
        ? ['none', 'client_secret_basic', 'client_secret_post']
        : ['none'],
      revocation_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
      scopes_supported: this.config.grantableScopes,
      client_id_metadata_document_supported: this.config.cimdEnabled,
      authorization_response_iss_parameter_supported: true,
    };
  }

  /** Route a request; null when the path is not one of ours. */
  async handle(request: Request, ip: string): Promise<Response | null> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    try {
      if (path === '/.well-known/oauth-authorization-server' && method === 'GET') return json(200, this.metadata());
      if (path === '/authorize' && method === 'GET') return await this.authorize(url, ip);
      if (path === '/token' && method === 'POST') return await this.token(request, ip);
      if (path === '/revoke' && method === 'POST') return await this.revoke(request, ip);
      if (path === '/register' && method === 'POST') {
        if (!this.config.dcrEnabled) return oauthError(404, 'invalid_request', 'dynamic client registration is disabled');
        return await this.register(request, ip);
      }
      if (path === '/oauth/passkey/options' && method === 'POST') return await this.passkeyOptions(request);
      if (path === '/oauth/approve' && method === 'POST') return await this.approve(request, ip);
      if (path === '/oauth/deny' && method === 'POST') return await this.deny(request, ip);
      if (path === '/oauth/enroll' && method === 'GET') return this.enrollGet(url);
      if (path === '/oauth/enroll/options' && method === 'POST') return await this.enrollOptions(request);
      if (path === '/oauth/enroll/verify' && method === 'POST') return await this.enrollVerify(request, ip);
    } catch (err) {
      this.audit({ event: 'oauth.error', result: 'error', reason: (err as Error).message, ip, path });
      return oauthError(500, 'server_error', 'internal error');
    }
    return null;
  }

  // ─── Clients ──────────────────────────────────────────────────────────

  /** Whether a redirect URI is acceptable at all (registration or CIMD). */
  redirectAllowed(uri: string): boolean {
    let u: URL;
    try {
      u = new URL(uri);
    } catch {
      return false;
    }
    if (u.hash || u.username || u.password) return false;
    if (u.protocol === 'http:') return isLoopbackHost(u.hostname);
    const hosts = this.config.redirectHosts;
    if (u.protocol === 'https:') {
      if (isLoopbackHost(u.hostname)) return true;
      if (hosts.length === 0) return true;
      const h = u.hostname.toLowerCase();
      return hosts.some((a) => h === a || h.endsWith('.' + a));
    }
    // Private-use URI schemes (native apps) only when listed, e.g. "cursor:".
    return hosts.includes(u.protocol);
  }

  /** Exact match, except loopback redirects may use any port (RFC 8252 §7.3). */
  private redirectMatches(registered: string[], uri: string): boolean {
    if (registered.includes(uri)) return true;
    let u: URL;
    try {
      u = new URL(uri);
    } catch {
      return false;
    }
    if (!isLoopbackHost(u.hostname)) return false;
    return registered.some((r) => {
      try {
        const v = new URL(r);
        return isLoopbackHost(v.hostname) && v.protocol === u.protocol && v.hostname === u.hostname && v.pathname === u.pathname && v.search === u.search;
      } catch {
        return false;
      }
    });
  }

  isCimdClientId(clientId: string): boolean {
    try {
      const u = new URL(clientId);
      return u.protocol === 'https:' && u.pathname !== '/' && u.pathname !== '';
    } catch {
      return false;
    }
  }

  async resolveClient(clientId: string): Promise<{ client: ClientRecord } | { error: string }> {
    if (!clientId) return { error: 'client_id is missing' };
    if (this.isCimdClientId(clientId)) {
      if (!this.config.cimdEnabled) return { error: 'client ID metadata documents are not accepted here' };
      const cached = this.store.getClient(clientId);
      if (cached && cached.kind === 'cimd' && cached.expires_at && cached.expires_at > this.now()) return { client: cached };
      return this.fetchCimd(clientId);
    }
    const c = this.store.getClient(clientId);
    if (!c || c.kind !== 'dcr') return { error: 'unknown client' };
    return { client: c };
  }

  private async fetchCimd(clientId: string): Promise<{ client: ClientRecord } | { error: string }> {
    const u = new URL(clientId);
    if (u.hash || u.username || u.password || /(^|\/)\.\.?(\/|$)/.test(u.pathname)) {
      return { error: 'client_id URL is not acceptable' };
    }
    // SSRF guard: the document must live on a public address.
    const host = u.hostname.replace(/^\[|\]$/g, '');
    let addresses: string[];
    try {
      addresses = isIP(host) ? [host] : await this.resolveHost(host);
    } catch {
      return { error: 'client_id host does not resolve' };
    }
    if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
      return { error: 'client_id host is not a public address' };
    }
    let res: Response;
    try {
      res = await this.fetchImpl(clientId, {
        redirect: 'error',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(5000),
      });
    } catch (err) {
      return { error: `client metadata could not be fetched (${(err as Error).message})` };
    }
    if (!res.ok) return { error: `client metadata fetch returned HTTP ${res.status}` };
    const text = await readCapped(res, CIMD_MAX_BYTES);
    if (text === null) return { error: 'client metadata document is too large' };
    let doc: any;
    try {
      doc = JSON.parse(text);
    } catch {
      return { error: 'client metadata document is not JSON' };
    }
    if (!doc || typeof doc !== 'object') return { error: 'client metadata document is not an object' };
    if (doc.client_id !== clientId) return { error: 'client metadata client_id does not match its URL' };
    if (typeof doc.client_name !== 'string' || !doc.client_name.trim()) return { error: 'client metadata lacks client_name' };
    if (!Array.isArray(doc.redirect_uris) || doc.redirect_uris.length === 0 || !doc.redirect_uris.every((r: unknown) => typeof r === 'string')) {
      return { error: 'client metadata lacks redirect_uris' };
    }
    const method = doc.token_endpoint_auth_method ?? 'none';
    if (method !== 'none') return { error: `token_endpoint_auth_method ${method} is not supported for metadata-document clients` };
    const bad = doc.redirect_uris.find((r: string) => !this.redirectAllowed(r));
    if (bad) return { error: `redirect URI not allowed: ${bad}` };
    const now = this.now();
    const client: ClientRecord = {
      client_id: clientId,
      kind: 'cimd',
      client_name: doc.client_name.trim().slice(0, 100),
      redirect_uris: doc.redirect_uris,
      secret_hash: null,
      token_endpoint_auth_method: 'none',
      metadata: pick(doc, ['client_uri', 'logo_uri', 'software_id', 'software_version']),
      created_at: now,
      fetched_at: now,
      expires_at: now + cacheMaxAgeMs(res.headers.get('cache-control')),
    };
    this.store.putClient(client);
    return { client };
  }

  private async register(request: Request, ip: string): Promise<Response> {
    const body = await readJson(request);
    if (!body || typeof body !== 'object') return oauthError(400, 'invalid_client_metadata', 'body must be a JSON object');
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10 || !uris.every((u: unknown) => typeof u === 'string')) {
      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be 1–10 strings');
    }
    const bad = uris.find((u: string) => !this.redirectAllowed(u));
    if (bad) {
      this.audit({ event: 'oauth.register', result: 'denied', reason: `redirect not allowed: ${bad}`, ip });
      return oauthError(400, 'invalid_redirect_uri', `redirect URI not allowed: ${bad}`);
    }
    const grants: string[] = body.grant_types ?? ['authorization_code'];
    if (!Array.isArray(grants) || !grants.every((g) => g === 'authorization_code' || g === 'refresh_token')) {
      return oauthError(400, 'invalid_client_metadata', 'only authorization_code and refresh_token grants are supported');
    }
    const responseTypes: string[] = body.response_types ?? ['code'];
    if (!Array.isArray(responseTypes) || !responseTypes.every((r) => r === 'code')) {
      return oauthError(400, 'invalid_client_metadata', 'only the code response type is supported');
    }
    // RFC 7591 §2: the default method is client_secret_basic.
    const method: string = body.token_endpoint_auth_method ?? 'client_secret_basic';
    if (!['none', 'client_secret_basic', 'client_secret_post'].includes(method)) {
      return oauthError(400, 'invalid_client_metadata', `token_endpoint_auth_method ${method} is not supported`);
    }
    const now = this.now();
    const clientId = randomToken('cl_', 16);
    const secret = method === 'none' ? null : randomToken('cs_');
    const name = typeof body.client_name === 'string' && body.client_name.trim() ? body.client_name.trim().slice(0, 100) : 'Unnamed client';
    this.store.putClient({
      client_id: clientId,
      kind: 'dcr',
      client_name: name,
      redirect_uris: uris,
      secret_hash: secret ? sha256(secret) : null,
      token_endpoint_auth_method: method,
      metadata: pick(body, ['client_uri', 'logo_uri', 'software_id', 'software_version']),
      created_at: now,
      fetched_at: now,
      expires_at: null,
    });
    this.audit({ event: 'oauth.register', result: 'ok', client_id: clientId, client_name: name, ip });
    return json(201, {
      client_id: clientId,
      client_id_issued_at: Math.floor(now / 1000),
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_name: name,
      redirect_uris: uris,
      grant_types: grants,
      response_types: ['code'],
      token_endpoint_auth_method: method,
    });
  }

  // ─── Authorization endpoint and the sign-in page ──────────────────────

  /** Bind `resource` (RFC 8707) to one of this server's resources; null if foreign. */
  private normalizeResource(raw: string | null): string | null {
    return this.profileFor(raw)?.resource ?? null;
  }

  /** The scope profile of the requested resource; no `resource` means the standard one. */
  private profileFor(raw: string | null): OAuthConfig | null {
    if (!raw) return this.config;
    const r = raw.replace(/\/+$/, '');
    if (r === this.config.issuer) return this.config;
    return this.resources.find((c) => c.resource === r) ?? null;
  }

  private async authorize(url: URL, ip: string): Promise<Response> {
    const q = url.searchParams;
    const clientId = q.get('client_id') ?? '';
    const resolved = await this.resolveClient(clientId);
    if ('error' in resolved) {
      this.audit({ event: 'oauth.authorize', result: 'denied', client_id: clientId, reason: resolved.error, ip });
      return errorPage('Cannot connect this app', resolved.error);
    }
    const client = resolved.client;
    let redirectUri = q.get('redirect_uri');
    if (!redirectUri) {
      if (client.redirect_uris.length !== 1) return errorPage('Cannot connect this app', 'redirect_uri is missing');
      redirectUri = client.redirect_uris[0];
    }
    if (!this.redirectMatches(client.redirect_uris, redirectUri) || !this.redirectAllowed(redirectUri)) {
      this.audit({ event: 'oauth.authorize', result: 'denied', client_id: clientId, reason: 'redirect_uri mismatch', ip });
      return errorPage('Cannot connect this app', 'The redirect address is not registered for this app.');
    }
    // From here on, errors go back to the client.
    const state = q.get('state');
    const fail = (error: string, description: string) => {
      this.audit({ event: 'oauth.authorize', result: 'denied', client_id: clientId, reason: `${error}: ${description}`, ip });
      return redirectWith(redirectUri!, { error, error_description: description, state, iss: this.config.issuer });
    };
    if (q.get('response_type') !== 'code') return fail('unsupported_response_type', 'only response_type=code is supported');
    const challenge = q.get('code_challenge');
    if (!challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return fail('invalid_request', 'a S256 code_challenge is required');
    if (q.get('code_challenge_method') !== 'S256') return fail('invalid_request', 'code_challenge_method must be S256');
    const profile = this.profileFor(q.get('resource'));
    if (!profile) return fail('invalid_target', 'the requested resource is not served here');
    const resource = profile.resource;
    const requested = q.has('scope') ? parseScopes(q.get('scope')) : profile.defaultScopes;
    const scopes = requested.filter((s) => profile.grantableScopes.includes(s));
    if (scopes.length === 0) return fail('invalid_scope', 'none of the requested scopes can be granted here');

    const flowId = this.store.createFlow({
      client_id: client.client_id,
      redirect_uri: redirectUri,
      state,
      code_challenge: challenge,
      scopes,
      resource,
      expires_at: this.now() + FLOW_TTL_MS,
    });
    this.audit({ event: 'oauth.authorize', result: 'ok', client_id: client.client_id, client_name: client.client_name, scope: scopes.join(' '), ip });
    return consentPage({
      serviceName: this.config.serviceName,
      flowId,
      clientName: client.client_name,
      clientId: client.client_id,
      redirectHost: new URL(redirectUri).host || redirectUri,
      scopes,
      hasPasskeys: this.store.listPasskeys().length > 0,
    });
  }

  private async passkeyOptions(request: Request): Promise<Response> {
    const body = await readJson(request);
    const flow = typeof body?.flow === 'string' ? this.store.getFlow(body.flow, this.now()) : null;
    if (!flow) return oauthError(400, 'invalid_request', 'this sign-in has expired; start again from the app');
    const options = await generateAuthenticationOptions({
      rpID: this.rpID,
      userVerification: 'required',
      allowCredentials: [],
      timeout: 120_000,
    });
    this.store.setFlowChallenge(flow.id, options.challenge);
    return json(200, options);
  }

  private async approve(request: Request, ip: string): Promise<Response> {
    const body = await readJson(request);
    const flow = typeof body?.flow === 'string' ? this.store.getFlow(body.flow, this.now()) : null;
    if (!flow || !flow.challenge) return oauthError(400, 'invalid_request', 'this sign-in has expired; start again from the app');
    const challenge = flow.challenge;
    // One assertion per challenge, whatever the outcome.
    this.store.setFlowChallenge(flow.id, '');
    const response = body.response;
    const passkey = typeof response?.id === 'string' ? this.store.getPasskey(response.id) : null;
    const subject = passkey ? this.config.subjects.find((s) => s.id === passkey.subject) : undefined;
    if (!passkey || !subject) {
      this.audit({ event: 'oauth.signin', result: 'denied', client_id: flow.client_id, reason: 'unknown passkey', ip });
      return oauthError(400, 'access_denied', 'this passkey is not enrolled here');
    }
    let verified = false;
    let newCounter = passkey.counter;
    try {
      const v = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.config.issuer,
        expectedRPID: this.rpID,
        credential: { id: passkey.id, publicKey: passkey.public_key as any, counter: passkey.counter, transports: passkey.transports as any },
        requireUserVerification: true,
      });
      verified = v.verified;
      newCounter = v.authenticationInfo.newCounter;
    } catch (err) {
      this.audit({ event: 'oauth.signin', result: 'denied', subject: passkey.subject, client_id: flow.client_id, reason: (err as Error).message, ip });
      return oauthError(400, 'access_denied', 'the passkey could not be verified');
    }
    if (!verified) {
      this.audit({ event: 'oauth.signin', result: 'denied', subject: passkey.subject, client_id: flow.client_id, reason: 'not verified', ip });
      return oauthError(400, 'access_denied', 'the passkey could not be verified');
    }
    this.store.touchPasskey(passkey.id, newCounter, this.now());

    const chosen = Array.isArray(body.scopes) ? parseScopes(body.scopes.join(' ')) : flow.scopes;
    const scopes = (chosen as string[]).filter((s) => flow.scopes.includes(s));
    if (scopes.length === 0) return oauthError(400, 'invalid_scope', 'choose at least one permission');
    if (!this.store.deleteFlow(flow.id)) return oauthError(400, 'invalid_request', 'this sign-in was already used');
    const code = this.store.createCode({
      client_id: flow.client_id,
      subject: subject.id,
      redirect_uri: flow.redirect_uri,
      code_challenge: flow.code_challenge,
      scopes,
      resource: flow.resource,
      expires_at: this.now() + 60_000,
    });
    this.audit({ event: 'oauth.signin', result: 'ok', subject: subject.id, client_id: flow.client_id, scope: scopes.join(' '), passkey: passkey.label || passkey.id.slice(0, 8), ip });
    return json(200, { redirect: redirectUrl(flow.redirect_uri, { code, state: flow.state, iss: this.config.issuer }) });
  }

  private async deny(request: Request, ip: string): Promise<Response> {
    const body = await readJson(request);
    const flow = typeof body?.flow === 'string' ? this.store.getFlow(body.flow, this.now()) : null;
    if (!flow) return oauthError(400, 'invalid_request', 'this sign-in has expired');
    this.store.deleteFlow(flow.id);
    this.audit({ event: 'oauth.signin', result: 'denied', client_id: flow.client_id, reason: 'user denied', ip });
    return json(200, {
      redirect: redirectUrl(flow.redirect_uri, { error: 'access_denied', error_description: 'the user denied access', state: flow.state, iss: this.config.issuer }),
    });
  }

  // ─── Token endpoint ───────────────────────────────────────────────────

  /** Authenticate the client at the token/revocation endpoint. */
  private async clientFromRequest(request: Request, form: URLSearchParams): Promise<{ client: ClientRecord } | { error: Response }> {
    let clientId = form.get('client_id') ?? '';
    let secret = form.get('client_secret');
    const basic = /^Basic\s+(.+)$/i.exec(request.headers.get('authorization') ?? '');
    if (basic) {
      const decoded = Buffer.from(basic[1], 'base64').toString('utf8');
      const i = decoded.indexOf(':');
      if (i < 0) return { error: oauthError(401, 'invalid_client', 'malformed Basic credentials') };
      clientId = decodeURIComponent(decoded.slice(0, i));
      secret = decodeURIComponent(decoded.slice(i + 1));
    }
    const resolved = await this.resolveClient(clientId);
    if ('error' in resolved) return { error: oauthError(401, 'invalid_client', resolved.error) };
    const c = resolved.client;
    if (c.secret_hash) {
      if (!secret || !safeEqual(sha256(secret), c.secret_hash)) return { error: oauthError(401, 'invalid_client', 'client authentication failed') };
    }
    return { client: c };
  }

  private async token(request: Request, ip: string): Promise<Response> {
    const form = await readForm(request);
    if (!form) return oauthError(400, 'invalid_request', 'expected application/x-www-form-urlencoded');
    const auth = await this.clientFromRequest(request, form);
    if ('error' in auth) {
      this.audit({ event: 'oauth.token', result: 'denied', client_id: form.get('client_id') ?? undefined, reason: 'invalid_client', ip });
      return auth.error;
    }
    const client = auth.client;
    const grant = form.get('grant_type');
    if (grant === 'authorization_code') return this.exchangeCode(form, client, ip);
    if (grant === 'refresh_token') return this.refresh(form, client, ip);
    return oauthError(400, 'unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
  }

  private issuePair(clientId: string, subject: string, scopes: string[], resource: string, familyId: string) {
    const now = this.now();
    const access = this.store.issueToken(
      { kind: 'access', client_id: clientId, subject, scopes, resource, family_id: familyId, expires_at: now + this.config.accessTtlSec * 1000 },
      now,
    );
    const refresh = this.store.issueToken(
      { kind: 'refresh', client_id: clientId, subject, scopes, resource, family_id: familyId, expires_at: now + this.config.refreshTtlSec * 1000 },
      now,
    );
    return json(200, {
      access_token: access,
      token_type: 'Bearer',
      expires_in: this.config.accessTtlSec,
      refresh_token: refresh,
      scope: scopes.join(' '),
    });
  }

  private exchangeCode(form: URLSearchParams, client: ClientRecord, ip: string): Response {
    const code = form.get('code') ?? '';
    const deny = (reason: string, description = 'the authorization code is invalid') => {
      this.audit({ event: 'oauth.token', grant: 'authorization_code', result: 'denied', client_id: client.client_id, reason, ip });
      return oauthError(400, 'invalid_grant', description);
    };
    const rec = this.store.redeemCode(code, this.now());
    if (!rec) return deny('unknown or expired code');
    if (rec.reused) {
      const n = this.store.revokeFamily(rec.family_id);
      return deny(`code reused; revoked ${n} tokens`);
    }
    if (rec.client_id !== client.client_id) return deny('code issued to another client');
    if ((form.get('redirect_uri') ?? rec.redirect_uri) !== rec.redirect_uri) return deny('redirect_uri mismatch');
    const verifier = form.get('code_verifier') ?? '';
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return deny('missing or malformed code_verifier', 'code_verifier is required');
    const computed = createHash('sha256').update(verifier).digest('base64url');
    if (!safeEqual(computed, rec.code_challenge)) return deny('PKCE verification failed');
    if (form.has('resource') && this.normalizeResource(form.get('resource')) !== rec.resource) {
      return deny('resource mismatch', 'the requested resource does not match the authorization');
    }
    if (!this.config.subjects.some((s) => s.id === rec.subject)) return deny('subject no longer configured');
    this.audit({ event: 'oauth.token', grant: 'authorization_code', result: 'ok', subject: rec.subject, client_id: client.client_id, client_name: client.client_name, scope: rec.scopes.join(' '), ip });
    return this.issuePair(client.client_id, rec.subject, rec.scopes, rec.resource, rec.family_id);
  }

  private refresh(form: URLSearchParams, client: ClientRecord, ip: string): Response {
    const deny = (reason: string, subject?: string) => {
      this.audit({ event: 'oauth.token', grant: 'refresh_token', result: 'denied', client_id: client.client_id, subject, reason, ip });
      return oauthError(400, 'invalid_grant', 'the refresh token is invalid');
    };
    const raw = form.get('refresh_token') ?? '';
    const rec = this.store.getToken(raw);
    if (!rec || rec.kind !== 'refresh') return deny('unknown refresh token');
    if (rec.client_id !== client.client_id) return deny('refresh token issued to another client', rec.subject);
    if (rec.revoked) {
      // Reuse of a rotated token: assume theft, end the whole grant (OAuth 2.1 §4.3.1).
      const n = this.store.revokeFamily(rec.family_id);
      this.audit({ event: 'oauth.refresh_reuse', result: 'denied', subject: rec.subject, client_id: client.client_id, reason: `revoked ${n} tokens in family`, ip });
      return oauthError(400, 'invalid_grant', 'the refresh token is invalid');
    }
    if (rec.expires_at <= this.now()) return deny('refresh token expired', rec.subject);
    if (!this.config.subjects.some((s) => s.id === rec.subject)) return deny('subject no longer configured', rec.subject);
    const grantable = (this.resources.find((c) => c.resource === rec.resource)?.grantableScopes ?? []) as string[];
    let scopes = rec.scopes.filter((s) => grantable.includes(s));
    if (form.has('scope')) {
      // A refresh never widens the grant, but asking for more than was granted
      // must not end the grant either. Clients such as claude.ai re-send the
      // scopes the server now advertises; when the listener's scopes grow
      // (17 Dec 2026: vault:read findings:read), a strict refusal here silently
      // disconnects every existing connector. Grant the overlap instead; the
      // response's `scope` tells the client what it holds, and a reconnect
      // picks up the new scopes.
      const asked = parseScopes(form.get('scope')) as string[];
      const kept = asked.filter((s) => scopes.includes(s));
      if (asked.length > 0 && kept.length === 0) return oauthError(400, 'invalid_scope', 'none of the requested scopes is in the grant');
      if (kept.length > 0) scopes = kept;
    }
    if (form.has('resource') && this.normalizeResource(form.get('resource')) !== rec.resource) {
      return oauthError(400, 'invalid_target', 'the requested resource does not match the grant');
    }
    this.store.revokeToken(raw);
    this.audit({ event: 'oauth.token', grant: 'refresh_token', result: 'ok', subject: rec.subject, client_id: client.client_id, client_name: client.client_name, scope: scopes.join(' '), ip });
    return this.issuePair(client.client_id, rec.subject, scopes, rec.resource, rec.family_id);
  }

  private async revoke(request: Request, ip: string): Promise<Response> {
    const form = await readForm(request);
    if (!form) return oauthError(400, 'invalid_request', 'expected application/x-www-form-urlencoded');
    const auth = await this.clientFromRequest(request, form);
    if ('error' in auth) return auth.error;
    const rec = this.store.getToken(form.get('token') ?? '');
    if (rec && rec.client_id === auth.client.client_id) {
      const n = rec.kind === 'refresh' ? this.store.revokeFamily(rec.family_id) : Number(this.store.revokeToken(form.get('token')!));
      this.audit({ event: 'oauth.revoke', result: 'ok', subject: rec.subject, client_id: rec.client_id, reason: `revoked ${n}`, ip });
    }
    // RFC 7009 §2.2: 200 whether or not the token was known.
    return new Response(null, { status: 200, headers: { 'cache-control': 'no-store' } });
  }

  // ─── Passkey enrollment ───────────────────────────────────────────────

  private enrollGet(url: URL): Response {
    const t = url.searchParams.get('t') ?? '';
    const e = this.store.getEnrollment(t, this.now());
    if (!e) return errorPage('Link expired', 'This enrollment link is invalid, used or expired. Create a new one.', 404);
    return enrollPage({ serviceName: this.config.serviceName, subject: e.subject, token: t });
  }

  private async enrollOptions(request: Request): Promise<Response> {
    const body = await readJson(request);
    const t = typeof body?.t === 'string' ? body.t : '';
    const e = this.store.getEnrollment(t, this.now());
    if (!e) return oauthError(400, 'invalid_request', 'this enrollment link is invalid, used or expired');
    const existing = this.store.listPasskeys(e.subject);
    const options = await generateRegistrationOptions({
      rpName: this.config.serviceName,
      rpID: this.rpID,
      userName: e.subject,
      userID: new TextEncoder().encode(e.subject),
      attestationType: 'none',
      excludeCredentials: existing.map((p) => ({ id: p.id, transports: p.transports })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      timeout: 120_000,
    });
    this.store.setEnrollmentChallenge(t, options.challenge);
    return json(200, options);
  }

  private async enrollVerify(request: Request, ip: string): Promise<Response> {
    const body = await readJson(request);
    const t = typeof body?.t === 'string' ? body.t : '';
    const e = this.store.getEnrollment(t, this.now());
    if (!e || !e.challenge) return oauthError(400, 'invalid_request', 'this enrollment link is invalid, used or expired');
    let v;
    try {
      v = await verifyRegistrationResponse({
        response: body.response,
        expectedChallenge: e.challenge,
        expectedOrigin: this.config.issuer,
        expectedRPID: this.rpID,
        requireUserVerification: true,
      });
    } catch (err) {
      this.audit({ event: 'oauth.enroll', result: 'denied', subject: e.subject, reason: (err as Error).message, ip });
      return oauthError(400, 'invalid_request', 'the passkey could not be verified');
    }
    if (!v.verified) return oauthError(400, 'invalid_request', 'the passkey could not be verified');
    if (!this.store.consumeEnrollment(t, this.now())) return oauthError(400, 'invalid_request', 'this enrollment link was already used');
    const cred = v.registrationInfo.credential;
    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 60) : '';
    this.store.addPasskey({
      id: cred.id,
      subject: e.subject,
      public_key: cred.publicKey,
      counter: cred.counter,
      transports: (cred.transports ?? []) as string[],
      label,
      created_at: this.now(),
    });
    this.audit({ event: 'oauth.enroll', result: 'ok', subject: e.subject, passkey: label || cred.id.slice(0, 8), ip });
    return json(200, { ok: true });
  }
}

// ─── helpers ─────────────────────────────────────────────────────────────

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', pragma: 'no-cache' },
  });
}

export function oauthError(status: number, error: string, description: string): Response {
  return json(status, { error, error_description: description });
}

function redirectUrl(base: string, params: Record<string, string | null | undefined>): string {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  return u.toString();
}

function redirectWith(base: string, params: Record<string, string | null | undefined>): Response {
  return new Response(null, { status: 302, headers: { location: redirectUrl(base, params), 'cache-control': 'no-store' } });
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function pick(o: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (typeof o[k] === 'string') out[k] = (o[k] as string).slice(0, 500);
  return out;
}

function cacheMaxAgeMs(header: string | null): number {
  const m = /max-age=(\d+)/i.exec(header ?? '');
  const sec = m ? Number(m[1]) : 3600;
  return Math.min(Math.max(sec, 300), 86400) * 1000;
}

async function readCapped(res: Response, max: number): Promise<string | null> {
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > max) return null;
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJson(request: Request): Promise<any> {
  const text = await readCapped(request as unknown as Response, MAX_JSON_BODY);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function readForm(request: Request): Promise<URLSearchParams | null> {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/x-www-form-urlencoded')) return null;
  const text = await readCapped(request as unknown as Response, MAX_JSON_BODY);
  return text === null ? null : new URLSearchParams(text);
}

/** True for loopback, private, link-local, CGNAT (incl. Tailscale) and other non-public ranges. */
export function isPrivateAddress(addr: string): boolean {
  const a = addr.toLowerCase();
  if (isIP(a) === 4) {
    const [p, q] = a.split('.').map(Number);
    return (
      p === 0 || p === 10 || p === 127 ||
      (p === 100 && q >= 64 && q <= 127) ||
      (p === 169 && q === 254) ||
      (p === 172 && q >= 16 && q <= 31) ||
      (p === 192 && q === 168) ||
      (p === 198 && (q === 18 || q === 19)) ||
      p >= 224
    );
  }
  if (isIP(a) === 6) {
    if (a === '::' || a === '::1') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
    if (mapped) return isPrivateAddress(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(a);
  }
  return true;
}
