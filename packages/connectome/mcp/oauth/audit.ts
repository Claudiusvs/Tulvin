/**
 * Audit log and rate limiting for the public listener.
 *
 * Every token-authenticated MCP call and every authorization-server decision
 * produces one JSON line: who (subject), through what (client), did what (tool,
 * scope), from where (address), and how it ended. The file is append-only and
 * written synchronously, so a crash cannot lose a line already returned to the
 * caller. Tokens and codes never appear in it.
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface AuditEvent {
  event: string;
  subject?: string;
  client_id?: string;
  client_name?: string;
  tool?: string;
  scope?: string;
  result: 'ok' | 'denied' | 'error' | 'limited';
  status?: number;
  reason?: string;
  ip?: string;
  latency_ms?: number;
  [k: string]: unknown;
}

export type AuditSink = (e: AuditEvent) => void;

export function createAuditSink(path?: string, fallback: (line: string) => void = (l) => console.log(l)): AuditSink {
  if (path) mkdirSync(dirname(path), { recursive: true });
  return (e) => {
    const line = JSON.stringify({ ts: new Date().toISOString(), ...e });
    if (!path) return fallback(line);
    try {
      appendFileSync(path, line + '\n');
    } catch (err) {
      fallback(JSON.stringify({ level: 'error', msg: 'oauth.audit_write_failed', error: (err as Error).message, line }));
    }
  };
}

/**
 * Fixed-window counter per key. In memory: a restart resets it, which is fine
 * for a guard against runaway clients; the audit log is the durable record.
 */
export class RateLimiter {
  private windows = new Map<string, { start: number; count: number }>();

  constructor(private limit: number, private windowMs = 60_000) {}

  /** True if the call is allowed. */
  take(key: string, now = Date.now()): boolean {
    const w = this.windows.get(key);
    if (!w || now - w.start >= this.windowMs) {
      this.windows.set(key, { start: now, count: 1 });
      if (this.windows.size > 10_000) this.prune(now);
      return true;
    }
    w.count++;
    return w.count <= this.limit;
  }

  private prune(now: number): void {
    for (const [k, w] of this.windows) if (now - w.start >= this.windowMs) this.windows.delete(k);
  }
}
