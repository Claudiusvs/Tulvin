import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { archiveStaleDrafts, conversationText, draftPrompt, enqueueSession, existingNoteTitles, parseIdeas, processQueue, renderDraft, slugify, QUEUE_REL, INBOX_REL, ARCHIVE_REL } from '../drafts';

let vault: string;
beforeEach(() => { vault = mkdtempSync(join(tmpdir(), 'note-drafts-')); });
afterEach(() => rmSync(vault, { recursive: true, force: true }));

const long = 'Retrieval suppression may weaken the trace itself. '.repeat(20);
const ANSWER = JSON.stringify({ ideas: [
  { title: 'Suppression weakens the trace, not only access to it', claim: 'Think/No-Think studies show below-baseline recall on independent probes, which suggests the memory representation itself is weakened.', why: 'It bears on how suppression results are read.', quote: 'may weaken the trace itself', kind: 'permanent', tags: ['Memory Suppression', 'inhibition', 'inbox'], related: [{ title: 'think-no-think-paradigm', why: 'It is the paradigm the claim rests on.' }, { title: 'not-a-real-note', why: 'x' }] },
  { title: 'short', claim: 'too short' },
] });

describe('reading and queueing', () => {
  test('conversationText reads Claude Code and flat transcripts and drops reminders', () => {
    const p = join(vault, 't.jsonl');
    writeFileSync(p, [
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'What does suppression do?' } }),
      JSON.stringify({ type: 'user', message: { role: 'user', content: '<system-reminder>x</system-reminder>' } }),
      JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'It weakens the trace.' }, { type: 'tool_use', name: 'Bash' }] } }),
      JSON.stringify({ ts: 't', role: 'user', text: 'And flat lines?' }),
    ].join('\n'));
    expect(conversationText(p, 'Ada', 'Sage')).toBe('Ada: What does suppression do?\n\nSage: It weakens the trace.\n\nAda: And flat lines?');
  });
  test('short conversations are not queued; others are', () => {
    expect(enqueueSession(vault, { session_id: 's', surface: 'discord', conversation: 'hi' })).toBeNull();
    const p = enqueueSession(vault, { session_id: 'abc/def', surface: 'discord', conversation: long, created: '2026-12-18T10:00:00Z' })!;
    expect(p.endsWith(join(QUEUE_REL, '2026-12-18-abcdef.json'))).toBe(true);
  });
});

describe('drafting', () => {
  test('parseIdeas keeps well-formed ideas, cleans tags, caps at three', () => {
    const ideas = parseIdeas('Sure!\n' + ANSWER);
    expect(ideas.length).toBe(1);
    expect(ideas[0].tags).toEqual(['memory-suppression', 'inhibition']);
    expect(ideas[0].kind).toBe('permanent');
    expect(parseIdeas('no json')).toEqual([]);
    expect(parseIdeas(JSON.stringify({ ideas: Array(5).fill(JSON.parse(ANSWER).ideas[0]) })).length).toBe(3);
  });
  test('the prompt lists existing notes and wiki pages', () => {
    mkdirSync(join(vault, 'zettelkasten', 'permanent'), { recursive: true });
    mkdirSync(join(vault, 'wiki'), { recursive: true });
    writeFileSync(join(vault, 'zettelkasten', 'permanent', 'think-no-think-paradigm.md'), 'x');
    writeFileSync(join(vault, 'wiki', 'llm-wiki.md'), 'x');
    writeFileSync(join(vault, 'wiki', 'CLAUDE.md'), 'x');
    expect(existingNoteTitles(vault)).toEqual(['llm-wiki', 'think-no-think-paradigm']);
    expect(draftPrompt({ session_id: 's', surface: 'discord', created: '2026-12-18T00:00:00Z', conversation: 'c' }, ['a', 'b'])).toContain('EXISTING NOTES and wiki pages (2):\na\nb');
  });
  test('renderDraft writes the agreed frontmatter, and only links to notes that exist', () => {
    const [idea] = parseIdeas(ANSWER);
    const md = renderDraft(idea, { session_id: 'sess-1', surface: 'claude-app', created: '2026-12-18T09:00:00Z', conversation: '' }, new Set(['think-no-think-paradigm']), new Date('2026-12-18T12:00:00Z'));
    for (const line of ['type: fleeting', 'suggested_type: permanent', 'status: suggestion', 'source: note-draft', 'ai_generated: true', 'agent: assistant', 'created: 2026-12-18T12:00:00.000Z', 'review_by: 2027-01-17', 'session: "sess-1"', 'surface: "claude-app"', 'tags: [inbox, ai-draft, memory-suppression, inhibition]', 'related: ["[[think-no-think-paradigm]]"]']) expect(md).toContain(line);
    expect(md).toContain('- [[think-no-think-paradigm]] — It is the paradigm the claim rests on.');
    expect(md).not.toContain('not-a-real-note');
    expect(md).toContain('> may weaken the trace itself');
  });
  test('processQueue writes one draft per idea, skips duplicates, and files the queue item away', async () => {
    enqueueSession(vault, { session_id: 's1', surface: 'discord', conversation: long });
    enqueueSession(vault, { session_id: 's2', surface: 'discord', conversation: long });
    const r = await processQueue(vault, async () => ANSWER);
    expect(r.processed).toBe(2);
    expect(r.drafts).toEqual([join(INBOX_REL, slugify('Suppression weakens the trace, not only access to it') + '.md')]);
    expect(readdirSync(join(vault, QUEUE_REL)).filter((f) => f.endsWith('.json'))).toEqual([]);
    expect(readdirSync(join(vault, QUEUE_REL, 'done')).length).toBe(2);
  });
  test('a failed model call leaves the item queued', async () => {
    enqueueSession(vault, { session_id: 's1', surface: 'discord', conversation: long });
    const r = await processQueue(vault, async () => { throw new Error('quota'); });
    expect(r.processed).toBe(0);
    expect(r.failed.length).toBe(1);
    expect(readdirSync(join(vault, QUEUE_REL)).filter((f) => f.endsWith('.json')).length).toBe(1);
  });
});

describe('archiveStaleDrafts', () => {
  test('moves only its own drafts older than 30 days, never deletes, never touches the person\'s notes', () => {
    const inbox = join(vault, INBOX_REL);
    mkdirSync(inbox, { recursive: true });
    writeFileSync(join(inbox, 'old.md'), '---\nsource: note-draft\ncreated: 2026-10-01T00:00:00Z\n---\n');
    writeFileSync(join(inbox, 'new.md'), '---\nsource: note-draft\ncreated: 2026-12-10T00:00:00Z\n---\n');
    writeFileSync(join(inbox, 'mine.md'), '---\ncreated: 2026-01-01T00:00:00Z\n---\nAda wrote this\n');
    const moved = archiveStaleDrafts(vault, new Date('2026-12-18T00:00:00Z'));
    expect(moved).toEqual([join(ARCHIVE_REL, 'old.md')]);
    expect(existsSync(join(inbox, 'new.md'))).toBe(true);
    expect(existsSync(join(inbox, 'mine.md'))).toBe(true);
    expect(readFileSync(join(vault, ARCHIVE_REL, 'old.md'), 'utf8')).toContain('source: note-draft');
  });
});
