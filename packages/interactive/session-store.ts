/**
 * session-store.ts — per-conversation session ids and transcripts on disk.
 *
 * Two layers keep a conversation going across turns and restarts:
 *   1. the agent runtime's own session id, saved per conversation and passed
 *      back as `resume` on the next turn;
 *   2. a short JSONL transcript per conversation. When a session cannot be
 *      resumed (new process, runtime state gone), the transcript tail is
 *      replayed into the system prompt so the conversation continues.
 *
 * A saved session id is tagged with the process that created it. By default it
 * is resumed only by that same process, because some runtimes lose server-side
 * session state on restart and a stale `resume` then fails with an empty reply.
 * Set `resumeAcrossRestarts` when your runtime keeps sessions on disk.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

export interface SessionRecord {
  session_id: string;
  boot_id: string;
  created_at: string;
  last_used: string;
}

export interface TranscriptEntry {
  ts: string;
  role: 'user' | 'assistant';
  text: string;
}

export interface SessionStoreOptions {
  stateDir: string;
  bootId?: string;
  resumeAcrossRestarts?: boolean;
  maxTurns?: number;
  maxChars?: number;
  log?: (msg: string) => void;
}

/** Conversation keys become file names; keep them safe. */
export function safeKey(key: string): string {
  return key.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 128) || '_';
}

function atomicWrite(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function createSessionStore(opts: SessionStoreOptions) {
  const bootId = opts.bootId ?? `${process.pid}-${Date.now()}`;
  const sessionsFile = path.join(opts.stateDir, 'sessions.json');
  const transcriptsDir = path.join(opts.stateDir, 'transcripts');
  const maxTurns = opts.maxTurns ?? 40;
  const maxChars = opts.maxChars ?? 30_000;
  const log = opts.log ?? (() => {});

  function loadAll(): Record<string, SessionRecord> {
    try {
      if (!fs.existsSync(sessionsFile)) return {};
      const parsed = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (err) {
      log(`WARN: unreadable ${sessionsFile}, starting empty: ${(err as Error).message}`);
      return {};
    }
  }

  function transcriptFile(key: string): string {
    return path.join(transcriptsDir, `${safeKey(key)}.jsonl`);
  }

  function readTranscript(key: string): TranscriptEntry[] {
    const file = transcriptFile(key);
    if (!fs.existsSync(file)) return [];
    const out: TranscriptEntry[] = [];
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (e && (e.role === 'user' || e.role === 'assistant') && typeof e.text === 'string') out.push(e);
      } catch {
        /* skip malformed line */
      }
    }
    return out;
  }

  return {
    bootId,

    /** Session id to resume for this conversation, or undefined to start fresh. */
    resumable(key: string): string | undefined {
      const rec = loadAll()[key];
      if (!rec) return undefined;
      if (opts.resumeAcrossRestarts || rec.boot_id === bootId) return rec.session_id;
      return undefined;
    },

    save(key: string, sessionId: string): void {
      const all = loadAll();
      const now = new Date().toISOString();
      const prev = all[key];
      all[key] = {
        session_id: sessionId,
        boot_id: bootId,
        created_at: prev && prev.session_id === sessionId ? prev.created_at : now,
        last_used: now,
      };
      try {
        atomicWrite(sessionsFile, JSON.stringify(all, null, 2));
      } catch (err) {
        log(`ERROR: could not save session state: ${(err as Error).message}`);
      }
    },

    forget(key: string): void {
      const all = loadAll();
      delete all[key];
      atomicWrite(sessionsFile, JSON.stringify(all, null, 2));
    },

    /** Append a turn and trim to maxTurns / maxChars. Never throws. */
    append(key: string, role: 'user' | 'assistant', text: string): void {
      if (!text?.trim()) return;
      try {
        const entries = readTranscript(key);
        entries.push({ ts: new Date().toISOString(), role, text: text.slice(0, 8000) });
        let kept = entries.slice(-maxTurns);
        let size = kept.reduce((n, e) => n + JSON.stringify(e).length + 1, 0);
        while (kept.length > 1 && size > maxChars) {
          size -= JSON.stringify(kept.shift()).length + 1;
        }
        atomicWrite(transcriptFile(key), kept.map((e) => JSON.stringify(e)).join('\n') + '\n');
      } catch (err) {
        log(`WARN: transcript append failed: ${(err as Error).message}`);
      }
    },

    recent(key: string, n = 8): TranscriptEntry[] {
      try {
        return readTranscript(key).slice(-n);
      } catch {
        return [];
      }
    },

    /** A <recent-conversation> block for a fresh session, or '' when there is no history. */
    replayBlock(key: string, n = 8, names: { user?: string; assistant?: string } = {}): string {
      const entries = this.recent(key, n);
      if (entries.length === 0) return '';
      const lines = entries.map((e) => {
        const who = e.role === 'user' ? names.user ?? 'User' : names.assistant ?? 'Assistant';
        return `[${e.ts}] ${who}: ${e.text.slice(0, 600)}`;
      });
      return (
        `<recent-conversation>\nThe tail of this conversation, restored after a restart. ` +
        `It is context, not a new request.\n\n${lines.join('\n\n')}\n</recent-conversation>`
      );
    },
  };
}

export type SessionStore = ReturnType<typeof createSessionStore>;
