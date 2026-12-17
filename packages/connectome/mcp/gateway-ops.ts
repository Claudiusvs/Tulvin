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
 *   - Tainted sessions (connectorTainted, set after a read of untrusted
 *     content) cannot write at all.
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

export interface GatewayOpsConfig {
  vaultRoot: string;
  /** Directory the autonomous harness polls for job requests. */
  jobsDir: string;
  /** Where vault_write keeps the previous version of a file it overwrites. Outside the vault. */
  snapshotDir?: string;
  auditLogPath?: string;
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

/** True when the session is tainted (arrived via untrusted-content read in this token family). */
function isTainted(authInfo: AuthInfo | undefined): boolean {
  if (!authInfo) return false;
  const extra = (authInfo.extra ?? {}) as Record<string, unknown>;
  return extra.connectorTainted === true;
}

const TAINTED = 'This session read untrusted content, so it cannot change the vault. Start a new conversation to write.';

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
        if (isTainted(authInfo)) return text(TAINTED, true);

        let absPath: string;
        try { absPath = containPath(cfg.vaultRoot, userPath); } catch (e) {
          return text((e as Error).message, true);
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
