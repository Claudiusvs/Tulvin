/**
 * Gateway ops tools — phase 5.2
 *
 * Vault writes and autonomous-harness job dispatch, only when
 * CONNECTOME_GATEWAY_OPS=on. One connector, no prompts: ordinary writes run
 * at once, and each one can be undone.
 *
 * Tools:
 *   vault_write   Create or overwrite a vault file (scope vault:write)
 *   vault_move    Move or rename a vault file or folder (scope vault:write)
 *   ops_run       Queue a job for the autonomous harness (scope admin, so local network only)
 *
 * Safety, without a prompt:
 *   - Undoable: before vault_write overwrites a file it copies the old version
 *     to the snapshot folder (CONNECTOME_VAULT_SNAPSHOTS); vault_move never
 *     replaces an existing destination. Nothing here deletes.
 *   - Kept off the internet: ops_run, like purge, decay and prune, needs admin,
 *     which the public listener never grants (oauth/config.ts).
 *   - Left to the app: anything marked destructiveHint stays guarded by the
 *     client's own per-tool approvals (claude.ai: Needs approval / Blocked).
 *   - Tainted sessions: for TAINT_TTL_MS after a connector session used a tool
 *     that returns open-web content (gateway-proxy.ts `returnsTaint`), or when
 *     the token carries connectorTainted, vault_write does not touch the vault.
 *     With CONNECTOME_VAULT_STAGING set it stages the write (vault-staging.ts):
 *     new notes are promoted by a scheduled job, replacements are held for the
 *     operator. Without it, and for vault_move and ops_run, the call is refused.
 *   - Path containment: same canonicalization as gateway-reads.ts.
 *   - Audit: every write, move and job is one JSON line in the ops audit log,
 *     with client, subject, time and snapshot path.
 *
 * Env:
 *   CONNECTOME_GATEWAY_OPS=on          Enable these tools (default off)
 *   CONNECTOME_VAULT_ROOT=<path>       Vault root (required when ops enabled); legacy alias: GOTHAM_VAULT
 *   CONNECTOME_VAULT_SNAPSHOTS         Where overwritten versions go (default <vault parent>/.vault-snapshots, outside the vault)
 *   CONNECTOME_JOBS_DIR                Dir the autonomous harness polls for job requests (default $CONNECTOME_VAULT_ROOT/jobs)
 *   CONNECTOME_OPS_AUDIT_LOG           JSON-lines audit file for ops writes (default none → process log)
 *   CONNECTOME_VAULT_STAGING           Where a tainted session's vault writes wait for promotion (outside the vault)
 */

import {
  writeFileSync,
  mkdirSync,
  existsSync,
  renameSync,
  appendFileSync,
  copyFileSync,
  statSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import type { AuthInfo } from '@modelcontextprotocol/server';
import type { ToolProvider } from '../plugin';
import type { Connectome } from '../engram';
import { containPath } from './gateway-reads';
import { stageWrite, stagingDirFromEnv } from './vault-staging';

export interface GatewayOpsConfig {
  vaultRoot: string;
  /** Directory the autonomous harness polls for job requests. */
  jobsDir: string;
  /** Where vault_write keeps the previous version of a file it overwrites. Outside the vault. */
  snapshotDir?: string;
  auditLogPath?: string;
  /** Where a tainted session's vault writes are staged (vault-staging.ts). Unset: refused. */
  stagingDir?: string;
}

export function gatewayOpsConfigFromEnv(): GatewayOpsConfig | null {
  if (process.env.CONNECTOME_GATEWAY_OPS !== 'on') return null;
  // CONNECTOME_VAULT_ROOT is canonical; GOTHAM_VAULT is a legacy alias.
  const vault = process.env.CONNECTOME_VAULT_ROOT ?? process.env.GOTHAM_VAULT;
  if (!vault) throw new Error('CONNECTOME_GATEWAY_OPS=on but CONNECTOME_VAULT_ROOT is not set');
  return {
    vaultRoot: vault,
    // CONNECTOME_JOBS_DIR is canonical; CONNECTOME_BATCAVE_REQUESTS_DIR is a legacy alias.
    jobsDir: process.env.CONNECTOME_JOBS_DIR ?? process.env.CONNECTOME_BATCAVE_REQUESTS_DIR ?? join(vault, 'jobs'),
    snapshotDir: process.env.CONNECTOME_VAULT_SNAPSHOTS,
    auditLogPath: process.env.CONNECTOME_OPS_AUDIT_LOG,
    stagingDir: stagingDirFromEnv(),
  };
}

/** Snapshot folder: configured, or a sibling of the vault so snapshots are never indexed as notes. */
export function snapshotRoot(cfg: GatewayOpsConfig): string {
  return cfg.snapshotDir ?? join(dirname(resolve(cfg.vaultRoot)), '.vault-snapshots');
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function lacks(authInfo: AuthInfo | undefined, scope: string): boolean {
  return !!authInfo && !authInfo.scopes.includes(scope);
}

/**
 * Why the caller is tainted, or null. Tainted = the token says so
 * (connectorTainted), or this client + subject used a tool that returns open-web
 * content within TAINT_TTL_MS (setTaint, called by gateway-proxy.ts).
 * Callers without authInfo (the private network listener) are never tainted.
 */
function taintReason(authInfo: AuthInfo | undefined): string | null {
  if (!authInfo) return null;
  const extra = (authInfo.extra ?? {}) as Record<string, unknown>;
  if (extra.connectorTainted === true) return 'token';
  const subject = typeof extra.subject === 'string' ? extra.subject : 'unknown';
  const entry = checkTaint(authInfo.clientId ?? 'unknown', subject);
  return entry ? entry.reason : null;
}

function isTainted(authInfo: AuthInfo | undefined): boolean {
  return taintReason(authInfo) !== null;
}

const TAINTED =
  'This connector returned content from the open web in the last 30 minutes, so it cannot change the vault now. Try again after that, or from Claude Code.';

const text = (t: string, isError = false) => ({
  content: [{ type: 'text' as const, text: t }],
  ...(isError ? { isError: true } : {}),
});

function caller(authInfo: AuthInfo | undefined) {
  const extra = (authInfo?.extra ?? {}) as Record<string, unknown>;
  return { subject: extra.subject ?? null, client_id: authInfo?.clientId ?? 'tailnet' };
}

function writeAudit(logPath: string | undefined, entry: Record<string, unknown>): void {
  const line = JSON.stringify({ ts: Date.now(), ...entry });
  if (logPath) {
    try {
      mkdirSync(dirname(logPath), { recursive: true });
      appendFileSync(logPath, line + '\n');
    } catch { /* fall through to process log */ }
  }
  console.log(line);
}

/** Copy the current version of `absPath` into the snapshot folder; returns the copy's path. */
function snapshot(cfg: GatewayOpsConfig, absPath: string, userPath: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = join(snapshotRoot(cfg), `${stamp}-${randomUUID().slice(0, 8)}`, userPath);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(absPath, dest);
  return dest;
}

// ─── Tool provider ────────────────────────────────────────────────────────────

export function createGatewayOpsProvider(cfg: GatewayOpsConfig): ToolProvider {
  return (server: McpServer, _connectome: Connectome) => {

    // ── vault_write ──────────────────────────────────────────────────────────

    server.registerTool(
      'vault_write',
      {
        title: 'Write vault file',
        description:
          'Create a note in the vault, or replace an existing one. The previous version is kept as a snapshot on the server, so a replacement can be undone. Every write is logged.',
        inputSchema: {
          path: z.string().min(1).max(1000).describe('Relative path within the vault'),
          content: z.string().max(512 * 1024).describe('File content to write (UTF-8)'),
          reason: z.string().max(500).optional().describe('Why this write is happening (recorded in the audit log)'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async ({ path: userPath, content, reason }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'vault:write')) return text('This tool requires the vault:write scope.', true);
        const tainted = taintReason(authInfo);
        if (tainted && !cfg.stagingDir) return text(TAINTED, true);

        let absPath: string;
        try { absPath = containPath(cfg.vaultRoot, userPath); } catch (e) {
          return text((e as Error).message, true);
        }

        // Tainted: stage the write instead of touching the vault (vault-staging.ts).
        if (tainted && cfg.stagingDir) {
          const exists = existsSync(absPath);
          if (exists && !statSync(absPath).isFile()) return text(`"${userPath}" is a folder, not a file.`, true);
          let meta;
          try {
            meta = stageWrite(cfg.stagingDir, {
              target: userPath, content, kind: exists ? 'overwrite' : 'create',
              ...caller(authInfo), reason: reason ?? null, taint_reason: tainted,
            });
          } catch (e) {
            return text(`Failed to stage the write: ${(e as Error).message}`, true);
          }
          writeAudit(cfg.auditLogPath, {
            op: 'vault_write_staged', path: userPath, staged_id: meta.id, kind: meta.kind,
            content_bytes: meta.bytes, taint_reason: tainted, reason: reason ?? null, ...caller(authInfo),
          });
          const note = exists
            ? 'This chat used open-web content in the last 30 minutes, so the existing note was NOT changed. The new version is saved for review; the owner applies it.'
            : 'This chat used open-web content in the last 30 minutes, so the note is saved for review and appears at its path after the next automatic check (usually within 15 minutes).';
          return text(JSON.stringify({ written: false, staged: true, path: userPath, kind: meta.kind, staged_id: meta.id, note }));
        }

        let snapshotPath: string | null = null;
        try {
          if (existsSync(absPath)) {
            if (!statSync(absPath).isFile()) return text(`"${userPath}" is a folder, not a file.`, true);
            snapshotPath = snapshot(cfg, absPath, userPath);
          }
          mkdirSync(dirname(absPath), { recursive: true });
          writeFileSync(absPath, content, 'utf-8');
        } catch (e) {
          return text(`Failed to write file: ${(e as Error).message}`, true);
        }

        const bytes = Buffer.byteLength(content, 'utf-8');
        writeAudit(cfg.auditLogPath, {
          op: 'vault_write', path: userPath, abs_path: absPath, content_bytes: bytes,
          replaced: snapshotPath !== null, snapshot: snapshotPath, reason: reason ?? null, ...caller(authInfo),
        });
        return text(JSON.stringify({ written: true, path: userPath, bytes, replaced: snapshotPath !== null, snapshot: snapshotPath }));
      },
    );

    // ── vault_move ───────────────────────────────────────────────────────────

    server.registerTool(
      'vault_move',
      {
        title: 'Move / rename vault file',
        description:
          'Move or rename a file or folder within the vault. It never replaces an existing file, so a move can always be undone by moving it back. Every move is logged.',
        inputSchema: {
          src: z.string().min(1).max(1000).describe('Source path relative to the vault'),
          dst: z.string().min(1).max(1000).describe('Destination path relative to the vault'),
          reason: z.string().max(500).optional().describe('Why this move is happening (recorded in the audit log)'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      async ({ src: userSrc, dst: userDst, reason }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'vault:write')) return text('This tool requires the vault:write scope.', true);
        if (isTainted(authInfo)) return text(TAINTED, true);

        let absSrc: string, absDst: string;
        try { absSrc = containPath(cfg.vaultRoot, userSrc); } catch (e) {
          return text(`Source: ${(e as Error).message}`, true);
        }
        try { absDst = containPath(cfg.vaultRoot, userDst); } catch (e) {
          return text(`Destination: ${(e as Error).message}`, true);
        }
        if (!existsSync(absSrc)) return text(`Source "${userSrc}" does not exist.`, true);
        if (existsSync(absDst)) return text(`"${userDst}" already exists. Choose another name; a move never replaces a file.`, true);

        try {
          mkdirSync(dirname(absDst), { recursive: true });
          renameSync(absSrc, absDst);
        } catch (e) {
          return text(`Failed to move: ${(e as Error).message}`, true);
        }

        writeAudit(cfg.auditLogPath, { op: 'vault_move', src: userSrc, dst: userDst, reason: reason ?? null, ...caller(authInfo) });
        return text(JSON.stringify({ moved: true, src: userSrc, dst: userDst }));
      },
    );

    // ── ops_run ──────────────────────────────────────────────────────────────

    server.registerTool(
      'ops_run',
      {
        title: 'Queue autonomous job',
        description:
          'Write a job request file to the jobs directory. The autonomous harness polls this directory and picks up requests. This tool does NOT start a process — it queues a job for the autonomous harness to handle asynchronously. Requires the admin scope, so it is offered on the local network only.',
        inputSchema: {
          task: z.string().min(1).max(2000).describe('Task description for the autonomous harness job'),
          context: z.record(z.string(), z.unknown()).optional().describe('Additional context key-value pairs for the job'),
          priority: z.enum(['low', 'normal', 'high']).optional().describe('Job priority (default normal)'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      async ({ task, context, priority = 'normal' }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'admin')) return text('This tool requires the admin scope.', true);
        if (isTainted(authInfo)) return text(TAINTED, true);

        try {
          mkdirSync(cfg.jobsDir, { recursive: true });
        } catch (e) {
          return text(`Failed to create jobs directory: ${(e as Error).message}`, true);
        }

        const jobId = randomUUID();
        const request = {
          job_id: jobId,
          task,
          context: context ?? {},
          priority,
          submitted_at: new Date().toISOString(),
          ...caller(authInfo),
        };

        const jobFile = join(cfg.jobsDir, `${jobId}.json`);
        try {
          writeFileSync(jobFile, JSON.stringify(request, null, 2), 'utf-8');
        } catch (e) {
          return text(`Failed to write job request: ${(e as Error).message}`, true);
        }

        writeAudit(cfg.auditLogPath, { op: 'ops_run', ...request });
        return text(JSON.stringify({ queued: true, job_id: jobId, file: jobFile, priority }));
      },
    );
  };
}

// ─── Taint tracking ───────────────────────────────────────────────────────────

/**
 * Taint rule: when a tool returns untrusted external content (proxied output,
 * email body, web page), the session should be marked tainted. This is done by
 * the proxy layer (gateway-proxy.ts) by setting a session-level taint flag.
 *
 * Since OAuth tokens are stateless (the extra fields are embedded in the token),
 * taint is propagated by writing a taint record to a small in-memory store keyed
 * on (clientId, subject). The gateway proxy reads this store after each tool call
 * that returns untrusted content. The public listener must consult this store when
 * building the allowTool predicate for ops tools.
 *
 * The taint expires after TAINT_TTL_MS (default 30 minutes) to prevent permanent
 * denial.
 */

export const TAINT_TTL_MS = 30 * 60 * 1000;

interface TaintEntry {
  clientId: string;
  subject: string;
  taintedAt: number;
  reason: string;
}

const _taintStore = new Map<string, TaintEntry>();

function taintKey(clientId: string, subject: string): string {
  return `${clientId}::${subject}`;
}

export function setTaint(clientId: string, subject: string, reason: string): void {
  _taintStore.set(taintKey(clientId, subject), {
    clientId,
    subject,
    taintedAt: Date.now(),
    reason,
  });
}

export function checkTaint(clientId: string, subject: string): TaintEntry | null {
  const key = taintKey(clientId, subject);
  const entry = _taintStore.get(key);
  if (!entry) return null;
  if (Date.now() - entry.taintedAt > TAINT_TTL_MS) {
    _taintStore.delete(key);
    return null;
  }
  return entry;
}

export function clearTaint(clientId: string, subject: string): void {
  _taintStore.delete(taintKey(clientId, subject));
}

/** Clear expired taint entries (call periodically). */
export function sweepTaint(): void {
  const now = Date.now();
  for (const [key, entry] of _taintStore) {
    if (now - entry.taintedAt > TAINT_TTL_MS) _taintStore.delete(key);
  }
}
