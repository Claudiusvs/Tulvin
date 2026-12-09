/**
 * Myelin MCP tool provider.
 *
 * Registers five tools onto the Connectome MCP server:
 *   - `myelin_status`  AnkiConnect health and card counts per deck (read-only).
 *   - `myelin_enrol`   Create a card for one engram, stamp `metadata.myelin_card`
 *                      on it, and initialise its `review_state`.
 *   - `myelin_suggest` Heuristic pass that proposes cards into the quarantine deck.
 *   - `myelin_promote` Move a suggested card into its main deck.
 *   - `myelin_sync`    Apply Anki review outcomes back to `review_state`.
 *
 * These are sibling tools rather than extensions of `connectome_review_enrol`,
 * so the core substrate stays free of any Anki knowledge.
 */

import { z } from 'zod';
import type { Connectome, ToolProvider } from '@connectome';
import { AnkiClient, DEFAULT_ANKICONNECT_URL } from './anki-client';
import { cardFieldsFromEngram, deckForEngram, decksUnder, allDecks, resolveDeck, DEFAULT_PAPERS_SOURCE, type MyelinDecks } from './card';
import { runSuggestPass } from './suggest';
import { runSyncPass } from './sync';

/** Wrap a payload as an MCP `CallToolResult`. */
function ok(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

export interface MyelinToolProviderConfig {
  /** AnkiConnect endpoint. Defaults to `http://localhost:8765`. */
  ankiUrl?: string;
  /** Inject an `AnkiClient` (tests pass a mock to avoid live Anki calls). */
  anki?: AnkiClient;
  /** Parent deck for the Notes / Papers / topic / Suggested decks. Default `Connectome`. */
  deckParent?: string;
  /**
   * Engram tag → topic deck name under the parent, e.g. `{ neuroscience: 'Neuroscience' }`.
   * Parse `MYELIN_TOPIC_DECKS` with `parseTopicDecks`.
   */
  topicDecks?: Record<string, string>;
  /** Where myelin_suggest may draw from (`SuggestPassConfig.include`); see `parseSuggestFilter`. */
  suggestInclude?: readonly string[];
  /** Never suggest from these (`SuggestPassConfig.exclude`). */
  suggestExclude?: readonly string[];
  /**
   * The `source` name that routes engrams to the Papers deck instead of Notes.
   * Defaults to `DEFAULT_PAPERS_SOURCE` (`"papers"`). Override with
   * `MYELIN_PAPERS_SOURCE` to match a legacy store (e.g. `"cortex"`).
   */
  papersSource?: string;
}

export function createMyelinToolProvider(config: MyelinToolProviderConfig = {}): ToolProvider {
  const ankiUrl = config.ankiUrl ?? DEFAULT_ANKICONNECT_URL;
  const anki = config.anki ?? new AnkiClient({ url: ankiUrl });
  const decks: MyelinDecks = decksUnder(config.deckParent, config.topicDecks);
  const papersSource = config.papersSource ?? DEFAULT_PAPERS_SOURCE;

  return (server, connectome) => {
    server.registerTool(
      'myelin_status',
      {
        description:
          'Myelin status: AnkiConnect health and card counts per deck (Notes / Papers / topic decks / Suggested).',
        inputSchema: {},
      },
      async () => {
        let ankiAvailable = false;
        try {
          await anki.version();
          ankiAvailable = true;
        } catch {
          ankiAvailable = false;
        }
        let counts: Record<string, number> | null = null;
        if (ankiAvailable) {
          counts = {};
          for (const deck of allDecks(decks)) {
            try {
              const ids = await anki.findNotes(`deck:"${deck}"`);
              counts[deck] = ids.length;
            } catch {
              counts[deck] = -1;
            }
          }
        }
        return ok({ enabled: true, ankiAvailable, ankiUrl, decks: counts });
      },
    );

    server.registerTool(
      'myelin_enrol',
      {
        description:
          'Enrol an engram for spaced-repetition review: creates an Anki card in its deck (a topic deck when one of its tags names one, Papers for engrams whose source is papers, Notes otherwise; or the `deck` you pass, e.g. "Vocabulary", placed under the parent deck), annotates the source engram with `metadata.myelin_card`, and initialises substrate `review_state`. Idempotent: already-enrolled engrams are reported, not re-carded.',
        inputSchema: {
          engram_id: z.string(),
          deck: z.string().optional(),
          front: z.string().optional(),
          back: z.string().optional(),
          algorithm: z.enum(['sm2', 'fsrs', 'leitner']).optional(),
        },
      },
      async (args) => {
        const engram = connectome.storage.sqlite.get(args.engram_id);
        if (!engram) {
          return ok({ error: 'engram not found', engram_id: args.engram_id });
        }

        const existingCard = (engram.metadata as Record<string, unknown> | undefined)?.myelin_card;
        if (existingCard) {
          return ok({
            error: 'engram already enrolled',
            engram_id: args.engram_id,
            existing: existingCard,
          });
        }

        const deck = args.deck ? resolveDeck(args.deck, decks) : deckForEngram(engram, decks, papersSource);
        const fields = cardFieldsFromEngram(engram, args.front, args.back);

        try {
          await anki.ensureDeck(deck);
        } catch (err) {
          return ok({
            error: 'AnkiConnect unavailable — could not ensure deck',
            details: err instanceof Error ? err.message : String(err),
          });
        }

        let noteId: number;
        try {
          noteId = await anki.createNote(deck, fields, ['myelin']);
        } catch (err) {
          return ok({
            error: 'Anki note creation failed',
            details: err instanceof Error ? err.message : String(err),
          });
        }

        // Persist the annotation on the engram. `metadata` is a JSON column —
        // `json_set` patches in-place without rewriting other keys; `coalesce`
        // handles engrams whose metadata is currently null. Kuzu does not
        // store metadata, so no mirror is needed.
        const annotation = {
          anki_note_id: noteId,
          deck,
          provenance: 'manual' as const,
          created_at: Date.now(),
        };
        connectome.storage.sqlite.db.run(
          `UPDATE engrams SET metadata = json_set(coalesce(metadata, '{}'), '$.myelin_card', json(?)) WHERE id = ?`,
          [JSON.stringify(annotation), args.engram_id],
        );

        // Initialise the substrate's review_state (idempotent on the substrate side).
        await connectome.review.enrol(args.engram_id, args.algorithm);

        return ok({
          engram_id: args.engram_id,
          anki_note_id: noteId,
          deck,
          fields,
          algorithm: args.algorithm ?? '(default)',
        });
      },
    );

    server.registerTool(
      'myelin_promote',
      {
        description:
          'Promote a suggested card out of the Suggested quarantine deck into its main deck (its topic deck, Papers or Notes). Identify the card by `anki_note_id` OR by `engram_id`. Anki-moves the cards via `changeDeck` and updates the engram annotation to provenance: `manual`.',
        inputSchema: {
          anki_note_id: z.number().int().optional(),
          engram_id: z.string().optional(),
        },
      },
      async (args) => {
        if (!args.anki_note_id && !args.engram_id) {
          return ok({ error: 'either anki_note_id or engram_id is required' });
        }
        // Find the engram by whichever identifier was given.
        let engramId: string | null = null;
        if (args.engram_id) {
          engramId = args.engram_id;
        } else {
          const row = connectome.storage.sqlite.db
            .query(
              `SELECT id FROM engrams WHERE json_extract(metadata, '$.myelin_card.anki_note_id') = ? LIMIT 1`,
            )
            .get(args.anki_note_id ?? null) as { id: string } | null;
          engramId = row?.id ?? null;
        }
        if (!engramId) return ok({ error: 'no enrolled engram matches', ...args });

        const engram = connectome.storage.sqlite.get(engramId);
        if (!engram) return ok({ error: 'engram not found', engram_id: engramId });
        const card = (engram.metadata as Record<string, unknown> | undefined)?.myelin_card as
          | Record<string, unknown>
          | undefined;
        if (!card) return ok({ error: 'engram is not enrolled (no metadata.myelin_card)', engram_id: engramId });
        if (card.deck !== decks.suggested) {
          return ok({
            error: 'card is not in the suggested deck, nothing to promote',
            engram_id: engramId,
            current_deck: card.deck,
          });
        }

        const targetDeck = deckForEngram(engram, decks, papersSource);
        const noteId = Number(card.anki_note_id);

        // AnkiConnect changeDeck operates on cards (not notes) — look up the note's cards.
        let cardIds: number[];
        try {
          const info = await anki.notesInfo([noteId]);
          cardIds = info[0]?.cards ?? [];
        } catch (err) {
          return ok({ error: 'notesInfo failed', details: err instanceof Error ? err.message : String(err) });
        }
        if (cardIds.length === 0) return ok({ error: 'note has no cards', noteId });

        try {
          await anki.ensureDeck(targetDeck);
          await anki.changeDeck(cardIds, targetDeck);
        } catch (err) {
          return ok({
            error: 'AnkiConnect changeDeck failed',
            details: err instanceof Error ? err.message : String(err),
          });
        }

        // Update the engram annotation — deck + provenance.
        const updated = { ...card, deck: targetDeck, provenance: 'manual' as const, promoted_at: Date.now() };
        connectome.storage.sqlite.db.run(
          `UPDATE engrams SET metadata = json_set(coalesce(metadata, '{}'), '$.myelin_card', json(?)) WHERE id = ?`,
          [JSON.stringify(updated), engramId],
        );

        return ok({
          engram_id: engramId,
          anki_note_id: noteId,
          from: decks.suggested,
          to: targetDeck,
          cards_moved: cardIds.length,
        });
      },
    );

    server.registerTool(
      'myelin_sync',
      {
        description:
          "Anki → Connectome sync: pulls Anki review outcomes since each engram's `last_synced_at` and applies them to `review_state`. One-way (Anki owns the schedule) and idempotent.",
        inputSchema: {},
      },
      async () => {
        try {
          return ok(await runSyncPass(connectome, anki));
        } catch (err) {
          return ok({
            error: 'sync pass failed',
            details: err instanceof Error ? err.message : String(err),
          });
        }
      },
    );

    server.registerTool(
      'myelin_suggest',
      {
        description:
          'Heuristic suggestion pass: scores un-carded semantic engrams by `salience × (retrieval+1)` (boosted for the `anki` tag) and creates the top N as Anki cards in the Suggested quarantine deck. Nothing reaches the main decks without myelin_promote.',
        inputSchema: {
          limit: z.number().int().min(1).max(100).optional(),
        },
      },
      async (args) => {
        try {
          const result = await runSuggestPass(connectome, anki, {
            limit: args.limit,
            decks,
            include: config.suggestInclude,
            exclude: config.suggestExclude,
          });
          return ok(result);
        } catch (err) {
          return ok({
            error: 'suggest pass failed',
            details: err instanceof Error ? err.message : String(err),
          });
        }
      },
    );
  };
}
