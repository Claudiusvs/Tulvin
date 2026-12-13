/**
 * AnkiConnect HTTP client: Myelin's gateway to Anki.
 *
 * AnkiConnect is an Anki add-on that serves Anki's collection over local HTTP
 * (default `http://localhost:8765`). Myelin calls it directly, so the only
 * requirement is Anki desktop running with the add-on installed.
 *
 * Protocol: AnkiConnect v6, a POST of `{ action, version: 6, params }`
 * answered by `{ result, error: null | string }`.
 */

export const DEFAULT_ANKICONNECT_URL = 'http://localhost:8765';

export interface AnkiClientConfig {
  /** AnkiConnect endpoint. Defaults to `http://localhost:8765`. */
  url?: string;
  /** Anki note-type used for card creation. Defaults to `Basic` (Front/Back fields). */
  defaultModel?: string;
}

/** Field map for a Basic-model card. */
export interface CreateNoteFields {
  Front: string;
  Back: string;
}

/**
 * Lightweight typed wrapper over AnkiConnect. Each method maps to one
 * AnkiConnect action; errors surface as thrown `Error`s (the caller's job to
 * catch and translate into clean MCP responses).
 */
export class AnkiClient {
  private readonly url: string;
  private readonly defaultModel: string;

  constructor(config: AnkiClientConfig = {}) {
    this.url = (config.url ?? DEFAULT_ANKICONNECT_URL).replace(/\/$/, '');
    this.defaultModel = config.defaultModel ?? 'Basic';
  }

  /** Invoke an AnkiConnect action. Throws on HTTP error or AnkiConnect's `error` field. */
  private async invoke<T>(action: string, params: Record<string, unknown> = {}): Promise<T> {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, version: 6, params }),
    });
    if (!res.ok) throw new Error(`AnkiConnect ${action} → HTTP ${res.status}`);
    const body = (await res.json()) as { result: T; error: string | null };
    if (body.error !== null) throw new Error(`AnkiConnect ${action}: ${body.error}`);
    return body.result;
  }

  /** Health check — returns AnkiConnect's protocol version (typically `6`). */
  async version(): Promise<number> {
    return this.invoke<number>('version');
  }

  /**
   * Ask Anki to sync the active profile with AnkiWeb. AnkiConnect returns
   * `null` once the sync is accepted; the sync itself runs in the background,
   * so a later failure (or a full-sync prompt waiting for the user) is not
   * reported here. The profile must already be signed in to AnkiWeb.
   */
  async syncAnkiWeb(): Promise<null> {
    return this.invoke<null>('sync');
  }

  /** List all existing deck names. */
  async deckNames(): Promise<string[]> {
    return this.invoke<string[]>('deckNames');
  }

  /** Create a deck if it doesn't exist; idempotent (returns the existing id when present). */
  async ensureDeck(name: string): Promise<number> {
    return this.invoke<number>('createDeck', { deck: name });
  }

  /**
   * Create a new note in the named deck using the default model. Tags are
   * applied; duplicates are rejected (returns AnkiConnect's duplicate error
   * via the thrown path).
   */
  async createNote(deck: string, fields: CreateNoteFields, tags: string[] = []): Promise<number> {
    const noteId = await this.invoke<number>('addNote', {
      note: {
        deckName: deck,
        modelName: this.defaultModel,
        fields,
        tags,
        options: { allowDuplicate: false },
      },
    });
    // Older AnkiConnect releases set the deck through the note type, which
    // current Anki ignores, so the card lands in Default. Move it explicitly;
    // with a correct AnkiConnect the move changes nothing.
    const cards = await this.invoke<number[]>('findCards', { query: `nid:${noteId}` });
    await this.changeDeck(cards, deck);
    return noteId;
  }

  /** Find note ids matching Anki's standard search syntax (e.g. `deck:"Connectome::Notes"`). */
  async findNotes(query: string): Promise<number[]> {
    return this.invoke<number[]>('findNotes', { query });
  }

  /** Fetch metadata for the given note ids — its `cards` array is what review-history lookups need. */
  async notesInfo(notes: number[]): Promise<Array<{ noteId: number; cards: number[] }>> {
    if (notes.length === 0) return [];
    const infos = await this.invoke<Array<{ noteId?: number; cards?: number[] }>>('notesInfo', { notes });
    // AnkiConnect returns `{}` for a note that no longer exists. Passed on, its undefined
    // `cards` becomes a null card id and getReviewsOfCards rejects the whole batch.
    return infos.filter((n): n is { noteId: number; cards: number[] } => typeof n?.noteId === 'number' && Array.isArray(n.cards));
  }

  /** Move the given cards into the named deck (creates it if missing — `ensureDeck` first). */
  async changeDeck(cards: number[], deck: string): Promise<null> {
    if (cards.length === 0) return null;
    return this.invoke<null>('changeDeck', { cards, deck });
  }

  /**
   * Fetch review history for the given card ids. AnkiConnect returns a
   * `Record<cardId, Review[]>` where each review is
   * `{id, usn, ease, ivl, ivlPrev, factor, time, type}` — `id` is the
   * review's epoch-ms timestamp, `ease` is 1=again | 2=hard | 3=good | 4=easy.
   */
  async getReviewsOfCards(cards: number[]): Promise<Record<string, Array<{
    id: number;
    ease: 1 | 2 | 3 | 4;
    ivl: number;
    time: number;
    type: number;
  }>>> {
    if (cards.length === 0) return {};
    return this.invoke<Record<string, Array<{
      id: number;
      ease: 1 | 2 | 3 | 4;
      ivl: number;
      time: number;
      type: number;
    }>>>('getReviewsOfCards', { cards });
  }
}

/**
 * Probe whether AnkiConnect responds within a timeout. Used by `myelin_status`
 * and tests' `skipIf` to degrade gracefully when Anki desktop isn't running.
 */
export async function isAnkiAvailable(
  url: string = DEFAULT_ANKICONNECT_URL,
  timeoutMs = 2000,
): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'version', version: 6 }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { result?: unknown; error: string | null };
    return body.error === null && typeof body.result === 'number';
  } catch {
    return false;
  }
}
