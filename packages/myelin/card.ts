/**
 * Card-shape primitives: which deck an engram's card belongs in, and how its
 * Front / Back fields are built.
 *
 * Myelin uses Anki's stock `Basic` note type (Front / Back) so it works on any
 * Anki install without a custom note type. Cards live in decks under a shared
 * parent (default `Connectome`):
 *
 *   <parent>::<Topic>    topic decks, chosen from the engram's tags through a
 *                        tag → deck map (e.g. `neuroscience=Neuroscience`)
 *   <parent>::Papers     cards for engrams whose `metadata.source` is `papers`
 *   <parent>::Notes      everything else
 *   <parent>::Suggested  quarantine for automatically suggested cards
 *
 * A topic tag wins over the papers source, so a neuroscience paper is studied
 * with neuroscience.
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

/** The deck names Myelin writes to. */
export interface MyelinDecks {
  /** The parent deck, e.g. `Connectome`. */
  parent: string;
  notes: string;
  papers: string;
  suggested: string;
  /** Lower-case engram tag → full topic deck name, e.g. `neuroscience` → `Connectome::Neuroscience`. */
  topics: Record<string, string>;
}

/**
 * Build the deck names under a parent deck (Anki nests decks with `::`).
 * `topics` maps an engram tag to a topic deck name under the parent.
 */
export function decksUnder(
  parent: string = DEFAULT_DECK_PARENT,
  topics: Record<string, string> = {},
): MyelinDecks {
  const p = parent.trim() || DEFAULT_DECK_PARENT;
  const topicDecks: Record<string, string> = {};
  for (const [tag, name] of Object.entries(topics)) {
    const t = normalizeTag(tag);
    const n = name.trim();
    if (t && n) topicDecks[t] = `${p}::${n}`;
  }
  return {
    parent: p,
    notes: `${p}::Notes`,
    papers: `${p}::Papers`,
    suggested: `${p}::Suggested`,
    topics: topicDecks,
  };
}

/** All decks, in display order: Notes, Papers, the topic decks, Suggested. */
export function allDecks(decks: MyelinDecks): string[] {
  const topicDecks = [...new Set(Object.values(decks.topics ?? {}))].sort();
  return [decks.notes, decks.papers, ...topicDecks, decks.suggested];
}

/**
 * Parse a tag → deck map from text such as `neuroscience=Neuroscience, vocab=Vocabulary`
 * (the `MYELIN_TOPIC_DECKS` format). Entries without `=` are ignored.
 */
export function parseTopicDecks(spec: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (spec ?? '').split(',')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const tag = normalizeTag(part.slice(0, i));
    const deck = part.slice(i + 1).trim();
    if (tag && deck) out[tag] = deck;
  }
  return out;
}

/**
 * Resolve a deck the caller asked for. A bare name (`Vocabulary`) goes under the
 * parent; a full name already under the parent is kept as is.
 */
export function resolveDeck(name: string, decks: MyelinDecks): string {
  const n = name.trim().replace(/^:+|:+$/g, '');
  if (!n) return decks.notes;
  return n === decks.parent || n.startsWith(`${decks.parent}::`) ? n : `${decks.parent}::${n}`;
}

function normalizeTag(tag: string): string {
  return tag.trim().replace(/^#/, '').toLowerCase();
}

/** Basic-model card fields. */
export interface CardFields {
  Front: string;
  Back: string;
}

/** Default source name that routes engrams to the Papers deck. */
export const DEFAULT_PAPERS_SOURCE = 'papers';

/**
 * Pick the deck for an engram's card. The first tag that names a topic deck
 * wins; otherwise paper-derived engrams get the Papers deck, so literature
 * review can be studied apart from everyday notes, and everything else goes to
 * the Notes deck.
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
  for (const tag of engram.tags ?? []) {
    const deck = decks.topics?.[normalizeTag(tag)];
    if (deck) return deck;
  }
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
