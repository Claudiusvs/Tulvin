/**
 * Zotero Web API client: the single place Cortex talks to api.zotero.org.
 *
 * Reads go through it (the ingest poller, collection-scoped search) and so do
 * writes (tags, notes, collections). Writes need the Web API because Zotero's
 * local desktop API is read-only.
 *
 * Auth is a Zotero API key sent in the `Zotero-API-Key` header. The client is
 * scoped to one library: a personal library (`users/<id>`) or a group library
 * (`groups/<id>`).
 *
 * Rate limits: the Web API answers 429 with `Retry-After` when a key sends
 * too many requests, and may send a `Backoff` header under load. The client
 * honours both: it sleeps on `Backoff` and retries a 429 a few times before
 * giving up.
 *
 * Reference: https://www.zotero.org/support/dev/web_api/v3/basics
 */

import { writeFile } from 'node:fs/promises';

// ─── Errors ──────────────────────────────────────────────────────────────────

export class ZoteroUnreachableError extends Error {
  constructor() {
    super('Zotero Web API unreachable (network error or DNS failure)');
    this.name = 'ZoteroUnreachableError';
  }
}

export class ZoteroAuthError extends Error {
  constructor(public readonly status: number) {
    super(`Zotero Web API auth failed: HTTP ${status} (check CORTEX_ZOTERO_API_KEY)`);
    this.name = 'ZoteroAuthError';
  }
}

export class ZoteroRateLimitError extends Error {
  constructor(public readonly retryAfterSec: number) {
    super(`Zotero Web API rate limit exceeded; retry after ${retryAfterSec}s`);
    this.name = 'ZoteroRateLimitError';
  }
}

// ─── Types (mirror the Zotero Web API response shapes) ──────────────────────

export interface ZoteroItem {
  key: string;
  version: number;
  library: { id: number; name: string };
  data: {
    key: string;
    version: number;
    itemType: string;
    title?: string;
    creators?: Array<{ creatorType: string; firstName?: string; lastName?: string; name?: string }>;
    DOI?: string;
    url?: string;
    abstractNote?: string;
    dateModified?: string;
    dateAdded?: string;
    tags?: Array<{ tag: string }>;
    collections?: string[];
    parentItem?: string;
    filename?: string;
    contentType?: string;
    linkMode?: 'imported_file' | 'imported_url' | 'linked_file' | 'linked_url';
    [k: string]: unknown;
  };
}

export interface ZoteroCollection {
  key: string;
  version: number;
  data: { key: string; version: number; name: string; parentCollection?: string | false };
}

export interface ZoteroNote {
  key: string;
  note: string;
}

// ─── Config ─────────────────────────────────────────────────────────────────

export interface ZoteroWebClientConfig {
  /** API key. Default: process.env.CORTEX_ZOTERO_API_KEY. */
  apiKey?: string;
  /** Library ID. Default: process.env.CORTEX_ZOTERO_LIBRARY_ID. */
  libraryId?: string;
  /** Library type. Default: process.env.CORTEX_ZOTERO_LIBRARY_TYPE ?? 'users' (a personal library). */
  libraryType?: 'users' | 'groups';
  /** Base URL. Default: process.env.CORTEX_ZOTERO_API_URL ?? 'https://api.zotero.org'. */
  baseUrl?: string;
  /** Per-request timeout (ms). Default: 30_000. */
  timeoutMs?: number;
  /** Max retries on 429 (rate limit). Default: 3. */
  maxRetries?: number;
}

// ─── Client ─────────────────────────────────────────────────────────────────

export class ZoteroWebClient {
  private readonly apiKey: string;
  private readonly libraryBase: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(config: ZoteroWebClientConfig = {}) {
    const apiKey = config.apiKey ?? process.env.CORTEX_ZOTERO_API_KEY;
    if (!apiKey) {
      throw new Error('ZoteroWebClient: missing API key (set CORTEX_ZOTERO_API_KEY env or pass `apiKey` in config)');
    }
    const libraryId = config.libraryId ?? process.env.CORTEX_ZOTERO_LIBRARY_ID;
    if (!libraryId) {
      throw new Error('ZoteroWebClient: missing library ID (set CORTEX_ZOTERO_LIBRARY_ID env or pass `libraryId` in config)');
    }
    const envType = process.env.CORTEX_ZOTERO_LIBRARY_TYPE;
    const libraryType = config.libraryType ?? (envType === 'groups' ? 'groups' : 'users');
    this.apiKey = apiKey;
    this.baseUrl = (config.baseUrl ?? process.env.CORTEX_ZOTERO_API_URL ?? 'https://api.zotero.org').replace(/\/$/, '');
    this.libraryBase = `${this.baseUrl}/${libraryType}/${libraryId}`;
    this.timeoutMs = config.timeoutMs ?? 30_000;
    this.maxRetries = config.maxRetries ?? 3;
  }

  // ─── Reads ────────────────────────────────────────────────────────────────

  /** True when the Zotero Web API answers. */
  async isReachable(): Promise<boolean> {
    try {
      const res = await this.req('GET', '', undefined);
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * List items in the library. `since` is the library version after which
   * to return changed items (use 0 for full sync). Honors Zotero's
   * pagination (default 25; max 100 per page).
   */
  async listItems(opts: { since?: number; limit?: number; itemType?: string; sort?: string } = {}): Promise<ZoteroItem[]> {
    const params = new URLSearchParams();
    if (opts.since !== undefined) params.set('since', String(opts.since));
    if (opts.limit !== undefined) params.set('limit', String(opts.limit));
    if (opts.itemType) params.set('itemType', opts.itemType);
    if (opts.sort) params.set('sort', opts.sort);
    params.set('format', 'json');
    const res = await this.req('GET', `/items?${params}`);
    if (!res.ok) throw new Error(`Zotero listItems failed: HTTP ${res.status}`);
    return res.json();
  }

  async getItem(itemKey: string): Promise<ZoteroItem> {
    const res = await this.req('GET', `/items/${itemKey}?format=json`);
    if (!res.ok) throw new Error(`Zotero getItem failed: HTTP ${res.status}`);
    return res.json();
  }

  async listChildren(itemKey: string): Promise<ZoteroItem[]> {
    const res = await this.req('GET', `/items/${itemKey}/children?format=json`);
    if (!res.ok) throw new Error(`Zotero listChildren failed: HTTP ${res.status}`);
    return res.json();
  }

  /** The library's current version. Useful for incremental sync bookmarking. */
  async libraryVersion(): Promise<number> {
    const res = await this.req('GET', '/items?limit=1&format=versions');
    if (!res.ok) throw new Error(`Zotero libraryVersion failed: HTTP ${res.status}`);
    const versionHeader = res.headers.get('Last-Modified-Version');
    return versionHeader ? parseInt(versionHeader, 10) : 0;
  }

  // ─── Writes ───────────────────────────────────────────────────────────────

  /**
   * Add tags to an item: read-modify-write guarded by the item version, so a
   * concurrent edit elsewhere makes the PATCH fail instead of being overwritten.
   */
  async addTagsToItem(itemKey: string, tags: string[]): Promise<void> {
    const item = await this.getItem(itemKey);
    const existing = (item.data.tags ?? []).map((t) => t.tag);
    const merged = [...new Set([...existing, ...tags])].map((tag) => ({ tag }));
    const res = await this.req(
      'PATCH',
      `/items/${itemKey}`,
      { tags: merged },
      { 'If-Unmodified-Since-Version': String(item.version) },
    );
    if (!res.ok) throw new Error(`Zotero addTagsToItem failed: HTTP ${res.status}`);
  }

  async listTags(limit = 100): Promise<string[]> {
    const res = await this.req('GET', `/tags?limit=${limit}&format=json`);
    if (!res.ok) throw new Error(`Zotero listTags failed: HTTP ${res.status}`);
    const raw = (await res.json()) as Array<{ tag: string }>;
    return raw.map((t) => t.tag);
  }

  async listCollections(): Promise<ZoteroCollection[]> {
    const res = await this.req('GET', '/collections?format=json');
    if (!res.ok) throw new Error(`Zotero listCollections failed: HTTP ${res.status}`);
    return res.json();
  }

  /**
   * Return ALL item keys that belong to a collection — both parent (top-level)
   * keys AND their child attachment/note keys.
   *
   * Depending on how an item was ingested, its engrams may carry the parent
   * item key or the PDF attachment key. The collection-scoped search compares
   * each hit's `metadata.item_key` against this set, so the set holds both.
   *
   * Implementation: GET /collections/<key>/items (no `/top` suffix) with
   * `format=keys`. Zotero's `/items` endpoint (unlike `/items/top`) includes
   * all descendants of collection members — parents AND their children
   * (PDF attachments, notes). This yields the attachment keys the engrams use
   * while also keeping parent keys (robust against libraries that mix keying).
   *
   * Paginates automatically (100 per page, Zotero's max) until no
   * `Link: <…>; rel="next"` header is present.
   *
   * The caller is responsible for caching the result. This method always
   * issues at least one network request.
   */
  async listCollectionItemKeys(collectionKey: string): Promise<string[]> {
    const keys: string[] = [];
    // Not `/items/top`: that would leave out the child attachment keys.
    let path = `/collections/${collectionKey}/items?format=keys&limit=100`;
    while (path) {
      const res = await this.req('GET', path);
      if (!res.ok) throw new Error(`Zotero listCollectionItemKeys failed: HTTP ${res.status} for collection ${collectionKey}`);
      const text = await res.text();
      // The `keys` format returns one key per line (plain text, no JSON).
      for (const line of text.split('\n')) {
        const k = line.trim();
        if (k) keys.push(k);
      }
      // Follow the Link: <…>; rel="next" header for pagination.
      const linkHeader = res.headers.get('Link') ?? '';
      const nextMatch = linkHeader.match(/<([^>]+)>;\s*rel="next"/);
      if (nextMatch) {
        // Zotero returns an absolute URL; extract the path+query portion.
        try {
          const nextUrl = new URL(nextMatch[1]);
          path = nextUrl.pathname.replace(/^\/(?:users|groups)\/\d+/, '') + nextUrl.search;
        } catch {
          path = '';
        }
      } else {
        path = '';
      }
    }
    return keys;
  }

  /**
   * Add a Zotero item to a collection — read-modify-write with the version guard.
   *
   * Same pattern as `addTagsToItem`: fetch the current item version, merge
   * the collection key into `data.collections[]`, PATCH with
   * `If-Unmodified-Since-Version`.
   *
   * Idempotent: if the item is already in the collection this is a no-op
   * (the Set dedup ensures no duplicate collection entry is written).
   *
   * @param itemKey      Zotero item key to assign (parent key; children follow
   *                     Zotero-side automatically).
   * @param collectionKey Zotero collection key to add the item to.
   */
  async addItemToCollection(itemKey: string, collectionKey: string): Promise<void> {
    const item = await this.getItem(itemKey);
    const existing = item.data.collections ?? [];
    if (existing.includes(collectionKey)) return; // already a member — skip
    const merged = [...new Set([...existing, collectionKey])];
    const res = await this.req(
      'PATCH',
      `/items/${itemKey}`,
      { collections: merged },
      { 'If-Unmodified-Since-Version': String(item.version) },
    );
    if (!res.ok) throw new Error(`Zotero addItemToCollection failed: HTTP ${res.status} for item ${itemKey} → collection ${collectionKey}`);
  }

  async createCollection(name: string, parentKey?: string): Promise<{ key: string }> {
    const body = [{ name, ...(parentKey ? { parentCollection: parentKey } : {}) }];
    const res = await this.req('POST', '/collections', body);
    if (!res.ok) throw new Error(`Zotero createCollection failed: HTTP ${res.status}`);
    const result = (await res.json()) as { successful: Record<string, { key: string }> };
    const firstKey = Object.values(result.successful)[0]?.key;
    if (!firstKey) throw new Error('Zotero createCollection: no key returned');
    return { key: firstKey };
  }

  async listChildNotes(parentItemKey: string): Promise<ZoteroNote[]> {
    const children = await this.listChildren(parentItemKey);
    return children
      .filter((c) => c.data.itemType === 'note')
      .map((c) => ({ key: c.key, note: (c.data as { note?: string }).note ?? '' }));
  }

  async createNote(parentItemKey: string, noteHtml: string): Promise<{ key: string }> {
    const body = [{ itemType: 'note', parentItem: parentItemKey, note: noteHtml }];
    const res = await this.req('POST', '/items', body);
    if (!res.ok) throw new Error(`Zotero createNote failed: HTTP ${res.status}`);
    const result = (await res.json()) as { successful: Record<string, { key: string }> };
    const firstKey = Object.values(result.successful)[0]?.key;
    if (!firstKey) throw new Error('Zotero createNote: no key returned');
    return { key: firstKey };
  }

  // ─── Attachment download ──────────────────────────────────────────────────

  /**
   * Download an attachment item's file to `destPath`. The item must be of
   * type 'attachment' with linkMode='imported_file' (or 'imported_url').
   * For a paper, the typical pattern is: getItem(paperKey) → look at
   * children for an attachment → downloadAttachment(attachmentKey, dest).
   */
  async downloadAttachment(attachmentKey: string, destPath: string): Promise<void> {
    const res = await this.req('GET', `/items/${attachmentKey}/file`);
    if (!res.ok) throw new Error(`Zotero downloadAttachment failed: HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    await writeFile(destPath, bytes);
  }

  // ─── Private: request + retry logic ──────────────────────────────────────

  private async req(
    method: string,
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<Response> {
    const url = `${this.libraryBase}${path}`;
    const headers: Record<string, string> = {
      'Zotero-API-Key': this.apiKey,
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(extraHeaders ?? {}),
    };

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      let res: Response;
      try {
        res = await fetch(url, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch {
        // Connection refused / DNS / timeout
        throw new ZoteroUnreachableError();
      }

      // Auth failures escalate immediately
      if (res.status === 401 || res.status === 403) {
        throw new ZoteroAuthError(res.status);
      }

      // Honor proactive Backoff header (sleep then return the response if not 429)
      const backoffSec = parseInt(res.headers.get('Backoff') ?? '0', 10);
      if (backoffSec > 0 && res.ok) {
        await sleep(backoffSec * 1000);
        return res;
      }

      // Rate-limit: retry up to maxRetries
      if (res.status === 429) {
        if (attempt >= this.maxRetries) {
          const retryAfter = parseInt(res.headers.get('Retry-After') ?? '60', 10);
          throw new ZoteroRateLimitError(retryAfter);
        }
        const retryAfter = parseInt(res.headers.get('Retry-After') ?? '60', 10);
        await sleep(retryAfter * 1000);
        continue;
      }

      return res;
    }

    // Unreachable; satisfies type-checker
    throw new Error('ZoteroWebClient.req: exhausted retries without resolution');
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
