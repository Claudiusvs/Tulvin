/**
 * Anki → Connectome sync-back.
 *
 * Pulls Anki's review log through AnkiConnect, turns each new outcome
 * (again / hard / good / easy) into a `connectome.review.update` call so the
 * engram's `review_state` follows the spacing algorithm, and records
 * `last_synced_at` in `metadata.myelin_card` so a re-run applies nothing twice.
 *
 * The sync is one-way on purpose: while a card exists, Anki owns the
 * schedule. Connectome's `review_state` is a reflection of it, used to weigh
 * retrieval, not to schedule reviews. Run it on demand (`myelin_sync`) or from
 * your own scheduler.
 */

import type { Connectome, ReviewDifficulty } from '@connectome';
import type { AnkiClient } from './anki-client';

/** Translate Anki's ease (1–4) to Connectome's `ReviewDifficulty`. */
export function difficultyFromEase(ease: 1 | 2 | 3 | 4): ReviewDifficulty {
  switch (ease) {
    case 1: return 'again';
    case 2: return 'hard';
    case 3: return 'good';
    case 4: return 'easy';
  }
}

/** A single engram with a known Anki note and its last-synced floor. */
interface EnrolledEngram {
  engram_id: string;
  anki_note_id: number;
  last_synced_at: number; // epoch ms; 0 if never synced
  myelin_card: Record<string, unknown>; // the full annotation, for re-write
}

/** One row of the per-engram sync result. */
export interface SyncResultRow {
  engram_id: string;
  anki_note_id: number;
  reviews_applied: number;
  last_synced_at: number;
}

export interface SyncPassResult {
  scanned: number;
  applied: number;
  rows: SyncResultRow[];
}

/**
 * Run a sync pass.
 *
 * Process:
 *   1. SQL: pull all engrams with `metadata.myelin_card.anki_note_id`.
 *   2. AnkiConnect `notesInfo` (batched) → map noteId → card ids.
 *   3. AnkiConnect `getReviewsOfCards` (batched) → review history.
 *   4. For each engram, find reviews newer than `last_synced_at`,
 *      call `connectome.review.update` per review (in timestamp order),
 *      bump `last_synced_at` to the max.
 *
 * Idempotent — a second run with no new Anki reviews applies zero
 * `connectome.review.update` calls.
 */
export async function runSyncPass(connectome: Connectome, anki: AnkiClient): Promise<SyncPassResult> {
  // 1. Enrolled engrams (those with metadata.myelin_card.anki_note_id).
  const rows = connectome.storage.sqlite.db
    .query(
      `SELECT id,
              json_extract(metadata, '$.myelin_card.anki_note_id') AS anki_note_id,
              json_extract(metadata, '$.myelin_card.last_synced_at') AS last_synced_at,
              json_extract(metadata, '$.myelin_card') AS card_json
         FROM engrams
        WHERE json_extract(metadata, '$.myelin_card.anki_note_id') IS NOT NULL`,
    )
    .all() as Array<{
      id: string;
      anki_note_id: number;
      last_synced_at: number | null;
      card_json: string | null;
    }>;

  const enrolled: EnrolledEngram[] = rows
    .filter((r) => typeof r.anki_note_id === 'number')
    .map((r) => ({
      engram_id: r.id,
      anki_note_id: Number(r.anki_note_id),
      last_synced_at: r.last_synced_at ?? 0,
      myelin_card: r.card_json ? (JSON.parse(r.card_json) as Record<string, unknown>) : {},
    }));

  if (enrolled.length === 0) {
    return { scanned: 0, applied: 0, rows: [] };
  }

  // 2. Bulk lookup: noteId → card ids.
  const noteIds = enrolled.map((e) => e.anki_note_id);
  const notesInfo = await anki.notesInfo(noteIds);
  const cardsByNote = new Map<number, number[]>();
  for (const ni of notesInfo) cardsByNote.set(ni.noteId, ni.cards);

  // 3. Bulk lookup: cardId → reviews.
  const allCards = notesInfo.flatMap((ni) => ni.cards);
  const reviewsByCard = await anki.getReviewsOfCards(allCards);

  // 4. Per engram, apply new reviews in chronological order.
  const result: SyncResultRow[] = [];
  let totalApplied = 0;

  for (const e of enrolled) {
    const cards = cardsByNote.get(e.anki_note_id) ?? [];
    const collected: Array<{ id: number; ease: 1 | 2 | 3 | 4 }> = [];
    for (const cardId of cards) {
      const reviews = reviewsByCard[String(cardId)] ?? [];
      for (const rev of reviews) {
        if (rev.id > e.last_synced_at) collected.push({ id: rev.id, ease: rev.ease });
      }
    }
    // Chronological order — let later reviews supersede earlier ones in the substrate.
    collected.sort((a, b) => a.id - b.id);

    let applied = 0;
    let maxTs = e.last_synced_at;
    for (const rev of collected) {
      try {
        await connectome.review.update(e.engram_id, difficultyFromEase(rev.ease));
        applied++;
        if (rev.id > maxTs) maxTs = rev.id;
      } catch {
        // Per-review failure isolation — skip and continue.
      }
    }

    if (applied > 0) {
      // Bump last_synced_at on the engram annotation.
      const updatedCard = { ...e.myelin_card, last_synced_at: maxTs };
      connectome.storage.sqlite.db.run(
        `UPDATE engrams SET metadata = json_set(coalesce(metadata, '{}'), '$.myelin_card', json(?)) WHERE id = ?`,
        [JSON.stringify(updatedCard), e.engram_id],
      );
    }

    result.push({
      engram_id: e.engram_id,
      anki_note_id: e.anki_note_id,
      reviews_applied: applied,
      last_synced_at: maxTs,
    });
    totalApplied += applied;
  }

  return { scanned: enrolled.length, applied: totalApplied, rows: result };
}
