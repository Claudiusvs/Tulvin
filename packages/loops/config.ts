/**
 * config.ts — where the self-improvement loops read and write.
 *
 * Everything lives under one folder (TULVIN_LOOPS_DIR), with a per-file
 * override for setups that already keep some of it elsewhere (an existing
 * mistakes ledger, an existing audit log):
 *
 *   TULVIN_LOOPS_DIR            root folder (required to turn the loops on)
 *   TULVIN_LOOPS_RETROS_DIR     retrospectives            default <root>/retros
 *   TULVIN_LOOPS_SKILL_LOG      skill-use JSONL log       default <root>/skill-use.jsonl
 *   TULVIN_LOOPS_MISTAKES_FILE  mistakes ledger           default <root>/mistakes.md
 *   TULVIN_LOOPS_PROPOSALS_DIR  new-skill proposals       default <root>/skill-proposals
 *   TULVIN_LOOPS_REPAIRS_DIR    skill-repair proposals    default <root>/skill-repairs
 *   TULVIN_LOOPS_SCORES_FILE    skill scores (markdown)   default <root>/skill-scores.md
 *   TULVIN_LOOPS_WATCHED_FILE   watched mistakes          default <root>/watched-mistakes.md
 *   TULVIN_LOOPS_TIMELINE_FILE  weekly consolidation      default <root>/improvement-timeline.md
 *   TULVIN_LOOPS_MIRROR_FILE    principal mirror          default <root>/as-seen-by-system.md
 *   TULVIN_LOOPS_REPORTS_DIR    weekly system reports     default <root>/reports
 *   TULVIN_LOOPS_SOMA_DIR       Soma folder the mirror reads (default CONNECTOME_IDENTITY_SOMA_DIR)
 */

import { join, resolve } from 'node:path';

export interface LoopsConfig {
  root: string;
  retrosDir: string;
  skillLog: string;
  mistakesFile: string;
  proposalsDir: string;
  repairsDir: string;
  scoresFile: string;
  watchedFile: string;
  timelineFile: string;
  mirrorFile: string;
  reportsDir: string;
  somaDir?: string;
}

/** Defaults under one root folder. */
export function loopsConfig(root: string, over: Partial<LoopsConfig> = {}): LoopsConfig {
  const r = resolve(root);
  return {
    root: r,
    retrosDir: join(r, 'retros'),
    skillLog: join(r, 'skill-use.jsonl'),
    mistakesFile: join(r, 'mistakes.md'),
    proposalsDir: join(r, 'skill-proposals'),
    repairsDir: join(r, 'skill-repairs'),
    scoresFile: join(r, 'skill-scores.md'),
    watchedFile: join(r, 'watched-mistakes.md'),
    timelineFile: join(r, 'improvement-timeline.md'),
    mirrorFile: join(r, 'as-seen-by-system.md'),
    reportsDir: join(r, 'reports'),
    ...over,
  };
}

/** From the environment; null when TULVIN_LOOPS_DIR is unset (loops off). */
export function loopsConfigFromEnv(env: Record<string, string | undefined> = process.env): LoopsConfig | null {
  const root = env.TULVIN_LOOPS_DIR?.trim();
  if (!root) return null;
  const pick = (k: string) => (env[k]?.trim() ? resolve(env[k]!.trim()) : undefined);
  const over: Partial<LoopsConfig> = {};
  const map: [keyof LoopsConfig, string][] = [
    ['retrosDir', 'TULVIN_LOOPS_RETROS_DIR'],
    ['skillLog', 'TULVIN_LOOPS_SKILL_LOG'],
    ['mistakesFile', 'TULVIN_LOOPS_MISTAKES_FILE'],
    ['proposalsDir', 'TULVIN_LOOPS_PROPOSALS_DIR'],
    ['repairsDir', 'TULVIN_LOOPS_REPAIRS_DIR'],
    ['scoresFile', 'TULVIN_LOOPS_SCORES_FILE'],
    ['watchedFile', 'TULVIN_LOOPS_WATCHED_FILE'],
    ['timelineFile', 'TULVIN_LOOPS_TIMELINE_FILE'],
    ['mirrorFile', 'TULVIN_LOOPS_MIRROR_FILE'],
    ['reportsDir', 'TULVIN_LOOPS_REPORTS_DIR'],
  ];
  for (const [key, name] of map) {
    const v = pick(name);
    if (v) (over as Record<string, string>)[key] = v;
  }
  const soma = pick('TULVIN_LOOPS_SOMA_DIR') ?? pick('CONNECTOME_IDENTITY_SOMA_DIR');
  if (soma) over.somaDir = soma;
  return loopsConfig(root, over);
}
