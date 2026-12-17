#!/usr/bin/env bun
/**
 * serve.ts — long-running autonomous harness with the starter stations.
 *
 * Runs until SIGTERM/SIGINT. Every folder and schedule comes from the
 * environment, so the same entry point works on a laptop, under systemd or
 * launchd, and as a container beside Connectome (see docs/autonomous-harness.md).
 *
 *   bun packages/harness/serve.ts
 *
 * Environment (all optional except where noted):
 *   HARNESS_ENV_FILE          KEY=VALUE file loaded first (existing env wins)
 *   HARNESS_DATA_DIR          base folder (default: ./data/harness); the folders
 *                             below default to sub-folders of it
 *   HARNESS_STAGING_DIR       findings-staging/
 *   HARNESS_FINDINGS_DIR      findings/
 *   HARNESS_QUARANTINE_DIR    findings-quarantine/
 *   HARNESS_INBOX_DIR         inbox/
 *   HARNESS_BRIEFS_DIR        briefs/
 *   HARNESS_REPORTS_DIR       reports/
 *   HARNESS_STATE_FILE        state/task-runs.json
 *   HARNESS_STATIONS          comma list to enable (default: all of
 *                             findings-flush,memory-health,inbox-poll,daily-brief,weekly-report)
 *   HARNESS_FLUSH_EVERY_MIN   default 5
 *   HARNESS_HEALTH_EVERY_MIN  default 15
 *   HARNESS_INBOX_EVERY_MIN   default 10
 *   HARNESS_INBOX_COMMAND     argv run for each inbox request (request on stdin,
 *                             stdout becomes the result), e.g. "claude -p".
 *                             Unset → inbox-poll is not started (logged at boot).
 *   HARNESS_INBOX_TIMEOUT_MIN default 30
 *   HARNESS_BRIEF_TIME        HH:MM, default 06:30
 *   HARNESS_REPORT_DAY        0 (Sunday) … 6, default 0
 *   HARNESS_REPORT_TIME       HH:MM, default 08:00
 *   HARNESS_REPORT_REPOS      comma-separated repositories for the weekly report
 *   CONNECTOME_MCP_URL        memory-health target (default http://localhost:8766)
 *   TULVIN_LOOPS_DIR          turn on the self-improvement loop stations (packages/loops)
 *   HARNESS_LLM_COMMAND       argv for the loops' weekly synthesis (prompt on stdin),
 *                             default HARNESS_INBOX_COMMAND; unset → plain summary
 *   TZ                        schedules use local time; set TZ in containers
 */

import * as path from 'node:path';
import { loadEnvFile } from './env-loader.js';
import { createFindingStore, type FindingStoreHandle } from './finding-store.js';
import { createScheduler, type SchedulerHandle } from './scheduler.js';
import { runMemoryHealthStation } from './examples/memory-health-station.js';
import { runDailyBriefStation } from './examples/daily-brief-station.js';
import { runWeeklyReportStation } from './examples/weekly-report-station.js';
import { createCommandHandler, runInboxPollStation } from './examples/inbox-poll-station.js';
import { loopsConfigFromEnv } from '../loops/config';
import { registerLoopStations } from '../loops/stations';
import type { Synthesize } from '../loops/jobs/consolidate-weekly';
import { spawn } from 'node:child_process';

export const ALL_STATIONS = ['findings-flush', 'memory-health', 'inbox-poll', 'daily-brief', 'weekly-report'] as const;
export type StationName = (typeof ALL_STATIONS)[number];

export interface ServeConfig {
  dirs: {
    staging: string;
    findings: string;
    quarantine: string;
    inbox: string;
    briefs: string;
    reports: string;
  };
  stateFile: string;
  stations: StationName[];
  flushEveryMin: number;
  healthEveryMin: number;
  inboxEveryMin: number;
  inboxCommand: string[];
  inboxTimeoutMin: number;
  brief: { hour: number; minute: number };
  report: { weekday: number; hour: number; minute: number };
  reportRepos: string[];
  connectomeUrl?: string;
}

function int(v: string | undefined, def: number, min: number, max: number, name: string): number {
  if (v === undefined || v.trim() === '') return def;
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${name} must be an integer ${min}–${max}, got "${v}"`);
  return n;
}

function hhmm(v: string | undefined, def: string, name: string): { hour: number; minute: number } {
  const s = (v ?? '').trim() || def;
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!m || +m[1] > 23 || +m[2] > 59) throw new Error(`${name} must be HH:MM, got "${s}"`);
  return { hour: +m[1], minute: +m[2] };
}

/** Build the configuration from an environment. Throws on invalid values. */
export function loadServeConfig(env: Record<string, string | undefined> = process.env): ServeConfig {
  const base = path.resolve(env.HARNESS_DATA_DIR || path.join('data', 'harness'));
  const dir = (key: string, sub: string) => path.resolve(env[key] || path.join(base, sub));
  const list = (v: string | undefined) => (v ?? '').split(',').map(s => s.trim()).filter(Boolean);

  const requested = list(env.HARNESS_STATIONS);
  const unknown = requested.filter(s => !(ALL_STATIONS as readonly string[]).includes(s));
  if (unknown.length) throw new Error(`HARNESS_STATIONS: unknown station(s) ${unknown.join(', ')}; known: ${ALL_STATIONS.join(', ')}`);

  return {
    dirs: {
      staging: dir('HARNESS_STAGING_DIR', 'findings-staging'),
      findings: dir('HARNESS_FINDINGS_DIR', 'findings'),
      quarantine: dir('HARNESS_QUARANTINE_DIR', 'findings-quarantine'),
      inbox: dir('HARNESS_INBOX_DIR', 'inbox'),
      briefs: dir('HARNESS_BRIEFS_DIR', 'briefs'),
      reports: dir('HARNESS_REPORTS_DIR', 'reports'),
    },
    stateFile: path.resolve(env.HARNESS_STATE_FILE || path.join(base, 'state', 'task-runs.json')),
    stations: (requested.length ? requested : [...ALL_STATIONS]) as StationName[],
    flushEveryMin: int(env.HARNESS_FLUSH_EVERY_MIN, 5, 1, 1440, 'HARNESS_FLUSH_EVERY_MIN'),
    healthEveryMin: int(env.HARNESS_HEALTH_EVERY_MIN, 15, 1, 1440, 'HARNESS_HEALTH_EVERY_MIN'),
    inboxEveryMin: int(env.HARNESS_INBOX_EVERY_MIN, 10, 1, 1440, 'HARNESS_INBOX_EVERY_MIN'),
    inboxCommand: (env.HARNESS_INBOX_COMMAND ?? '').trim().split(/\s+/).filter(Boolean),
    inboxTimeoutMin: int(env.HARNESS_INBOX_TIMEOUT_MIN, 30, 1, 24 * 60, 'HARNESS_INBOX_TIMEOUT_MIN'),
    brief: hhmm(env.HARNESS_BRIEF_TIME, '06:30', 'HARNESS_BRIEF_TIME'),
    report: { weekday: int(env.HARNESS_REPORT_DAY, 0, 0, 6, 'HARNESS_REPORT_DAY'), ...hhmm(env.HARNESS_REPORT_TIME, '08:00', 'HARNESS_REPORT_TIME') },
    reportRepos: list(env.HARNESS_REPORT_REPOS),
    connectomeUrl: env.CONNECTOME_MCP_URL || undefined,
  };
}

/**
 * Register the enabled starter stations on a scheduler. Returns the names
 * actually registered (inbox-poll is skipped when no command is configured).
 */
export function registerStarterStations(
  scheduler: SchedulerHandle,
  config: ServeConfig,
  store: FindingStoreHandle = createFindingStore({
    stagingDir: config.dirs.staging,
    findingsDir: config.dirs.findings,
    quarantineDir: config.dirs.quarantine,
  }),
  log: (msg: string) => void = (m) => console.error(`[harness] ${m}`),
): StationName[] {
  const on = new Set(config.stations);
  const registered: StationName[] = [];
  const flush = async () => { await store.flush(); };

  if (on.has('findings-flush')) {
    scheduler.registerIntervalTask('findings-flush', config.flushEveryMin, flush);
    registered.push('findings-flush');
  }
  if (on.has('memory-health')) {
    scheduler.registerIntervalTask('memory-health', config.healthEveryMin, async () => {
      await runMemoryHealthStation(store, {
        url: config.connectomeUrl,
        recoveryFile: path.join(path.dirname(config.stateFile), 'memory-health.json'),
      });
    });
    registered.push('memory-health');
  }
  if (on.has('inbox-poll')) {
    if (config.inboxCommand.length === 0) {
      log('WARN: inbox-poll not started: set HARNESS_INBOX_COMMAND (e.g. "claude -p") so handed-off requests can run. ' +
        `Requests written to ${config.dirs.inbox} stay queued until then.`);
    } else {
      const handler = createCommandHandler({ command: config.inboxCommand });
      const maxPerRun = 3;
      let polling = false;
      scheduler.registerIntervalTask('inbox-poll', config.inboxEveryMin, async () => {
        // A slow run must not overlap the next tick, or the same request could start twice.
        if (polling) return;
        polling = true;
        try {
          await runInboxPollStation({
            inboxDir: config.dirs.inbox,
            store,
            handlers: { default: handler },
            fallbackToDefault: true,
            maxPerRun,
            timeoutMs: config.inboxTimeoutMin * 60_000,
            // A claimed request counts as abandoned only after every run in its batch could have timed out.
            staleAfterMinutes: Math.max(120, config.inboxTimeoutMin * maxPerRun + 10),
          });
          await store.flush();
        } finally {
          polling = false;
        }
      });
      registered.push('inbox-poll');
    }
  }
  if (on.has('daily-brief')) {
    scheduler.registerDailyTask('daily-brief', config.brief.hour, config.brief.minute, async () => {
      await store.flush();
      await runDailyBriefStation({ findingsDir: config.dirs.findings, briefsDir: config.dirs.briefs, inboxDir: config.dirs.inbox });
    });
    registered.push('daily-brief');
  }
  if (on.has('weekly-report')) {
    scheduler.registerWeeklyTask('weekly-report', config.report.weekday, config.report.hour, config.report.minute, async () => {
      await store.flush();
      await runWeeklyReportStation({
        reportsDir: config.dirs.reports,
        repos: config.reportRepos,
        findingsDir: config.dirs.findings,
        quarantineDir: config.dirs.quarantine,
        inboxDir: config.dirs.inbox,
        stateFile: config.stateFile,
      });
    });
    registered.push('weekly-report');
  }
  return registered;
}

/**
 * A model call for the loops' weekly consolidation: run argv with the prompt on
 * stdin and take stdout (e.g. "claude -p"). Undefined when no command is set;
 * the consolidation then writes a plain summary instead.
 */
export function commandSynthesizer(command: string | undefined, timeoutMs = 5 * 60_000): Synthesize | undefined {
  const argv = (command ?? '').trim().split(/\s+/).filter(Boolean);
  if (!argv.length) return undefined;
  return (prompt) =>
    new Promise((resolve, reject) => {
      const child = spawn(argv[0], argv.slice(1), { stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error(`timed out after ${timeoutMs}ms`)); }, timeoutMs);
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('error', (e) => { clearTimeout(timer); reject(e); });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0 && out.trim()) resolve(out.trim());
        else reject(new Error(`exit ${code}: ${err.slice(0, 300)}`));
      });
      child.stdin.end(prompt);
    });
}

if (import.meta.main) {
  if (process.env.HARNESS_ENV_FILE) loadEnvFile(process.env.HARNESS_ENV_FILE);
  const config = loadServeConfig();
  const scheduler = createScheduler({ stateFile: config.stateFile, logPrefix: '[harness]' });
  const registered: string[] = [...registerStarterStations(scheduler, config)];
  // Self-improvement loops (packages/loops), when TULVIN_LOOPS_DIR is set.
  const loops = loopsConfigFromEnv();
  if (loops) registered.push(...registerLoopStations(scheduler, loops, { synthesize: commandSynthesizer(process.env.HARNESS_LLM_COMMAND || process.env.HARNESS_INBOX_COMMAND) }));
  console.error(`[harness] data: ${path.dirname(config.dirs.findings)}; stations: ${registered.join(', ') || '(none)'}`);
  scheduler.start();
  const stop = () => { scheduler.stop(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
