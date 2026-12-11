/**
 * Round-trip tests for scripts/export-graph-tables.ts and
 * scripts/import-graph-tables.ts on a tiny synthetic Kùzu graph.
 *
 *   bun test packages/connectome/__tests__/export_graph_tables.test.ts
 *
 * Every Kùzu open happens in its own child process: the kuzu 0.11.3 native
 * binding misbehaves when one process opens several databases (see
 * __tests__/run-all.sh), and a writer and a read-only reader of the same path
 * cannot share a process anyway.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SCRIPTS = resolve(import.meta.dir, '..', 'scripts');
const EXPORT = join(SCRIPTS, 'export-graph-tables.ts');
const IMPORT = join(SCRIPTS, 'import-graph-tables.ts');
const KUZU = require.resolve('kuzu');

let tmp: string;

function run(args: string[]): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 60_000 });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}

/** Run a Cypher script against `db` in a child process; returns the rows of the last statement. */
function cypher(db: string, statements: string[], readOnly = false): unknown[] {
  const file = join(tmp, `cy-${Math.random().toString(36).slice(2)}.ts`);
  writeFileSync(file, `
    import { Database, Connection } from ${JSON.stringify(KUZU)};
    const db = new Database(${JSON.stringify(db)}, 1 << 27, true, ${readOnly});
    const c = new Connection(db);
    let rows = [];
    for (const s of ${JSON.stringify(statements)}) rows = c.querySync(s).getAllSync();
    console.log(JSON.stringify(rows, (_k, v) => (typeof v === 'bigint' ? Number(v) : v)));
  `);
  const r = run([file]);
  if (r.status !== 0) throw new Error(`cypher child failed: ${r.out}`);
  return JSON.parse(r.out.trim().split('\n').filter(Boolean).at(-1)!);
}

const EXPORTED = ['Paper', 'Person', 'AUTHORED_BY', 'HAS_CHUNK', 'MULTI', 'EMPTY_REL'];

/** Canonical, order-independent content of the exported tables. */
function snapshot(db: string): Record<string, unknown[]> {
  const sortRows = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).sort();
  return {
    Paper: sortRows(cypher(db, ['MATCH (n:Paper) RETURN n.id, n.title, n.year, n.tags, n.score, n.added, n.flag'], true)),
    Person: sortRows(cypher(db, ['MATCH (n:Person) RETURN n.name, n.born'], true)),
    AUTHORED_BY: sortRows(cypher(db, ['MATCH (a:Paper)-[r:AUTHORED_BY]->(b:Person) RETURN a.id, b.name, r.position'], true)),
    HAS_CHUNK: sortRows(cypher(db, ['MATCH (a:Paper)-[r:HAS_CHUNK]->(b:Eng) RETURN a.id, b.id'], true)),
    MULTI: sortRows(cypher(db, ['MATCH (a:Paper)-[r:MULTI]->(b) RETURN a.id, label(b) AS lb, r.w'], true)),
    EMPTY_REL: sortRows(cypher(db, ['MATCH ()-[r:EMPTY_REL]->() RETURN count(r)'], true)),
  };
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'export-graph-tables-'));
  cypher(join(tmp, 'src'), [
    'CREATE NODE TABLE Paper(id STRING, title STRING, year INT64, tags STRING[], score DOUBLE, added TIMESTAMP, flag BOOLEAN, PRIMARY KEY(id))',
    'CREATE NODE TABLE Person(name STRING, born INT32 DEFAULT 1900, PRIMARY KEY(name))',
    // Endpoint table owned by "someone else": deliberately NOT exported.
    'CREATE NODE TABLE Eng(id STRING, body STRING, PRIMARY KEY(id))',
    'CREATE NODE TABLE Unrelated(id INT64, PRIMARY KEY(id))',
    'CREATE REL TABLE AUTHORED_BY(FROM Paper TO Person, position INT64)',
    'CREATE REL TABLE HAS_CHUNK(FROM Paper TO Eng)',
    'CREATE REL TABLE MULTI(FROM Paper TO Person, FROM Paper TO Eng, w DOUBLE)',
    'CREATE REL TABLE EMPTY_REL(FROM Person TO Person)',
    `CREATE (:Paper {id:'p1', title:'Comma, "quote"\nnewline', year:2020, tags:['a','b, c'], score:1.25, added:timestamp('2024-01-02 03:04:05'), flag:true})`,
    `CREATE (:Paper {id:'p2', title:NULL, year:NULL, tags:[], score:NULL, added:NULL, flag:false})`,
    `CREATE (:Person {name:'Ann'})`,
    `CREATE (:Person {name:'Bo', born:1970})`,
    `CREATE (:Eng {id:'e1', body:'x'})`,
    `CREATE (:Eng {id:'e2', body:'y'})`,
    `CREATE (:Unrelated {id:1})`,
    `MATCH (a:Paper {id:'p1'}), (b:Person {name:'Ann'}) CREATE (a)-[:AUTHORED_BY {position:1}]->(b)`,
    `MATCH (a:Paper {id:'p1'}), (b:Person {name:'Bo'}) CREATE (a)-[:AUTHORED_BY {position:2}]->(b)`,
    `MATCH (a:Paper {id:'p1'}), (b:Eng {id:'e1'}) CREATE (a)-[:HAS_CHUNK]->(b)`,
    `MATCH (a:Paper {id:'p1'}), (b:Eng {id:'e2'}) CREATE (a)-[:HAS_CHUNK]->(b)`,
    `MATCH (a:Paper {id:'p2'}), (b:Eng {id:'e2'}) CREATE (a)-[:HAS_CHUNK]->(b)`,
    `MATCH (a:Paper {id:'p2'}), (b:Person {name:'Ann'}) CREATE (a)-[:MULTI {w:0.5}]->(b)`,
    `MATCH (a:Paper {id:'p1'}), (b:Eng {id:'e1'}) CREATE (a)-[:MULTI {w:NULL}]->(b)`,
  ]);
});

afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe('export-graph-tables', () => {
  test('--list shows every table', () => {
    const r = run([EXPORT, '--db', join(tmp, 'src'), '--list']);
    expect(r.status).toBe(0);
    for (const t of [...EXPORTED, 'Eng', 'Unrelated']) expect(r.out).toContain(`\t${t}`);
  });

  test('exports only the chosen tables, with manifest, checksums and verified counts', () => {
    const before = statSync(join(tmp, 'src')).mtimeMs;
    const r = run([EXPORT, '--db', join(tmp, 'src'), '--out', join(tmp, 'dump'), '--tables', EXPORTED.join(',')]);
    expect(r.status).toBe(0);
    // Read-only open must not touch the source file.
    expect(statSync(join(tmp, 'src')).mtimeMs).toBe(before);

    const m = JSON.parse(readFileSync(join(tmp, 'dump', 'manifest.json'), 'utf8'));
    expect(m.manifestVersion).toBe(1);
    expect(m.format).toBe('parquet');
    expect(m.kuzuVersion).toBe('0.11.3');
    expect(m.tables.map((t: { name: string }) => t.name)).toEqual(['Paper', 'Person', 'AUTHORED_BY', 'HAS_CHUNK', 'MULTI', 'EMPTY_REL']);
    expect(m.totals).toEqual({ nodeTables: 2, relTables: 4, nodes: 4, rels: 7 });

    const multi = m.tables.find((t: { name: string }) => t.name === 'MULTI');
    expect(multi.files.map((f: { path: string; rows: number }) => [f.path, f.rows])).toEqual([
      ['rels/MULTI__Paper__Person.parquet', 1],
      ['rels/MULTI__Paper__Eng.parquet', 1],
    ]);
    const person = m.tables.find((t: { name: string }) => t.name === 'Person');
    expect(person.primaryKey).toBe('name');
    expect(person.ddl).toContain('`born` INT32 DEFAULT 1900');

    expect(existsSync(join(tmp, 'dump', 'nodes', 'Eng.parquet'))).toBe(false);
    expect(existsSync(join(tmp, 'dump', 'nodes', 'Unrelated.parquet'))).toBe(false);
    const sums = readFileSync(join(tmp, 'dump', 'SHA256SUMS'), 'utf8').trim().split('\n');
    expect(sums).toHaveLength(m.tables.reduce((s: number, t: { files: unknown[] }) => s + t.files.length, 0) + 1);
  });

  test('refuses a non-empty output dir and unknown tables', () => {
    const again = run([EXPORT, '--db', join(tmp, 'src'), '--out', join(tmp, 'dump'), '--tables', 'Paper']);
    expect(again.status).toBe(1);
    expect(again.out).toContain('not empty');
    const unknown = run([EXPORT, '--db', join(tmp, 'src'), '--out', join(tmp, 'dump-x'), '--tables', 'Paper,Nope']);
    expect(unknown.status).toBe(1);
    expect(unknown.out).toContain('Nope');
  });
});

describe('import-graph-tables round trip', () => {
  test('fresh graph with the endpoint table pre-loaded reproduces every row', () => {
    const dst = join(tmp, 'dst');
    // The rebuild owns Eng (it is not in the dump), so it exists first.
    cypher(dst, [
      'CREATE NODE TABLE Eng(id STRING, body STRING, PRIMARY KEY(id))',
      `CREATE (:Eng {id:'e1', body:'x'})`,
      `CREATE (:Eng {id:'e2', body:'y'})`,
    ]);
    const r = run([IMPORT, '--db', dst, '--in', join(tmp, 'dump')]);
    expect(r.status).toBe(0);
    expect(r.out).toContain('checksums ok');
    expect(snapshot(dst)).toEqual(snapshot(join(tmp, 'src')));

    // A second import into the now-populated tables is refused.
    const again = run([IMPORT, '--db', dst, '--in', join(tmp, 'dump')]);
    expect(again.status).toBe(1);
    expect(again.out).toContain('already holds');
  });

  test('aborts when a rel endpoint table does not exist', () => {
    const r = run([IMPORT, '--db', join(tmp, 'no-eng'), '--in', join(tmp, 'dump')]);
    expect(r.status).toBe(1);
    expect(r.out).toContain('needs node table(s) Eng');
  });

  test('--skip-missing-endpoints drops and reports edges to absent nodes', () => {
    const dst = join(tmp, 'partial');
    cypher(dst, ['CREATE NODE TABLE Eng(id STRING, body STRING, PRIMARY KEY(id))', `CREATE (:Eng {id:'e1', body:'x'})`]);
    const strict = run([IMPORT, '--db', dst, '--in', join(tmp, 'dump'), '--tables', 'Paper,HAS_CHUNK']);
    expect(strict.status).toBe(1);

    const dst2 = join(tmp, 'partial2');
    cypher(dst2, ['CREATE NODE TABLE Eng(id STRING, body STRING, PRIMARY KEY(id))', `CREATE (:Eng {id:'e1', body:'x'})`]);
    const lax = run([IMPORT, '--db', dst2, '--in', join(tmp, 'dump'), '--tables', 'Paper,HAS_CHUNK', '--skip-missing-endpoints']);
    expect(lax.status).toBe(0);
    expect(lax.out).toContain('2 dropped');
    expect(cypher(dst2, ['MATCH ()-[r:HAS_CHUNK]->() RETURN count(r) AS n'], true)).toEqual([{ n: 1 }]);
  });

  test('a tampered file fails the checksum before anything is written', () => {
    const copy = join(tmp, 'dump-tampered');
    spawnSync('cp', ['-R', join(tmp, 'dump'), copy]);
    writeFileSync(join(copy, 'nodes', 'Person.parquet'), 'not parquet');
    const r = run([IMPORT, '--db', join(tmp, 'tampered-db'), '--in', copy]);
    expect(r.status).toBe(1);
    expect(r.out).toContain('sha256 mismatch for nodes/Person.parquet');
    expect(existsSync(join(tmp, 'tampered-db'))).toBe(false);
  });

  test('CSV format round-trips scalar tables', () => {
    const out = join(tmp, 'dump-csv');
    const e = run([EXPORT, '--db', join(tmp, 'src'), '--out', out, '--tables', 'Person,EMPTY_REL', '--format', 'csv']);
    expect(e.status).toBe(0);
    const dst = join(tmp, 'dst-csv');
    const i = run([IMPORT, '--db', dst, '--in', out]);
    expect(i.status).toBe(0);
    expect(cypher(dst, ['MATCH (n:Person) RETURN n.name, n.born ORDER BY n.name'], true)).toEqual([
      { 'n.name': 'Ann', 'n.born': 1900 },
      { 'n.name': 'Bo', 'n.born': 1970 },
    ]);
  });
});
