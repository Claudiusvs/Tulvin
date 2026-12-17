/**
 * skill-autogen — daily. Counts the three-call sequences retros flagged as
 * repeating ("**Potential Skills:**"); a sequence seen in 5 or more batches
 * gets a new-skill proposal. Proposals are drafts that wait for the person.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LoopsConfig } from '../config';
import { exists, mdFiles, readOr, slug } from './util';

export const REPEAT_THRESHOLD = 5;

export function countSequences(retroTexts: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const t of retroTexts) {
    for (const m of t.matchAll(/\*\*Potential Skills:\*\*\n- (.+)/g)) {
      if (/No repeating/.test(m[1])) continue;
      for (const seq of m[1].split(', ').map((s) => s.trim()).filter(Boolean)) counts.set(seq, (counts.get(seq) ?? 0) + 1);
    }
  }
  return counts;
}

export function runSkillAutogen(cfg: LoopsConfig, now: Date = new Date()): string[] {
  const texts = mdFiles(cfg.retrosDir).map((f) => readOr(join(cfg.retrosDir, f)));
  const written: string[] = [];
  for (const [seq, n] of countSequences(texts)) {
    if (n < REPEAT_THRESHOLD) continue;
    const path = join(cfg.proposalsDir, `${slug(seq)}.md`);
    if (exists(path)) continue;
    mkdirSync(cfg.proposalsDir, { recursive: true });
    writeFileSync(
      path,
      `---
kind: skill-proposal
pattern: "${seq.replace(/"/g, "'")}"
repetitions: ${n}
proposed_at: ${now.toISOString()}
status: pending
---

# New-skill proposal: ${seq}

This sequence of tool calls repeated in ${n} retrospective batches. A skill could do it in one step.

## To decide
- Is this one task worth naming? If so, write the skill (name, when to use, steps).
- Then set \`status: approved\` (or \`rejected\`) above.

Nothing is created until you do.
`,
    );
    written.push(path);
  }
  return written;
}
