/**
 * mirror — Sunday. The principal mirror: what the system currently believes
 * about the person, so they can correct it. Built from their Soma (the first
 * lines of each identity file), the skills they actually use, and the
 * corrections they made. Deterministic; the dialectic is the person reading it
 * and fixing their Soma where it is wrong.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { LoopsConfig } from '../config';
import { readSkillUse } from '../skill-use';
import { groupMistakes } from './mistake-escalation';
import { DAY_MS, mdFiles, readOr } from './util';

function gist(text: string, n = 4): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('---') && !/^\w+:\s/.test(l))
    .slice(0, n)
    .map((l) => (l.length > 200 ? l.slice(0, 199) + '…' : l));
}

export function buildMirror(cfg: LoopsConfig, now: Date): string {
  const lines: string[] = ['# As seen by the system', '', `*Generated: ${now.toISOString()}*`, '', 'Read this, note what is wrong, and correct it in your Soma. The next mirror will reflect the change.', ''];
  const soma = cfg.somaDir ? mdFiles(cfg.somaDir) : [];
  lines.push('## What your identity files say (first lines)', '');
  if (!soma.length) lines.push('_No Soma folder configured._', '');
  for (const f of soma) {
    const g = gist(readOr(join(cfg.somaDir!, f)));
    if (!g.length) continue;
    lines.push(`### ${f.replace(/\.md$/, '')}`, ...g.map((l) => (l.startsWith('-') ? l : `- ${l}`)), '');
  }
  const since = now.getTime() - 30 * DAY_MS;
  const uses = readSkillUse(readOr(cfg.skillLog)).filter((u) => Date.parse(u.timestamp) >= since);
  const by = new Map<string, number>();
  for (const u of uses) by.set(u.skill, (by.get(u.skill) ?? 0) + 1);
  lines.push('## What you actually use (last 30 days)', '');
  lines.push(...(by.size ? [...by].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => `- ${k}: ${v} use(s)`) : ['_No skill use recorded._']), '');
  const groups = groupMistakes(readOr(cfg.mistakesFile)).filter((g) => g.count >= 2);
  lines.push('## Where you keep correcting the assistant', '');
  lines.push(...(groups.length ? groups.slice(0, 8).map((g) => `- ${g.signature}: ${g.count}x`) : ['_No repeated corrections._']), '');
  return lines.join('\n');
}

export function runMirror(cfg: LoopsConfig, now: Date = new Date()): string {
  mkdirSync(dirname(cfg.mirrorFile), { recursive: true });
  writeFileSync(cfg.mirrorFile, buildMirror(cfg, now));
  return cfg.mirrorFile;
}
