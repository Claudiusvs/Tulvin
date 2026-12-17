/**
 * inbox.ts — the handoff contract between the interactive and autonomous harnesses.
 *
 * An interactive session (Claude Code, the Claude apps through a skill) hands
 * slow or high-volume work to the background by writing one Markdown file into
 * an inbox folder. The autonomous harness's inbox-poll station picks queued
 * requests up, runs them, writes the outcome as a finding, and updates the
 * request's status. The interactive side reads the outcome back with the
 * background-report skill.
 *
 * ## Folder
 *
 *   <inboxDir>/<YYYYMMDD-HHMMSS>-<slug>.md   one request per file
 *   <inboxDir>/.<name>.lock                  transient claim lock (poller only)
 *
 * Files whose names start with `.` are never requests.
 *
 * ## File format
 *
 * ```markdown
 * ---
 * request_id: req-20261216-091500-3f2a
 * title: Summarise this week's open issues
 * status: queued
 * priority: normal
 * task: default
 * requested_by: interactive
 * created_at: 2026-12-16T09:15:00.000Z
 * updated_at: 2026-12-16T09:15:00.000Z
 * deadline: 2026-12-17T07:00:00.000Z
 * attempts: 0
 * ---
 *
 * # Summarise this week's open issues
 *
 * Everything the background worker needs. It has no access to the
 * interactive conversation, so the request must be self-contained.
 * ```
 *
 * Fields the poller adds: `started_at`, `finished_at`, `result` (the finding's
 * file name), `error`. Fields the reader adds: `acknowledged_at`.
 *
 * ## Statuses
 *
 *   queued ──► in_progress ──► done
 *     │            │      └──► failed ──► queued   (manual retry)
 *     │            └──► queued                    (stale claim recovered)
 *     ├──► failed                                (deadline passed, no handler)
 *     └──► cancelled
 *
 * `done` and `cancelled` are terminal. Every transition rewrites the file
 * atomically (temp file + rename) and stamps `updated_at`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import { parseFrontmatter, serializeFrontmatter } from './frontmatter.js';

// ─── types ────────────────────────────────────────────────────────────────────

export const INBOX_STATUSES = ['queued', 'in_progress', 'done', 'failed', 'cancelled'] as const;
export type InboxStatus = (typeof INBOX_STATUSES)[number];

export const INBOX_PRIORITIES = ['low', 'normal', 'high'] as const;
export type InboxPriority = (typeof INBOX_PRIORITIES)[number];

/** Allowed status transitions. */
export const INBOX_TRANSITIONS: Record<InboxStatus, readonly InboxStatus[]> = {
  queued: ['in_progress', 'failed', 'cancelled'],
  in_progress: ['done', 'failed', 'queued'],
  failed: ['queued'],
  done: [],
  cancelled: [],
};

/** A request as read from disk. */
export interface InboxRequest {
  /** Absolute path of the request file. */
  file: string;
  request_id: string;
  title: string;
  status: InboxStatus;
  priority: InboxPriority;
  /** Handler name the poller dispatches on. `default` when unspecified. */
  task: string;
  requested_by: string;
  created_at: string;
  updated_at: string;
  deadline?: string;
  attempts: number;
  started_at?: string;
  finished_at?: string;
  /** File name of the finding that holds the outcome. */
  result?: string;
  error?: string;
  acknowledged_at?: string;
  /** Markdown body: the task description. */
  body: string;
  /** Any other frontmatter fields, preserved on rewrite. */
  extra: Record<string, string>;
}

/** Input for createRequest(). */
export interface NewInboxRequest {
  title: string;
  /** Self-contained task description (Markdown). */
  description: string;
  priority?: InboxPriority;
  task?: string;
  requested_by?: string;
  /** ISO timestamp after which the request should not start. */
  deadline?: string;
}

const KNOWN_FIELDS = new Set([
  'request_id', 'title', 'status', 'priority', 'task', 'requested_by', 'created_at',
  'updated_at', 'deadline', 'attempts', 'started_at', 'finished_at', 'result', 'error',
  'acknowledged_at',
]);

// ─── helpers ──────────────────────────────────────────────────────────────────

/** Lower-case, dash-separated slug of at most 60 chars. */
export function slugify(s: string): string {
  const slug = s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return slug.replace(/-+$/, '') || 'request';
}

function compactStamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
}

function atomicWrite(file: string, content: string): void {
  const tmp = path.join(path.dirname(file), `.tmp-${path.basename(file)}-${randomBytes(3).toString('hex')}`);
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

function isStatus(s: string | undefined): s is InboxStatus {
  return !!s && (INBOX_STATUSES as readonly string[]).includes(s);
}

function isPriority(s: string | undefined): s is InboxPriority {
  return !!s && (INBOX_PRIORITIES as readonly string[]).includes(s);
}

/** Serialise a request back to its Markdown form. */
export function serializeRequest(req: Omit<InboxRequest, 'file'>): string {
  return serializeFrontmatter(
    {
      request_id: req.request_id,
      title: req.title,
      status: req.status,
      priority: req.priority,
      task: req.task,
      requested_by: req.requested_by,
      created_at: req.created_at,
      updated_at: req.updated_at,
      deadline: req.deadline,
      attempts: req.attempts,
      started_at: req.started_at,
      finished_at: req.finished_at,
      result: req.result,
      error: req.error,
      acknowledged_at: req.acknowledged_at,
      ...req.extra,
    },
    req.body,
  );
}

/**
 * Parse request file content. Returns null (with a reason) when the file
 * does not satisfy the contract.
 */
export function parseRequest(
  file: string,
  content: string,
): { request: InboxRequest } | { error: string } {
  const doc = parseFrontmatter(content);
  if (!doc) return { error: 'missing frontmatter' };
  const d = doc.data;
  if (!d.request_id) return { error: 'missing request_id' };
  if (!d.title) return { error: 'missing title' };
  if (!isStatus(d.status)) return { error: `invalid status: ${d.status ?? '(none)'}` };
  const extra: Record<string, string> = {};
  for (const [k, v] of Object.entries(d)) if (!KNOWN_FIELDS.has(k)) extra[k] = v;
  return {
    request: {
      file,
      request_id: d.request_id,
      title: d.title,
      status: d.status,
      priority: isPriority(d.priority) ? d.priority : 'normal',
      task: d.task || 'default',
      requested_by: d.requested_by || 'interactive',
      created_at: d.created_at || '',
      updated_at: d.updated_at || d.created_at || '',
      deadline: d.deadline || undefined,
      attempts: Number.parseInt(d.attempts ?? '0', 10) || 0,
      started_at: d.started_at || undefined,
      finished_at: d.finished_at || undefined,
      result: d.result || undefined,
      error: d.error || undefined,
      acknowledged_at: d.acknowledged_at || undefined,
      body: doc.body,
      extra,
    },
  };
}

// ─── API ──────────────────────────────────────────────────────────────────────

/** Write a new queued request into the inbox. Creates the folder if needed. */
export function createRequest(inboxDir: string, input: NewInboxRequest, now: Date = new Date()): InboxRequest {
  if (!input.title?.trim()) throw new Error('title is required');
  if (!input.description?.trim()) throw new Error('description is required');
  if (input.priority && !isPriority(input.priority)) throw new Error(`invalid priority: ${input.priority}`);
  if (input.deadline && Number.isNaN(Date.parse(input.deadline))) {
    throw new Error(`invalid deadline (want ISO 8601): ${input.deadline}`);
  }
  fs.mkdirSync(inboxDir, { recursive: true });

  const stamp = compactStamp(now);
  const iso = now.toISOString();
  const title = input.title.replace(/\r?\n/g, ' ').trim();
  let file = path.join(inboxDir, `${stamp}-${slugify(title)}.md`);
  for (let n = 2; fs.existsSync(file); n++) {
    file = path.join(inboxDir, `${stamp}-${slugify(title)}-${n}.md`);
  }
  const req: InboxRequest = {
    file,
    request_id: `req-${stamp}-${randomBytes(2).toString('hex')}`,
    title,
    status: 'queued',
    priority: input.priority ?? 'normal',
    task: input.task?.trim() || 'default',
    requested_by: input.requested_by?.trim() || 'interactive',
    created_at: iso,
    updated_at: iso,
    deadline: input.deadline ? new Date(input.deadline).toISOString() : undefined,
    attempts: 0,
    body: `# ${title}\n\n${input.description.trim()}\n`,
    extra: {},
  };
  atomicWrite(file, serializeRequest(req));
  return req;
}

/** Read one request file. Throws when the file breaks the contract. */
export function readRequest(file: string): InboxRequest {
  const parsed = parseRequest(file, fs.readFileSync(file, 'utf8'));
  if ('error' in parsed) throw new Error(`${path.basename(file)}: ${parsed.error}`);
  return parsed.request;
}

export interface ListRequestsOptions {
  status?: InboxStatus | InboxStatus[];
  /** Called for each file that breaks the contract (default: ignored). */
  onInvalid?: (file: string, reason: string) => void;
}

/** List requests in the inbox, oldest first. Missing folder → empty list. */
export function listRequests(inboxDir: string, opts: ListRequestsOptions = {}): InboxRequest[] {
  if (!fs.existsSync(inboxDir)) return [];
  const want = opts.status === undefined ? null : new Set(Array.isArray(opts.status) ? opts.status : [opts.status]);
  const out: InboxRequest[] = [];
  for (const name of fs.readdirSync(inboxDir).sort()) {
    if (!name.endsWith('.md') || name.startsWith('.')) continue;
    const file = path.join(inboxDir, name);
    if (!fs.statSync(file).isFile()) continue;
    const parsed = parseRequest(file, fs.readFileSync(file, 'utf8'));
    if ('error' in parsed) {
      opts.onInvalid?.(file, parsed.error);
      continue;
    }
    if (want && !want.has(parsed.request.status)) continue;
    out.push(parsed.request);
  }
  return out;
}

/** Find a request by request_id (or by file name). */
export function findRequest(inboxDir: string, idOrFile: string): InboxRequest | undefined {
  return listRequests(inboxDir).find(
    r => r.request_id === idOrFile || path.basename(r.file) === idOrFile || path.basename(r.file, '.md') === idOrFile,
  );
}

/** True when `from → to` is allowed by the contract. */
export function canTransition(from: InboxStatus, to: InboxStatus): boolean {
  return INBOX_TRANSITIONS[from].includes(to);
}

/**
 * Move a request to a new status, re-reading the file first so a concurrent
 * edit (e.g. a user cancelling) is respected. Throws on an illegal transition.
 */
export function transitionRequest(
  file: string,
  to: InboxStatus,
  patch: Partial<Pick<InboxRequest, 'attempts' | 'started_at' | 'finished_at' | 'result' | 'error'>> = {},
  now: Date = new Date(),
): InboxRequest {
  const current = readRequest(file);
  if (!canTransition(current.status, to)) {
    throw new Error(`illegal transition ${current.status} → ${to} for ${current.request_id}`);
  }
  const next: InboxRequest = { ...current, ...patch, status: to, updated_at: now.toISOString() };
  if (to === 'queued') {
    next.error = patch.error;
    next.started_at = undefined;
    next.finished_at = undefined;
  }
  atomicWrite(file, serializeRequest(next));
  return next;
}

/** Mark a finished request as read by the interactive side. */
export function acknowledgeRequest(file: string, now: Date = new Date()): InboxRequest {
  const current = readRequest(file);
  const next: InboxRequest = { ...current, acknowledged_at: now.toISOString() };
  atomicWrite(file, serializeRequest(next));
  return next;
}

/**
 * Take an exclusive claim on a queued request: creates `.<name>.lock` with
 * O_EXCL, re-reads the status, and moves it to in_progress. Returns null when
 * another poller holds the lock or the request is no longer queued. Release
 * with releaseClaim() once the request reaches a final status.
 */
export function claimRequest(file: string, now: Date = new Date()): InboxRequest | null {
  const lock = lockPath(file);
  let fd: number;
  try {
    fd = fs.openSync(lock, 'wx');
  } catch {
    return null;
  }
  fs.writeSync(fd, `${process.pid} ${now.toISOString()}\n`);
  fs.closeSync(fd);
  try {
    const current = readRequest(file);
    if (current.status !== 'queued') {
      releaseClaim(file);
      return null;
    }
    return transitionRequest(file, 'in_progress', {
      attempts: current.attempts + 1,
      started_at: now.toISOString(),
      error: undefined,
    }, now);
  } catch (err) {
    releaseClaim(file);
    throw err;
  }
}

/** Remove a claim lock (no-op when absent). */
export function releaseClaim(file: string): void {
  try { fs.unlinkSync(lockPath(file)); } catch { /* absent */ }
}

function lockPath(file: string): string {
  return path.join(path.dirname(file), `.${path.basename(file)}.lock`);
}

/** Sort key: high priority first, then oldest first. */
export function compareRequests(a: InboxRequest, b: InboxRequest): number {
  const rank: Record<InboxPriority, number> = { high: 0, normal: 1, low: 2 };
  return rank[a.priority] - rank[b.priority] || a.created_at.localeCompare(b.created_at);
}
