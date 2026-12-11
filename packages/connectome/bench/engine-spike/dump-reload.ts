#!/usr/bin/env bun
/**
 * dump-reload.ts export <kuzuDb> <exportDir>          (Kùzu 0.11.3: EXPORT DATABASE)
 * dump-reload.ts import <engine> <newDb> <exportDir>  (fork: IMPORT DATABASE, then count)
 *
 * The migration path when a fork cannot open a Kùzu file directly (question b).
 * Run each step in its own process (format-compat.ts / RESULTS.md).
 */
import { existsSync, rmSync } from 'node:fs';
import { loadEngine, isCypherEngine } from './engines';

const [op, a, b, c] = process.argv.slice(2);
const t0 = performance.now();
const run = (conn: any, q: string) => {
  const r = conn.querySync(q);
  return (Array.isArray(r) ? r[0] : r).getAllSync();
};

if (op === 'export') {
  const kuzu = loadEngine('kuzu');
  const db = new kuzu.Database(a, 512 * 1024 * 1024, undefined, true);
  const conn = new kuzu.Connection(db);
  if (existsSync(b)) rmSync(b, { recursive: true, force: true });
  run(conn, `EXPORT DATABASE '${b}' (format = 'csv', header = true)`);
  console.log(JSON.stringify({ op, ok: true, ms: Math.round(performance.now() - t0) }));
} else if (op === 'import') {
  if (!isCypherEngine(a)) throw new Error('engine?');
  const mod = loadEngine(a);
  for (const p of [b, `${b}.wal`]) if (existsSync(p)) rmSync(p, { force: true });
  const db = new mod.Database(b, 512 * 1024 * 1024);
  const conn = new mod.Connection(db);
  const out: Record<string, unknown> = { op, engine: a };
  try {
    run(conn, `IMPORT DATABASE '${c}'`);
    out.ok = true;
    out.SemanticEngram = Number(run(conn, 'MATCH (n:SemanticEngram) RETURN count(n) AS n')[0].n);
    out.RELATED = Number(run(conn, 'MATCH ()-[r:RELATED]->() RETURN count(r) AS n')[0].n);
    out.RELATED_weight_sum = Number(run(conn, 'MATCH ()-[r:RELATED]->() RETURN sum(r.weight) AS n')[0].n);
    out.GROUP_AGGREGATES_INTO = Number(run(conn, 'MATCH ()-[r:GROUP_AGGREGATES_INTO]->() RETURN count(r) AS n')[0].n);
  } catch (e) {
    out.ok = false;
    out.error = (e as Error).message.slice(0, 400);
  }
  out.ms = Math.round(performance.now() - t0);
  console.log(JSON.stringify(out));
} else {
  console.error('usage: dump-reload.ts export <kuzuDb> <dir> | import <engine> <newDb> <dir>');
  process.exit(2);
}
process.exit(0);
