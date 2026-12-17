/**
 * skill-scoring — daily. Scores each skill on its last 20 recorded uses
 * (success rate, 0-100), assigns a trust tier, writes the scores table, and
 * drafts a repair proposal for any skill that falls below 60 with at least 5
 * uses. Proposals wait for the person; nothing is changed automatically.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { LoopsConfig } from '../config';
import { readSkillUse, type SkillUseLine } from '../skill-use';
import { exists, readOr, slug } from './util';

export const WINDOW = 20;
export const DEGRADED_BELOW = 60;
export const MIN_USES = 5;

export interface SkillScore {
  skill: string;
  score: number;
  uses: number;
  failures: number;
  status: 'healthy' | 'watched' | 'degraded' | 'new';
  tier: 'A' | 'B' | 'C';
  lastFailures: string[];
}

export function scoreSkills(lines: SkillUseLine[]): SkillScore[] {
  const by = new Map<string, SkillUseLine[]>();
  for (const l of lines) (by.get(l.skill) ?? by.set(l.skill, []).get(l.skill)!).push(l);
  const out: SkillScore[] = [];
  for (const [skill, all] of by) {
    const recent = all.sort((a, b) => a.timestamp.localeCompare(b.timestamp)).slice(-WINDOW);
    const failures = recent.filter((l) => l.outcome !== 'success');
    const score = Math.round(((recent.length - failures.length) / recent.length) * 100);
    const status: SkillScore['status'] =
      recent.length < MIN_USES ? 'new' : score < DEGRADED_BELOW ? 'degraded' : score < 80 ? 'watched' : 'healthy';
    const tier: SkillScore['tier'] = recent.length < MIN_USES || score < 70 ? 'C' : score >= 90 && recent.length >= WINDOW ? 'A' : 'B';
    out.push({ skill, score, uses: recent.length, failures: failures.length, status, tier, lastFailures: failures.slice(-5).map((f) => f.timestamp) });
  }
  return out.sort((a, b) => a.score - b.score || b.uses - a.uses);
}

export function scoresMarkdown(scores: SkillScore[], now: Date): string {
  return [
    '# Skill scores',
    '',
    `*Last updated: ${now.toISOString()}. Score = success rate over the last ${WINDOW} uses.*`,
    '',
    '| Skill | Score | Status | Trust tier | Uses | Failures |',
    '|-------|-------|--------|------------|------|----------|',
    ...scores.map((s) => `| ${s.skill} | ${s.score} | ${s.status} | ${s.tier} | ${s.uses} | ${s.failures} |`),
    ...(scores.length ? [] : ['| _no skill use recorded yet_ | | | | | |']),
    '',
  ].join('\n');
}

export function runSkillScoring(cfg: LoopsConfig, now: Date = new Date()): { scores: SkillScore[]; repairs: string[] } {
  const scores = scoreSkills(readSkillUse(readOr(cfg.skillLog)));
  mkdirSync(dirname(cfg.scoresFile), { recursive: true });
  writeFileSync(cfg.scoresFile, scoresMarkdown(scores, now));
  const repairs: string[] = [];
  for (const s of scores.filter((x) => x.status === 'degraded')) {
    const path = join(cfg.repairsDir, `skill-${slug(s.skill)}-repair.md`);
    if (exists(path)) continue;
    mkdirSync(cfg.repairsDir, { recursive: true });
    writeFileSync(
      path,
      `---
kind: skill-repair
skill: ${s.skill}
score: ${s.score}
proposed_at: ${now.toISOString()}
status: pending
---

# Repair proposal: ${s.skill}

The skill succeeded in ${s.uses - s.failures} of its last ${s.uses} uses (score ${s.score}, below ${DEGRADED_BELOW}).

Recent failures: ${s.lastFailures.join(', ') || 'n/a'}

## To decide
- Read the sessions around those times and find what the skill gets wrong.
- Edit the skill, then set \`status: approved\` (or \`rejected\`) above.

Nothing changes until you do.
`,
    );
    repairs.push(path);
  }
  return { scores, repairs };
}
