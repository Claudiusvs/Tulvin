/**
 * Myelin: spaced repetition for Connectome engrams, with Anki as the review app.
 *
 * Connectome already keeps a `review_state` per engram and ships the spacing
 * algorithms (SM-2 / FSRS / Leitner). Myelin adds the bridge to Anki through
 * the AnkiConnect add-on: it turns engrams into cards, marks the source
 * engram so it is never carded twice, proposes cards on its own into a
 * quarantine deck, and syncs Anki's review outcomes back into `review_state`.
 * Anki stays the place where you actually review.
 */

export {
  AnkiClient,
  isAnkiAvailable,
  DEFAULT_ANKICONNECT_URL,
  type AnkiClientConfig,
  type CreateNoteFields,
} from './anki-client';

export {
  cardFieldsFromEngram,
  deckForEngram,
  decksUnder,
  allDecks,
  parseTopicDecks,
  resolveDeck,
  DEFAULT_DECK_PARENT,
  DEFAULT_PAPERS_SOURCE,
  type CardFields,
  type MyelinDecks,
} from './card';

export { createMyelinToolProvider, type MyelinToolProviderConfig } from './tools';

export {
  parseSuggestFilter,
  rankSuggestions,
  runSuggestPass,
  type SuggestRow,
  type SuggestRanked,
  type SuggestPassConfig,
  type SuggestedCard,
} from './suggest';

export {
  runSyncPass,
  difficultyFromEase,
  type SyncPassResult,
  type SyncResultRow,
} from './sync';
