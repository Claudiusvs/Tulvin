/**
 * Zotero library reader backed by a local `zotero.sqlite`.
 *
 * Reads the Zotero desktop database directly (read-only) and satisfies two
 * daemon interfaces from one source:
 *   - `ItemResolver` (orchestrator): item key to PDF path + metadata;
 *   - `ZoteroClient` (poller): items changed since a library version.
 *
 * Reading the SQLite file needs no API key and works offline; Zotero's WAL
 * journal mode allows these reads while Zotero itself is running.
 *
 * The SQL follows the local-database reader of the MIT-licensed zotero-mcp
 * project (see NOTICE).
 */

import { Database } from 'bun:sqlite';
import { dirname, join } from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { computePdfMd5 } from '../parse-cache';
import type { ItemResolver, ResolvedItem } from './orchestrator';
import type { ZoteroClient, ZoteroItemsResult } from './poller';

export interface ZoteroLibraryReaderConfig {
  /** Path to `zotero.sqlite`. */
  dbPath: string;
  /** Zotero storage directory (default: `<dbPath dir>/storage`). */
  storageDir?: string;
}

export class ZoteroLibraryReader implements ItemResolver, ZoteroClient {
  private readonly db: Database;
  private readonly storageDir: string;
  /** Library version at construction — `discoverChangedItems` reports changes after this point. */
  private discoverVersion: number;

  constructor(config: ZoteroLibraryReaderConfig) {
    this.db = new Database(config.dbPath, { readonly: true });
    this.storageDir = config.storageDir ?? join(dirname(config.dbPath), 'storage');
    this.discoverVersion = this.libraryVersion();
  }

  // ─── ItemResolver ──────────────────────────────────────────────────────────

  /** Resolve a Zotero item key to its PDF + bibliographic metadata. */
  async resolve(itemKey: string): Promise<ResolvedItem | null> {
    const item = this.db
      .query(
        `SELECT i.itemID AS itemID, tv.value AS title
         FROM items i
         JOIN itemTypes it ON i.itemTypeID = it.itemTypeID
         LEFT JOIN fields f ON f.fieldName = 'title'
         LEFT JOIN itemData td ON td.itemID = i.itemID AND td.fieldID = f.fieldID
         LEFT JOIN itemDataValues tv ON tv.valueID = td.valueID
         WHERE i.key = ? AND it.typeName NOT IN ('attachment', 'note')`,
      )
      .get(itemKey) as { itemID: number; title: string | null } | undefined | null;
    if (!item) return null;

    const pdfPath = this.resolvePdf(item.itemID);
    if (!pdfPath) return null; // item has no usable PDF attachment

    return {
      itemKey,
      pdfPath,
      pdfMd5: computePdfMd5(pdfPath),
      title: item.title ?? itemKey,
      authors: this.creators(item.itemID),
    };
  }

  /** Find + resolve the first existing PDF attachment of an item. */
  private resolvePdf(parentItemID: number): string | null {
    const rows = this.db
      .query(
        `SELECT ia.path AS path, att.key AS akey
         FROM itemAttachments ia
         JOIN items att ON att.itemID = ia.itemID
         WHERE ia.parentItemID = ? AND ia.contentType = 'application/pdf'`,
      )
      .all(parentItemID) as Array<{ path: string | null; akey: string }>;
    for (const r of rows) {
      const resolved = this.attachmentPath(r.akey, r.path);
      if (resolved) return resolved;
    }
    return null;
  }

  /** Resolve a `storage:filename.pdf` attachment path to a filesystem path. */
  private attachmentPath(attachmentKey: string, zoteroPath: string | null): string | null {
    if (!zoteroPath) return null;
    const dir = join(this.storageDir, attachmentKey);
    if (zoteroPath.startsWith('storage:')) {
      const rel = zoteroPath.slice('storage:'.length).split('/').filter(Boolean);
      const intended = join(dir, ...rel);
      if (existsSync(intended)) return intended;
    }
    // Fallback: any .pdf in the attachment directory (renamed/relocated files).
    if (existsSync(dir)) {
      const pdf = readdirSync(dir).find((f) => f.toLowerCase().endsWith('.pdf'));
      if (pdf) return join(dir, pdf);
    }
    return null;
  }

  /** Ordered author display names for an item. */
  private creators(itemID: number): string[] {
    const rows = this.db
      .query(
        `SELECT c.firstName AS firstName, c.lastName AS lastName
         FROM itemCreators ic
         JOIN creators c ON ic.creatorID = c.creatorID
         WHERE ic.itemID = ?
         ORDER BY ic.orderIndex`,
      )
      .all(itemID) as Array<{ firstName: string | null; lastName: string | null }>;
    return rows
      .map((r) => [r.firstName, r.lastName].filter(Boolean).join(' ').trim())
      .filter((name) => name.length > 0);
  }

  // ─── ZoteroClient ──────────────────────────────────────────────────────────

  /** List item keys with `version > since` — the poller's incremental query. */
  async items(params: { limit?: number; since?: number } = {}): Promise<ZoteroItemsResult> {
    const since = params.since ?? 0;
    const limit = params.limit ?? 100;
    const rows = this.db
      .query(
        `SELECT i.key AS key
         FROM items i
         JOIN itemTypes it ON i.itemTypeID = it.itemTypeID
         WHERE it.typeName NOT IN ('attachment', 'note') AND i.version > ?
         ORDER BY i.version
         LIMIT ?`,
      )
      .all(since, limit) as Array<{ key: string }>;
    return {
      items: rows.map((r) => ({ data: { key: r.key } })),
      libraryVersion: this.libraryVersion(),
    };
  }

  /** Item keys changed since the last call; expands a file-watcher scan job. */
  async discoverChangedItems(): Promise<string[]> {
    const result = await this.items({ since: this.discoverVersion, limit: 5000 });
    this.discoverVersion = Math.max(this.discoverVersion, result.libraryVersion);
    return result.items
      .map((i) => i.data?.key)
      .filter((k): k is string => typeof k === 'string' && k.length > 0);
  }

  /** The current maximum library version. */
  libraryVersion(): number {
    const row = this.db.query('SELECT MAX(version) AS mx FROM items').get() as {
      mx: number | null;
    };
    return row.mx ?? 0;
  }

  close(): void {
    this.db.close();
  }
}
