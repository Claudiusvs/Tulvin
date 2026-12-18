/**
 * station.ts — the scheduled half of note drafts.
 *
 * Every 15 minutes it drafts notes for the sessions the SessionEnd hook queued
 * (drafts.ts processQueue), and once a day it moves AI drafts left in _inbox/
 * for 30 days to the archive (archiveStaleDrafts). It writes only new files in
 * zettelkasten/_inbox/ and never touches a note the person wrote.
 *
 * The model call is injected (`ask`), so any harness can run it: Tulvin's
 * autonomous harness, or an instance's own scheduler.
 *
 *   NOTE_DRAFTS=off   turns the station off
 */

import type { SchedulerHandle } from '../harness/scheduler';
import { archiveStaleDrafts, processQueue, type Ask, type DraftProfile, type ProcessResult } from './drafts';

export const NOTE_DRAFTS_STATION = 'note-drafts';

export interface NoteDraftsOptions {
  /** Vault root. */
  vault: string;
  ask: Ask;
  profile?: DraftProfile;
  now?: Date;
  log?: (entry: Record<string, unknown>) => void;
}

let lastArchiveDay = '';

export async function runNoteDrafts(o: NoteDraftsOptions): Promise<(ProcessResult & { archived: string[] }) | { skipped: 'off' }> {
  if (process.env.NOTE_DRAFTS === 'off') return { skipped: 'off' };
  const now = o.now ?? new Date();
  const log = o.log ?? ((e) => console.log(JSON.stringify({ ts: Date.now(), level: 'info', station: NOTE_DRAFTS_STATION, ...e })));
  const result = await processQueue(o.vault, o.ask, { now: () => now, profile: o.profile });
  if (result.processed || result.failed.length) log({ processed: result.processed, drafts: result.drafts, failed: result.failed });
  let archived: string[] = [];
  const day = now.toISOString().slice(0, 10);
  if (day !== lastArchiveDay) {
    lastArchiveDay = day;
    archived = archiveStaleDrafts(o.vault, now);
    if (archived.length) log({ archived });
  }
  return { ...result, archived };
}

/** Schedule the station every `minutes` (default 15) on the harness scheduler. */
export function registerNoteDraftsStation(scheduler: SchedulerHandle, o: Omit<NoteDraftsOptions, 'now'>, minutes = 15): string {
  scheduler.registerIntervalTask(NOTE_DRAFTS_STATION, minutes, async () => void (await runNoteDrafts(o)));
  return NOTE_DRAFTS_STATION;
}
