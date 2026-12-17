/**
 * Resource-server side of MCP authorization (spec 2026-07-28):
 *
 *   - Protected Resource Metadata (RFC 9728), served at
 *     /.well-known/oauth-protected-resource and …/oauth-protected-resource/mcp;
 *   - a `WWW-Authenticate: Bearer resource_metadata=…, scope=…` header on every 401,
 *     and `error="insufficient_scope"` on 403;
 *   - access-token validation: known, not revoked, not expired, issued for THIS
 *     resource (RFC 8707 audience), subject still configured.
 *
 * The result is the MCP SDK's AuthInfo, with the subject's Connectome group_id
 * and namespace in `extra`, so tools can act on the caller's own memory.
 */

import type { AuthInfo } from '@modelcontextprotocol/server';
import type { OAuthConfig, OAuthSubject } from './config';
import type { OAuthStore } from './store';
import type { Scope } from './scopes';

export interface CallerExtra {
  subject: string;
  groupId: string;
  namespace?: string;
  clientName: string;
  /**
   * Which connector profile this token was issued against.
   *   'tulvin'      — standard public connector (identity:read, memory:read, memory:write; writes quarantined)
   *   'tulvin-ops'  — ops connector (all scopes, writes NOT quarantined); off by default
   * When undefined the caller is on the tailnet static-token listener (always trusted).
   */
  connectorProfile?: 'tulvin' | 'tulvin-ops';
  [k: string]: unknown;
}

export type CallerAuth = AuthInfo & { extra: CallerExtra; scopes: Scope[] };

export type AuthOutcome = { ok: true; auth: CallerAuth } | { ok: false; reason: string };

export class ResourceServer {
  constructor(private config: OAuthConfig, private store: OAuthStore) {}

  /**
   * RFC 9728 document for this resource. /mcp keeps the root URL the live
   * connector already uses; any other resource (/ops/mcp) gets its own
   * path-specific document, so the client asks for the right audience and scopes.
   */
  get metadataUrl(): string {
    const path = new URL(this.config.resource).pathname;
    return `${this.config.issuer}/.well-known/oauth-protected-resource${path === '/mcp' ? '' : path}`;
  }

  /** RFC 9728 document. */
  metadata(): Record<string, unknown> {
    return {
      resource: this.config.resource,
      authorization_servers: [this.config.issuer],
      scopes_supported: this.config.grantableScopes,
      bearer_methods_supported: ['header'],
      resource_name: this.config.serviceName,
    };
  }

  subject(id: string): OAuthSubject | undefined {
    return this.config.subjects.find((s) => s.id === id);
  }

  /** Validate the bearer token on a request. Never throws. */
  authenticate(request: Request, now = Date.now()): AuthOutcome {
    const header = request.headers.get('authorization') ?? '';
    const m = /^Bearer\s+(\S+)\s*$/i.exec(header);
    if (!m) return { ok: false, reason: header ? 'malformed_authorization' : 'missing_token' };
    const token = m[1];
    const rec = this.store.getToken(token);
    if (!rec) return { ok: false, reason: 'unknown_token' };
    if (rec.kind !== 'access') return { ok: false, reason: 'not_an_access_token' };
    if (rec.revoked) return { ok: false, reason: 'revoked' };
    if (rec.expires_at <= now) return { ok: false, reason: 'expired' };
    if (rec.resource !== this.config.resource) return { ok: false, reason: 'wrong_audience' };
    const subject = this.subject(rec.subject);
    if (!subject) return { ok: false, reason: 'unknown_subject' };
    const client = this.store.getClient(rec.client_id);
    // A scope the listener no longer grants is dropped, never honoured.
    const scopes = rec.scopes.filter((s): s is Scope => (this.config.grantableScopes as string[]).includes(s));
    return {
      ok: true,
      auth: {
        token,
        clientId: rec.client_id,
        scopes,
        expiresAt: Math.floor(rec.expires_at / 1000),
        resource: new URL(this.config.resource),
        extra: {
          subject: subject.id,
          groupId: subject.groupId,
          namespace: subject.namespace,
          clientName: client?.client_name ?? rec.client_id,
          connectorProfile: this.config.connectorProfile,
        },
      },
    };
  }

  /** 401 with the discovery header. `invalid_token` when a token was sent but failed. */
  unauthorized(reason: string): Response {
    const params = [
      `resource_metadata="${this.metadataUrl}"`,
      `scope="${this.config.defaultScopes.join(' ')}"`,
    ];
    if (reason !== 'missing_token') {
      params.unshift('error="invalid_token"');
      params.push(`error_description="${describe(reason)}"`);
    }
    return new Response(
      JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: `Unauthorized: ${describe(reason)}` }, id: null }),
      {
        status: 401,
        headers: { 'content-type': 'application/json', 'www-authenticate': `Bearer ${params.join(', ')}` },
      },
    );
  }

  /** 403 for a valid token lacking the scope an operation needs. */
  insufficientScope(scope: Scope, what: string): Response {
    const grantable = (this.config.grantableScopes as string[]).includes(scope);
    const description = grantable
      ? `${what} needs the ${scope} scope`
      : `${what} is not available on this endpoint`;
    return new Response(
      JSON.stringify({ jsonrpc: '2.0', error: { code: -32003, message: `Forbidden: ${description}` }, id: null }),
      {
        status: 403,
        headers: {
          'content-type': 'application/json',
          'www-authenticate': `Bearer error="insufficient_scope", scope="${scope}", resource_metadata="${this.metadataUrl}", error_description="${description}"`,
        },
      },
    );
  }
}

function describe(reason: string): string {
  switch (reason) {
    case 'missing_token': return 'an access token is required';
    case 'malformed_authorization': return 'the Authorization header is not a Bearer token';
    case 'expired': return 'the access token has expired';
    case 'revoked': return 'the access token was revoked';
    case 'wrong_audience': return 'the access token was issued for another resource';
    case 'not_an_access_token': return 'a refresh token cannot be used as an access token';
    default: return 'the access token is not valid';
  }
}
