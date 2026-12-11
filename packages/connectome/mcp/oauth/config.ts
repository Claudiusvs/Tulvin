/**
 * Configuration for the public, OAuth-protected Connectome listener.
 *
 * Off by default. Everything below is read from the environment by
 * `oauthConfigFromEnv()`; tests build an `OAuthConfig` directly.
 *
 *   CONNECTOME_OAUTH_ENABLED        "on" to serve the public listener
 *   CONNECTOME_PUBLIC_URL           https origin clients reach, e.g. https://box.tailnet.ts.net
 *   CONNECTOME_PUBLIC_PORT          port of the public listener (default 8767)
 *   CONNECTOME_PUBLIC_HOST          bind address of the public listener (default 127.0.0.1)
 *   CONNECTOME_OAUTH_DB             SQLite file for clients, passkeys and tokens
 *   CONNECTOME_OAUTH_SUBJECTS       subjects allowed to sign in: "id:group_id[:namespace]", comma-separated
 *   CONNECTOME_OAUTH_SCOPES         scopes this listener may grant (default: identity:read memory:read memory:write)
 *   CONNECTOME_OAUTH_DCR            "on" to allow Dynamic Client Registration (deprecated in MCP 2026-07-28)
 *   CONNECTOME_OAUTH_CIMD           "off" to refuse Client ID Metadata Documents (default on)
 *   CONNECTOME_OAUTH_REDIRECT_HOSTS hosts a client may redirect to, comma-separated (default: any https host + loopback)
 *   CONNECTOME_OAUTH_ACCESS_TTL     access-token lifetime in seconds (default 3600)
 *   CONNECTOME_OAUTH_REFRESH_TTL    refresh-token lifetime in seconds (default 30 days)
 *   CONNECTOME_OAUTH_RATE_LIMIT     MCP requests per client per minute (default 120)
 *   CONNECTOME_OAUTH_AUTH_RATE_LIMIT sign-in/token/registration requests per address per minute (default 30)
 *   CONNECTOME_OAUTH_AUDIT_LOG      JSON-lines audit file (default: none; events go to the process log)
 *   CONNECTOME_OAUTH_TRUST_PROXY    "on" to read the client address from X-Forwarded-For (set behind Funnel)
 */

import { dirname, join } from 'node:path';
import { parseScopes, type Scope } from './scopes';

export interface OAuthSubject {
  /** Stable subject id, carried in every token. */
  id: string;
  /** Connectome group_id the subject's memories carry. */
  groupId: string;
  /** Optional Connectome namespace. */
  namespace?: string;
}

/**
 * Scope profiles for the two OAuth connector flavours.
 *
 *   'tulvin'      — standard public connector: identity:read, memory:read, memory:write.
 *                   All writes via this profile are quarantined pending review.
 *   'tulvin-ops'  — ops connector: all scopes including admin. Writes are NOT quarantined.
 *                   Disabled by default; enable with CONNECTOME_OAUTH_OPS_ENABLED=on.
 */
export type ConnectorProfile = 'tulvin' | 'tulvin-ops';

export const SCOPE_PROFILE: Record<ConnectorProfile, Scope[]> = {
  // Standard public connector: reads + memory writes only. Gateway reads and
  // delegate are OFF by default; a future Tulvin profile can add vault:read.
  'tulvin':     ['identity:read', 'memory:read', 'memory:write'],
  // Ops connector: full access including vault writes and job queue (ops_run).
  // Also includes vault:read and findings:read for read-first workflows.
  'tulvin-ops': ['identity:read', 'memory:read', 'memory:write', 'vault:read', 'findings:read', 'delegate', 'admin'],
};

export interface OAuthConfig {
  /** Public origin, no trailing slash: the authorization server's issuer. */
  issuer: string;
  /** The protected resource (the MCP endpoint): `${issuer}/mcp`. Tokens are bound to it. */
  resource: string;
  dbPath: string;
  subjects: OAuthSubject[];
  /** Scopes this listener may grant. `admin` only when listed here. */
  grantableScopes: Scope[];
  /** Scopes requested when a client asks for none, and named in 401 challenges. */
  defaultScopes: Scope[];
  dcrEnabled: boolean;
  cimdEnabled: boolean;
  /** Allowed redirect hosts; empty = any https host, plus http loopback. */
  redirectHosts: string[];
  accessTtlSec: number;
  refreshTtlSec: number;
  rateLimitPerMinute: number;
  /** Sign-in, token and registration requests per client address per minute. */
  authRateLimitPerMinute: number;
  auditLogPath?: string;
  trustProxy: boolean;
  /** Display name on the sign-in page. */
  serviceName: string;
  /**
   * Which connector profile this listener represents. Propagated into every
   * token's CallerExtra so write tools can decide whether to quarantine.
   * Default: 'tulvin' (quarantine on).
   */
  connectorProfile?: ConnectorProfile;
}

export function canonicalOrigin(url: string): string {
  const u = new URL(url);
  if (u.protocol !== 'https:' && !isLoopbackHost(u.hostname)) {
    throw new Error(`public URL must be https (got ${url})`);
  }
  return `${u.protocol}//${u.host}`;
}

export function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

export function parseSubjects(raw: string | undefined): OAuthSubject[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const [id, groupId, namespace] = entry.split(':');
      if (!id || !/^[a-zA-Z0-9_.-]+$/.test(id)) throw new Error(`invalid OAuth subject id in "${entry}"`);
      return { id, groupId: groupId || 'noesis-default', namespace: namespace || undefined };
    });
}

export function buildOAuthConfig(input: {
  publicUrl: string;
  dbPath: string;
  subjects: OAuthSubject[];
  grantableScopes?: Scope[];
  dcrEnabled?: boolean;
  cimdEnabled?: boolean;
  redirectHosts?: string[];
  accessTtlSec?: number;
  refreshTtlSec?: number;
  rateLimitPerMinute?: number;
  authRateLimitPerMinute?: number;
  auditLogPath?: string;
  trustProxy?: boolean;
  serviceName?: string;
  connectorProfile?: ConnectorProfile;
  /** Override the resource URI suffix (default '/mcp'). Used for the ops endpoint ('/ops/mcp'). */
  resourcePath?: string;
}): OAuthConfig {
  const issuer = canonicalOrigin(input.publicUrl);
  const profile = input.connectorProfile ?? 'tulvin';
  const grantable = input.grantableScopes?.length
    ? input.grantableScopes
    : SCOPE_PROFILE[profile];
  if (input.subjects.length === 0) throw new Error('OAuth needs at least one subject (CONNECTOME_OAUTH_SUBJECTS)');
  const resourcePath = input.resourcePath ?? '/mcp';
  return {
    issuer,
    resource: `${issuer}${resourcePath}`,
    dbPath: input.dbPath,
    subjects: input.subjects,
    grantableScopes: grantable,
    defaultScopes: grantable.filter((s) => s !== 'admin'),
    dcrEnabled: input.dcrEnabled ?? false,
    cimdEnabled: input.cimdEnabled ?? true,
    redirectHosts: (input.redirectHosts ?? []).map((h) => h.toLowerCase()),
    accessTtlSec: input.accessTtlSec ?? 3600,
    refreshTtlSec: input.refreshTtlSec ?? 30 * 24 * 3600,
    rateLimitPerMinute: input.rateLimitPerMinute ?? 120,
    authRateLimitPerMinute: input.authRateLimitPerMinute ?? 30,
    auditLogPath: input.auditLogPath,
    trustProxy: input.trustProxy ?? false,
    serviceName: input.serviceName ?? 'Connectome',
    connectorProfile: profile,
  };
}

/** Read the public-listener configuration from the environment; null when disabled. */
export function oauthConfigFromEnv(env: Record<string, string | undefined> = process.env): OAuthConfig | null {
  if (env.CONNECTOME_OAUTH_ENABLED !== 'on') return null;
  const publicUrl = env.CONNECTOME_PUBLIC_URL;
  if (!publicUrl) throw new Error('CONNECTOME_OAUTH_ENABLED=on needs CONNECTOME_PUBLIC_URL');
  const sqlite = env.CONNECTOME_SQLITE_PATH ?? './data/connectome.db';
  const list = (v?: string) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const int = (v: string | undefined, d: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : d;
  };
  return buildOAuthConfig({
    publicUrl,
    dbPath: env.CONNECTOME_OAUTH_DB ?? join(dirname(sqlite), 'oauth.sqlite'),
    subjects: parseSubjects(env.CONNECTOME_OAUTH_SUBJECTS),
    grantableScopes: parseScopes(env.CONNECTOME_OAUTH_SCOPES),
    dcrEnabled: env.CONNECTOME_OAUTH_DCR === 'on',
    cimdEnabled: env.CONNECTOME_OAUTH_CIMD !== 'off',
    redirectHosts: list(env.CONNECTOME_OAUTH_REDIRECT_HOSTS),
    accessTtlSec: int(env.CONNECTOME_OAUTH_ACCESS_TTL, 3600),
    refreshTtlSec: int(env.CONNECTOME_OAUTH_REFRESH_TTL, 30 * 24 * 3600),
    rateLimitPerMinute: int(env.CONNECTOME_OAUTH_RATE_LIMIT, 120),
    authRateLimitPerMinute: int(env.CONNECTOME_OAUTH_AUTH_RATE_LIMIT, 30),
    auditLogPath: env.CONNECTOME_OAUTH_AUDIT_LOG || undefined,
    trustProxy: env.CONNECTOME_OAUTH_TRUST_PROXY === 'on',
    serviceName: env.CONNECTOME_OAUTH_SERVICE_NAME || undefined,
  });
}
