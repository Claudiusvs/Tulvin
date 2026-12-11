#!/usr/bin/env bun
/**
 * export-real.ts <kuzuDb> <outDir> [--buffer-bytes N]
 *
 * Read a COPY of the live Kùzu 0.11.3 graph (read-only) and write the engram
 * subgraph the benchmark needs, in the gen-synthetic.ts CSV layout:
 *   sem_nodes.csv  all 13 SemanticEngram columns, but only id + centrality_score
 *                  filled (text props are not on any timed path; under the
 *                  SQLite design they stay in `engrams`)
 *   sem_ids.csv    id,centrality_score (the SQLite loader)
 *   related.csv    from,to,weight,edge_type,last_updated,retrieval_count
 * Rows are streamed (getNextSync until null). Ids are asserted CSV-safe.
 * The academic graph and the code graph are NOT exported (not on a recall path).
 */
import { createWriteStream, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadEngine } from './engines';

const args = process.argv.slice(2);
const [dbPath, outDir] = args;
if (!dbPath || !outDir) throw new Error('usage: export-real.ts <kuzuDb> <outDir> [--buffer-bytes N]');
const bi = args.indexOf('--buffer-bytes');
const bufferBytes = bi >= 0 ? Number(args[bi + 1]) : 3 * 1024 ** 3;
mkdirSync(outDir, { recursive: true });

const kuzu = loadEngine('kuzu');
const db = new kuzu.Database(dbPath, bufferBytes, undefined, true);
const conn = new kuzu.Connection(db);
conn.initSync();

const safe = (x: unknown) => {
  const v = x === null || x === undefined ? '' : String(x);
  if (/[",\n\r]/.test(v)) throw new Error(`CSV-unsafe value: ${v.slice(0, 80)}`);
  return v;
};

async function dump(q: string, files: Array<{ path: string; header: string; row: (r: Record<string, unknown>) => string }>) {
  const t = performance.now();
  const res = conn.querySync(q);
  const r = Array.isArray(res) ? res[0] : res;
  const ws = files.map((f) => {
    const w = createWriteStream(f.path);
    w.write(f.header + '\n');
    return w;
  });
  const bufs: string[][] = files.map(() => []);
  let n = 0;
  for (;;) {
    const row = r.getNextSync() as Record<string, unknown> | null;
    if (row === null) break;
    files.forEach((f, i) => bufs[i].push(f.row(row)));
    n++;
    if (n % 50_000 === 0) bufs.forEach((b, i) => (ws[i].write(b.join('\n') + '\n'), (bufs[i] = [])));
  }
  bufs.forEach((b, i) => b.length && ws[i].write(b.join('\n') + '\n'));
  await Promise.all(ws.map((w) => new Promise<void>((res) => w.end(res))));
  return { rows: n, ms: Math.round(performance.now() - t) };
}

const nodes = await dump('MATCH (n:SemanticEngram) RETURN n.id AS id, n.centrality_score AS c', [
  { path: join(outDir, 'sem_nodes.csv'), header: 'id,subtype,subject,predicate,object,valid_from,valid_to,expired_at,assertion_confidence,group_id,namespace,activation_strength,centrality_score', row: (r) => `${safe(r.id)},,,,,,,,,,,,${safe(r.c)}` },
  { path: join(outDir, 'sem_ids.csv'), header: 'id,centrality_score', row: (r) => `${safe(r.id)},${safe(r.c)}` },
]);
const edges = await dump(
  'MATCH (a:SemanticEngram)-[r:RELATED]->(b:SemanticEngram) RETURN a.id AS f, b.id AS t, r.weight AS w, r.edge_type AS et, r.last_updated AS lu, r.retrieval_count AS rc',
  [{ path: join(outDir, 'related.csv'), header: 'from,to,weight,edge_type,last_updated,retrieval_count', row: (r) => [r.f, r.t, r.w, r.et, r.lu, r.rc].map(safe).join(',') }],
);
console.log(JSON.stringify({ dbPath, nodes, edges }));
process.exit(0);
