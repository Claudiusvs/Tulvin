/**
 * Heuristic suggestion pass.
 *
 * Scans semantic engrams that have no card yet, scores each by
 * `salience_score × (retrieval_count + 1)` (facts that matter and keep being
 * recalled are worth memorising), triples the score for engrams tagged
 * `anki`, and creates one Anki note per top candidate in the Suggested
 * quarantine deck. Each source engram gets a `metadata.myelin_card`
 * annotation with `provenance: 'auto-suggested'`, so later passes skip it.
 *
 * Every automatic card lands in the quarantine deck; nothing reaches the
 * main decks without an explicit `myelin_promote`. That keeps a scheduled
 * pass from flooding the daily review queue.
 *
 * The ranking is a pure function (`rankSuggestions`) so it can be tested
 * cheaply; `runSuggestPass` wires it to a Connectome and an AnkiClient.
 */

import type { Connectome } from '@connectome';
import type { AnkiClient } from './anki-client';
import { cardFieldsFromEngram, decksUnder, type MyelinDecks } from './card';

/** Per-row inputs to the pure ranking function. */
export interface SuggestRow {
  id: string;
  salience_score: number;
  retrieval_count: number;
  tags: readonly string[];
}

/** Per-row output of the pure ranking function. */
export interface SuggestRanked {
  id: string;
  score: number;
}

/**
 * Pure score function. Score = `salience_score × (retrieval_count + 1)`,
 * tripled when the engram carries the `anki` tag (an explicit "make this a
 * card" marker).
 * Returns the top `limit` rows by score, descending.
 */
export function rankSuggestions(rows: readonly SuggestRow[], limit: number): SuggestRanked[] {
  return rows
    .map((r) => {
      const base = r.salience_score * (r.retrieval_count + 1);
      const boost = r.tags.includes('anki') ? 3 : 1;
      return { id: r.id, score: base * boost };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

export interface SuggestPassConfig {
  /** How many cards to propose this pass. Default 10. */
  limit?: number;
  /** Over-fetch multiplier for ranking — the SQL pulls `limit × overFetch` candidates. Default 4. */
  overFetch?: number;
  /** Deck names; the suggested deck receives every new card. Default: `decksUnder()`. */
  decks?: MyelinDecks;
}

/**
 * One result row from a completed suggestion pass.
 */
export interface SuggestedCard {
  engram_id: string;
  anki_note_id: number;
  score: number;
  deck: string;
}

/**
 * Run a heuristic suggestion pass.
 *
 * Process:
 *   1. SQL query: rank top `limit × overFetch` un-carded semantic engrams
 *      by `salience_score × (retrieval_count + 1)` desc.
 *   2. Re-rank in code with the `anki`-tag boost; slice to `limit`.
 *   3. For each candidate: ensure deck → create note → annotate source
 *      with `provenance: 'auto-suggested'`.
 *
 * Failures from AnkiConnect (e.g. a duplicate note) are caught per-card
 * and skipped; the pass continues with the rest.
 */
export async function runSuggestPass(
  connectome: Connectome,
  anki: AnkiClient,
  config: SuggestPassConfig = {},
): Promise<{ candidates: SuggestedCard[]; scanned: number; skipped: number }> {
  const limit = config.limit ?? 10;
  const overFetch = config.overFetch ?? 4;
  const deck = (config.decks ?? decksUnder()).suggested;

  // 1. SQL: fetch candidates (already filtered by un-carded + nonzero salience).
  const sqlRows = connectome.storage.sqlite.db
    .query(
      `SELECT id, salience_score, retrieval_count, tags
         FROM engrams
        WHERE type = 'semantic'
          AND (json_extract(metadata, '$.myelin_card') IS NULL)
          AND salience_score > 0
        ORDER BY (salience_score * (retrieval_count + 1)) DESC
        LIMIT ?`,
    )
    .all(limit * overFetch) as Array<{
      id: string;
      salience_score: number;
      retrieval_count: number;
      tags: string | null;
    }>;

  // 2. Parse tags + re-rank with the boost.
  const rows: SuggestRow[] = sqlRows.map((r) => ({
    id: r.id,
    salience_score: r.salience_score,
    retrieval_count: r.retrieval_count,
    tags: r.tags ? (JSON.parse(r.tags) as string[]) : [],
  }));
  const ranked = rankSuggestions(rows, limit);

  // 3. Ensure the quarantine deck exists, then create one note per candidate.
  await anki.ensureDeck(deck);
  const candidates: SuggestedCard[] = [];
  let skipped = 0;
  for (const { id, score } of ranked) {
    const engram = connectome.storage.sqlite.get(id);
    if (!engram) {
      skipped++;
      continue;
    }
    const fields = cardFieldsFromEngram(engram);
    let noteId: number;
    try {
      noteId = await anki.createNote(deck, fields, ['myelin', 'suggested']);
    } catch {
      // A duplicate note or a transient AnkiConnect error skips this candidate only.
      skipped++;
      continue;
    }
    connectome.storage.sqlite.db.run(
      `UPDATE engrams SET metadata = json_set(coalesce(metadata, '{}'), '$.myelin_card', json(?)) WHERE id = ?`,
      [
        JSON.stringify({
          anki_note_id: noteId,
          deck,
          provenance: 'auto-suggested',
          created_at: Date.now(),
          score,
        }),
        id,
      ],
    );
    candidates.push({ engram_id: id, anki_note_id: noteId, score, deck });
  }

  return { candidates, scanned: sqlRows.length, skipped };
}
