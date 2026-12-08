/**
 * Builds a tiny stand-in for a Zotero desktop data directory: a `zotero.sqlite`
 * with just the tables and columns the local reader queries, plus a `storage/`
 * folder holding fake PDFs. Lets the local-database tests run anywhere,
 * without Zotero installed.
 */

import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface FakePaper {
  key: string;
  title: string;
  authors: Array<[first: string, last: string]>;
  version: number;
  /** Attachment key + filename of the paper's PDF; omit for a paper without one. */
  pdf?: { key: string; filename: string };
}

export const FAKE_PAPERS: FakePaper[] = [
  {
    key: 'AAAA1111',
    title: 'Spacing Effects in Long-Term Retention',
    authors: [['Alice', 'Hart'], ['Ben', 'Okafor']],
    version: 10,
    pdf: { key: 'PDFA1111', filename: 'hart-2021.pdf' },
  },
  {
    key: 'BBBB2222',
    title: 'A Survey of Retrieval Practice',
    authors: [['Carla', 'Mendes']],
    version: 20,
    pdf: { key: 'PDFB2222', filename: 'mendes-2019.pdf' },
  },
  { key: 'CCCC3333', title: 'A Paper Without a PDF', authors: [], version: 30 },
];

/** Create the fake data directory; returns the path to its `zotero.sqlite`. */
export function createFakeZotero(papers: FakePaper[] = FAKE_PAPERS): { dir: string; dbPath: string } {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-fake-zotero-'));
  const dbPath = join(dir, 'zotero.sqlite');
  const db = new Database(dbPath);
  db.run('CREATE TABLE itemTypes (itemTypeID INTEGER PRIMARY KEY, typeName TEXT)');
  db.run('CREATE TABLE items (itemID INTEGER PRIMARY KEY, itemTypeID INT, key TEXT, version INT, dateModified TEXT)');
  db.run('CREATE TABLE fields (fieldID INTEGER PRIMARY KEY, fieldName TEXT)');
  db.run('CREATE TABLE itemDataValues (valueID INTEGER PRIMARY KEY, value TEXT)');
  db.run('CREATE TABLE itemData (itemID INT, fieldID INT, valueID INT)');
  db.run('CREATE TABLE itemAttachments (itemID INT, parentItemID INT, contentType TEXT, path TEXT)');
  db.run('CREATE TABLE creators (creatorID INTEGER PRIMARY KEY, firstName TEXT, lastName TEXT)');
  db.run('CREATE TABLE itemCreators (itemID INT, creatorID INT, orderIndex INT)');
  db.run("INSERT INTO itemTypes VALUES (1, 'journalArticle'), (2, 'attachment'), (3, 'note')");
  db.run("INSERT INTO fields VALUES (1, 'title')");

  let itemId = 0;
  let valueId = 0;
  let creatorId = 0;
  for (const p of papers) {
    const parentId = ++itemId;
    db.query('INSERT INTO items VALUES (?, 1, ?, ?, ?)').run(parentId, p.key, p.version, '2024-01-01 00:00:00');
    db.query('INSERT INTO itemDataValues VALUES (?, ?)').run(++valueId, p.title);
    db.query('INSERT INTO itemData VALUES (?, 1, ?)').run(parentId, valueId);
    p.authors.forEach(([first, last], i) => {
      db.query('INSERT INTO creators VALUES (?, ?, ?)').run(++creatorId, first, last);
      db.query('INSERT INTO itemCreators VALUES (?, ?, ?)').run(parentId, creatorId, i);
    });
    if (p.pdf) {
      const attId = ++itemId;
      db.query('INSERT INTO items VALUES (?, 2, ?, ?, ?)').run(attId, p.pdf.key, p.version, '2024-01-01 00:00:00');
      db.query("INSERT INTO itemAttachments VALUES (?, ?, 'application/pdf', ?)").run(
        attId,
        parentId,
        `storage:${p.pdf.filename}`,
      );
      const storage = join(dir, 'storage', p.pdf.key);
      mkdirSync(storage, { recursive: true });
      writeFileSync(join(storage, p.pdf.filename), `%PDF-1.7 fake bytes for ${p.key}`);
    }
  }
  db.close();
  return { dir, dbPath };
}
