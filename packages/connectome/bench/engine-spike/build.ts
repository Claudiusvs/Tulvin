#!/usr/bin/env bun
/**
 * build.ts <kuzu|ladybug|ryugraph|sqlite> <dataDir> <dbPath> [--hierarchy-only] [--buffer-bytes N]
 *
 * Bulk-load a CSV dataset (gen-synthetic.ts or export-real.ts) into one engine
 * and report per-step load time and the on-disk size. Prints one JSON line.
 *
 *   Cypher engines: canonical schema/kuzu.cypher, then COPY ... FROM csv, then CHECKPOINT.
 *   sqlite: SQLITE_SCHEMA (backends.ts), one prepared INSERT in one transaction
 *           per file, the (to_id, type) index built after the load, ANALYZE,
 *           wal_checkpoint(TRUNCATE).
 * --hierarchy-only loads just the Conway files into an EXISTING graph (used to
 * add the synthetic hierarchy to a copy of the real snapshot).
 */
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isCypherEngine } from './engines';
import { openCypher, openSqlite, SQLITE_TO_INDEX } from './backends';

const args = process.argv.slice(2);
const [engine, dataDirArg, dbPathArg] = args;
if (!engine || !dataDirArg || !dbPathArg) throw new Error('usage: build.ts <engine> <dataDir> <dbPath> [--hierarchy-only]');
const dataDir = resolve(dataDirArg);
const dbPath = resolve(dbPathArg);
const hierarchyOnly = args.includes('--hierarchy-only');
const bi = args.indexOf('--buffer-bytes');
const bufferBytes = bi >= 0 ? Number(args[bi + 1]) : undefined;

const steps: Record<string, number> = {};
const time = (k: string, fn: () => void) => {
  const t = performance.now();
  fn();
  steps[k] = Math.round(performance.now() - t);
};
const sizeOf = (p: string) => (existsSync(p) ? statSync(p).size : 0);

if (!hierarchyOnly) for (const p of [dbPath, `${dbPath}.wal`, `${dbPath}-wal`, `${dbPath}-shm`]) if (existsSync(p)) rmSync(p, { force: true });

const tAll = performance.now();
let sizes: Record<string, number> = {};

if (isCypherEngine(engine)) {
  const g = openCypher(engine, dbPath, { bufferBytes });
  const q = (c: string) => g.conn.querySync(c);
  if (!hierarchyOnly) {
    const schema = readFileSync(resolve(import.meta.dir, '..', '..', 'schema', 'kuzu.cypher'), 'utf8')
      .split('\n')
      .map((l) => (l.indexOf('//') >= 0 ? l.slice(0, l.indexOf('//')) : l))
      .join('\n')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    time('schema', () => schema.forEach((s) => q(s)));
    time('copy_semantic_nodes', () => q(`COPY SemanticEngram FROM '${join(dataDir, 'sem_nodes.csv')}' (header = true)`));
    time('copy_related', () => q(`COPY RELATED FROM '${join(dataDir, 'related.csv')}' (header = true)`));
  }
  const copyOrMerge = (k: string, table: string, file: string) =>
    time(k, () => {
      q(`COPY ${table} FROM '${join(dataDir, file)}' (header = true)`);
    });
  copyOrMerge('copy_episodic_nodes', 'EpisodicEngram', 'epi_nodes.csv');
  copyOrMerge('copy_group_nodes', 'EpisodicGroupEngram', 'grp_nodes.csv');
  copyOrMerge('copy_aggregates_into', 'AGGREGATES_INTO', 'agg.csv');
  copyOrMerge('copy_group_aggregates_into', 'GROUP_AGGREGATES_INTO', 'gagg.csv');
  time('checkpoint', () => q('CHECKPOINT;'));
  sizes = { db: sizeOf(dbPath), wal: sizeOf(`${dbPath}.wal`) };
} else if (engine === 'sqlite') {
  const g = openSqlite(dbPath);
  const db = g.db;
  const lines = (file: string) => {
    const t = readFileSync(join(dataDir, file), 'utf8').split('\n');
    t.shift();
    return t.filter((l) => l.length > 0);
  };
  const insNode = db.prepare('INSERT OR REPLACE INTO engram_nodes (id, kind, centrality_score, group_kind, title) VALUES (?, ?, ?, ?, ?)');
  const insEdge = db.prepare(
    'INSERT OR REPLACE INTO engram_edges (from_id, to_id, type, weight, edge_type, last_updated, retrieval_count) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  if (!hierarchyOnly) {
    time('load_semantic_nodes', () => {
      // sem_ids.csv (id,centrality_score) is written by export-real.ts because the
      // real sem_nodes.csv carries quoted free text; the synthetic one does not.
      const useIds = existsSync(join(dataDir, 'sem_ids.csv'));
      const rows = lines(useIds ? 'sem_ids.csv' : 'sem_nodes.csv');
      db.transaction(() => {
        for (const l of rows) {
          const f = l.split(',');
          const c = f[f.length - 1];
          insNode.run(f[0], 'semantic', c === '' ? null : Number(c), null, null);
        }
      })();
    });
    time('load_related', () => {
      const rows = lines('related.csv');
      db.transaction(() => {
        for (const l of rows) {
          const f = l.split(',');
          insEdge.run(f[0], f[1], 'RELATED', Number(f[2]), f[3] || null, f[4] === '' ? null : Number(f[4]), f[5] === '' ? 0 : Number(f[5]));
        }
      })();
    });
  }
  time('load_hierarchy', () => {
    db.transaction(() => {
      for (const l of lines('epi_nodes.csv')) insNode.run(l.split(',')[0], 'episodic', null, null, null);
      for (const l of lines('grp_nodes.csv')) {
        const f = l.split(',');
        insNode.run(f[0], 'group', null, f[1], f[2]);
      }
      for (const l of lines('agg.csv')) {
        const f = l.split(',');
        insEdge.run(f[0], f[1], 'AGGREGATES_INTO', Number(f[2]), null, Number(f[3]), 0);
      }
      for (const l of lines('gagg.csv')) {
        const f = l.split(',');
        insEdge.run(f[0], f[1], 'GROUP_AGGREGATES_INTO', Number(f[2]), null, Number(f[3]), 0);
      }
    })();
  });
  time('index_to_id', () => db.exec(SQLITE_TO_INDEX));
  time('analyze', () => db.exec('ANALYZE;'));
  time('checkpoint', () => db.exec('PRAGMA wal_checkpoint(TRUNCATE);'));
  db.close();
  sizes = { db: sizeOf(dbPath), wal: sizeOf(`${dbPath}-wal`) };
} else {
  throw new Error(`unknown engine ${engine}`);
}

console.log(JSON.stringify({ engine, dbPath, hierarchyOnly, totalMs: Math.round(performance.now() - tAll), steps, sizes }));
process.exit(0);
