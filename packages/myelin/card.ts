/**
 * Card-shape primitives: which deck an engram's card belongs in, and how its
 * Front / Back fields are built.
 *
 * Myelin uses Anki's stock `Basic` note type (Front / Back) so it works on any
 * Anki install without a custom note type. Cards live in three decks under a
 * shared parent (default `Connectome`):
 *
 *   <parent>::Notes      cards for engrams from your notes (and any other source)
 *   <parent>::Papers     cards for engrams whose `metadata.source` is `papers`
 *   <parent>::Suggested  quarantine for automatically suggested cards
 *
 * Suggested cards never land in the main decks on their own; a person
 * promotes them, which keeps an automatic pass from flooding the review queue.
 *
 * Card text is deterministic on purpose: pass explicit `front` / `back` when
 * you want hand-written (or model-written) wording; otherwise a semantic
 * triple becomes a question and its object the answer.
 */

import type { Engram } from '@connectome';

export const DEFAULT_DECK_PARENT = 'Connectome';

/** The three deck names Myelin writes to. */
export interface MyelinDecks {
  notes: string;
  papers: string;
  suggested: string;
}

/** Build the deck names under a parent deck (Anki nests decks with `::`). */
export function decksUnder(parent: string = DEFAULT_DECK_PARENT): MyelinDecks {
  const p = parent.trim() || DEFAULT_DECK_PARENT;
  return { notes: `${p}::Notes`, papers: `${p}::Papers`, suggested: `${p}::Suggested` };
}

/** All three decks, in display order. */
export function allDecks(decks: MyelinDecks): string[] {
  return [decks.notes, decks.papers, decks.suggested];
}

/** Basic-model card fields. */
export interface CardFields {
  Front: string;
  Back: string;
}

/** Default source name that routes engrams to the Papers deck. */
export const DEFAULT_PAPERS_SOURCE = 'papers';

/**
 * Pick the deck for an engram's card from its `metadata.source`. Paper-derived
 * engrams get their own deck so literature review can be studied apart from
 * everyday notes; everything else goes to the notes deck.
 *
 * `papersSource` controls which source name is treated as the papers source.
 * Defaults to `DEFAULT_PAPERS_SOURCE` (`"papers"`). Override with
 * `MYELIN_PAPERS_SOURCE` to match a legacy store (e.g. `"cortex"`).
 */
export function deckForEngram(
  engram: Engram,
  decks: MyelinDecks = decksUnder(),
  papersSource: string = DEFAULT_PAPERS_SOURCE,
): string {
  const source = engram.metadata?.source as string | undefined;
  return source === papersSource ? decks.papers : decks.notes;
}

/**
 * Construct Basic-model card fields from an engram plus optional overrides.
 *
 * Precedence:
 *   1. Both `front` and `back` given: used verbatim.
 *   2. A semantic engram with subject, predicate and object: a question built
 *      from the triple (either override still wins for its own field).
 *   3. Otherwise: a `Recall (engram <id>)` prompt with a JSON excerpt of the
 *      content as the answer.
 */
export function cardFieldsFromEngram(engram: Engram, front?: string, back?: string): CardFields {
  if (front && back) return { Front: front, Back: back };

  if (engram.type === 'semantic') {
    const c = engram.content as { subject?: string; predicate?: string; object?: unknown };
    if (c.subject && c.predicate && c.object !== undefined) {
      return {
        Front: front ?? `${c.subject} — ${c.predicate}?`,
        Back: back ?? String(c.object),
      };
    }
  }

  return {
    Front: front ?? `Recall (engram ${engram.id})`,
    Back: back ?? JSON.stringify(engram.content).slice(0, 1000),
  };
}
