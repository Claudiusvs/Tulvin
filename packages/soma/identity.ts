/**
 * The identity bundle: everything a session should start with, as one value.
 *
 * Claude Code gets this from SessionStart hooks that print blocks to stdout.
 * Chat apps run no hooks, so the same blocks are served over MCP
 * (`load_identity`, `identity://…`). Both paths build the blocks here, from
 * the same files and with the same truncation rules, so an app connector and
 * a terminal session see the same assistant.
 *
 * Sections, in order (each optional):
 *   principal  the principal's Soma           <{principal}-soma>
 *   pinned     globally pinned memories        <{principal}-pinned-memories>
 *   persona    the assistant persona's Soma    <agent-soma>
 *   hot-cache  the tail of recent activity     <hot-cache>
 *   mistakes   the lessons ledger, bounded     <mistakes-learned>
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSomaBlock } from './index';

export interface IdentitySources {
  /** Display name of the principal, e.g. "Bruce". */
  principalName: string;
  /** Folder of the principal's Soma files. */
  principalDir?: string;
  /** Pinned-memories file; excluded from the Soma list when it sits in principalDir. */
  pinnedFile?: string;
  /** Display name of the assistant persona, e.g. "Assistant". */
  personaName?: string;
  personaDir?: string;
  /** Recent-activity file; its last ~500 characters are shown. */
  hotCacheFile?: string;
  /** Lessons ledger; a bounded opening is shown. */
  mistakesFile?: string;
  /** Section priority for the Soma previews (comma-separated file names). */
  priority?: string;
}

export interface IdentitySection {
  name: 'principal' | 'pinned' | 'persona' | 'hot-cache' | 'mistakes';
  text: string;
}

export interface IdentityBundle {
  sections: IdentitySection[];
  text: string;
}

/** Same priority the Claude Code hooks use. */
export const DEFAULT_IDENTITY_PRIORITY =
  'PINNED,SOMA,BELIEFS,STRATEGIES,GOALS,NARRATIVES,MISSION,LEARNED,CHALLENGES,PROJECTS,MODELS,IDEAS';

/**
 * Bounded opening of a long document plus a pointer to the full text.
 * Budget: `INJECT_PREVIEW_BUDGET` (default 6800); `INJECT_PREVIEW_DISABLE=1` returns it whole.
 */
export function boundedPreview(content: string, opts: { label: string; readPath: string; budget?: number }): string {
  if (process.env.INJECT_PREVIEW_DISABLE === '1') return content;
  const fallback = opts.budget ?? 6800;
  const budget = Math.max(1000, parseInt(process.env.INJECT_PREVIEW_BUDGET || String(fallback), 10) || fallback);
  if (content.length <= budget) return content;
  const kb = Math.round(content.length / 1024);
  return (
    content.slice(0, budget).trimEnd() +
    `\n\n…[TRUNCATED — shown above is the first ~${budget} chars of the full ${opts.label} (~${kb}KB). This is CANONICAL: Read \`${opts.readPath}\` for the complete content when a task needs it.]`
  );
}

function markdownFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  try {
    // Directory order, not sorted: the hooks list files the same way, and the
    // preview's own priority decides what is shown first.
    return readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => join(dir, f));
  } catch {
    return [];
  }
}

function readOrEmpty(path: string | undefined): string {
  if (!path || !existsSync(path)) return '';
  try {
    return readFileSync(path, 'utf-8');
  } catch {
    return '';
  }
}

/**
 * Build the identity bundle. `full` shows every Soma and pinned file whole
 * (no hook-size limit applies over MCP); recent activity and the ledger stay
 * bounded either way.
 */
export function composeIdentity(src: IdentitySources, opts: { full?: boolean } = {}): IdentityBundle {
  const sections: IdentitySection[] = [];
  const priority = src.priority ?? process.env.SOMA_PREVIEW_PRIORITY ?? DEFAULT_IDENTITY_PRIORITY;
  const p = src.principalName;
  const key = p.toLowerCase();

  if (src.principalDir) {
    const files = markdownFiles(src.principalDir).filter((f) => f !== src.pinnedFile);
    const block = files.length
      ? loadSomaBlock(files, `${key}-soma`, `${p}'s Principal Identity Layer:`, { priority, full: opts.full })
      : '';
    if (block) {
      sections.push({ name: 'principal', text: block });
      // The hook prints pinned memories only after a Soma block.
      const pinnedRaw = readOrEmpty(src.pinnedFile);
      if (pinnedRaw) {
        const cap = Math.max(600, parseInt(process.env.SOMA_PINNED_BUDGET || '1800', 10) || 1800);
        const content =
          opts.full || pinnedRaw.length <= cap
            ? pinnedRaw
            : pinnedRaw.slice(0, cap).trimEnd() + `\n…[Read the full pinned list: ${src.pinnedFile}]`;
        sections.push({
          name: 'pinned',
          text: `<${key}-pinned-memories>
Globally-persistent facts/preferences for ${p} (auto-loaded every session, separate from the identity layer):

${content}
</${key}-pinned-memories>`,
        });
      }
    }
  }

  if (src.personaDir && src.personaName) {
    const files = markdownFiles(src.personaDir);
    const block = files.length
      ? loadSomaBlock(files, 'agent-soma', `${src.personaName}'s Identity Layer:`, { priority, full: opts.full })
      : '';
    if (block) sections.push({ name: 'persona', text: block });
  }

  const hot = readOrEmpty(src.hotCacheFile);
  if (hot.trim() !== '') {
    const recent = hot.length > 500 ? '...' + hot.slice(-500) : hot;
    sections.push({ name: 'hot-cache', text: `<hot-cache>\nRecent Activity (last ~500 chars):\n\n${recent}\n</hot-cache>` });
  }

  const mistakes = readOrEmpty(src.mistakesFile);
  if (mistakes.trim() !== '') {
    sections.push({
      name: 'mistakes',
      text: `<mistakes-learned>\nCommon Mistakes to Avoid:\n\n${boundedPreview(mistakes, { label: 'mistakes ledger', readPath: src.mistakesFile! })}\n</mistakes-learned>`,
    });
  }

  return { sections, text: sections.map((s) => s.text).join('\n\n') };
}

/** Section ids readable one at a time: soma/<NAME>, persona/<NAME>, pinned, hot-cache, mistakes. */
export function listSections(src: IdentitySources): string[] {
  const names = (dir?: string) =>
    markdownFiles(dir ?? '').map((f) => f.slice(f.lastIndexOf('/') + 1, -3));
  const out: string[] = [];
  for (const n of names(src.principalDir)) {
    if (src.pinnedFile && join(src.principalDir!, `${n}.md`) === src.pinnedFile) continue;
    out.push(`soma/${n}`);
  }
  if (src.pinnedFile && existsSync(src.pinnedFile)) out.push('pinned');
  if (src.personaName) for (const n of names(src.personaDir)) out.push(`persona/${n}`);
  if (src.hotCacheFile && existsSync(src.hotCacheFile)) out.push('hot-cache');
  if (src.mistakesFile && existsSync(src.mistakesFile)) out.push('mistakes');
  return out;
}

/** The full text of one section, or null when it does not exist. Never leaves the configured folders. */
export function readSection(src: IdentitySources, id: string): string | null {
  if (!listSections(src).includes(id)) return null;
  const m = /^(soma|persona)\/([A-Za-z0-9_.-]+)$/.exec(id);
  if (m) {
    const dir = m[1] === 'soma' ? src.principalDir : src.personaDir;
    return readOrEmpty(join(dir!, `${m[2]}.md`)) || null;
  }
  if (id === 'pinned') return readOrEmpty(src.pinnedFile) || null;
  if (id === 'hot-cache') return readOrEmpty(src.hotCacheFile) || null;
  if (id === 'mistakes') return readOrEmpty(src.mistakesFile) || null;
  return null;
}

/**
 * Identity sources from the environment, or null when no Soma is configured.
 *
 *   CONNECTOME_IDENTITY_SOMA_DIR      the principal's Soma folder (required)
 *   CONNECTOME_IDENTITY_PRINCIPAL     the principal's name (default "the user")
 *   CONNECTOME_IDENTITY_PINNED        pinned-memories file (default <SOMA_DIR>/PINNED.md if present)
 *   CONNECTOME_IDENTITY_PERSONA       the assistant persona's name
 *   CONNECTOME_IDENTITY_PERSONA_DIR   the persona's Soma folder
 *   CONNECTOME_IDENTITY_HOT_CACHE     recent-activity file
 *   CONNECTOME_IDENTITY_MISTAKES      lessons ledger
 */
export function identityFromEnv(env: Record<string, string | undefined> = process.env): IdentitySources | null {
  const dir = env.CONNECTOME_IDENTITY_SOMA_DIR;
  if (!dir) return null;
  const defaultPinned = join(dir, 'PINNED.md');
  return {
    principalName: env.CONNECTOME_IDENTITY_PRINCIPAL || 'the user',
    principalDir: dir,
    pinnedFile: env.CONNECTOME_IDENTITY_PINNED || (existsSync(defaultPinned) ? defaultPinned : undefined),
    personaName: env.CONNECTOME_IDENTITY_PERSONA || undefined,
    personaDir: env.CONNECTOME_IDENTITY_PERSONA_DIR || undefined,
    hotCacheFile: env.CONNECTOME_IDENTITY_HOT_CACHE || undefined,
    mistakesFile: env.CONNECTOME_IDENTITY_MISTAKES || undefined,
  };
}
