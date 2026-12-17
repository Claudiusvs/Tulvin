/**
 * Gateway ops tools — phase 5.2
 *
 * Vault write tools and autonomous-harness job dispatch, available only on the Ops
 * profile (connector profile 'tulvin-ops') with the 'admin' scope, and only when
 * CONNECTOME_GATEWAY_OPS=on.
 *
 * Tools:
 *   vault_write   Write (create or overwrite) a file in the vault with provenance
 *   vault_move    Move or rename a file within the vault with provenance
 *   ops_run       Write a job request file (the autonomous harness picks it up; no process control)
 *
 * Security:
 *   - Ops profile only: each tool checks connectorProfile === 'tulvin-ops'. A
 *     Tulvin-profile token that somehow has 'admin' scope is still denied.
 *   - User interaction required: destructive tools carry
 *     _meta["anthropic/requiresUserInteraction"]: true (annotation hint to clients).
 *   - Server-side confirmation (MCP elicitation): before executing any destructive
 *     Ops tool, the server sends an `input_required` MRTR to request confirmation.
 *     If the client does not support elicitation (or the pending response does not
 *     arrive), the tool FAILS CLOSED — it returns an error rather than proceeding.
 *     This is the fail-closed guarantee required by the red-team report (C2).
 *   - Taint tracking: when a taint flag is set on the session token's extra
 *     (connectorTainted=true, set by the upstream proxy on untrusted-content reads),
 *     ALL ops tools require the same elicitation confirmation, regardless of whether
 *     they are normally confirmation-required.
 *   - Path containment: same canonicalization as gateway-reads.ts.
 *   - Provenance: every write records source client, subject, timestamp and tool name
 *     in a sidecar `.provenance.json` appended line in the ops audit log.
 *
 * Env:
 *   CONNECTOME_GATEWAY_OPS=on          Enable these tools (default off)
 *   CONNECTOME_VAULT_ROOT=<path>       Vault root (required when ops enabled); legacy alias: GOTHAM_VAULT
 *   CONNECTOME_JOBS_DIR                Dir the autonomous harness polls for job requests (default $CONNECTOME_VAULT_ROOT/jobs)
 *   CONNECTOME_OPS_AUDIT_LOG           JSON-lines audit file for ops writes (default none → process log)
 */

import {
  writeFileSync,
  mkdirSync,
  existsSync,
  renameSync,
  appendFileSync,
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
    auditLogPath: process.env.CONNECTOME_OPS_AUDIT_LOG,
  };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function lacks(authInfo: AuthInfo | undefined, scope: string): boolean {
  return !!authInfo && !authInfo.scopes.includes(scope);
}

function isOpsProfile(authInfo: AuthInfo | undefined): boolean {
  if (!authInfo) return true; // tailnet static token is always trusted
  const extra = (authInfo.extra ?? {}) as Record<string, unknown>;
  return extra.connectorProfile === 'tulvin-ops';
}

/** True when the session is tainted (arrived via untrusted-content read in this token family). */
function isTainted(authInfo: AuthInfo | undefined): boolean {
  if (!authInfo) return false;
  const extra = (authInfo.extra ?? {}) as Record<string, unknown>;
  return extra.connectorTainted === true;
}

const text = (t: string, isError = false) => ({
  content: [{ type: 'text' as const, text: t }],
  ...(isError ? { isError: true } : {}),
});

/**
 * Server-side confirmation via MCP elicitation (MRTR input_required).
 *
 * Returns `{ confirmed: true }` when the client confirms, or throws/returns
 * `{ confirmed: false, reason }` when the client does not support elicitation or
 * declines. The caller MUST fail closed when confirmed===false.
 *
 * In practice the SDK v2 elicitation model is:
 *   - server.elicit(schema) → awaits the client's response
 *   - if the client does not support it, the SDK throws or returns a rejected result
 *
 * This helper is a slim wrapper that normalises both outcomes to the same type.
 */
type ElicitFn = (schema: unknown) => Promise<{ action: string; content?: unknown }>;
interface ConfirmationContext {
  /** Test seam and legacy shape: called with the requested JSON schema. */
  elicit?: ElicitFn;
  /** The SDK v2 handler context: `ctx.mcpReq.elicitInput` (2025-era requests). */
  mcpReq?: unknown;
}

export async function requestConfirmation(
  extra: ConfirmationContext,
  prompt: string,
  details: Record<string, unknown>,
): Promise<{ confirmed: boolean; reason?: string }> {
  const schema = {
    type: 'object',
    title: 'Confirm ops action',
    description: prompt,
    properties: {
      confirmed: {
        type: 'boolean',
        title: 'Confirm',
        description: `Type YES to confirm: ${JSON.stringify(details)}`,
      },
    },
    required: ['confirmed'],
  };
  const req = extra.mcpReq as
    | { elicitInput?: (params: unknown) => Promise<{ action: string; content?: unknown }> }
    | undefined;
  const elicitInput = req?.elicitInput;
  const elicit: ElicitFn | undefined =
    extra.elicit ??
    (typeof elicitInput === 'function'
      ? (s) => elicitInput.call(req, { mode: 'form', message: prompt, requestedSchema: s })
      : undefined);
  if (!elicit) {
    // Client does not expose elicitation — fail closed.
    return { confirmed: false, reason: 'client_does_not_support_elicitation' };
  }
  try {
    const result = await elicit(schema);
    if (result.action !== 'accept') return { confirmed: false, reason: result.action === 'cancel' ? 'user_cancelled' : 'user_declined' };
    const c = (result.content as Record<string, unknown> | undefined)?.confirmed;
    return c === true ? { confirmed: true } : { confirmed: false, reason: 'user_declined' };
  } catch (err) {
    return { confirmed: false, reason: `elicitation_failed: ${(err as Error).message}` };
  }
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

// ─── Tool provider ────────────────────────────────────────────────────────────

export function createGatewayOpsProvider(cfg: GatewayOpsConfig): ToolProvider {
  return (server: McpServer, _connectome: Connectome) => {

    // ── vault_write ──────────────────────────────────────────────────────────

    server.registerTool(
      'vault_write',
      {
        title: 'Write vault file',
        description:
          'Create or overwrite a file in the vault. Requires the tulvin-ops connector profile and the admin scope. Every write is recorded with provenance (source client, subject, timestamp). Requires explicit confirmation.',
        inputSchema: {
          path: z.string().min(1).max(1000).describe('Relative path within the vault'),
          content: z.string().max(512 * 1024).describe('File content to write (UTF-8)'),
          reason: z.string().max(500).optional().describe('Why this write is happening (recorded in provenance)'),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
        _meta: { 'anthropic/requiresUserInteraction': true },
      },
      async ({ path: userPath, content, reason }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'admin')) return text('This tool requires the admin scope.', true);
        if (!isOpsProfile(authInfo)) return text('This tool is only available on the tulvin-ops connector profile.', true);

        let absPath: string;
        try { absPath = containPath(cfg.vaultRoot, userPath); } catch (e) {
          return text((e as Error).message, true);
        }

        // Require confirmation for all ops writes, and always when tainted.
        const needsConfirm = true;
        if (needsConfirm || isTainted(authInfo)) {
          const { confirmed, reason: why } = await requestConfirmation(
            extra as Parameters<typeof requestConfirmation>[0],
            `Confirm vault_write to "${userPath}" (${content.length} bytes)`,
            { path: userPath, content_length: content.length, reason: reason ?? null },
          );
          if (!confirmed) {
            return text(`Vault write refused: ${why ?? 'confirmation_required'}. Provide explicit confirmation via the confirmation prompt.`, true);
          }
        }

        try {
          mkdirSync(dirname(absPath), { recursive: true });
          writeFileSync(absPath, content, 'utf-8');
        } catch (e) {
          return text(`Failed to write file: ${(e as Error).message}`, true);
        }

        const provenance = {
          op: 'vault_write',
          path: userPath,
          abs_path: absPath,
          content_bytes: Buffer.byteLength(content, 'utf-8'),
          reason: reason ?? null,
          subject: ((authInfo?.extra ?? {}) as Record<string, unknown>).subject ?? null,
          client_id: authInfo?.clientId ?? 'tailnet',
          connector_profile: ((authInfo?.extra ?? {}) as Record<string, unknown>).connectorProfile ?? null,
          tainted: isTainted(authInfo),
        };
        writeAudit(cfg.auditLogPath, provenance);
        return text(JSON.stringify({ written: true, path: userPath, bytes: provenance.content_bytes }));
      },
    );

    // ── vault_move ───────────────────────────────────────────────────────────

    server.registerTool(
      'vault_move',
      {
        title: 'Move / rename vault file',
        description:
          'Move or rename a file or directory within the vault. Both source and destination must be inside the vault. Requires the tulvin-ops connector profile and the admin scope. Requires explicit confirmation.',
        inputSchema: {
          src: z.string().min(1).max(1000).describe('Source path relative to the vault'),
          dst: z.string().min(1).max(1000).describe('Destination path relative to the vault'),
          reason: z.string().max(500).optional().describe('Why this move is happening (recorded in provenance)'),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
        _meta: { 'anthropic/requiresUserInteraction': true },
      },
      async ({ src: userSrc, dst: userDst, reason }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'admin')) return text('This tool requires the admin scope.', true);
        if (!isOpsProfile(authInfo)) return text('This tool is only available on the tulvin-ops connector profile.', true);

        let absSrc: string, absDst: string;
        try { absSrc = containPath(cfg.vaultRoot, userSrc); } catch (e) {
          return text(`Source: ${(e as Error).message}`, true);
        }
        try { absDst = containPath(cfg.vaultRoot, userDst); } catch (e) {
          return text(`Destination: ${(e as Error).message}`, true);
        }

        // Elicitation check FIRST (fail-closed), before revealing whether the
        // source file exists (avoids leaking filesystem state to unconfirmed callers).
        const { confirmed, reason: why } = await requestConfirmation(
          extra as Parameters<typeof requestConfirmation>[0],
          `Confirm vault_move: "${userSrc}" → "${userDst}"`,
          { src: userSrc, dst: userDst, reason: reason ?? null },
        );
        if (!confirmed) {
          return text(`Vault move refused: ${why ?? 'confirmation_required'}. Provide explicit confirmation via the confirmation prompt.`, true);
        }

        try {
          mkdirSync(dirname(absDst), { recursive: true });
          renameSync(absSrc, absDst);
        } catch (e) {
          return text(`Failed to move: ${(e as Error).message}`, true);
        }

        const provenance = {
          op: 'vault_move',
          src: userSrc,
          dst: userDst,
          reason: reason ?? null,
          subject: ((authInfo?.extra ?? {}) as Record<string, unknown>).subject ?? null,
          client_id: authInfo?.clientId ?? 'tailnet',
          connector_profile: ((authInfo?.extra ?? {}) as Record<string, unknown>).connectorProfile ?? null,
          tainted: isTainted(authInfo),
        };
        writeAudit(cfg.auditLogPath, provenance);
        return text(JSON.stringify({ moved: true, src: userSrc, dst: userDst }));
      },
    );

    // ── ops_run ──────────────────────────────────────────────────────────────

    server.registerTool(
      'ops_run',
      {
        title: 'Queue autonomous job',
        description:
          'Write a job request file to the jobs directory. The autonomous harness polls this directory and picks up requests. This tool does NOT start a process — it queues a job for the autonomous harness to handle asynchronously. Requires the tulvin-ops connector profile and the admin scope.',
        inputSchema: {
          task: z.string().min(1).max(2000).describe('Task description for the autonomous harness job'),
          context: z.record(z.string(), z.unknown()).optional().describe('Additional context key-value pairs for the job'),
          priority: z.enum(['low', 'normal', 'high']).optional().describe('Job priority (default normal)'),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        _meta: { 'anthropic/requiresUserInteraction': true },
      },
      async ({ task, context, priority = 'normal' }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'admin')) return text('This tool requires the admin scope.', true);
        if (!isOpsProfile(authInfo)) return text('This tool is only available on the tulvin-ops connector profile.', true);

        // Always confirm before queuing a job.
        const { confirmed, reason: why } = await requestConfirmation(
          extra as Parameters<typeof requestConfirmation>[0],
          `Confirm ops_run: "${task.slice(0, 100)}${task.length > 100 ? '…' : ''}"`,
          { task: task.slice(0, 200), priority, tainted: isTainted(authInfo) },
        );
        if (!confirmed) {
          return text(`ops_run refused: ${why ?? 'confirmation_required'}. Provide explicit confirmation via the confirmation prompt.`, true);
        }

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
          subject: ((authInfo?.extra ?? {}) as Record<string, unknown>).subject ?? null,
          client_id: authInfo?.clientId ?? 'tailnet',
          connector_profile: ((authInfo?.extra ?? {}) as Record<string, unknown>).connectorProfile ?? null,
          tainted: isTainted(authInfo),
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
