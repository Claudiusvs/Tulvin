/**
 * gate.ts — the approval gate. Every proposal the loops draft (new skills,
 * skill repairs, repeated-mistake repairs) carries `status: pending` and
 * changes nothing until the person sets it to approved or rejected. This lists
 * what is waiting; the weekly report and the connector show it.
 */

import { join } from 'node:path';
import type { LoopsConfig } from '../config';
import { mdFiles, readOr, statusOf } from './util';

export interface PendingDecision {
  kind: 'new-skill' | 'repair';
  file: string;
  title: string;
}

export function pendingDecisions(cfg: LoopsConfig): PendingDecision[] {
  const out: PendingDecision[] = [];
  for (const [dir, kind] of [
    [cfg.proposalsDir, 'new-skill'],
    [cfg.repairsDir, 'repair'],
  ] as const) {
    for (const f of mdFiles(dir)) {
      const text = readOr(join(dir, f));
      if (statusOf(text) !== 'pending') continue;
      out.push({ kind, file: join(dir, f), title: text.match(/^# (.+)$/m)?.[1] ?? f });
    }
  }
  return out;
}
