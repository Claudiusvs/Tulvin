/**
 * daily-digest-station.ts — Example station: daily findings digest.
 *
 * Reads all findings from a findings directory, counts them by category,
 * and writes a Markdown digest file. This is a neutral, copy-and-adapt
 * starting point for digest / aggregation stations.
 *
 * Configuration via options or environment variables:
 *   HARNESS_FINDINGS_DIR — directory to read findings from
 *   HARNESS_DIGESTS_DIR  — directory to write digest files to
 *
 * Usage: register with a scheduler.
 * ```ts
 * scheduler.registerDailyTask(
 *   'daily-digest',
 *   5, 30,
 *   () => runDailyDigestStation({ findingsDir, digestsDir }),
 * );
 * ```
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

export interface DailyDigestOptions {
  /** Directory containing promoted finding .md files. */
  findingsDir?: string;
  /** Directory to write digest .md files. */
  digestsDir?: string;
  /** Look back this many hours for recent findings (default: 24). */
  lookbackHours?: number;
}

export interface DigestResult {
  digestFile: string;
  totalFindings: number;
  byCategory: Record<string, number>;
}

function parseFrontmatterField(content: string, field: string): string | undefined {
  const m = content.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return undefined;
  for (const line of m[1].split('\n')) {
    const eq = line.indexOf(':');
    if (eq < 0) continue;
    if (line.slice(0, eq).trim() === field) return line.slice(eq + 1).trim();
  }
  return undefined;
}

/** Run one cycle of the daily digest station. */
export async function runDailyDigestStation(opts: DailyDigestOptions = {}): Promise<DigestResult | null> {
  const {
    findingsDir = process.env.HARNESS_FINDINGS_DIR ?? '',
    digestsDir = process.env.HARNESS_DIGESTS_DIR ?? '',
    lookbackHours = 24,
  } = opts;

  if (!findingsDir || !digestsDir) {
    console.error('[daily-digest] WARN: findingsDir and digestsDir are required');
    return null;
  }

  if (!fs.existsSync(findingsDir)) {
    console.error(`[daily-digest] findings directory not found: ${findingsDir}`);
    return null;
  }

  fs.mkdirSync(digestsDir, { recursive: true });

  const cutoff = Date.now() - lookbackHours * 60 * 60 * 1000;
  const byCategory: Record<string, number> = {};
  let totalFindings = 0;
  const lines: string[] = [];

  const files = fs.readdirSync(findingsDir)
    .filter(f => f.endsWith('.md'))
    .map(f => ({ name: f, stat: fs.statSync(path.join(findingsDir, f)) }))
    .filter(({ stat }) => stat.isFile() && stat.mtimeMs >= cutoff)
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);

  for (const { name } of files) {
    const content = fs.readFileSync(path.join(findingsDir, name), 'utf8');
    const category = (parseFrontmatterField(content, 'category') ?? 'UNKNOWN').toUpperCase();
    byCategory[category] = (byCategory[category] ?? 0) + 1;
    totalFindings++;
    lines.push(`- **${category}**: ${name}`);
  }

  const dateStr = new Date().toISOString().split('T')[0];
  const digestFile = path.join(digestsDir, `digest-${dateStr}.md`);

  const header =
    `# Daily Digest — ${dateStr}\n\n` +
    `Findings in the last ${lookbackHours} hours: **${totalFindings}**\n\n` +
    `## By Category\n\n` +
    Object.entries(byCategory)
      .sort(([, a], [, b]) => b - a)
      .map(([cat, n]) => `- ${cat}: ${n}`)
      .join('\n') +
    (totalFindings === 0 ? '\n_(none)_' : '') +
    '\n\n## Findings\n\n' +
    (lines.length > 0 ? lines.join('\n') : '_(no recent findings)_') +
    '\n';

  fs.writeFileSync(digestFile, header, 'utf8');
  console.error(`[daily-digest] wrote ${digestFile} (${totalFindings} findings)`);

  return { digestFile, totalFindings, byCategory };
}
