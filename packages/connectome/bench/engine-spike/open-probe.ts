#!/usr/bin/env bun
/**
 * open-probe.ts <engine> <dbPath> <ro|rw> — try to open a graph file with one
 * engine and count its contents. Run in a DISPOSABLE child (format-compat.ts):
 * an incompatible file may segfault native code rather than throw.
 *
 * Prints one JSON line: { engine, mode, opened, counts?, error? }.
 */
import { loadEngine, isCypherEngine } from './engines';

const [engine, dbPath, mode = 'ro'] = process.argv.slice(2);
if (!engine || !isCypherEngine(engine) || !dbPath) {
  console.error('usage: open-probe.ts <kuzu|ladybug|ryugraph> <dbPath> <ro|rw>');
  process.exit(2);
}
const out: Record<string, unknown> = { engine, mode, opened: false };
try {
  const mod = loadEngine(engine);
  const bufBytes = Number(process.env.BENCH_BUFFER_BYTES ?? 512 * 1024 * 1024);
  const db = new mod.Database(dbPath, bufBytes, undefined, mode === 'ro');
  const conn = new mod.Connection(db);
  conn.initSync();
  out.opened = true;
  const q = (c: string) => {
    const r = conn.querySync(c);
    return (Array.isArray(r) ? r[0] : r).getAllSync();
  };
  const counts: Record<string, unknown> = {};
  for (const [k, c] of [
    ['SemanticEngram', 'MATCH (n:SemanticEngram) RETURN count(n) AS n'],
    ['RELATED', 'MATCH ()-[r:RELATED]->() RETURN count(r) AS n'],
    ['RELATED_weight_sum', 'MATCH ()-[r:RELATED]->() RETURN sum(r.weight) AS n'],
    ['EpisodicGroupEngram', 'MATCH (n:EpisodicGroupEngram) RETURN count(n) AS n'],
  ] as const) {
    try {
      counts[k] = Number(q(c)[0].n);
    } catch (e) {
      counts[k] = `ERR ${(e as Error).message.slice(0, 200)}`;
    }
  }
  out.counts = counts;
} catch (e) {
  out.error = (e as Error).message.slice(0, 400);
}
console.log(JSON.stringify(out));
// Kùzu-family close() segfaults under Bun (see storage/kuzu.ts); exit hard.
process.exit(0);
