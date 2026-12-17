/**
 * consolidate-weekly — Sunday. One synthesis of the week's loop output
 * (retros, new ledger lessons, skill use, pending decisions) appended to the
 * improvement timeline as `## YYYY-Www`. One entry per week: an existing
 * heading means the week is done. The model call is injected (`synthesize`),
 * so any provider works; without one, or when it fails, a plain summary is
 * written instead so the week is not lost.
 */

import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LoopsConfig } from '../config';
import { readSkillUse } from '../skill-use';
import { pendingDecisions } from './gate';
import { DAY_MS, readOr, recentFiles } from './util';

export type Synthesize = (prompt: string) => Promise<string>;

export function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  const week = Math.ceil(((t.getTime() - Date.UTC(y, 0, 1)) / DAY_MS + 1) / 7);
  return `${y}-W${String(week).padStart(2, '0')}`;
}

export function weekSources(cfg: LoopsConfig, now: Date): string {
  const since = now.getTime() - 7 * DAY_MS;
  const parts: string[] = [];
  for (const r of recentFiles(cfg.retrosDir, since).slice(0, 10)) parts.push(`--- RETRO ${r.name} ---\n${readOr(r.path).slice(0, 2500)}`);
  const lessons = [...readOr(cfg.mistakesFile).matchAll(/^## (\d{4}-\d{2}-\d{2}) · (.+)$/gm)].filter((m) => Date.parse(m[1]) >= since - DAY_MS);
  if (lessons.length) parts.push(`--- NEW LEDGER ENTRIES ---\n${lessons.map((m) => `${m[1]} · ${m[2]}`).join('\n')}`);
  const uses = readSkillUse(readOr(cfg.skillLog)).filter((u) => Date.parse(u.timestamp) >= since);
  if (uses.length) {
    const by = new Map<string, [number, number]>();
    for (const u of uses) {
      const v = by.get(u.skill) ?? [0, 0];
      v[u.outcome === 'success' ? 0 : 1]++;
      by.set(u.skill, v);
    }
    parts.push(`--- SKILL USE ---\n${[...by].map(([k, [ok, f]]) => `${k}: ${ok} ok, ${f} failed`).join('\n')}`);
  }
  const pending = pendingDecisions(cfg);
  if (pending.length) parts.push(`--- WAITING FOR A DECISION ---\n${pending.map((p) => `${p.kind}: ${p.title}`).join('\n')}`);
  return parts.join('\n\n');
}

export function buildPrompt(week: string, sources: string): string {
  return `You are writing one entry of a self-improving assistant's improvement timeline, for the week ${week}.
From the sources below, write: a short title as "### <title>", 3-5 sentences on what the system learned or where it struggled, then "**Distillations:**" with 2-3 bullets of concrete changes worth making. Plain, specific, no hype. Do not repeat the week heading.

${sources}`;
}

function plainSummary(sources: string): string {
  const count = (label: string) => (sources.match(new RegExp(`--- ${label}`, 'g')) ?? []).length;
  return `### Week summary (no synthesis)

${count('RETRO')} retrospective file(s), ${count('NEW LEDGER') ? 'new ledger entries' : 'no new ledger entries'}, ${count('SKILL USE') ? 'skill use recorded' : 'no skill use recorded'}, ${count('WAITING') ? 'decisions waiting' : 'nothing waiting for a decision'}.`;
}

export async function runConsolidateWeekly(cfg: LoopsConfig, synthesize?: Synthesize, now: Date = new Date()): Promise<'exists' | 'quiet' | 'synthesized' | 'fallback'> {
  const week = isoWeek(now);
  const timeline = readOr(cfg.timelineFile);
  if (new RegExp(`^## ${week}\\b`, 'm').test(timeline)) return 'exists';
  mkdirSync(dirname(cfg.timelineFile), { recursive: true });
  if (!existsSync(cfg.timelineFile)) writeFileSync(cfg.timelineFile, '# Improvement timeline\n\nOne entry per week, written by consolidate-weekly.\n');

  const sources = weekSources(cfg, now);
  const stamp = `_Generated ${now.toISOString()} by consolidate-weekly_`;
  if (!sources.trim()) {
    appendFileSync(cfg.timelineFile, `\n## ${week}\n\n${stamp}\n\n### Quiet week\n\nNo retros, lessons, skill use or pending decisions.\n`);
    return 'quiet';
  }
  if (synthesize) {
    try {
      const body = (await synthesize(buildPrompt(week, sources))).trim();
      if (body) {
        appendFileSync(cfg.timelineFile, `\n## ${week}\n\n${stamp}\n\n${body}\n`);
        return 'synthesized';
      }
    } catch (err) {
      console.error('[loops] consolidate-weekly synthesis failed:', err instanceof Error ? err.message : err);
    }
  }
  appendFileSync(cfg.timelineFile, `\n## ${week}\n\n${stamp}\n\n${plainSummary(sources)}\n`);
  return 'fallback';
}
