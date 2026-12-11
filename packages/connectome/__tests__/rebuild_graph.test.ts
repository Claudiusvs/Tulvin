/**
 * #112 task C — `scripts/rebuild-graph.ts` on a small synthetic connectome.sqlite.
 *
 *   bun test packages/connectome/__tests__/rebuild_graph.test.ts
 *
 * Every Kùzu open runs in a child process (the CLI, or a tiny dump script):
 * the kuzu 0.11.3 binding misbehaves when one process opens several databases
 * (see run-all.sh). This process only builds the SQLite fixture.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildSyntheticSqlite, type SyntheticIds } from './fixtures/synthetic-connectome';
import { assertFreshTarget, diffCounts, normalizeReference, rebuildGraph } from '../scripts/rebuild-graph';
import { SqliteAdapter } from '../storage/sqlite';

const SCRIPTS = resolve(import.meta.dir, '..', 'scripts');
const REBUILD = join(SCRIPTS, 'rebuild-graph.ts');
const EXPORT = join(SCRIPTS, 'export-graph-tables.ts');
const IMPORT = join(SCRIPTS, 'import-graph-tables.ts');
const KUZU = require.resolve('kuzu');
const KUZU_SCHEMA = resolve(import.meta.dir, '..', 'schema', 'kuzu.cypher');

let tmp: string;
let sqlite: string;
let ids: SyntheticIds;

function run(args: string[]): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 120_000 });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}

/** Run Cypher against `db` in a child; returns the rows of every statement, concatenated. */
function cypher(db: string, statements: string[], readOnly = false): Array<Record<string, unknown>> {
  const file = join(tmp, `cy-${Math.random().toString(36).slice(2)}.ts`);
  writeFileSync(file, `
    import { Database, Connection } from ${JSON.stringify(KUZU)};
    const db = new Database(${JSON.stringify(db)}, 1 << 27, true, ${readOnly});
    const c = new Connection(db);
    const out = [];
    for (const s of ${JSON.stringify(statements)}) out.push(...c.querySync(s).getAllSync());
    console.log(JSON.stringify(out, (_k, v) => (typeof v === 'bigint' ? Number(v) : v)));
  `);
  const r = run([file]);
  if (r.status !== 0) throw new Error(`cypher child failed: ${r.out}`);
  return JSON.parse(r.out.trim().split('\n').filter(Boolean).at(-1)!);
}

const NODE_TABLES = ['SemanticEngram', 'EpisodicEngram', 'EpisodicGroupEngram', 'ImplicitEngram'];
const REL_TABLES = ['RELATED', 'DERIVED_FROM', 'AUTOMATIZED_FROM', 'REFERENCES', 'AGGREGATES_INTO', 'GROUP_AGGREGATES_INTO'];

/** Canonical, order-independent content of the engram graph: every node and edge with every property. */
function dump(db: string): Record<string, string[]> {
  const stmts = [
    ...NODE_TABLES.map((t) => `MATCH (n:${t}) RETURN '${t}' AS tbl, n AS v`),
    ...REL_TABLES.map((t) => `MATCH (a)-[r:${t}]->(b) RETURN '${t}' AS tbl, a.id AS f, b.id AS t, r AS v`),
  ];
  const out: Record<string, string[]> = {};
  for (const row of cypher(db, stmts, true)) {
    const v = { ...(row.v as Record<string, unknown>) };
    for (const k of ['_id', '_src', '_dst', '_label']) delete v[k];
    (out[row.tbl as string] ??= []).push(JSON.stringify({ f: row.f, t: row.t, ...v }));
  }
  for (const k of Object.keys(out)) out[k].sort();
  return out;
}

function rebuild(target: string, extra: string[] = []): { status: number | null; out: string } {
  return run([REBUILD, '--sqlite', sqlite, '--to', target, ...extra]);
}

function report(path: string) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'rebuild-graph-'));
  sqlite = join(tmp, 'connectome.sqlite');
  ids = buildSyntheticSqlite(sqlite, { semantics: 120 });
});

afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe('target safety', () => {
  test('refuses a non-empty target, an existing WAL, and the live path; clears an empty placeholder', () => {
    const d = join(tmp, 'safety');
    mkdirSync(join(d, 'full'), { recursive: true });
    writeFileSync(join(d, 'full', 'x'), 'x');
    expect(() => assertFreshTarget(join(d, 'full'))).toThrow('non-empty directory');
    writeFileSync(join(d, 'file'), 'data');
    expect(() => assertFreshTarget(join(d, 'file'))).toThrow('not empty');
    writeFileSync(join(d, 'walonly.wal'), 'w');
    expect(() => assertFreshTarget(join(d, 'walonly'))).toThrow('.wal exists');
    expect(() => assertFreshTarget(join(d, 'new'), join(d, 'new'))).toThrow('live graph');
    mkdirSync(join(d, 'empty'));
    assertFreshTarget(join(d, 'empty'));
    expect(existsSync(join(d, 'empty'))).toBe(false);
  });

  test('the CLI refuses the live path (CONNECTOME_KUZU_PATH) and an existing graph, touching nothing', () => {
    const live = join(tmp, 'live-graph');
    const r = spawnSync(process.execPath, [REBUILD, '--sqlite', sqlite, '--to', live], {
      encoding: 'utf8',
      env: { ...process.env, CONNECTOME_KUZU_PATH: live },
    });
    expect(r.status).toBe(1);
    expect(`${r.stdout}${r.stderr}`).toContain('refusing to rebuild into the live graph');
    expect(existsSync(live)).toBe(false);
  });
});

describe('cold rebuild', () => {
  test('projects nodes, structural edges and similarity edges with the expected counts', () => {
    const r = rebuild(join(tmp, 'cold-1'), ['--report', join(tmp, 'cold-1.json')]);
    expect(r.status).toBe(0);
    const rep = report(join(tmp, 'cold-1.json'));
    expect(rep.mode).toBe('cold');
    const c = rep.counts;
    expect(c.SemanticEngram).toBe(122); // 120 chunks + consolidated + referrer
    expect(c.EpisodicEngram).toBe(6);
    expect(c.EpisodicGroupEngram).toBe(2);
    expect(c.ImplicitEngram).toBe(1); // working engram not projected
    expect(c.AGGREGATES_INTO).toBe(3);
    expect(c.GROUP_AGGREGATES_INTO).toBe(1);
    expect(c.DERIVED_FROM).toBe(2); // sources deduplicated; the deleted episodic is dangling
    expect(rep.stats.derivedFromDangling).toBe(1);
    expect(c.AUTOMATIZED_FROM).toBe(1);
    expect(c.REFERENCES).toBe(1);
    expect(c.RELATED).toBe(rep.stats.similarityEdges);
    expect(c['RELATED[similarity]']).toBe(c.RELATED);
    expect(c.RELATED).toBeGreaterThan(500); // k=8 over 121 embedded semantics in tight clusters
    expect(c.RELATED).toBeLessThanOrEqual(121 * 8);
    expect(rep.stats.similarityNonSemanticNeighbors).toBeGreaterThan(0); // episodic embeddings are skipped, as in the bootstrap
    expect(rep.stats.mirrored.centralityNonZero).toBe(40);
    expect(r.out).toContain('cold rebuild: learned plasticity');
  });

  test('node properties survive the CSV bulk load (quotes, commas, newlines, backslashes, mirrored centrality)', () => {
    const rows = cypher(join(tmp, 'cold-1'), [
      `MATCH (n:SemanticEngram {id: '${ids.semantics[1]}'}) RETURN n.subject AS s, n.valid_from AS vf, n.centrality_score AS c`,
      `MATCH (n:SemanticEngram {id: '${ids.semantics[3]}'}) RETURN n.subject AS s, n.valid_from AS vf, n.centrality_score AS c`,
      `MATCH (n:SemanticEngram {id: '${ids.semantics[2]}'}) RETURN n.predicate AS p`,
      `MATCH (n:EpisodicGroupEngram {id: 'grp-event'}) RETURN n.range_start AS rs, n.kind AS k`,
    ], true);
    expect(rows[0]).toEqual({ s: 'a "quoted", comma\nnewline \\ subject', vf: 1_760_000_000_001, c: 0 });
    expect(rows[1]).toEqual({ s: 'doc-0.md', vf: 1_760_000_000_003, c: 0.35 });
    expect(rows[2]).toEqual({ p: null }); // documented: an empty string loads as NULL
    expect(rows[3]).toEqual({ rs: 1_760_000_000_000, k: 'general_event' });
  });

  test('deterministic: a second rebuild from the same SQLite gives identical nodes, edges and counts', () => {
    const r = rebuild(join(tmp, 'cold-2'), ['--report', join(tmp, 'cold-2.json')]);
    expect(r.status).toBe(0);
    expect(report(join(tmp, 'cold-2.json')).counts).toEqual(report(join(tmp, 'cold-1.json')).counts);
    const a = dump(join(tmp, 'cold-1'));
    const b = dump(join(tmp, 'cold-2'));
    expect(Object.keys(a).sort()).toEqual([...NODE_TABLES, ...REL_TABLES].sort());
    expect(b).toEqual(a);
  });

  test('similarity edges match the bootstrap semantics: weight = true cosine, retrieval_count 0, last_updated = as-of', () => {
    const rep = report(join(tmp, 'cold-1.json'));
    const rows = cypher(join(tmp, 'cold-1'), [
      'MATCH ()-[r:RELATED]->() RETURN min(r.weight) AS lo, max(r.weight) AS hi, max(r.retrieval_count) AS rc, min(r.last_updated) AS t0, max(r.last_updated) AS t1',
      'MATCH (a)-[r:RELATED]->(a) RETURN count(r) AS self',
    ], true);
    expect(rows[0].lo as number).toBeGreaterThanOrEqual(0.6);
    expect(rows[0].hi as number).toBeLessThanOrEqual(1.0000001);
    expect(rows[0].rc).toBe(0);
    expect(rows[0].t0).toBe(rep.asOf);
    expect(rows[0].t1).toBe(rep.asOf);
    expect(rows[1].self).toBe(0);
  });
});

describe('in-process API', () => {
  test('rebuildGraph() on an already-open SQLite handle matches the CLI (the only Kùzu open in this process)', async () => {
    const s = new SqliteAdapter({ path: sqlite });
    try {
      const logs: string[] = [];
      const rep = await rebuildGraph({ sqliteDb: s.db, target: join(tmp, 'in-process'), log: (m) => logs.push(m), yieldEvery: 10 });
      expect(rep.counts).toEqual(report(join(tmp, 'cold-1.json')).counts);
      expect(rep.asOf).toBe(report(join(tmp, 'cold-1.json')).asOf);
      expect(logs.some((l) => l.includes('similarity:'))).toBe(true);
      expect(existsSync(join(tmp, 'in-process.rebuild-tmp'))).toBe(false);
    } finally {
      s.close();
    }
  });
});

describe('warm rebuild', () => {
  test('replays engram_events after the bootstrap, reproducing the learned edges', () => {
    const r = rebuild(join(tmp, 'warm'), ['--warm', '--report', join(tmp, 'warm.json')]);
    expect(r.status).toBe(0);
    const rep = report(join(tmp, 'warm.json'));
    expect(rep.mode).toBe('warm');
    expect(rep.stats.eventsReplayed).toBe(6);

    // Expected = cold graph + the six events applied by hand.
    const edge = (db: string, f: string, t: string) =>
      cypher(db, [`MATCH (a:SemanticEngram {id: '${f}'})-[r:RELATED]->(b:SemanticEngram {id: '${t}'}) RETURN r.weight AS w, r.edge_type AS et, r.retrieval_count AS rc, r.last_updated AS lu`], true)[0] ?? null;
    const [ab, cd, da, ba] = [ids.events[0], ids.events[2], ids.events[4], ids.events[5]];
    const coldAB = edge(join(tmp, 'cold-1'), ab.from, ab.to);
    const coldBA = edge(join(tmp, 'cold-1'), ba.from, ba.to);
    // The fixture picks a->b and b->a inside one cluster so both are similarity
    // edges before replay, and c->d / d->a across clusters so they are not.
    expect(coldAB?.et).toBe('similarity');
    expect(coldBA?.et).toBe('similarity');
    expect(edge(join(tmp, 'cold-1'), cd.from, cd.to)).toBeNull();
    expect(edge(join(tmp, 'cold-1'), da.from, da.to)).toBeNull();

    const warmAB = edge(join(tmp, 'warm'), ab.from, ab.to)!;
    expect(warmAB.w as number).toBeCloseTo((coldAB!.w as number) + 0.2, 10); // two LTP strengthenings on top of the cosine
    expect(warmAB).toMatchObject({ et: 'ltp', rc: 2, lu: 1_760_000_010_002 });
    expect(edge(join(tmp, 'warm'), cd.from, cd.to)).toMatchObject({ et: 'ltd', rc: 1, lu: 1_760_000_010_004 });
    expect(edge(join(tmp, 'warm'), cd.from, cd.to)!.w as number).toBeCloseTo(1.2 - 0.05, 10);
    expect(edge(join(tmp, 'warm'), da.from, da.to)).toMatchObject({ w: 2.5, et: 'manual', rc: 0 });
    expect(edge(join(tmp, 'warm'), ba.from, ba.to)).toBeNull(); // removed by hand, stays removed

    const cold = report(join(tmp, 'cold-1.json')).counts;
    expect(rep.counts.RELATED).toBe(cold.RELATED + 1 /* c->d */ + 1 /* d->a */ - 1 /* b->a */);
    expect(rep.counts['RELATED[ltp]']).toBe(1);
    expect(rep.counts['RELATED[ltd]']).toBe(1);
    expect(rep.counts['RELATED[manual]']).toBe(1);
    // Everything else equals the cold graph.
    const coldDump = dump(join(tmp, 'cold-1'));
    const warmDump = dump(join(tmp, 'warm'));
    for (const t of [...NODE_TABLES, ...REL_TABLES.filter((x) => x !== 'RELATED')]) expect(warmDump[t]).toEqual(coldDump[t]);
  });
});

describe('academic graph load order', () => {
  let dumpDir: string;

  beforeAll(() => {
    // A tiny "academic" graph whose HAS_CHUNK edges end on SemanticEngram ids
    // from the fixture, exported with the real exporter.
    const src = join(tmp, 'academic-src');
    const chunks = ids.semantics.slice(0, 5);
    cypher(src, [
      'CREATE NODE TABLE SemanticEngram(id STRING, PRIMARY KEY(id))',
      'CREATE NODE TABLE Paper(id STRING, title STRING, PRIMARY KEY(id))',
      'CREATE REL TABLE HAS_CHUNK(FROM Paper TO SemanticEngram, idx INT64)',
      `CREATE (:Paper {id: 'p1', title: 'One'})`,
      `CREATE (:Paper {id: 'p2', title: 'Two'})`,
      ...chunks.map((id) => `CREATE (:SemanticEngram {id: '${id}'})`),
      ...chunks.map((id, i) => `MATCH (p:Paper {id: '${i < 3 ? 'p1' : 'p2'}'}), (s:SemanticEngram {id: '${id}'}) CREATE (p)-[:HAS_CHUNK {idx: ${i}}]->(s)`),
    ]);
    dumpDir = join(tmp, 'academic-dump');
    const e = run([EXPORT, '--db', src, '--out', dumpDir, '--tables', 'Paper,HAS_CHUNK']);
    if (e.status !== 0) throw new Error(e.out);
  });

  test('loading the dump BEFORE the engram nodes is refused, so no edge is silently lost', () => {
    const db = join(tmp, 'academic-first');
    // Core schema present, SemanticEngram empty: the wrong order.
    cypher(db, readFileSync(KUZU_SCHEMA, 'utf8').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n').split(';').map((s) => s.trim()).filter(Boolean));
    for (const extra of [[], ['--skip-missing-endpoints']]) {
      const r = run([IMPORT, '--db', db, '--in', dumpDir, ...extra]);
      expect(r.status).toBe(1);
      expect(r.out).toContain('ending on SemanticEngram, which is empty');
    }
    expect(cypher(db, ['MATCH ()-[r:HAS_CHUNK]->() RETURN count(r) AS n'], true)).toEqual([{ n: 0 }]);
  });

  test('rebuild-graph --academic loads it after the nodes: every HAS_CHUNK edge lands', () => {
    const r = rebuild(join(tmp, 'with-academic'), ['--academic', dumpDir, '--skip-similarity', '--report', join(tmp, 'with-academic.json')]);
    expect(r.status).toBe(0);
    const rep = report(join(tmp, 'with-academic.json'));
    expect(rep.counts.Paper).toBe(2);
    expect(rep.counts.HAS_CHUNK).toBe(5);
    expect(rep.stats.academic.loaded).toEqual({ Paper: 2, HAS_CHUNK: 5 });
    expect(rep.stats.academic.skipped).toEqual({});
    expect(rep.counts.SemanticEngram).toBe(122);
    expect(r.out).toMatch(/nodes: \d+ ms[\s\S]*academic: \d+ ms[\s\S]*structural: \d+ ms/);
  });
});

describe('counts and reference diff', () => {
  test('--count prints the counts of an existing graph read-only', () => {
    const r = run([REBUILD, '--count', join(tmp, 'cold-1')]);
    expect(r.status).toBe(0);
    const json = JSON.parse(r.out.slice(r.out.indexOf('{'), r.out.lastIndexOf('}') + 1));
    expect(json.counts).toEqual(report(join(tmp, 'cold-1.json')).counts);
  });

  test('a reference diff lists mismatches; --fail-on-diff exits 3', () => {
    const ref = { ...report(join(tmp, 'cold-1.json')).counts, SemanticEngram: 100, Gone: 7 };
    writeFileSync(join(tmp, 'ref.json'), JSON.stringify({ counts: ref }));
    const r = rebuild(join(tmp, 'cold-ref'), ['--reference', join(tmp, 'ref.json'), '--fail-on-diff']);
    expect(r.status).toBe(3);
    expect(r.out).toContain('SemanticEngram: 100 -> 122 (+22)');
    expect(r.out).toContain('Gone: 7 -> -');
  });

  test('diffCounts / normalizeReference', () => {
    expect(normalizeReference({ counts: { a: 1, b: 'x' } })).toEqual({ a: 1 });
    expect(normalizeReference({ a: 2 })).toEqual({ a: 2 });
    expect(diffCounts({ a: 1, b: 2 }, { a: 1, b: 3, c: 4 })).toEqual([
      { table: 'b', expected: 2, actual: 3, delta: 1 },
      { table: 'c', expected: null, actual: 4, delta: null },
    ]);
  });
});
