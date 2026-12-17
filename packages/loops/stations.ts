/**
 * stations.ts — schedule the loop jobs on the harness scheduler (weekly jobs
 * do not catch up on boot; a missed Sunday waits for the next).
 *
 *   loops-skill-scoring       daily 04:00
 *   loops-mistake-escalation  daily 04:15
 *   loops-skill-autogen       daily 04:30
 *   loops-consolidate-weekly  Sunday 05:00 (model call injected)
 *   loops-mirror              Sunday 05:30
 *   loops-report              Sunday 06:00
 */

import type { SchedulerHandle } from '../harness/scheduler';
import type { LoopsConfig } from './config';
import { runConsolidateWeekly, type Synthesize } from './jobs/consolidate-weekly';
import { runCurator } from './jobs/curator';
import { runMirror } from './jobs/mirror';
import { runMistakeEscalation } from './jobs/mistake-escalation';
import { runSkillAutogen } from './jobs/skill-autogen';
import { runSkillScoring } from './jobs/skill-scoring';

export const LOOP_STATIONS = [
  'loops-skill-scoring',
  'loops-mistake-escalation',
  'loops-skill-autogen',
  'loops-consolidate-weekly',
  'loops-mirror',
  'loops-report',
] as const;

export function registerLoopStations(scheduler: SchedulerHandle, cfg: LoopsConfig, opts: { synthesize?: Synthesize } = {}): string[] {
  scheduler.registerDailyTask('loops-skill-scoring', 4, 0, async () => void runSkillScoring(cfg));
  scheduler.registerDailyTask('loops-mistake-escalation', 4, 15, async () => void runMistakeEscalation(cfg));
  scheduler.registerDailyTask('loops-skill-autogen', 4, 30, async () => void runSkillAutogen(cfg));
  scheduler.registerWeeklyTask('loops-consolidate-weekly', 0, 5, 0, async () => void (await runConsolidateWeekly(cfg, opts.synthesize)));
  scheduler.registerWeeklyTask('loops-mirror', 0, 5, 30, async () => void runMirror(cfg));
  scheduler.registerWeeklyTask('loops-report', 0, 6, 0, async () => void runCurator(cfg));
  return [...LOOP_STATIONS];
}
