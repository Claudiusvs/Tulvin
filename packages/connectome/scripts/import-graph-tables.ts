#!/usr/bin/env bun
/**
 * Re-import a dump written by `export-graph-tables.ts` into a Kùzu graph.
 *
 * Steps, in order; any failure stops the run:
 *   1. read manifest.json and check every file's sha256 against it;
 *   2. create the node tables, then the rel tables (`IF NOT EXISTS`, DDL from
 *      the manifest);
 *   3. refuse to load into a table that already holds rows;
 *   4. `COPY <node table>(cols) FROM <file>` for every node file, then
 *      `COPY <rel table> FROM <file> (from=..., to=...)` for every rel file;
 *   5. compare every table's row count with the manifest.
 *
 * A rel table may point at a node table that is NOT in the dump (for example
 * chunk edges that end on engram nodes the core schema owns). That table must
 * already exist and hold the endpoint rows before this runs: load the core
 * projection first, then this dump. If such a table is EMPTY while the dump has
 * edges into it, the import refuses to start, with or without
 * `--skip-missing-endpoints`: that is the wrong load order, and loading anyway
 * would drop every one of those edges (the academic graph's 214,605 HAS_CHUNK
 * edges end on SemanticEngram nodes). `--skip-missing-endpoints` drops edges
 * whose endpoint is absent (Kùzu `ignore_errors`) and reports how many were
 * dropped, instead of aborting.
 *
 * Stop any daemon that has the graph open before running this: Kùzu allows one
 * writer process.
 *
 * Usage:
 *   bun packages/connectome/scripts/import-graph-tables.ts --db <kuzu path> --in <dump dir> \
 *       [--tables A,B] [--skip-missing-endpoints]
 */

import { Database, Connection } from 'kuzu';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  MANIFEST_VERSION,
  type Manifest,
  ident,
  listTables,
  parseArgs,
  pathLit,
  q,
  readTableList,
  sha256File,
} from './export-graph-tables';

export interface ImportOptions {
  /** Kùzu database to open. Ignored when `conn` is given. */
  dbPath: string;
  /**
   * Load through this existing connection instead of opening `dbPath`
   * (the in-process graph rebuild: one writer, no second Database).
   */
  conn?: Connection;
  inDir: string;
  /** Subset of manifest tables to load; default all. */
  tables?: string[];
  skipMissingEndpoints?: boolean;
  log?: (msg: string) => void;
}

export interface ImportResult {
  loaded: Record<string, number>;
  /** Rel rows dropped because an endpoint was absent (only with skipMissingEndpoints). */
  skipped: Record<string, number>;
}

function count(conn: Connection, cypher: string): number {
  const v = q(conn, cypher)[0].n;
  return typeof v === 'bigint' ? Number(v) : Number(v);
}

export async function importTables(opts: ImportOptions): Promise<ImportResult> {
  const log = opts.log ?? ((m: string) => console.log(m));
  const inDir = resolve(opts.inDir);
  const manifest = JSON.parse(readFileSync(join(inDir, 'manifest.json'), 'utf8')) as Manifest;
  if (manifest.manifestVersion !== MANIFEST_VERSION) {
    throw new Error(`manifest version ${manifest.manifestVersion}, this loader reads ${MANIFEST_VERSION}`);
  }
  const wanted = opts.tables?.length ? new Set(opts.tables) : null;
  const tables = manifest.tables.filter((t) => !wanted || wanted.has(t.name));
  if (wanted) {
    const unknown = [...wanted].filter((n) => !manifest.tables.some((t) => t.name === n));
    if (unknown.length) throw new Error(`not in the manifest: ${unknown.join(', ')}`);
  }

  // 1. Integrity.
  for (const t of tables) {
    for (const f of t.files) {
      const p = join(inDir, f.path);
      if (!existsSync(p)) throw new Error(`missing file ${f.path}`);
      const sum = await sha256File(p);
      if (sum !== f.sha256) throw new Error(`sha256 mismatch for ${f.path}: manifest ${f.sha256}, file ${sum}`);
    }
  }
  log(`checksums ok for ${tables.reduce((s, t) => s + t.files.length, 0)} files`);

  let conn = opts.conn;
  if (!conn) {
    const db = new Database(opts.dbPath);
    conn = new Connection(db);
    conn.initSync();
  }

  // 2. Schema: nodes before rels so rel DDL can bind its endpoints.
  const nodes = tables.filter((t) => t.kind === 'NODE');
  const rels = tables.filter((t) => t.kind === 'REL');
  for (const t of nodes) q(conn, t.ddl);
  const present = new Set(listTables(conn).map((t) => t.name));
  for (const t of rels) {
    const absent = [...new Set(t.connections!.flatMap((c) => [c.from, c.to]))].filter((n) => !present.has(n));
    if (absent.length) {
      throw new Error(`rel ${t.name} needs node table(s) ${absent.join(', ')}; create and load them before this import`);
    }
    q(conn, t.ddl);
  }

  // 2b. Load-order rule: an endpoint table that is not in the dump must already
  // hold its rows. Empty means "the core projection has not been loaded yet".
  const inDump = new Set(nodes.map((t) => t.name));
  for (const t of rels) {
    for (const f of t.files) {
      if (f.rows === 0) continue;
      for (const end of [f.from!, f.to!]) {
        if (inDump.has(end)) continue;
        if (count(conn, `MATCH (n:${ident(end)}) RETURN count(n) AS n`) === 0) {
          throw new Error(
            `rel ${t.name} has ${f.rows} edges ending on ${end}, which is empty: load the ${end} ` +
              `nodes (the engram projection) BEFORE this import, or every one of those edges is lost`,
          );
        }
      }
    }
  }

  // 3. Never merge into existing rows.
  for (const t of tables) {
    const n = t.kind === 'NODE'
      ? count(conn, `MATCH (n:${ident(t.name)}) RETURN count(n) AS n`)
      : count(conn, `MATCH ()-[r:${ident(t.name)}]->() RETURN count(r) AS n`);
    if (n > 0) throw new Error(`table ${t.name} already holds ${n} rows; import only into empty tables`);
  }

  const csv = manifest.format === 'csv';
  const result: ImportResult = { loaded: {}, skipped: {} };

  // 4. Data.
  for (const t of nodes) {
    const f = t.files[0];
    const cols = t.properties.map((p) => ident(p.name)).join(', ');
    q(conn, `COPY ${ident(t.name)}(${cols}) FROM ${pathLit(join(inDir, f.path))}${csv ? ' (header=true)' : ''}`);
    const n = count(conn, `MATCH (n:${ident(t.name)}) RETURN count(n) AS n`);
    if (n !== t.rows) throw new Error(`node ${t.name}: loaded ${n}, manifest says ${t.rows}`);
    result.loaded[t.name] = n;
    log(`node ${t.name}: ${n}`);
  }
  for (const t of rels) {
    let loaded = 0;
    let skipped = 0;
    for (const f of t.files) {
      const o = [`from=${pathLit(f.from!)}`, `to=${pathLit(f.to!)}`];
      if (csv) o.push('header=true');
      if (opts.skipMissingEndpoints) o.push('ignore_errors=true');
      q(conn, `COPY ${ident(t.name)} FROM ${pathLit(join(inDir, f.path))} (${o.join(', ')})`);
      const n = count(conn, `MATCH (:${ident(f.from!)})-[r:${ident(t.name)}]->(:${ident(f.to!)}) RETURN count(r) AS n`);
      if (n !== f.rows && !opts.skipMissingEndpoints) {
        throw new Error(`rel ${t.name} ${f.from}->${f.to}: loaded ${n}, manifest says ${f.rows}`);
      }
      loaded += n;
      skipped += f.rows - n;
    }
    result.loaded[t.name] = loaded;
    if (skipped) result.skipped[t.name] = skipped;
    log(`rel  ${t.name}: ${loaded}${skipped ? ` (${skipped} dropped: endpoint absent)` : ''}`);
  }
  return result;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args.db !== 'string' || typeof args.in !== 'string') {
    console.error('usage: import-graph-tables.ts --db <kuzu path> --in <dump dir> [--tables A,B] [--skip-missing-endpoints]');
    process.exit(2);
  }
  const r = await importTables({
    dbPath: args.db,
    inDir: args.in,
    tables: readTableList(args.tables, args['tables-file']),
    skipMissingEndpoints: args['skip-missing-endpoints'] === true,
  });
  const dropped = Object.values(r.skipped).reduce((s, n) => s + n, 0);
  if (dropped) console.warn(`warning: ${dropped} rel rows dropped because an endpoint node was absent`);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(`import failed: ${(err as Error).message}`);
    process.exit(1);
  });
}
