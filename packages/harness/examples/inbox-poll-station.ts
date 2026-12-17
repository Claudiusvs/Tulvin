/**
 * inbox-poll-station.ts — Starter station: run work handed off by an interactive session.
 *
 * Reads the inbox folder (contract: ../inbox.ts), picks up queued requests in
 * priority order, dispatches each to a handler chosen by its `task` field, and
 * writes the outcome as a finding that carries the request's `request_id`.
 * Every outcome is visible: done → RESOLVED finding, failure → ERROR finding,
 * missed deadline / no handler → WARNING finding. Nothing is dropped silently.
 *
 * Also recovers requests left `in_progress` by a crashed run: back to
 * `queued` while attempts remain, otherwise `failed` with a finding.
 *
 * Configuration via options or environment variables:
 *   HARNESS_INBOX_DIR        inbox folder (required)
 *   HARNESS_INBOX_COMMAND    optional command for the `default` handler, run
 *                            through createCommandHandler (e.g. `claude -p`);
 *                            parsed as whitespace-separated argv, no shell
 *
 * Usage:
 * ```ts
 * scheduler.registerIntervalTask('inbox-poll', 10, () =>
 *   runInboxPollStation({
 *     inboxDir, store,
 *     handlers: { default: createCommandHandler({ command: ['claude', '-p'] }) },
 *   }),
 * );
 * ```
 */

import { spawn } from 'node:child_process';
import * as path from 'node:path';
import type { FindingStoreHandle } from '../finding-store.js';
import {
  claimRequest,
  compareRequests,
  listRequests,
  releaseClaim,
  transitionRequest,
  type InboxRequest,
} from '../inbox.js';

// ─── handler types ────────────────────────────────────────────────────────────

/** What a handler returns on success. */
export interface InboxHandlerResult {
  /** Markdown body for the result finding. */
  body: string;
  /** Finding confidence (default: medium). */
  confidence?: 'low' | 'medium' | 'high';
}

/** Runs one request. Throw to fail it. Honour `signal` to stop on timeout. */
export type InboxHandler = (
  request: InboxRequest,
  ctx: { signal: AbortSignal },
) => Promise<InboxHandlerResult>;

export interface InboxPollOptions {
  /** Inbox folder. Default: HARNESS_INBOX_DIR. */
  inboxDir?: string;
  /** Where outcomes are written (staging; the store's flush promotes them). */
  store: FindingStoreHandle;
  /** Handlers by task name. `default` also serves requests whose task is unknown only if `fallbackToDefault`. */
  handlers: Record<string, InboxHandler>;
  /** Route requests with an unregistered task to the `default` handler (default: false → WARNING + failed). */
  fallbackToDefault?: boolean;
  /** Most requests started per run (default: 3). */
  maxPerRun?: number;
  /** Wall-clock limit per request (default: 30 min). */
  timeoutMs?: number;
  /** An in_progress request older than this is treated as abandoned (default: 120 min). */
  staleAfterMinutes?: number;
  /** Attempts before a recovered request is failed instead of requeued (default: 2). */
  maxAttempts?: number;
  /** Clock override for tests. */
  now?: () => Date;
  log?: (msg: string) => void;
}

export interface InboxPollResult {
  started: number;
  done: number;
  failed: number;
  expired: number;
  unhandled: number;
  recovered: number;
  invalid: number;
}

// ─── station ──────────────────────────────────────────────────────────────────

/** Run one poll cycle. */
export async function runInboxPollStation(opts: InboxPollOptions): Promise<InboxPollResult> {
  const {
    inboxDir = process.env.HARNESS_INBOX_DIR ?? '',
    store,
    handlers,
    fallbackToDefault = false,
    maxPerRun = 3,
    timeoutMs = 30 * 60 * 1000,
    staleAfterMinutes = 120,
    maxAttempts = 2,
    now = () => new Date(),
    log = (m: string) => console.error(`[inbox-poll] ${m}`),
  } = opts;

  const result: InboxPollResult = { started: 0, done: 0, failed: 0, expired: 0, unhandled: 0, recovered: 0, invalid: 0 };
  if (!inboxDir) {
    log('WARN: inboxDir is required (set HARNESS_INBOX_DIR)');
    return result;
  }

  const outcome = (req: InboxRequest, category: string, confidence: string, body: string): string =>
    store.write({
      slug: `inbox-${req.request_id}`,
      frontmatter: {
        category,
        source: 'inbox-poll',
        confidence: confidence as 'low' | 'medium' | 'high',
        request_id: req.request_id,
        title: req.title,
        requested_by: req.requested_by,
      },
      body,
    });

  // 1. Recover abandoned claims.
  const staleMs = staleAfterMinutes * 60 * 1000;
  for (const req of listRequests(inboxDir, { status: 'in_progress' })) {
    const started = Date.parse(req.started_at ?? req.updated_at);
    if (Number.isNaN(started) || now().getTime() - started < staleMs) continue;
    releaseClaim(req.file);
    result.recovered++;
    if (req.attempts < maxAttempts) {
      transitionRequest(req.file, 'queued', { error: `requeued after an abandoned run (attempt ${req.attempts})` }, now());
      log(`requeued abandoned ${req.request_id}`);
    } else {
      const error = `abandoned after ${req.attempts} attempt(s)`;
      const finding = outcome(req, 'ERROR', 'high',
        `# Background request failed: ${req.title}\n\n` +
        `- Request: ${req.request_id}\n- Reason: ${error}\n\n` +
        `The run stopped without finishing (process restart or crash). Set its status back to \`queued\` to retry.\n`);
      transitionRequest(req.file, 'failed', { error, result: finding, finished_at: now().toISOString() }, now());
      result.failed++;
      log(`failed abandoned ${req.request_id}`);
    }
  }

  // 2. Pick up queued work.
  const queued = listRequests(inboxDir, {
    status: 'queued',
    onInvalid: (file, reason) => {
      result.invalid++;
      log(`WARN: skipping ${path.basename(file)}: ${reason}`);
    },
  }).sort(compareRequests);

  for (const req of queued) {
    if (result.started >= maxPerRun) break;

    if (req.deadline && Date.parse(req.deadline) < now().getTime()) {
      const error = `deadline ${req.deadline} passed before the request started`;
      const finding = outcome(req, 'WARNING', 'high',
        `# Background request expired: ${req.title}\n\n- Request: ${req.request_id}\n- Reason: ${error}\n`);
      transitionRequest(req.file, 'failed', { error, result: finding, finished_at: now().toISOString() }, now());
      result.expired++;
      log(`expired ${req.request_id}`);
      continue;
    }

    const handler = handlers[req.task] ?? (fallbackToDefault ? handlers.default : undefined);
    if (!handler) {
      const known = Object.keys(handlers).join(', ') || '(none)';
      const error = `no handler for task "${req.task}" (registered: ${known})`;
      const finding = outcome(req, 'WARNING', 'high',
        `# Background request not run: ${req.title}\n\n- Request: ${req.request_id}\n- Reason: ${error}\n`);
      transitionRequest(req.file, 'failed', { error, result: finding, finished_at: now().toISOString() }, now());
      result.unhandled++;
      log(`WARN: ${error} for ${req.request_id}`);
      continue;
    }

    const claimed = claimRequest(req.file, now());
    if (!claimed) continue;
    result.started++;
    log(`running ${claimed.request_id} (task ${claimed.task}, attempt ${claimed.attempts})`);

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const res = await Promise.race([
        handler(claimed, { signal: controller.signal }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`timed out after ${Math.round(timeoutMs / 1000)}s`));
            controller.abort();
          }, timeoutMs);
        }),
      ]);
      const finding = outcome(claimed, 'RESOLVED', res.confidence ?? 'medium',
        `# Background result: ${claimed.title}\n\n- Request: ${claimed.request_id}\n\n${res.body.trim()}\n`);
      transitionRequest(req.file, 'done', { result: finding, finished_at: now().toISOString() }, now());
      result.done++;
      log(`done ${claimed.request_id} → ${finding}`);
    } catch (err) {
      const error = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').slice(0, 300);
      const finding = outcome(claimed, 'ERROR', 'high',
        `# Background request failed: ${claimed.title}\n\n- Request: ${claimed.request_id}\n- Error: ${error}\n\n` +
        `Set the request's status back to \`queued\` to retry.\n`);
      try {
        transitionRequest(req.file, 'failed', { error, result: finding, finished_at: now().toISOString() }, now());
      } catch (e) {
        log(`WARN: could not mark ${claimed.request_id} failed: ${e instanceof Error ? e.message : e}`);
      }
      result.failed++;
      log(`failed ${claimed.request_id}: ${error}`);
    } finally {
      if (timer) clearTimeout(timer);
      releaseClaim(req.file);
    }
  }

  return result;
}

// ─── command handler ──────────────────────────────────────────────────────────

export interface CommandHandlerOptions {
  /** argv, e.g. ['claude', '-p'] or ['bun', 'my-worker.ts']. No shell. */
  command: string[];
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** Cap on captured stdout (default: 200 kB). */
  maxOutputBytes?: number;
}

/**
 * A handler that runs a command, writes the request (title + body) to its
 * stdin, and returns its stdout as the result body. Non-zero exit → failure
 * with the tail of stderr.
 */
export function createCommandHandler(opts: CommandHandlerOptions): InboxHandler {
  const { command, cwd, env, maxOutputBytes = 200_000 } = opts;
  if (command.length === 0) throw new Error('command must not be empty');
  return (request, { signal }) =>
    new Promise<InboxHandlerResult>((resolve, reject) => {
      const child = spawn(command[0], command.slice(1), {
        cwd,
        env: { ...process.env, ...env, HARNESS_REQUEST_ID: request.request_id },
        stdio: ['pipe', 'pipe', 'pipe'],
        signal,
      });
      let out = '';
      let errTail = '';
      child.stdout.on('data', (b: Buffer) => { if (out.length < maxOutputBytes) out += b.toString('utf8'); });
      child.stderr.on('data', (b: Buffer) => { errTail = (errTail + b.toString('utf8')).slice(-2000); });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve({ body: out.slice(0, maxOutputBytes) || '_(no output)_' });
        else reject(new Error(`${command[0]} exited ${code}: ${errTail.trim().split('\n').slice(-3).join(' ')}`));
      });
      child.stdin.on('error', () => { /* child closed stdin early */ });
      child.stdin.end(`${request.body.trim()}\n`);
    });
}
