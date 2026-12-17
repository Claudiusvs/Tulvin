/**
 * Tulvin loops — the self-improvement loops, generic.
 *
 * Six mechanisms, each small and file-based so the person can read and edit
 * every output:
 *   1. retros              a retrospective per 15 tool calls        (retros.ts)
 *   2. skill auto-gen      repeated sequences → new-skill proposals  (jobs/skill-autogen.ts)
 *   3. approval gate       every proposal waits as `status: pending` (jobs/gate.ts)
 *   4. skill scoring       success rate per skill → repair proposals (jobs/skill-scoring.ts)
 *   5. mistake escalation  corrections → ledger → watched → repairs  (corrections.ts, jobs/mistake-escalation.ts)
 *   6. principal mirror    what the system believes about the person (jobs/mirror.ts)
 * plus a weekly consolidation (jobs/consolidate-weekly.ts) and a weekly report
 * that names any loop that ran on no input (jobs/curator.ts).
 *
 * Inputs come from two places: a Claude Code SessionEnd hook reading the local
 * transcript (session-end.ts), and the connector's hook tools, which the
 * plugin's hooks call from every surface, Claude apps included (recorder.ts).
 * Turn on with TULVIN_LOOPS_DIR (config.ts).
 */

export * from './config';
export * from './signals';
export * from './retros';
export * from './skill-use';
export * from './corrections';
export * from './recorder';
export { runSkillScoring, scoreSkills } from './jobs/skill-scoring';
export { runSkillAutogen, countSequences } from './jobs/skill-autogen';
export { runMistakeEscalation, groupMistakes } from './jobs/mistake-escalation';
export { runConsolidateWeekly, isoWeek, type Synthesize } from './jobs/consolidate-weekly';
export { runMirror, buildMirror } from './jobs/mirror';
export { runCurator, buildReport } from './jobs/curator';
export { pendingDecisions } from './jobs/gate';
export { registerLoopStations, LOOP_STATIONS } from './stations';
