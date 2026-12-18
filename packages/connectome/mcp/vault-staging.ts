/**
 * Vault staging — where vault writes go while a connector session is tainted.
 *
 * After an app session has used a tool that returns open-web content (a proxied
 * tool marked `returnsTaint`, see gateway-proxy.ts), hidden instructions in that
 * content could try to steer the assistant into changing the vault. For the
 * next TAINT_TTL_MS, vault_write therefore does not touch the vault. It stages
 * the write here instead, outside the vault, and a scheduled job promotes it:
 *
 *   - a NEW note is promoted when its path is still free, the path has no dot
 *     folder, and the text has no hidden characters (zero-width, bidi controls);
 *   - a REPLACEMENT of an existing note is never promoted automatically: it is
 *     held, and the operator is told, so live notes cannot be changed this way.
 *
 * Layout: <stagingDir>/<id>/content and <stagingDir>/<id>/meta.json, one folder
 * per staged write. A later staged write to the same path by the same caller
 * replaces the pending one.
 *
 * Env: CONNECTOME_VAULT_STAGING  staging folder (outside the vault). Unset: a
 *      tainted session's writes are refused, as before.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { containPath } from './gateway-reads';

export interface StagedMeta {
  id: string;
  /** Vault-relative target path. */
  target: string;
  /** create: the target did not exist when staged; overwrite: it did. */
  kind: 'create' | 'overwrite';
  staged_at: string;
  bytes: number;
  subject: unknown;
  client_id: unknown;
  reason: string | null;
  /** Why the session was tainted (e.g. proxy:paper-search__search_arxiv). */
  taint_reason: string | null;
}

export interface StagedEntry {
  meta: StagedMeta;
  dir: string;
}

export function stagingDirFromEnv(): string | undefined {
  return process.env.CONNECTOME_VAULT_STAGING || undefined;
}

/** Zero-width and bidi-control characters that can hide text from a reader. */
const HIDDEN_CHARS = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u00AD]/;

export function hasHiddenChars(s: string): boolean {
  return HIDDEN_CHARS.test(s);
}

/** A path with any folder or file name starting with "." (e.g. .obsidian, .git). */
export function inDotFolder(userPath: string): boolean {
  return userPath.split(/[\\/]+/).some((seg) => seg.startsWith('.') && seg !== '.' && seg !== '..');
}

export function listStaged(stagingDir: string): StagedEntry[] {
  if (!existsSync(stagingDir)) return [];
  const out: StagedEntry[] = [];
  for (const name of readdirSync(stagingDir)) {
    const dir = join(stagingDir, name);
    try {
      const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf-8')) as StagedMeta;
      out.push({ meta, dir });
    } catch {
      // half-written or foreign entry: ignore
    }
  }
  return out.sort((a, b) => a.meta.staged_at.localeCompare(b.meta.staged_at));
}

/** Stage one write. Returns the stored meta. */
export function stageWrite(
  stagingDir: string,
  args: {
    target: string;
    content: string;
    kind: 'create' | 'overwrite';
    subject: unknown;
    client_id: unknown;
    reason?: string | null;
    taint_reason?: string | null;
  },
): StagedMeta {
  // A newer staged write to the same path by the same caller replaces the pending one.
  for (const e of listStaged(stagingDir)) {
    if (e.meta.target === args.target && e.meta.client_id === args.client_id && e.meta.subject === args.subject) {
      rmSync(e.dir, { recursive: true, force: true });
    }
  }
  const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const dir = join(stagingDir, id);
  mkdirSync(dir, { recursive: true });
  const meta: StagedMeta = {
    id,
    target: args.target,
    kind: args.kind,
    staged_at: new Date().toISOString(),
    bytes: Buffer.byteLength(args.content, 'utf-8'),
    subject: args.subject ?? null,
    client_id: args.client_id ?? null,
    reason: args.reason ?? null,
    taint_reason: args.taint_reason ?? null,
  };
  writeFileSync(join(dir, 'content'), args.content, 'utf-8');
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf-8');
  return meta;
}

export interface PromoteResult {
  promoted: StagedMeta[];
  held: Array<{ meta: StagedMeta; why: string }>;
}

/**
 * Promote staged NEW notes into the vault; hold everything else.
 * Never replaces an existing file (the write uses the exclusive-create flag).
 */
export function promoteStaged(opts: { vaultRoot: string; stagingDir: string; auditLogPath?: string; dryRun?: boolean }): PromoteResult {
  const result: PromoteResult = { promoted: [], held: [] };
  for (const { meta, dir } of listStaged(opts.stagingDir)) {
    const hold = (why: string) => result.held.push({ meta, why });
    if (meta.kind !== 'create') {
      hold('replaces an existing note; changes to live notes are never promoted automatically');
      continue;
    }
    if (inDotFolder(meta.target)) {
      hold('path is inside a hidden (dot) folder');
      continue;
    }
    let abs: string;
    try {
      abs = containPath(opts.vaultRoot, meta.target);
    } catch (e) {
      hold(`path not allowed: ${(e as Error).message}`);
      continue;
    }
    if (existsSync(abs)) {
      hold('a note now exists at that path');
      continue;
    }
    let content: string;
    try {
      content = readFileSync(join(dir, 'content'), 'utf-8');
    } catch (e) {
      hold(`cannot read staged content: ${(e as Error).message}`);
      continue;
    }
    if (hasHiddenChars(content) || hasHiddenChars(meta.target)) {
      hold('contains hidden (zero-width or bidi control) characters');
      continue;
    }
    if (opts.dryRun) {
      result.promoted.push(meta);
      continue;
    }
    try {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content, { encoding: 'utf-8', flag: 'wx' });
    } catch (e) {
      hold(`write failed: ${(e as Error).message}`);
      continue;
    }
    rmSync(dir, { recursive: true, force: true });
    result.promoted.push(meta);
    if (opts.auditLogPath) {
      try {
        mkdirSync(dirname(opts.auditLogPath), { recursive: true });
        appendFileSync(
          opts.auditLogPath,
          JSON.stringify({ ts: Date.now(), op: 'vault_staging_promote', path: meta.target, staged_at: meta.staged_at, bytes: meta.bytes, subject: meta.subject, client_id: meta.client_id, taint_reason: meta.taint_reason }) + '\n',
        );
      } catch {
        /* audit is best effort */
      }
    }
  }
  return result;
}
