/**
 * chat-parity.ts — an instance's own Claude Code hooks, for its Claude app chats.
 *
 * In Claude Code an instance may run many hooks of its own around each
 * session: a start-of-session brief, reminders on every prompt, and
 * session-end work (note drafts, mistakes, daily log …). The Claude apps cannot
 * run them: a chat's hooks run in a sandbox that has neither the vault nor the
 * code. This module runs them on the server instead, through two options of
 * the hook tools (packages/connectome/mcp/identity-tools.ts):
 *
 *   hookExtras   runs the start-of-session hooks on the first prompt of a chat
 *                (cached for a few minutes) and the per-prompt hooks on every
 *                prompt, and returns their output for `hook_context`.
 *   onChatTurn   appends each prompt and reply to a transcript as flat
 *                {ts, role, text} lines. A harness picks idle transcripts up
 *                (pendingChats / markChatDone) and runs the session-end hooks.
 *
 * Which hooks run is set in a JSON file (ChatHooksConfig; see
 * docs/configuration.md). Sessions whose working folder is on a Mac (/Users/…)
 * are left alone: Claude Code on the Mac runs those hooks itself.
 */

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface ChatHooksConfig {
  /** Hook files (in hooksDir) run on the first prompt of a chat. */
  firstPrompt: string[];
  /** Hook files run on every prompt. */
  everyPrompt: string[];
  /** Session-end hooks the harness leaves out for chat transcripts. */
  sessionEndSkip: string[];
  /** Minutes a chat stays quiet before its session-end hooks run. */
  idleMinutes: number;
  /** Longest a single hook may run, in ms. */
  hookTimeoutMs: number;
  /** Most characters the extras may add to one prompt (Claude's per-hook cap is 10,000). */
  maxChars: number;
}

/** Read a chat-hooks file; null when there is none (chat parity off). */
export function loadChatHooksConfig(path: string | undefined = process.env.CHAT_HOOKS_CONFIG): ChatHooksConfig | null {
  if (!path || !existsSync(path)) return null;
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && /^[A-Za-z0-9._-]+\.ts$/.test(x)) : []);
  return {
    firstPrompt: list(raw.firstPrompt),
    everyPrompt: list(raw.everyPrompt),
    sessionEndSkip: list(raw.sessionEndSkip),
    idleMinutes: Number(raw.idleMinutes) > 0 ? Number(raw.idleMinutes) : 30,
    hookTimeoutMs: Number(raw.hookTimeoutMs) > 0 ? Number(raw.hookTimeoutMs) : 8000,
    maxChars: Number(raw.maxChars) > 0 ? Math.min(Number(raw.maxChars), 9800) : 9500,
  };
}

/** True when the hook's working folder is on a Mac, which runs these hooks itself. */
export function isMacSession(cwd?: string): boolean {
  return !!cwd && cwd.startsWith('/Users/');
}

/** A session id made safe for a file name. */
export function safeSessionId(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'session';
}

/** What a hook said: plain stdout, or the additionalContext of a JSON hook output. */
export function hookText(stdout: string): string {
  const out = stdout.trim();
  if (!out) return '';
  if (out.startsWith('{')) {
    try {
      const j = JSON.parse(out);
      const ctx = j?.hookSpecificOutput?.additionalContext ?? j?.additionalContext;
      if (typeof ctx === 'string') return ctx.trim();
      if (j?.suppressOutput || j?.continue !== undefined || j?.decision !== undefined) return '';
    } catch {
      /* plain text that starts with a brace */
    }
  }
  return out;
}

/** Run one hook file with Claude Code's hook input on stdin; resolve with what it printed ('' on any failure). */
export function runHook(file: string, input: Record<string, unknown>, opts: { hooksDir?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<string> {
  const dir = opts.hooksDir ?? process.env.CHAT_HOOKS_DIR;
  if (!dir) return Promise.resolve('');
  const path = join(dir, file);
  if (!existsSync(path)) return Promise.resolve('');
  return new Promise((done) => {
    let out = '';
    let settled = false;
    const finish = (s: string) => {
      if (!settled) {
        settled = true;
        done(s);
      }
    };
    let child;
    try {
      child = spawn(process.execPath.endsWith('bun') ? process.execPath : 'bun', [path], {
        stdio: ['pipe', 'pipe', 'ignore'],
        env: { ...process.env, TULVIN_HOOK_SURFACE: 'claude-app', ...(opts.env ?? {}) },
      });
    } catch {
      return finish('');
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* gone */
      }
      finish('');
    }, opts.timeoutMs ?? 8000);
    child.stdout?.on('data', (d: Buffer) => {
      if (out.length < 40_000) out += d.toString('utf8');
    });
    child.on('error', () => {
      clearTimeout(timer);
      finish('');
    });
    child.on('close', () => {
      clearTimeout(timer);
      finish(hookText(out));
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(JSON.stringify(input));
  });
}

/** Join hook outputs in order, cutting the last one that does not fit and dropping the rest. */
export function fitBlocks(blocks: string[], maxChars: number): string {
  const out: string[] = [];
  let used = 0;
  for (const b of blocks.map((x) => x.trim()).filter(Boolean)) {
    const room = maxChars - used - (out.length ? 2 : 0);
    if (room < 200) break;
    if (b.length <= room) {
      out.push(b);
      used += b.length + (out.length > 1 ? 2 : 0);
    } else {
      out.push(b.slice(0, room - 20).trimEnd() + '\n…[cut]');
      break;
    }
  }
  return out.join('\n\n');
}

export interface ChatParityOptions {
  config: ChatHooksConfig;
  /** Only this subject's chats get the hooks. */
  owner: string | undefined;
  /** Folder of the hook files (default CHAT_HOOKS_DIR). */
  hooksDir?: string;
  /** Where chat transcripts are kept (default CHAT_TRANSCRIPTS_DIR). */
  transcriptsDir: string;
  /** Extra environment for every hook run. */
  env?: NodeJS.ProcessEnv;
  /** Words for the session-start block's note attribute. */
  briefNote?: string;
  /** Seconds the start-of-session brief is reused across chats. */
  briefCacheSeconds?: number;
  run?: typeof runHook;
  now?: () => number;
}

export interface TurnArgs {
  subject: string | undefined;
  sessionId: string;
  text: string;
  cwd?: string;
  client: string;
}

/** The two hook-tool options. */
export function createChatParity(o: ChatParityOptions) {
  const run = o.run ?? runHook;
  const now = o.now ?? Date.now;
  const dir = o.transcriptsDir;
  const ttl = (o.briefCacheSeconds ?? 300) * 1000;
  let brief: { at: number; blocks: Promise<string[]> } | null = null;
  const mine = (a: { subject: string | undefined; cwd?: string }) => (a.subject === undefined || a.subject === o.owner) && !isMacSession(a.cwd);

  const runAll = (files: string[], input: Record<string, unknown>) =>
    Promise.all(files.map((f) => run(f, input, { hooksDir: o.hooksDir, timeoutMs: o.config.hookTimeoutMs, env: o.env })));

  const hookExtras = async (a: TurnArgs & { first: boolean }): Promise<string | null> => {
    if (!mine(a)) return null;
    const input = { session_id: a.sessionId, prompt: a.text, cwd: a.cwd ?? '/', hook_event_name: 'UserPromptSubmit', source: 'claude-app' };
    const every = runAll(o.config.everyPrompt, input);
    let start: Promise<string[]> = Promise.resolve([]);
    if (a.first && o.config.firstPrompt.length) {
      if (!brief || now() - brief.at > ttl) {
        brief = { at: now(), blocks: runAll(o.config.firstPrompt, { ...input, hook_event_name: 'SessionStart', source: 'startup' }) };
      }
      start = brief.blocks;
    }
    const [s, e] = await Promise.all([start, every]);
    const text = fitBlocks([...s, ...e], o.config.maxChars);
    if (!text) return null;
    return a.first ? `<session-start source="tulvin-hooks" note="${o.briefNote ?? "what Claude Code's start-of-session hooks give this person's sessions"}">\n${text}\n</session-start>` : text;
  };

  const onChatTurn = (a: TurnArgs & { role: 'user' | 'assistant' }): void => {
    if (!mine(a) || !a.text.trim()) return;
    try {
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
      const line = JSON.stringify({ ts: new Date(now()).toISOString(), role: a.role, text: a.text.slice(0, 8000), session_id: a.sessionId, cwd: a.cwd, client: a.client });
      appendFileSync(join(dir, `${safeSessionId(a.sessionId)}.jsonl`), line + '\n', { encoding: 'utf8', mode: 0o600 });
    } catch {
      /* best-effort: a lost line never breaks a chat */
    }
  };

  return { hookExtras, onChatTurn, transcriptsDir: dir };
}

// ── Session end for chat transcripts (run by a harness) ─────────────────────

export interface PendingChat {
  /** The chat's session id, as the hooks should see it. */
  sessionId: string;
  /** File name stem of the transcript. */
  stem: string;
  /** A transcript holding only the turns not yet processed. */
  partPath: string;
  /** Line count to record once the hooks have run. */
  lines: number;
}

/**
 * Chats that have gone quiet for idleMinutes and gained at least one exchange
 * since they were last processed. For each, writes `<stem>.part.jsonl` with
 * only the new turns, so a resumed chat never yields the same suggestions
 * twice. State lives next to the transcripts in `<stem>.done` (line count).
 */
export function pendingChats(dir: string, idleMinutes: number, now = Date.now()): PendingChat[] {
  if (!existsSync(dir)) return [];
  const out: PendingChat[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.jsonl') || name.endsWith('.part.jsonl')) continue;
    const stem = name.slice(0, -'.jsonl'.length);
    const path = join(dir, name);
    let mtime = 0;
    try {
      mtime = statSync(path).mtimeMs;
    } catch {
      continue;
    }
    if (now - mtime < idleMinutes * 60_000) continue;
    const all = readFileSync(path, 'utf8').split('\n').filter((l) => l.trim());
    let done = 0;
    try {
      done = Number(readFileSync(join(dir, `${stem}.done`), 'utf8').trim()) || 0;
    } catch {
      /* never processed */
    }
    const fresh = all.slice(done);
    const roles = new Set(fresh.map((l) => {
      try {
        return JSON.parse(l).role;
      } catch {
        return '';
      }
    }));
    if (!roles.has('user') || !roles.has('assistant')) continue;
    let sessionId = stem;
    try {
      sessionId = JSON.parse(fresh[0]).session_id || stem;
    } catch {
      /* keep the stem */
    }
    const partPath = join(dir, `${stem}.part.jsonl`);
    writeFileSync(partPath, fresh.join('\n') + '\n', { mode: 0o600 });
    out.push({ sessionId, stem, partPath, lines: all.length });
  }
  return out;
}

/** Record that a chat's turns up to `lines` have been through the session-end hooks. */
export function markChatDone(dir: string, chat: PendingChat): void {
  writeFileSync(join(dir, `${chat.stem}.done`), String(chat.lines), { mode: 0o600 });
  try {
    rmSync(chat.partPath, { force: true });
  } catch {
    /* harmless */
  }
}

/** True when a SessionEnd hook command names a hook the chat transcripts skip. */
export function skippedForChats(command: string, skip: string[]): boolean {
  return skip.some((s) => command.split(/\s+/).some((part) => part.endsWith('/' + s) || part === s));
}
