/**
 * curator — Sunday, after the other weekly jobs. One read-only report on the
 * week's loops, opening with what needs the person's attention. An empty loop
 * is named as one: a loop that silently runs on no input is the failure this
 * report exists to catch.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LoopsConfig } from '../config';
import { readSkillUse } from '../skill-use';
import { pendingDecisions } from './gate';
import { DAY_MS, readOr, recentFiles } from './util';

export function buildReport(cfg: LoopsConfig, now: Date): string {
  const since = now.getTime() - 7 * DAY_MS;
  const date = now.toISOString().slice(0, 10);
  const retros = recentFiles(cfg.retrosDir, since);
  const uses = readSkillUse(readOr(cfg.skillLog)).filter((u) => Date.parse(u.timestamp) >= since);
  const surfaces = new Map<string, number>();
  const bySkill = new Map<string, [number, number]>();
  for (const u of uses) {
    surfaces.set(u.surface ?? 'unknown', (surfaces.get(u.surface ?? 'unknown') ?? 0) + 1);
    const v = bySkill.get(u.skill) ?? [0, 0];
    v[u.outcome === 'success' ? 0 : 1]++;
    bySkill.set(u.skill, v);
  }
  const lessons = [...readOr(cfg.mistakesFile).matchAll(/^## (\d{4}-\d{2}-\d{2}) · (.+)$/gm)]
    .filter((m) => Date.parse(m[1]) >= since - DAY_MS)
    .map((m) => `${m[1]} · ${m[2].trim()}`);
  const pending = pendingDecisions(cfg);
  const timeline = readOr(cfg.timelineFile).split(/^## (?=\d{4}-W\d{2})/m);
  const lastWeek = timeline.length > 1 ? timeline[timeline.length - 1].trim().split('\n').slice(0, 8) : [];
  const mirror = readOr(cfg.mirrorFile).match(/\*Generated: ([^*]+)\*/)?.[1]?.trim();

  const attention: string[] = [];
  if (!retros.length) attention.push('No retrospectives were written this week, so skill auto-generation had nothing to learn from.');
  if (!uses.length) attention.push('No skill use was recorded this week, so skill scores could not move.');
  if (pending.length) attention.push(`${pending.length} proposal(s) are waiting for your decision.`);
  if (lessons.length) attention.push(`${lessons.length} new lesson(s) entered the mistakes ledger; auto-captured ones need a lesson written in.`);

  return [
    '---',
    'type: loops-weekly-report',
    `period: ${new Date(since).toISOString().slice(0, 10)}..${date}`,
    `generated: ${now.toISOString()}`,
    '---',
    '',
    `# Self-improvement report, week ending ${date}`,
    '',
    '## Needs your attention',
    ...(attention.length ? attention.map((a) => `- ${a}`) : ['- Nothing. Every loop had input and nothing is waiting on you.']),
    '',
    '## Loops this week',
    `- Retrospectives: ${retros.length}`,
    `- Skill uses recorded: ${uses.length}${uses.length ? ` (${[...surfaces].map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}`,
    ...[...bySkill].sort((a, b) => b[1][0] + b[1][1] - (a[1][0] + a[1][1])).slice(0, 10).map(([k, [ok, f]]) => `  - ${k}: ${ok} ok, ${f} failed`),
    `- New ledger lessons: ${lessons.length}`,
    ...lessons.slice(0, 10).map((l) => `  - ${l}`),
    `- Principal mirror last generated: ${mirror ?? 'never'}`,
    '',
    '## Waiting for your decision',
    ...(pending.length ? pending.map((p) => `- ${p.kind}: ${p.title} (\`${p.file}\`)`) : ['_Nothing._']),
    '',
    '## Weekly consolidation (latest)',
    ...(lastWeek.length ? lastWeek.map((l) => `> ${l}`) : ['_No entry yet._']),
    '',
    '*Read-only report from the Tulvin loops; it changes nothing.*',
    '',
  ].join('\n');
}

export function runCurator(cfg: LoopsConfig, now: Date = new Date()): string {
  mkdirSync(cfg.reportsDir, { recursive: true });
  const path = join(cfg.reportsDir, `${now.toISOString().slice(0, 10)}.md`);
  writeFileSync(path, buildReport(cfg, now));
  return path;
}
