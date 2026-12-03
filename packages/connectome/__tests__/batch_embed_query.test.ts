/**
 * The unembedded-engram query used by `Connectome.batchEmbedRecent`.
 *
 * WHY THIS EXISTS
 * ───────────────
 * This statement once read `LEFT JOIN embeddings em ON em.id = e.id`. There is
 * no `embeddings` table: embeddings live in the sqlite-vec virtual table
 * `engrams_vec`. Every invocation threw `no such table: embeddings`, so the
 * scheduled enrichment pass never embedded a single engram.
 *
 * Nothing caught it because the caller is fail-soft — errors are collected,
 * never thrown — so a pass that died on its first statement looked exactly
 * like a pass with no work to do. No test executed the SQL.
 *
 * This one does. `engrams_vec` is created here as an ordinary table because
 * the vec0 extension is not loadable in a unit test; the join/selection
 * semantics under test are identical, and the table NAME is the thing that
 * was wrong.
 */

import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { UNEMBEDDED_RECENT_SQL } from '../engram/index';

function seed(): Database {
  const db = new Database(':memory:');
  db.run('CREATE TABLE engrams (id TEXT PRIMARY KEY, type TEXT, created_at INTEGER)');
  db.run('CREATE TABLE engrams_vec (id TEXT PRIMARY KEY, embedding BLOB)');
  const now = Date.now();
  const old = now - 90 * 3_600_000; // outside a 36h lookback
  const add = db.prepare('INSERT INTO engrams (id, type, created_at) VALUES (?, ?, ?)');
  add.run('recent-unembedded', 'semantic', now);
  add.run('recent-embedded', 'semantic', now);
  add.run('recent-episodic-unembedded', 'episodic', now);
  add.run('recent-wrong-type', 'implicit', now);
  add.run('old-unembedded', 'semantic', old);
  db.prepare('INSERT INTO engrams_vec (id, embedding) VALUES (?, ?)').run('recent-embedded', null);
  return db;
}

describe('UNEMBEDDED_RECENT_SQL', () => {
  const cutoff = Date.now() - 36 * 3_600_000;

  test('executes at all — the regression that mattered', () => {
    const db = seed();
    expect(() => db.prepare(UNEMBEDDED_RECENT_SQL).all({ $cutoff: cutoff, $limit: 10 })).not.toThrow();
  });

  test('names engrams_vec, not the table that never existed', () => {
    expect(UNEMBEDDED_RECENT_SQL).toContain('engrams_vec');
    expect(UNEMBEDDED_RECENT_SQL).not.toContain(' embeddings ');
  });

  test('selects exactly the recent, in-scope, unembedded engrams', () => {
    const db = seed();
    const ids = (db.prepare(UNEMBEDDED_RECENT_SQL).all({ $cutoff: cutoff, $limit: 10 }) as Array<{ id: string }>)
      .map((r) => r.id)
      .sort();
    expect(ids).toEqual(['recent-episodic-unembedded', 'recent-unembedded']);
  });

  test('honours the limit', () => {
    const db = seed();
    const rows = db.prepare(UNEMBEDDED_RECENT_SQL).all({ $cutoff: cutoff, $limit: 1 });
    expect(rows).toHaveLength(1);
  });
});
