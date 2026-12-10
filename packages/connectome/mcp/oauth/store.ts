/**
 * Persistent state of the authorization server: clients, passkeys, one-time
 * enrollment links, sign-in flows, authorization codes and tokens.
 *
 * Its own SQLite file, apart from the memory store. Every secret (token, code,
 * enrollment link, client secret) is stored only as its SHA-256 hash, so a copy
 * of this file cannot be replayed. Tokens are opaque: validation is one indexed
 * lookup, no signature work, which keeps the CPU cost per request negligible.
 */

import { Database } from 'bun:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

export function randomToken(prefix = '', bytes = 32): string {
  return prefix + randomBytes(bytes).toString('base64url');
}

export interface ClientRecord {
  client_id: string;
  kind: 'dcr' | 'cimd';
  client_name: string;
  redirect_uris: string[];
  /** Hash of the client secret, for confidential DCR clients. */
  secret_hash: string | null;
  token_endpoint_auth_method: string;
  metadata: Record<string, unknown>;
  created_at: number;
  fetched_at: number;
  expires_at: number | null;
}

export interface PasskeyRecord {
  id: string;
  subject: string;
  public_key: Uint8Array;
  counter: number;
  transports: string[];
  label: string;
  created_at: number;
  last_used: number | null;
}

export interface FlowRecord {
  id: string;
  client_id: string;
  redirect_uri: string;
  state: string | null;
  code_challenge: string;
  scopes: string[];
  resource: string;
  challenge: string | null;
  expires_at: number;
}

export interface CodeRecord {
  client_id: string;
  subject: string;
  redirect_uri: string;
  code_challenge: string;
  scopes: string[];
  resource: string;
  expires_at: number;
  used: number;
}

export interface TokenRecord {
  hash: string;
  kind: 'access' | 'refresh';
  client_id: string;
  subject: string;
  scopes: string[];
  resource: string;
  family_id: string;
  expires_at: number;
  revoked: number;
  created_at: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS clients (
  client_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  client_name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  secret_hash TEXT,
  token_endpoint_auth_method TEXT NOT NULL DEFAULT 'none',
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL,
  expires_at INTEGER
);
CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT NOT NULL DEFAULT '[]',
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_used INTEGER
);
CREATE TABLE IF NOT EXISTS enrollments (
  token_hash TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  challenge TEXT,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE TABLE IF NOT EXISTS flows (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  state TEXT,
  code_challenge TEXT NOT NULL,
  scopes TEXT NOT NULL,
  resource TEXT NOT NULL,
  challenge TEXT,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scopes TEXT NOT NULL,
  resource TEXT NOT NULL,
  family_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS tokens (
  hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  client_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  scopes TEXT NOT NULL,
  resource TEXT NOT NULL,
  family_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tokens_family ON tokens(family_id);
CREATE INDEX IF NOT EXISTS tokens_expiry ON tokens(expires_at);
`;

export class OAuthStore {
  readonly db: Database;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { create: true });
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  /** Delete expired flows, codes, enrollments and tokens. Cheap; run on a timer. */
  sweep(now = Date.now()): void {
    this.db.prepare('DELETE FROM flows WHERE expires_at < ?').run(now);
    this.db.prepare('DELETE FROM codes WHERE expires_at < ?').run(now - 3600_000);
    this.db.prepare('DELETE FROM enrollments WHERE expires_at < ?').run(now - 86400_000);
    // Keep revoked refresh tokens for a while after expiry so reuse is still detected.
    this.db.prepare('DELETE FROM tokens WHERE expires_at < ?').run(now - 86400_000);
  }

  // ─── Clients ────────────────────────────────────────────────────────────

  getClient(clientId: string): ClientRecord | null {
    const row = this.db.prepare('SELECT * FROM clients WHERE client_id = ?').get(clientId) as any;
    if (!row) return null;
    return {
      ...row,
      redirect_uris: JSON.parse(row.redirect_uris),
      metadata: JSON.parse(row.metadata),
    };
  }

  putClient(c: ClientRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO clients
         (client_id, kind, client_name, redirect_uris, secret_hash, token_endpoint_auth_method, metadata, created_at, fetched_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        c.client_id,
        c.kind,
        c.client_name,
        JSON.stringify(c.redirect_uris),
        c.secret_hash,
        c.token_endpoint_auth_method,
        JSON.stringify(c.metadata),
        c.created_at,
        c.fetched_at,
        c.expires_at,
      );
  }

  // ─── Passkeys and enrollment ───────────────────────────────────────────

  listPasskeys(subject?: string): PasskeyRecord[] {
    const rows = (subject
      ? this.db.prepare('SELECT * FROM passkeys WHERE subject = ?').all(subject)
      : this.db.prepare('SELECT * FROM passkeys').all()) as any[];
    return rows.map(toPasskey);
  }

  getPasskey(id: string): PasskeyRecord | null {
    const row = this.db.prepare('SELECT * FROM passkeys WHERE id = ?').get(id) as any;
    return row ? toPasskey(row) : null;
  }

  addPasskey(p: Omit<PasskeyRecord, 'last_used'>): void {
    this.db
      .prepare(
        'INSERT INTO passkeys (id, subject, public_key, counter, transports, label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(p.id, p.subject, p.public_key, p.counter, JSON.stringify(p.transports), p.label, p.created_at);
  }

  touchPasskey(id: string, counter: number, now = Date.now()): void {
    this.db.prepare('UPDATE passkeys SET counter = ?, last_used = ? WHERE id = ?').run(counter, now, id);
  }

  renamePasskey(id: string, label: string): boolean {
    return this.db.prepare('UPDATE passkeys SET label = ? WHERE id = ?').run(label.trim().slice(0, 60), id).changes > 0;
  }

  removePasskey(id: string): boolean {
    return this.db.prepare('DELETE FROM passkeys WHERE id = ?').run(id).changes > 0;
  }

  /** Create a one-time enrollment link token for a subject. Returns the raw token. */
  createEnrollment(subject: string, ttlMs = 15 * 60_000, now = Date.now()): string {
    const token = randomToken('enr_');
    this.db
      .prepare('INSERT INTO enrollments (token_hash, subject, expires_at) VALUES (?, ?, ?)')
      .run(sha256(token), subject, now + ttlMs);
    return token;
  }

  /** The live (unused, unexpired) enrollment for a raw token, or null. */
  getEnrollment(token: string, now = Date.now()): { subject: string; challenge: string | null } | null {
    const row = this.db
      .prepare('SELECT subject, challenge FROM enrollments WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?')
      .get(sha256(token), now) as any;
    return row ?? null;
  }

  setEnrollmentChallenge(token: string, challenge: string): void {
    this.db.prepare('UPDATE enrollments SET challenge = ? WHERE token_hash = ?').run(challenge, sha256(token));
  }

  /** Mark an enrollment used. Returns false if it was already used. */
  consumeEnrollment(token: string, now = Date.now()): boolean {
    return (
      this.db
        .prepare('UPDATE enrollments SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?')
        .run(now, sha256(token), now).changes > 0
    );
  }

  // ─── Sign-in flows ─────────────────────────────────────────────────────

  createFlow(f: Omit<FlowRecord, 'id' | 'challenge'>): string {
    const id = randomToken('flow_', 24);
    this.db
      .prepare(
        `INSERT INTO flows (id, client_id, redirect_uri, state, code_challenge, scopes, resource, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, f.client_id, f.redirect_uri, f.state, f.code_challenge, f.scopes.join(' '), f.resource, f.expires_at);
    return id;
  }

  getFlow(id: string, now = Date.now()): FlowRecord | null {
    const row = this.db.prepare('SELECT * FROM flows WHERE id = ? AND expires_at > ?').get(id, now) as any;
    if (!row) return null;
    return { ...row, scopes: row.scopes ? row.scopes.split(' ') : [] };
  }

  setFlowChallenge(id: string, challenge: string): void {
    this.db.prepare('UPDATE flows SET challenge = ? WHERE id = ?').run(challenge, id);
  }

  deleteFlow(id: string): boolean {
    return this.db.prepare('DELETE FROM flows WHERE id = ?').run(id).changes > 0;
  }

  // ─── Authorization codes ───────────────────────────────────────────────

  createCode(c: Omit<CodeRecord, 'used'>, ttlMs = 60_000): string {
    const code = randomToken('code_');
    this.db
      .prepare(
        `INSERT INTO codes (code_hash, client_id, subject, redirect_uri, code_challenge, scopes, resource, family_id, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sha256(code),
        c.client_id,
        c.subject,
        c.redirect_uri,
        c.code_challenge,
        c.scopes.join(' '),
        c.resource,
        randomToken('fam_', 12),
        Math.min(c.expires_at, Date.now() + ttlMs),
      );
    return code;
  }

  /**
   * Redeem a code exactly once. A second redemption returns the record with
   * `reused: true`, so the caller can revoke what the first one issued
   * (OAuth 2.1 §4.1.3).
   */
  redeemCode(code: string, now = Date.now()): (CodeRecord & { family_id: string; reused: boolean }) | null {
    const hash = sha256(code);
    const row = this.db.prepare('SELECT * FROM codes WHERE code_hash = ?').get(hash) as any;
    if (!row) return null;
    const rec = { ...row, scopes: row.scopes ? row.scopes.split(' ') : [] };
    if (row.used) return { ...rec, reused: true };
    if (row.expires_at <= now) return null;
    this.db.prepare('UPDATE codes SET used = 1 WHERE code_hash = ?').run(hash);
    return { ...rec, reused: false };
  }

  // ─── Tokens ────────────────────────────────────────────────────────────

  issueToken(
    t: Omit<TokenRecord, 'hash' | 'revoked' | 'created_at'>,
    now = Date.now(),
  ): string {
    const token = randomToken(t.kind === 'access' ? 'tva_' : 'tvr_');
    this.db
      .prepare(
        `INSERT INTO tokens (hash, kind, client_id, subject, scopes, resource, family_id, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(sha256(token), t.kind, t.client_id, t.subject, t.scopes.join(' '), t.resource, t.family_id, t.expires_at, now);
    return token;
  }

  getToken(token: string): TokenRecord | null {
    const row = this.db.prepare('SELECT * FROM tokens WHERE hash = ?').get(sha256(token)) as any;
    if (!row) return null;
    return { ...row, scopes: row.scopes ? row.scopes.split(' ') : [] };
  }

  revokeToken(token: string): boolean {
    return this.db.prepare('UPDATE tokens SET revoked = 1 WHERE hash = ?').run(sha256(token)).changes > 0;
  }

  revokeFamily(familyId: string): number {
    return this.db.prepare('UPDATE tokens SET revoked = 1 WHERE family_id = ?').run(familyId).changes;
  }

  revokeSubject(subject: string): number {
    return this.db.prepare('UPDATE tokens SET revoked = 1 WHERE subject = ?').run(subject).changes;
  }

  /** Live grants, one row per token family, for `cli.ts list`. */
  listGrants(now = Date.now()): Array<{ family_id: string; client_id: string; subject: string; scopes: string; last_issued: number }> {
    return this.db
      .prepare(
        `SELECT family_id, client_id, subject, scopes, MAX(created_at) AS last_issued FROM tokens
         WHERE revoked = 0 AND expires_at > ? GROUP BY family_id ORDER BY last_issued DESC`,
      )
      .all(now) as any;
  }
}

function toPasskey(row: any): PasskeyRecord {
  return {
    ...row,
    public_key: new Uint8Array(row.public_key),
    transports: JSON.parse(row.transports),
  };
}
