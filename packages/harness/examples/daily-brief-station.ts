/**
 * daily-brief-station.ts — Starter station: assemble recent findings into a short brief.
 *
 * Where daily-digest lists every finding, the brief is for reading: what needs
 * attention first, then background work handed off from interactive sessions
 * that finished in the window, then the remaining findings grouped by
 * category and capped, so the file stays a one-minute read.
 *
 * Configuration via options or environment variables:
 *   HARNESS_FINDINGS_DIR   promoted findings to read (required)
 *   HARNESS_BRIEFS_DIR     where brief-YYYY-MM-DD.md is written (required)
 *   HARNESS_INBOX_DIR      optional; adds a "Background work" section
 *
 * Usage:
 * ```ts
 * scheduler.registerDailyTask('daily-brief', 6, 30, () =>
 *   runDailyBriefStation({ findingsDir, briefsDir, inboxDir }).then(() => {}),
 * );
 * ```
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { firstHeading, firstSentence, parseFrontmatter, serializeFrontmatter } from '../frontmatter.js';
import { listRequests } from '../inbox.js';

export interface DailyBriefOptions {
  findingsDir?: string;
  briefsDir?: string;
  inboxDir?: string;
  /** Window in hours (default: 24). */
  lookbackHours?: number;
  /** Most findings listed outside "Needs attention" (default: 12). */
  maxItems?: number;
  /** Categories that always go under "Needs attention" (default: ERROR, WARNING). */
  attentionCategories?: string[];
  /** Skip writing when the window is empty (default: false: a quiet day is still reported). */
  skipWhenEmpty?: boolean;
  /** Heading of the brief (default: "Daily brief"). */
  title?: string;
  /** Clock override for tests. */
  now?: Date;
}

export interface BriefItem {
  file: string;
  category: string;
  source: string;
  confidence: string;
  title: string;
  summary?: string;
  at: number;
}

export interface DailyBriefResult {
  briefFile: string | null;
  total: number;
  attention: number;
  background: number;
}

/** Collect findings whose timestamp (or mtime) falls in the window, newest first. */
export function collectFindings(findingsDir: string, sinceMs: number, untilMs = Number.POSITIVE_INFINITY): BriefItem[] {
  if (!fs.existsSync(findingsDir)) return [];
  const items: BriefItem[] = [];
  for (const name of fs.readdirSync(findingsDir)) {
    if (!name.endsWith('.md') || name.startsWith('.')) continue;
    const file = path.join(findingsDir, name);
    const stat = fs.statSync(file);
    if (!stat.isFile()) continue;
    const content = fs.readFileSync(file, 'utf8');
    const doc = parseFrontmatter(content);
    const d = doc?.data ?? {};
    const ts = Date.parse(d.timestamp ?? d.created_at ?? '');
    const at = Number.isNaN(ts) ? stat.mtimeMs : ts;
    if (at < sinceMs || at > untilMs) continue;
    const body = doc?.body ?? content;
    items.push({
      file: name,
      category: (d.category ?? 'UNKNOWN').toUpperCase(),
      source: d.source ?? 'unknown',
      confidence: (d.confidence ?? 'medium').toLowerCase(),
      title: d.title || firstHeading(body) || name.replace(/\.md$/, ''),
      summary: firstSentence(body),
      at,
    });
  }
  return items.sort((a, b) => b.at - a.at);
}

function line(i: BriefItem): string {
  const summary = i.summary && i.summary !== i.title ? ` — ${i.summary}` : '';
  return `- **${i.title}**${summary} _(${i.category.toLowerCase()}, ${i.source}; ${i.file})_`;
}

/** Run one cycle of the daily brief station. */
export async function runDailyBriefStation(opts: DailyBriefOptions = {}): Promise<DailyBriefResult> {
  const {
    findingsDir = process.env.HARNESS_FINDINGS_DIR ?? '',
    briefsDir = process.env.HARNESS_BRIEFS_DIR ?? '',
    inboxDir = process.env.HARNESS_INBOX_DIR ?? '',
    lookbackHours = 24,
    maxItems = 12,
    attentionCategories = ['ERROR', 'WARNING'],
    skipWhenEmpty = false,
    title = 'Daily brief',
    now = new Date(),
  } = opts;

  const empty: DailyBriefResult = { briefFile: null, total: 0, attention: 0, background: 0 };
  if (!findingsDir || !briefsDir) {
    console.error('[daily-brief] WARN: findingsDir and briefsDir are required (HARNESS_FINDINGS_DIR, HARNESS_BRIEFS_DIR)');
    return empty;
  }

  const since = now.getTime() - lookbackHours * 3600_000;
  const findings = collectFindings(findingsDir, since, now.getTime());
  const attentionSet = new Set(attentionCategories.map(c => c.toUpperCase()));
  const attention = findings.filter(f => attentionSet.has(f.category));
  const rest = findings.filter(f => !attentionSet.has(f.category) && f.source !== 'inbox-poll');

  const background = inboxDir
    ? listRequests(inboxDir, { status: ['done', 'failed'] }).filter(r => {
        const t = Date.parse(r.finished_at ?? r.updated_at);
        return !Number.isNaN(t) && t >= since && t <= now.getTime();
      })
    : [];

  if (skipWhenEmpty && findings.length === 0 && background.length === 0) {
    console.error('[daily-brief] nothing in the window — skipped');
    return empty;
  }

  const date = now.toISOString().slice(0, 10);
  const out: string[] = [`# ${title} — ${date}`, ''];

  if (findings.length === 0 && background.length === 0) {
    out.push(`A quiet ${lookbackHours} hours: no new findings and no background work finished.`, '');
  } else {
    out.push(
      `${findings.length} finding(s) in the last ${lookbackHours} hours` +
      `${attention.length ? `, ${attention.length} needing attention` : ''}` +
      `${background.length ? `; ${background.length} background request(s) finished` : ''}.`,
      '',
    );
  }

  if (attention.length) {
    out.push('## Needs attention', '', ...attention.map(line), '');
  }

  if (background.length) {
    out.push('## Background work', '');
    for (const r of background) {
      const detail = r.status === 'done'
        ? (r.result ? `result in ${r.result}` : 'done')
        : `failed: ${r.error ?? 'unknown error'}`;
      out.push(`- **${r.title}** (${r.status}) — ${detail} _(${r.request_id})_`);
    }
    out.push('');
  }

  if (rest.length) {
    out.push('## Other findings', '');
    const byCat = new Map<string, BriefItem[]>();
    for (const f of rest) byCat.set(f.category, [...(byCat.get(f.category) ?? []), f]);
    // High confidence first inside each category, categories by size.
    const rank: Record<string, number> = { high: 0, medium: 1, low: 2 };
    let shown = 0;
    for (const [cat, list] of [...byCat.entries()].sort((a, b) => b[1].length - a[1].length)) {
      if (shown >= maxItems) break;
      const sorted = list.sort((a, b) => (rank[a.confidence] ?? 1) - (rank[b.confidence] ?? 1) || b.at - a.at);
      const take = sorted.slice(0, maxItems - shown);
      out.push(`### ${cat.charAt(0) + cat.slice(1).toLowerCase()} (${list.length})`, '', ...take.map(line), '');
      shown += take.length;
    }
    if (rest.length > shown) out.push(`_${rest.length - shown} more finding(s) not listed; see ${path.basename(findingsDir)}/._`, '');
  }

  fs.mkdirSync(briefsDir, { recursive: true });
  const briefFile = path.join(briefsDir, `brief-${date}.md`);
  const content = serializeFrontmatter(
    {
      type: 'daily-brief',
      date,
      window_hours: lookbackHours,
      findings: findings.length,
      attention: attention.length,
      background: background.length,
      generated_at: now.toISOString(),
    },
    out.join('\n'),
  );
  fs.writeFileSync(briefFile, content, 'utf8');
  console.error(`[daily-brief] wrote ${briefFile} (${findings.length} findings, ${attention.length} attention)`);

  return { briefFile, total: findings.length, attention: attention.length, background: background.length };
}
