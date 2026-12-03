#!/usr/bin/env bun
/**
 * Offline usearch HNSW index builder for Connectome.
 *
 * Reads all embeddings from engrams_vec and builds a usearch cosine HNSW
 * index (usearch v2.x API). Because usearch requires integer keys (bigint)
 * but Connectome uses UUID string IDs, a companion JSON id-map is persisted
 * alongside the index file.
 *
 * Usage:
 *   bun packages/connectome/scripts/build-usearch-index.ts   # stop the server first
 *
 * Outputs:
 *   $DATA_DIR/usearch.index       — the HNSW index
 *   $DATA_DIR/usearch.idmap.json  — string UUID → bigint key mapping
 */

// MUST be first: sets Database.setCustomSQLite() to a system libsqlite3 that
// supports loadExtension — without it bun's bundled SQLite can't load the
// sqlite-vec (vec0) extension and reads of engrams_vec fail with "no such
// module: vec0".
import '../storage/_sqlite-bootstrap';
import { Database } from 'bun:sqlite';
import * as sqliteVec from 'sqlite-vec';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Index, MetricKind, type IndexConfig } from 'usearch';

// ─── Env / paths ──────────────────────────────────────────────────────────────

const DATA_DIR = process.env.DATA_DIR ?? './data';
// Same database the server uses.
const DB_PATH = process.env.CONNECTOME_SQLITE_PATH ?? join(DATA_DIR, 'connectome.db');
const INDEX_PATH = process.env.CONNECTOME_ANN_PATH ?? join(DATA_DIR, 'usearch.index');
const IDMAP_PATH = process.env.CONNECTOME_ANN_IDMAP ?? join(DATA_DIR, 'usearch.idmap.json');

const DIMENSIONS = 1024;
const BATCH_SIZE = 1000;
const LOG_INTERVAL = 10_000;

// usearch HNSW parameters — match sidecar module
const CONNECTIVITY = 32;       // M
const EXPANSION_ADD = 200;     // ef_construction
const EXPANSION_SEARCH = 128;  // ef_search

// ─── Helpers ──────────────────────────────────────────────────────────────────

function bytesToFloat32(buf: Uint8Array): Float32Array {
  // sqlite-vec stores embeddings as raw IEEE-754 little-endian float32 bytes.
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}

function loadSqliteVecExtension(db: Database): void {
  // Match the daemon exactly (storage/sqlite.ts:277-279): the sqlite-vec npm
  // package exposes the loadable extension path via getLoadablePath(). The old
  // `require.resolve('sqlite-vec/vec0')` did NOT resolve → silently swallowed →
  // "no such module: vec0" when reading engrams_vec. Do NOT swallow here — a
  // load failure must be loud (the whole script depends on vec0).
  db.loadExtension(sqliteVec.getLoadablePath());
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const startMs = Date.now();
  console.log('[build-usearch-index] Starting…');
  console.log(`  DB:    ${DB_PATH}`);
  console.log(`  Index: ${INDEX_PATH}`);
  console.log(`  IDMap: ${IDMAP_PATH}`);

  if (!existsSync(DB_PATH)) {
    console.error(`[build-usearch-index] DB not found: ${DB_PATH}`);
    process.exit(1);
  }

  // Open DB read-only
  const db = new Database(DB_PATH, { readonly: true });
  loadSqliteVecExtension(db);

  // Count total rows for progress reporting
  let totalRows = 0;
  try {
    const r = db.prepare('SELECT COUNT(*) AS n FROM engrams_vec').get() as { n: number };
    totalRows = r.n;
  } catch (err) {
    console.error('[build-usearch-index] Could not count engrams_vec — is sqlite-vec loaded?', err);
    db.close();
    process.exit(1);
  }
  console.log(`  Total embeddings: ${totalRows}`);

  // Build usearch v2.x index with config-object constructor
  // usearch's IndexConfig marks every field required; the constructor defaults the omitted ones.
  const index = new Index({
    metric: MetricKind.Cos,
    dimensions: DIMENSIONS,
    connectivity: CONNECTIVITY,
    expansion_add: EXPANSION_ADD,
    expansion_search: EXPANSION_SEARCH,
  } as IndexConfig);

  // ID mapping: UUID string → bigint integer key
  // JSON stores bigints as decimal strings (JSON cannot encode bigint natively).
  const idToIntStr = new Map<string, string>();
  let nextId = 0n;
  let processed = 0;

  // Stream in batches using LIMIT/OFFSET
  let offset = 0;
  while (true) {
    const rows = db
      .prepare('SELECT id, embedding FROM engrams_vec LIMIT $limit OFFSET $offset')
      .all({ $limit: BATCH_SIZE, $offset: offset }) as Array<{ id: string; embedding: Uint8Array }>;

    if (rows.length === 0) break;

    for (const row of rows) {
      const vec = bytesToFloat32(row.embedding);
      if (vec.length !== DIMENSIONS) {
        console.warn(`[build-usearch-index] Skipping ${row.id}: expected ${DIMENSIONS} dims, got ${vec.length}`);
        continue;
      }
      const key = nextId++;
      idToIntStr.set(row.id, key.toString());
      index.add(key, vec);
      processed++;

      if (processed % LOG_INTERVAL === 0) {
        const pct = totalRows > 0 ? ((processed / totalRows) * 100).toFixed(1) : '?';
        console.log(`  [${pct}%] Processed ${processed}/${totalRows}…`);
      }
    }

    offset += BATCH_SIZE;
    if (rows.length < BATCH_SIZE) break;
  }

  db.close();

  console.log(`  Indexed ${processed} embeddings (index.size = ${index.size()})`);

  // Save index
  index.save(INDEX_PATH);
  console.log(`  Saved index → ${INDEX_PATH}`);

  // Serialize id-map: { id: string → key decimal string }
  const mapObj: Record<string, string> = Object.fromEntries(idToIntStr);
  await Bun.write(IDMAP_PATH, JSON.stringify(mapObj, null, 2));
  console.log(`  Saved id-map  → ${IDMAP_PATH}`);

  const elapsed = ((Date.now() - startMs) / 1000).toFixed(2);
  console.log(`[build-usearch-index] Done — ${processed} vectors indexed in ${elapsed}s`);
}

main().catch((err) => {
  console.error('[build-usearch-index] Fatal:', err);
  process.exit(1);
});
