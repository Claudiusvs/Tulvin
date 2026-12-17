/**
 * mistake-escalation — daily. Groups the mistakes ledger by signature
 * (auto-captured pattern, or the entry's normalised title):
 *   1 occurrence   logged
 *   2-4            watched  → listed in the watched-mistakes file
 *   5+             promoted → a repair proposal that waits for the person
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { LoopsConfig } from '../config';
import { exists, readOr, slug } from './util';

export interface MistakeGroup {
  signature: string;
  count: number;
  dates: string[];
  tier: 'logged' | 'watched' | 'promoted';
}

export function groupMistakes(ledger: string): MistakeGroup[] {
  const by = new Map<string, string[]>();
  for (const m of ledger.matchAll(/^## (\d{4}-\d{2}-\d{2}) · (.+)$/gm)) {
    const title = m[2].trim();
    const auto = title.match(/^Auto-captured correction: (.+)$/);
    const sig = auto ? auto[1].trim() : slug(title, 80);
    (by.get(sig) ?? by.set(sig, []).get(sig)!).push(m[1]);
  }
  return [...by]
    .map(([signature, dates]) => ({
      signature,
      count: dates.length,
      dates: dates.sort(),
      tier: (dates.length >= 5 ? 'promoted' : dates.length >= 2 ? 'watched' : 'logged') as MistakeGroup['tier'],
    }))
    .sort((a, b) => b.count - a.count);
}

export function runMistakeEscalation(cfg: LoopsConfig, now: Date = new Date()): { groups: MistakeGroup[]; promoted: string[] } {
  const groups = groupMistakes(readOr(cfg.mistakesFile));
  const watched = groups.filter((g) => g.tier !== 'logged');
  mkdirSync(dirname(cfg.watchedFile), { recursive: true });
  writeFileSync(
    cfg.watchedFile,
    [
      '# Watched mistakes',
      '',
      `*Updated ${now.toISOString()}. Patterns seen 2+ times; 5+ are promoted to a repair proposal.*`,
      '',
      ...(watched.length ? watched.map((g) => `- **${g.signature}**: ${g.count}x (${g.tier}; ${g.dates[0]} → ${g.dates[g.dates.length - 1]})`) : ['_None._']),
      '',
    ].join('\n'),
  );
  const promoted: string[] = [];
  for (const g of groups.filter((x) => x.tier === 'promoted')) {
    const path = join(cfg.repairsDir, `mistake-${slug(g.signature)}.md`);
    if (exists(path)) continue;
    mkdirSync(cfg.repairsDir, { recursive: true });
    writeFileSync(
      path,
      `---
kind: mistake-repair
signature: ${g.signature}
occurrences: ${g.count}
proposed_at: ${now.toISOString()}
status: pending
---

# Repeated mistake: ${g.signature}

Seen ${g.count} times (${g.dates.join(', ')}). Read those ledger entries and decide what should change: a skill, an instruction, or a check.

Set \`status: approved\` (or \`rejected\`) above once decided. Nothing changes until you do.
`,
    );
    promoted.push(path);
  }
  return { groups, promoted };
}
