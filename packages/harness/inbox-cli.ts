#!/usr/bin/env bun
/**
 * inbox-cli.ts — the interactive side of the handoff inbox (contract: inbox.ts).
 *
 * Used by the handoff-to-background and background-report skills, and by hand.
 *
 *   bun packages/harness/inbox-cli.ts add --title "..." [--task default] [--priority normal]
 *                                         [--deadline ISO] [--by interactive] [--description "..."]
 *                                         (description from stdin when --description is absent)
 *   bun packages/harness/inbox-cli.ts list [--status queued|in_progress|done|failed|cancelled] [--unread]
 *   bun packages/harness/inbox-cli.ts show <request_id>    request + its result finding
 *   bun packages/harness/inbox-cli.ts ack <request_id>     mark a finished request as read
 *   bun packages/harness/inbox-cli.ts cancel <request_id>  queued → cancelled
 *   bun packages/harness/inbox-cli.ts retry <request_id>   failed → queued
 *
 * Folders: --inbox or HARNESS_INBOX_DIR; result findings are looked up in
 * --findings / HARNESS_FINDINGS_DIR, then HARNESS_STAGING_DIR.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  INBOX_STATUSES,
  acknowledgeRequest,
  createRequest,
  findRequest,
  listRequests,
  transitionRequest,
  type InboxPriority,
  type InboxStatus,
} from './inbox.js';

export interface CliIO {
  out: (s: string) => void;
  err: (s: string) => void;
  stdin: () => string;
}

function parseArgs(argv: string[]): { pos: string[]; flags: Record<string, string | true> } {
  const pos: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i++; } else flags[key] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

const str = (v: string | true | undefined): string | undefined => (typeof v === 'string' ? v : undefined);

/** Run the CLI; returns an exit code. */
export function main(argv: string[], env: Record<string, string | undefined> = process.env, io?: Partial<CliIO>): number {
  const out = io?.out ?? ((s: string) => console.log(s));
  const err = io?.err ?? ((s: string) => console.error(s));
  const stdin = io?.stdin ?? (() => fs.readFileSync(0, 'utf8'));
  const { pos, flags } = parseArgs(argv);
  const cmd = pos[0];
  const inboxDir = str(flags.inbox) ?? env.HARNESS_INBOX_DIR;
  if (!cmd || cmd === 'help' || flags.help) {
    out('usage: inbox-cli.ts <add|list|show|ack|cancel|retry> [options]  (see file header)');
    return cmd ? 0 : 2;
  }
  if (!inboxDir) {
    err('inbox folder unknown: pass --inbox or set HARNESS_INBOX_DIR');
    return 2;
  }

  const need = (): ReturnType<typeof findRequest> => {
    const id = pos[1];
    if (!id) { err(`${cmd}: request_id required`); return undefined; }
    const r = findRequest(inboxDir, id);
    if (!r) err(`${cmd}: no request ${id} in ${inboxDir}`);
    return r;
  };

  try {
    switch (cmd) {
      case 'add': {
        const title = str(flags.title);
        if (!title) { err('add: --title required'); return 2; }
        const description = str(flags.description) ?? stdin();
        const req = createRequest(inboxDir, {
          title,
          description,
          task: str(flags.task),
          priority: str(flags.priority) as InboxPriority | undefined,
          deadline: str(flags.deadline),
          requested_by: str(flags.by),
        });
        out(`${req.request_id}\t${req.file}`);
        return 0;
      }
      case 'list': {
        const status = str(flags.status);
        if (status && !(INBOX_STATUSES as readonly string[]).includes(status)) { err(`list: unknown status ${status}`); return 2; }
        let rows = listRequests(inboxDir, status ? { status: status as InboxStatus } : {});
        if (flags.unread) rows = rows.filter(r => (r.status === 'done' || r.status === 'failed') && !r.acknowledged_at);
        for (const r of rows) {
          out([r.request_id, r.status, r.priority, r.task, r.updated_at, r.title, r.result ?? r.error ?? ''].join('\t'));
        }
        return 0;
      }
      case 'show': {
        const r = need();
        if (!r) return 1;
        out(fs.readFileSync(r.file, 'utf8'));
        if (r.result) {
          const dirs = [str(flags.findings) ?? env.HARNESS_FINDINGS_DIR, env.HARNESS_STAGING_DIR, env.HARNESS_QUARANTINE_DIR]
            .filter((d): d is string => !!d);
          const hit = dirs.map(d => path.join(d, r.result!)).find(f => fs.existsSync(f));
          out(hit ? `\n----- result: ${hit} -----\n${fs.readFileSync(hit, 'utf8')}` : `\n(result ${r.result} not found in ${dirs.join(', ') || 'any configured folder'})`);
        }
        return 0;
      }
      case 'ack': {
        const r = need();
        if (!r) return 1;
        if (r.status !== 'done' && r.status !== 'failed') { err(`ack: ${r.request_id} is ${r.status}, not finished`); return 1; }
        acknowledgeRequest(r.file);
        out(`acknowledged ${r.request_id}`);
        return 0;
      }
      case 'cancel':
      case 'retry': {
        const r = need();
        if (!r) return 1;
        const to: InboxStatus = cmd === 'cancel' ? 'cancelled' : 'queued';
        transitionRequest(r.file, to);
        out(`${r.request_id}: ${r.status} → ${to}`);
        return 0;
      }
      default:
        err(`unknown command: ${cmd}`);
        return 2;
    }
  } catch (e) {
    err(`${cmd}: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
