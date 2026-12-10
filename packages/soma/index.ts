/**
 * Soma — the Tulvin identity layer.
 *
 * A thin loader that turns a folder of identity files (MISSION, GOALS, BELIEFS,
 * STRATEGIES, NARRATIVES, …) into one context block for a session-start hook.
 * See templates/soma/ for blank files and session-start.ts for the hook.
 */

import { readFileSync } from 'node:fs';

// Priority order for the curated preview: the sections most worth having
// in-context verbatim. Files not listed follow in their given order.
// Override via SOMA_PREVIEW_PRIORITY (comma-separated names, no `.md`).
//
// Conduct first, then current state, then the stable anchor: BELIEFS (what is
// true) and STRATEGIES (how to behave) govern every turn, so they lead; GOALS
// and NARRATIVES (what is going on now) follow; MISSION (the long "why") closes.
const DEFAULT_PRIORITY = ['BELIEFS', 'STRATEGIES', 'GOALS', 'NARRATIVES', 'MISSION'];

/**
 * Load a set of identity (Soma) markdown files into ONE tagged block for
 * session-start context injection.
 *
 * Curated-preview behaviour: a large Soma can run to tens of kilobytes, and a
 * hook's output may be truncated by the host if it is too long. So when the full block
 * exceeds `SOMA_PREVIEW_BUDGET` chars (default 5600, safely under the truncation
 * threshold), we emit a deliberate, bounded preview: the openings of the
 * highest-priority sections verbatim + every remaining section listed with its
 * Read path + an explicit "this is canonical, Read the full file for depth"
 * instruction. Small Somas (≤ budget) and `SOMA_PREVIEW_DISABLE=1` emit full.
 *
 * Returns `''` when no file could be read.
 */
export interface SomaBlockOptions {
  /** Comma-separated section priority; overrides SOMA_PREVIEW_PRIORITY. */
  priority?: string;
  /** Total-output budget in chars; overrides SOMA_PREVIEW_BUDGET. */
  budget?: number;
  /** Emit every file in full; overrides SOMA_PREVIEW_DISABLE. */
  full?: boolean;
}

export function loadSomaBlock(files: string[], tag: string, intro: string, opts: SomaBlockOptions = {}): string {
  const read: Array<{ file: string; name: string; content: string }> = [];
  for (const file of files) {
    try {
      const content = readFileSync(file, 'utf-8');
      const name = (file.split('/').pop() || '').replace('.md', '');
      read.push({ file, name, content });
    } catch (error) {
      console.error(`Failed to read ${file}: ${error}`);
    }
  }
  if (read.length === 0) return '';

  const full = `<${tag}>\n${intro}\n\n${read
    .map((r) => `## ${r.name}\n\n${r.content}`)
    .join('\n\n---\n\n')}\n</${tag}>`;

  if (opts.full ?? process.env.SOMA_PREVIEW_DISABLE === '1') return full;
  // TOTAL-output target (chars), incl. the header note + section list. 5,600
  // keeps the block comfortably inside typical hook-output limits.
  const budget = Math.max(2000, opts.budget ?? (parseInt(process.env.SOMA_PREVIEW_BUDGET || '5600', 10) || 5600));
  if (full.length <= budget) return full;

  const priority = (opts.priority || process.env.SOMA_PREVIEW_PRIORITY || DEFAULT_PRIORITY.join(','))
    .split(',').map((s) => s.trim());
  const rank = (name: string) => {
    const i = priority.indexOf(name);
    return i === -1 ? priority.length + read.length : i;
  };
  const ordered = [...read].sort((a, b) => rank(a.name) - rank(b.name));
  // Reserve room for the header note + the "more sections" list so the TOTAL
  // output stays under budget (not just the heads) — overshooting would get the
  // whole block cut to a ~2KB preview, defeating the purpose.
  const headsBudget = Math.max(1200, budget - 1400);
  // perFile targets up to 6 verbatim heads; subtract ~100 for each head's
  // "…[Read full]" suffix so they all fit within headsBudget.
  const perFile = Math.max(550, Math.floor(headsBudget / 6) - 100);
  // README is a table of contents — never worth a verbatim slot; always demote
  // it to the Read-on-demand list. Override via SOMA_PREVIEW_META.
  const metaFiles = new Set(
    (process.env.SOMA_PREVIEW_META || 'README').split(',').map((s) => s.trim()),
  );
  const totalKB = Math.round(read.reduce((s, r) => s + r.content.length, 0) / 1024);
  const dir = read[0].file.replace(/\/[^/]*$/, '');

  const shown: string[] = [];
  const listed: string[] = [];
  let used = 0;
  for (const r of ordered) {
    if (metaFiles.has(r.name)) { listed.push(r.name); continue; }
    const headLen = Math.min(r.content.length, perFile);
    if (used + headLen <= headsBudget) {
      const head = r.content.length <= perFile
        ? r.content
        : r.content.slice(0, perFile).trimEnd() + `\n…[Read full: ${r.file}]`;
      shown.push(`## ${r.name}\n\n${head}`);
      used += head.length;
    } else {
      listed.push(r.name);
    }
  }

  const note = `${intro}\n\n[CURATED IDENTITY PREVIEW — full Soma ~${totalKB}KB / ${read.length} files. The highest-priority sections' openings are below verbatim. This identity is CANONICAL: Read the full file in ${dir}/ for depth on any topic (a goal, belief, preference, lesson). Do NOT treat this preview as the whole identity.]`;
  const rest = listed.length
    ? `\n\n---\n\n### More sections (Read \`${dir}/<NAME>.md\`): ${listed.join(', ')}`
    : '';
  return `<${tag}>\n${note}\n\n${shown.join('\n\n---\n\n')}${rest}\n</${tag}>`;
}

export { composeIdentity, boundedPreview, identityFromEnv, listSections, readSection } from './identity';
export type { IdentitySources, IdentityBundle, IdentitySection } from './identity';
