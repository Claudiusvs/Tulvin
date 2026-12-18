/**
 * drafts.ts — suggested Zettelkasten notes, drafted from the person's sessions.
 *
 * Replaces the old per-day `0-inbox/note-suggestions/<date>-session-end/`
 * folders, whose "suggestions" were headings scraped from a session summary
 * ("Session", "Soma", "Europe") with no content.
 *
 * Two steps, so no model call ever runs inside a SessionEnd hook (Claude Code
 * gives those 1.5 seconds):
 *
 *   1. enqueueSession()  A SessionEnd hook, on every surface (Claude Code, a
 *                        Discord harness, Claude app chats), writes the
 *                        session's conversation to a queue in the vault:
 *                        3-resources/_operational/note-draft-queue/.
 *   2. processQueue()    A scheduled station (station.ts, every 15 minutes) asks
 *                        a model for at most three ideas worth a permanent note,
 *                        each stated in a few sentences, and writes each as one
 *                        fleeting draft in zettelkasten/_inbox/, linked to the
 *                        existing notes it relates to. The person rewrites the
 *                        keepers in their own words (vault-architecture: AI
 *                        drafts go to _inbox/; only the person writes permanent/).
 *
 * archiveStaleDrafts() moves these drafts (only these: `source: note-draft`)
 * that have sat in _inbox/ for 30 days to 4-archives/zettelkasten-inbox/,
 * per the vault rule "curate ruthlessly". It moves; it never deletes.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

/** Who the drafts are for, written into the prompt and the frontmatter. */
export interface DraftProfile {
  /** The person's name, as the conversation labels their turns. */
  principal: string;
  /** The assistant's name. */
  assistant: string;
  /** The `agent:` frontmatter value (lower-case). */
  agent: string;
  /** One clause on who the person is, e.g. "a researcher in cognitive neuroscience". Optional. */
  about?: string;
}

export const DEFAULT_PROFILE: DraftProfile = { principal: 'User', assistant: 'Assistant', agent: 'assistant' };

export const QUEUE_REL = '3-resources/_operational/note-draft-queue';
export const INBOX_REL = 'zettelkasten/_inbox';
export const ARCHIVE_REL = '4-archives/zettelkasten-inbox';
export const DRAFT_SOURCE = 'note-draft';
const MIN_CONVERSATION_CHARS = 600;
const MAX_CONVERSATION_CHARS = 40_000;

// ── Reading a transcript ────────────────────────────────────────────────────

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
  return '';
}

/**
 * The spoken part of a transcript (Claude Code JSONL, or the flat {ts, role,
 * text} lines a Discord harness and the chat recorder keep), as "<principal>:" /
 * "<assistant>:" turns. System reminders and tool traffic are left out. Long conversations
 * keep their opening and their last 30,000 characters.
 */
export function conversationText(path: string, principal = DEFAULT_PROFILE.principal, assistant = DEFAULT_PROFILE.assistant): string {
  let raw = '';
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    return '';
  }
  const turns: string[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    let role = '';
    let text = '';
    if (typeof e.role === 'string' && typeof e.text === 'string' && e.message === undefined) {
      role = e.role;
      text = e.text;
    } else if (e.type === 'user' || e.type === 'assistant') {
      role = e.message?.role ?? e.type;
      text = textOf(e.message?.content);
    }
    text = text.trim();
    if (!text || text.startsWith('<') || (role !== 'user' && role !== 'assistant')) continue;
    turns.push(`${role === 'user' ? principal : assistant}: ${text}`);
  }
  const all = turns.join('\n\n');
  if (all.length <= MAX_CONVERSATION_CHARS) return all;
  return all.slice(0, 8000) + '\n\n[… middle of the conversation left out …]\n\n' + all.slice(-(MAX_CONVERSATION_CHARS - 8000));
}

// ── Step 1: the queue ───────────────────────────────────────────────────────

export interface QueueItem {
  session_id: string;
  surface: string;
  created: string;
  conversation: string;
}

/** Queue a session for drafting. Returns the file written, or null when the conversation is too short. */
export function enqueueSession(vault: string, item: Omit<QueueItem, 'created'> & { created?: string }): string | null {
  if (item.conversation.length < MIN_CONVERSATION_CHARS) return null;
  const dir = join(vault, QUEUE_REL);
  mkdirSync(dir, { recursive: true });
  const created = item.created ?? new Date().toISOString();
  const name = `${created.slice(0, 10)}-${item.session_id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'session'}.json`;
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify({ ...item, created }, null, 2));
  return path;
}

// ── Step 2: drafting ────────────────────────────────────────────────────────

export interface Link {
  /** An existing note or wiki page title. */
  title: string;
  /** One sentence on why the two connect (the vault's rule: every link is an argument). */
  why: string;
}

export interface Idea {
  title: string;
  claim: string;
  why: string;
  quote?: string;
  /** permanent (the person's own idea) or literature (what a source says). */
  kind: 'permanent' | 'literature';
  /** 2–4 lower-case topic tags. */
  tags: string[];
  related: Link[];
}

export function draftPrompt(item: QueueItem, existingTitles: string[], profile: DraftProfile = DEFAULT_PROFILE): string {
  const p = profile.principal;
  return [
    `Below is a conversation between ${p}${profile.about ? `, ${profile.about},` : ''} and their assistant ${profile.assistant}.`,
    `${p} keeps a Zettelkasten (Luhmann/Ahrens smart notes): each permanent note states ONE idea, in their own words, that will still matter in a year.`,
    ``,
    `Find at most three ideas in this conversation that deserve a permanent note. Most conversations have none or one: operational chat, debugging, scheduling, tool setup, status updates and to-do items never qualify. An idea qualifies only if it is a claim, insight, argument, method principle or open question about ${p}'s field, their thinking or their craft that a reader could agree or disagree with.`,
    ``,
    `For each idea give:`,
    `- title: the idea as a short declarative statement (not a topic word), at most 12 words`,
    `- claim: the idea in 2 to 4 plain sentences, specific enough to argue with`,
    `- why: one sentence on why it matters to ${p}'s work`,
    `- quote: the shortest exact excerpt from the conversation it rests on (at most 300 characters)`,
    `- kind: "permanent" if it is ${p}'s own idea or a synthesis, "literature" if it reports what one source says`,
    `- tags: 2 to 4 lower-case topic tags (kebab-case, field terms such as "memory-suppression", "predictive-coding", "research-method"), never "inbox" or "ai"`,
    `- related: up to 4 entries {"title", "why"} from the EXISTING NOTES list that this idea extends, supports or contradicts: the exact title, and one sentence on why they connect ([] if none)`,
    ``,
    `Answer with JSON only: {"ideas": [ ... ]}. If nothing qualifies, answer {"ideas": []}.`,
    ``,
    `EXISTING NOTES and wiki pages (${existingTitles.length}):`,
    existingTitles.slice(0, 400).join('\n') || '(none)',
    ``,
    `CONVERSATION (${item.surface}, ${item.created.slice(0, 10)}):`,
    item.conversation,
  ].join('\n');
}

/** Parse a model answer into at most three well-formed ideas. */
export function parseIdeas(answer: string): Idea[] {
  const m = answer.match(/\{[\s\S]*\}/);
  if (!m) return [];
  let j: any;
  try {
    j = JSON.parse(m[0]);
  } catch {
    return [];
  }
  const s = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
  return (Array.isArray(j?.ideas) ? j.ideas : [])
    .map((i: any) => ({
      title: s(i?.title, 140),
      claim: s(i?.claim, 1200),
      why: s(i?.why, 400),
      quote: s(i?.quote, 300) || undefined,
      kind: i?.kind === 'literature' ? 'literature' : 'permanent',
      tags: Array.isArray(i?.tags)
        ? [...new Set(i.tags.map((t: unknown) => slugify(s(t, 40))).filter((t: string) => t && t !== 'note' && t !== 'inbox' && t !== 'ai-draft'))].slice(0, 4)
        : [],
      related: Array.isArray(i?.related)
        ? i.related
            .map((r: any) => (typeof r === 'string' ? { title: s(r, 200), why: '' } : { title: s(r?.title, 200), why: s(r?.why, 300) }))
            .filter((r: Link) => r.title)
            .slice(0, 4)
        : [],
    }))
    .filter((i: Idea) => i.title.length >= 8 && i.claim.length >= 40)
    .slice(0, 3);
}

export function slugify(title: string): string {
  return title.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'note';
}

/** Titles of the notes in zettelkasten/ and wiki/ (file names without .md), the drafts inbox excluded. */
export function existingNoteTitles(vault: string): string[] {
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > 4 || !existsSync(d)) return;
    for (const name of readdirSync(d)) {
      if (name.startsWith('.') || name === '_inbox' || name === '_templates') continue;
      const p = join(d, name);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(p, depth + 1);
      else if (name.endsWith('.md')) out.push(name.slice(0, -3));
    }
  };
  walk(join(vault, 'zettelkasten'), 0);
  walk(join(vault, 'wiki'), 0);
  return [...new Set(out.filter((t) => t !== 'CLAUDE' && t !== 'README'))].sort();
}

/** Every note file name in zettelkasten/ (drafts included), lower-cased, for duplicate checks. */
function allNoteSlugs(vault: string): Set<string> {
  const set = new Set<string>();
  for (const t of existingNoteTitles(vault)) set.add(slugify(t));
  const inbox = join(vault, INBOX_REL);
  if (existsSync(inbox)) for (const f of readdirSync(inbox)) if (f.endsWith('.md')) set.add(slugify(f.slice(0, -3)));
  return set;
}

export function renderDraft(idea: Idea, item: QueueItem, known: Set<string>, now = new Date(), profile: DraftProfile = DEFAULT_PROFILE): string {
  const review = new Date(now.getTime() + 30 * 86_400_000).toISOString().slice(0, 10);
  const links = idea.related.filter((r) => known.has(r.title));
  const yaml = (v: string) => JSON.stringify(v);
  return [
    '---',
    `title: ${yaml(idea.title)}`,
    'type: fleeting',
    `suggested_type: ${idea.kind}`,
    'status: suggestion',
    `source: ${DRAFT_SOURCE}`,
    'ai_generated: true',
    `agent: ${profile.agent}`,
    `created: ${now.toISOString()}`,
    `review_by: ${review}`,
    `session: ${yaml(item.session_id)}`,
    `surface: ${yaml(item.surface)}`,
    `tags: [${['inbox', 'ai-draft', ...idea.tags].join(', ')}]`,
    `related: [${links.map((l) => yaml(`[[${l.title}]]`)).join(', ')}]`,
    '---',
    '',
    `# ${idea.title}`,
    '',
    idea.claim,
    '',
    `**Why it may matter:** ${idea.why}`,
    '',
    ...(idea.quote ? [`> ${idea.quote}`, `> — from a ${item.surface} session on ${item.created.slice(0, 10)}`, ''] : []),
    ...(links.length ? ['## Candidate links', '', ...links.map((l) => `- [[${l.title}]]${l.why ? ` — ${l.why}` : ''}`), ''] : []),
    '---',
    '_An AI draft from your session, not your note. Rewrite it in your own words and move it to permanent/ (or literature/), keeping only the links you agree with; or let it go: drafts left here 30 days are moved to 4-archives/zettelkasten-inbox/._',
    '',
  ].join('\n');
}

export type Ask = (prompt: string) => Promise<string>;

export interface ProcessResult {
  processed: number;
  drafts: string[];
  failed: string[];
}

/** Draft notes for every queued session; a queue item is removed only once it has been handled. */
export async function processQueue(vault: string, ask: Ask, opts: { limit?: number; now?: () => Date; profile?: DraftProfile } = {}): Promise<ProcessResult> {
  const dir = join(vault, QUEUE_REL);
  const result: ProcessResult = { processed: 0, drafts: [], failed: [] };
  if (!existsSync(dir)) return result;
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort().slice(0, opts.limit ?? 10);
  if (!files.length) return result;
  const titles = existingNoteTitles(vault);
  const known = new Set(titles);
  const inbox = join(vault, INBOX_REL);
  const doneDir = join(dir, 'done');
  for (const f of files) {
    const path = join(dir, f);
    let item: QueueItem;
    try {
      item = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      result.failed.push(f);
      continue;
    }
    let ideas: Idea[];
    try {
      ideas = parseIdeas(await ask(draftPrompt(item, titles, opts.profile)));
    } catch {
      result.failed.push(f);
      continue;
    }
    const taken = allNoteSlugs(vault);
    mkdirSync(inbox, { recursive: true });
    for (const idea of ideas) {
      const slug = slugify(idea.title);
      if (taken.has(slug)) continue;
      const out = join(inbox, `${slug}.md`);
      writeFileSync(out, renderDraft(idea, item, known, opts.now?.() ?? new Date(), opts.profile), { flag: 'wx' });
      taken.add(slug);
      result.drafts.push(relative(vault, out));
    }
    mkdirSync(doneDir, { recursive: true });
    renameSync(path, join(doneDir, f));
    result.processed++;
  }
  return result;
}

/** Move these AI drafts (never the person's own notes) that sat in _inbox/ for `days` to the archive. */
export function archiveStaleDrafts(vault: string, now = new Date(), days = 30): string[] {
  const inbox = join(vault, INBOX_REL);
  if (!existsSync(inbox)) return [];
  const moved: string[] = [];
  const cutoff = now.getTime() - days * 86_400_000;
  for (const f of readdirSync(inbox)) {
    if (!f.endsWith('.md')) continue;
    const p = join(inbox, f);
    const head = readFileSync(p, 'utf8').slice(0, 1200);
    if (!new RegExp(`^source: ${DRAFT_SOURCE}$`, 'm').test(head)) continue;
    const created = Date.parse(head.match(/^created: (.+)$/m)?.[1] ?? '');
    if (!Number.isFinite(created) || created > cutoff) continue;
    const dest = join(vault, ARCHIVE_REL);
    mkdirSync(dest, { recursive: true });
    let target = join(dest, f);
    if (existsSync(target)) target = join(dest, `${basename(f, '.md')}-${now.toISOString().slice(0, 10)}.md`);
    renameSync(p, target);
    moved.push(relative(vault, target));
  }
  return moved;
}
