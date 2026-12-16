/**
 * weekly-report-station.ts — Starter station: a weekly summary of how the system is doing.
 *
 * Read-only across everything it looks at. Gathers the last N days of:
 *   - git activity in each configured repository (commits, most-touched files)
 *   - findings by category, plus anything quarantined
 *   - background requests from the inbox, by status
 *   - when each scheduled task last succeeded (from the scheduler state file)
 * and writes one Markdown report with a short "Worth a look" list at the top.
 *
 * Configuration via options or environment variables:
 *   HARNESS_REPORTS_DIR      where weekly-YYYY-MM-DD.md is written (required)
 *   HARNESS_REPORT_REPOS     comma-separated repository paths (optional)
 *   HARNESS_FINDINGS_DIR     promoted findings (optional)
 *   HARNESS_QUARANTINE_DIR   quarantined findings (optional)
 *   HARNESS_INBOX_DIR        handoff inbox (optional)
 *   HARNESS_STATE_FILE       scheduler run-state JSON (optional)
 *
 * Usage:
 * ```ts
 * scheduler.registerWeeklyTask('weekly-report', 0, 8, 0, () =>
 *   runWeeklyReportStation({ reportsDir, repos: ['/srv/my-repo'] }).then(() => {}),
 * );
 * ```
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { serializeFrontmatter } from '../frontmatter.js';
import { INBOX_STATUSES, listRequests, type InboxStatus } from '../inbox.js';
import { collectFindings } from './daily-brief-station.js';

export interface WeeklyReportOptions {
  reportsDir?: string;
  repos?: string[];
  findingsDir?: string;
  quarantineDir?: string;
  inboxDir?: string;
  stateFile?: string;
  /** Window in days (default: 7). */
  days?: number;
  /** Commits listed per repository (default: 20). */
  maxCommits?: number;
  /** A scheduled task whose last success is older than this is flagged (default: 8 days). */
  staleTaskHours?: number;
  /** Clock override for tests. */
  now?: Date;
}

export interface RepoActivity {
  repo: string;
  commits: Array<{ hash: string; date: string; subject: string }>;
  topFiles: Array<{ file: string; changes: number }>;
  error?: string;
}

export interface WeeklyReportResult {
  reportFile: string | null;
  commits: number;
  findings: number;
  attention: string[];
}

function listEnv(v: string | undefined): string[] {
  return (v ?? '').split(',').map(s => s.trim()).filter(Boolean);
}

/** Read git activity for one repository; never throws. */
export function readRepoActivity(repo: string, since: Date, until: Date): RepoActivity {
  const name = path.basename(path.resolve(repo));
  const range = [`--since=${since.toISOString()}`, `--until=${until.toISOString()}`, '--no-merges'];
  try {
    const log = execFileSync('git', ['-C', repo, 'log', ...range, '--date=short', '--pretty=format:%h%x09%ad%x09%s'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 8 * 1024 * 1024,
    });
    const commits = log.split('\n').filter(Boolean).map(l => {
      const [hash, date, ...rest] = l.split('\t');
      return { hash, date, subject: rest.join('\t') };
    });
    const names = execFileSync('git', ['-C', repo, 'log', ...range, '--name-only', '--pretty=format:'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 8 * 1024 * 1024,
    });
    const counts = new Map<string, number>();
    for (const f of names.split('\n').map(s => s.trim()).filter(Boolean)) counts.set(f, (counts.get(f) ?? 0) + 1);
    const topFiles = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 5)
      .map(([file, changes]) => ({ file, changes }));
    return { repo: name, commits, topFiles };
  } catch (err) {
    const e = err as { stderr?: Buffer | string; message?: string; code?: string };
    const raw = e.code === 'ENOENT' ? 'git is not installed' : String(e.stderr || e.message || err).trim().split('\n')[0];
    // Keep absolute paths out of the report: they say nothing to a reader and may be private.
    const msg = raw.split(path.resolve(repo)).join(name).split(repo).join(name);
    return { repo: name, commits: [], topFiles: [], error: `git log failed (${msg.slice(0, 160)})` };
  }
}

function fmtAge(ms: number): string {
  const h = Math.round(ms / 3600_000);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} days`;
}

/** Run one cycle of the weekly report station. */
export async function runWeeklyReportStation(opts: WeeklyReportOptions = {}): Promise<WeeklyReportResult> {
  const {
    reportsDir = process.env.HARNESS_REPORTS_DIR ?? '',
    repos = listEnv(process.env.HARNESS_REPORT_REPOS),
    findingsDir = process.env.HARNESS_FINDINGS_DIR ?? '',
    quarantineDir = process.env.HARNESS_QUARANTINE_DIR ?? '',
    inboxDir = process.env.HARNESS_INBOX_DIR ?? '',
    stateFile = process.env.HARNESS_STATE_FILE ?? '',
    days = 7,
    maxCommits = 20,
    staleTaskHours = 8 * 24,
    now = new Date(),
  } = opts;

  if (!reportsDir) {
    console.error('[weekly-report] WARN: reportsDir is required (HARNESS_REPORTS_DIR)');
    return { reportFile: null, commits: 0, findings: 0, attention: [] };
  }

  const since = new Date(now.getTime() - days * 86400_000);
  const attention: string[] = [];
  const sections: string[] = [];

  // Repositories.
  const activity = repos.map(r => readRepoActivity(r, since, now));
  const totalCommits = activity.reduce((n, a) => n + a.commits.length, 0);
  if (activity.length) {
    sections.push('## Repository activity', '');
    for (const a of activity) {
      if (a.error) {
        sections.push(`### ${a.repo}`, '', `_${a.error}_`, '');
        attention.push(`Could not read git history for ${a.repo}.`);
        continue;
      }
      sections.push(`### ${a.repo} — ${a.commits.length} commit(s)`, '');
      if (a.commits.length === 0) {
        sections.push('_No commits this week._', '');
        continue;
      }
      if (a.topFiles.length) {
        sections.push('Most-changed files: ' + a.topFiles.map(f => `\`${f.file}\` (${f.changes})`).join(', '), '');
      }
      sections.push(...a.commits.slice(0, maxCommits).map(c => `- ${c.date} \`${c.hash}\` ${c.subject}`));
      if (a.commits.length > maxCommits) sections.push(`- …and ${a.commits.length - maxCommits} more`);
      sections.push('');
    }
  }

  // Findings.
  const findings = findingsDir ? collectFindings(findingsDir, since.getTime(), now.getTime()) : [];
  if (findingsDir) {
    const byCat: Record<string, number> = {};
    for (const f of findings) byCat[f.category] = (byCat[f.category] ?? 0) + 1;
    sections.push('## Findings', '', `${findings.length} finding(s) promoted this week.`, '');
    for (const [cat, n] of Object.entries(byCat).sort((a, b) => b[1] - a[1])) sections.push(`- ${cat}: ${n}`);
    if (findings.length) sections.push('');
    const problems = (byCat.ERROR ?? 0) + (byCat.WARNING ?? 0);
    if (problems) attention.push(`${problems} ERROR/WARNING finding(s) this week.`);
  }
  if (quarantineDir && fs.existsSync(quarantineDir)) {
    const q = fs.readdirSync(quarantineDir).filter(n => n.endsWith('.md')).filter(n => {
      const t = fs.statSync(path.join(quarantineDir, n)).mtimeMs;
      return t >= since.getTime() && t <= now.getTime();
    });
    sections.push(`Quarantined this week: ${q.length}.`, '');
    if (q.length) attention.push(`${q.length} finding(s) quarantined; check the .reason.txt files.`);
  }

  // Background work.
  if (inboxDir) {
    const all = listRequests(inboxDir);
    const counts = Object.fromEntries(INBOX_STATUSES.map(s => [s, 0])) as Record<InboxStatus, number>;
    for (const r of all) counts[r.status]++;
    const failedThisWeek = all.filter(r => r.status === 'failed' && Date.parse(r.updated_at) >= since.getTime());
    const doneThisWeek = all.filter(r => r.status === 'done' && Date.parse(r.updated_at) >= since.getTime());
    sections.push(
      '## Background work',
      '',
      `Inbox now: ${INBOX_STATUSES.map(s => `${counts[s]} ${s.replace('_', ' ')}`).join(', ')}.`,
      `Finished this week: ${doneThisWeek.length} done, ${failedThisWeek.length} failed.`,
      '',
    );
    for (const r of failedThisWeek) sections.push(`- failed: **${r.title}** — ${r.error ?? 'unknown error'} _(${r.request_id})_`);
    if (failedThisWeek.length) {
      sections.push('');
      attention.push(`${failedThisWeek.length} background request(s) failed.`);
    }
    const oldQueued = all.filter(r => r.status === 'queued' && now.getTime() - Date.parse(r.created_at) > 86400_000);
    if (oldQueued.length) attention.push(`${oldQueued.length} request(s) queued for over a day; is inbox-poll running?`);
  }

  // Scheduled tasks.
  if (stateFile && fs.existsSync(stateFile)) {
    let runs: Record<string, string> = {};
    try { runs = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* unreadable */ }
    const rows = Object.entries(runs)
      .map(([task, iso]) => ({ task, age: now.getTime() - Date.parse(iso) }))
      .filter(r => !Number.isNaN(r.age))
      .sort((a, b) => b.age - a.age);
    if (rows.length) {
      sections.push('## Scheduled tasks', '', '| Task | Last success |', '|---|---|');
      for (const r of rows) sections.push(`| ${r.task} | ${fmtAge(r.age)} ago |`);
      sections.push('');
      const stale = rows.filter(r => r.age > staleTaskHours * 3600_000);
      if (stale.length) attention.push(`Not run recently: ${stale.map(s => s.task).join(', ')}.`);
    }
  }

  const date = now.toISOString().slice(0, 10);
  const head = [
    `# Weekly report — ${date}`,
    '',
    `Covers ${since.toISOString().slice(0, 10)} to ${date}: ${totalCommits} commit(s), ${findings.length} finding(s).`,
    '',
    '## Worth a look',
    '',
    ...(attention.length ? attention.map(a => `- ${a}`) : ['- Nothing flagged.']),
    '',
  ];

  fs.mkdirSync(reportsDir, { recursive: true });
  const reportFile = path.join(reportsDir, `weekly-${date}.md`);
  fs.writeFileSync(
    reportFile,
    serializeFrontmatter(
      {
        type: 'weekly-report',
        date,
        period_start: since.toISOString(),
        period_end: now.toISOString(),
        commits: totalCommits,
        findings: findings.length,
        flagged: attention.length,
      },
      [...head, ...sections].join('\n'),
    ),
    'utf8',
  );
  console.error(`[weekly-report] wrote ${reportFile} (${totalCommits} commits, ${attention.length} flagged)`);
  return { reportFile, commits: totalCommits, findings: findings.length, attention };
}
