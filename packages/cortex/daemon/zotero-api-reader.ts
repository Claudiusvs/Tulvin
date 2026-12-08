/**
 * Zotero library reader backed by the Zotero Web API.
 *
 * One object satisfies two daemon interfaces:
 *   - `ZoteroClient` (poller): `items()` for incremental library polling;
 *   - `ItemResolver` (orchestrator): `resolve()` maps an item key to its PDF
 *     attachment key plus bibliographic metadata.
 *
 * `resolve()` does not touch the filesystem. It returns the attachment key,
 * and the orchestrator downloads the PDF through its `PdfCache`.
 */

import { ZoteroWebClient } from '../clients/zotero-web-client';
import type { ZoteroWebClientConfig } from '../clients/zotero-web-client';
import type { ItemResolver, ResolvedItem } from './orchestrator';
import type { ZoteroClient, ZoteroItemsResult } from './poller';

export interface ZoteroApiReaderConfig {
  /**
   * Pre-built web client — inject in tests or when the caller already
   * holds a configured client. If omitted, a new `ZoteroWebClient()` is
   * constructed from env (CORTEX_ZOTERO_API_KEY + CORTEX_ZOTERO_LIBRARY_ID).
   */
  webClient?: ZoteroWebClient;
  /**
   * Optional `ZoteroWebClientConfig` passed through when constructing the
   * default client. Ignored when `webClient` is provided.
   */
  clientConfig?: ZoteroWebClientConfig;
}

export class ZoteroApiReader implements ItemResolver, ZoteroClient {
  /**
   * Built on first use. The client constructor throws when the API key or
   * library id is missing, and that should surface when the reader is used,
   * not crash the server while it boots.
   */
  private _clientCached: ZoteroWebClient | null;
  private readonly _clientConfig: ZoteroApiReaderConfig['clientConfig'];
  private get client(): ZoteroWebClient {
    if (!this._clientCached) this._clientCached = new ZoteroWebClient(this._clientConfig);
    return this._clientCached;
  }
  /** Library version at construction — `discoverChangedItems` reports changes after this point. */
  private discoverVersion: number = 0;
  private discoverInitialized = false;

  constructor(config: ZoteroApiReaderConfig = {}) {
    this._clientCached = config.webClient ?? null;
    this._clientConfig = config.clientConfig;
  }

  // ─── ZoteroClient ──────────────────────────────────────────────────────────

  /**
   * List paper keys (top-level items, attachments + notes filtered out), with
   * the current library version. `since` filters to items whose `version > N`.
   *
   * Maps `ZoteroWebClient.listItems` results to the `ZoteroItemsResult` shape
   * the poller expects.
   */
  async items(params: { limit?: number; since?: number } = {}): Promise<ZoteroItemsResult> {
    const limit = params.limit ?? 100;
    const since = params.since ?? 0;
    // The Web API rejects a compound filter such as `itemType=-attachment,-note`
    // with HTTP 400, so attachments and notes are filtered out here instead.
    const webItems = await this.client.listItems({
      limit,
      since: since > 0 ? since : undefined,
    });
    const filtered = webItems.filter(
      (it) => it.data.itemType !== 'attachment' && it.data.itemType !== 'note',
    );
    const libraryVersion = await this.client.libraryVersion();
    return {
      items: filtered.map((it) => ({ data: { key: it.key } })),
      libraryVersion,
    };
  }

  /** Item keys changed since the daemon started — expands a file-watcher scan. */
  async discoverChangedItems(): Promise<string[]> {
    if (!this.discoverInitialized) {
      try {
        const version = await this.client.libraryVersion();
        this.discoverVersion = version;
        this.discoverInitialized = true;
      } catch {
        // Web API unreachable — leave uninitialized, the next call will retry.
      }
      return [];
    }
    try {
      // No itemType filter: the Web API rejects the compound form (see items()).
      const webItems = await this.client.listItems({ since: this.discoverVersion, limit: 100 });
      const newVersion = await this.client.libraryVersion();
      this.discoverVersion = Math.max(this.discoverVersion, newVersion);
      return webItems
        .filter((i) => i.data.itemType !== 'attachment' && i.data.itemType !== 'note')
        .map((i) => i.key)
        .filter((k): k is string => typeof k === 'string' && k.length > 0);
    } catch {
      return [];
    }
  }

  /** Current maximum library version. */
  async libraryVersion(): Promise<number> {
    try {
      return await this.client.libraryVersion();
    } catch {
      return 0;
    }
  }

  // ─── ItemResolver ──────────────────────────────────────────────────────────

  /**
   * Resolve a Zotero item key to its PDF attachment key + bibliographic
   * metadata. Returns `null` when the item doesn't exist, is itself an
   * attachment/note, or has no PDF child attachment.
   */
  async resolve(itemKey: string): Promise<ResolvedItem | null> {
    let item;
    try {
      item = await this.client.getItem(itemKey);
    } catch {
      return null;
    }
    if (item.data.itemType === 'attachment' || item.data.itemType === 'note') return null;

    let children;
    try {
      children = await this.client.listChildren(itemKey);
    } catch {
      // No children or fetch failed — treat as no attachments.
      return null;
    }

    const pdf = children.find(
      (c) =>
        c.data.itemType === 'attachment' &&
        c.data.contentType === 'application/pdf' &&
        (c.data.linkMode === 'imported_file' || c.data.linkMode === 'imported_url'),
    );
    if (!pdf) return null;

    const authors = (item.data.creators ?? [])
      .map((c) =>
        ([c.firstName, c.lastName].filter(Boolean).join(' ').trim() || c.name || '').trim(),
      )
      .filter((n) => n.length > 0);

    return {
      itemKey,
      attachmentKey: pdf.key,
      title: item.data.title ?? itemKey,
      authors,
    };
  }

  /** No-op — nothing to release (no DB, no persistent connections). */
  close(): void {
    // intentionally empty
  }
}
