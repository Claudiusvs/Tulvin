import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runNoteDrafts, registerNoteDraftsStation, NOTE_DRAFTS_STATION } from '../station';
import { enqueueSession, INBOX_REL } from '../drafts';

describe('note-drafts station', () => {
  test('drafts queued sessions through the injected model, with the profile', async () => {
    const vault = mkdtempSync(join(tmpdir(), 'nd-station-'));
    try {
      enqueueSession(vault, { session_id: 's', surface: 'discord', conversation: 'An idea worth keeping about memory. '.repeat(30) });
      let prompt = '';
      const ask = async (p: string) => {
        prompt = p;
        return JSON.stringify({ ideas: [{ title: 'Forgetting can be an active process', claim: 'Suppression studies suggest that forgetting is sometimes an active, controlled process rather than passive decay.', why: 'Core to the thesis.', tags: ['forgetting'] }] });
      };
      const r: any = await runNoteDrafts({ vault, ask, profile: { principal: 'Ada', assistant: 'Sage', agent: 'sage', about: 'a memory researcher' }, now: new Date('2026-12-18T12:00:00Z'), log: () => {} });
      expect(r.processed).toBe(1);
      expect(prompt).toContain('between Ada, a memory researcher, and their assistant Sage');
      expect(readdirSync(join(vault, INBOX_REL))).toEqual(['forgetting-can-be-an-active-process.md']);
      expect(readFileSync(join(vault, INBOX_REL, 'forgetting-can-be-an-active-process.md'), 'utf8')).toContain('agent: sage');
    } finally {
      rmSync(vault, { recursive: true, force: true });
    }
  });
  test('NOTE_DRAFTS=off skips', async () => {
    process.env.NOTE_DRAFTS = 'off';
    expect(await runNoteDrafts({ vault: '/nonexistent', ask: async () => '' })).toEqual({ skipped: 'off' });
    delete process.env.NOTE_DRAFTS;
  });
  test('registers an interval task', () => {
    const seen: [string, number][] = [];
    const s: any = { registerIntervalTask: (n: string, m: number) => seen.push([n, m]) };
    expect(registerNoteDraftsStation(s, { vault: '/v', ask: async () => '' })).toBe(NOTE_DRAFTS_STATION);
    expect(seen).toEqual([['note-drafts', 15]]);
  });
});
