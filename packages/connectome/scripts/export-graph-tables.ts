#!/usr/bin/env bun
/**
 * Export chosen Kùzu node and rel tables to a durable, versioned dump.
 *
 * Some graph state cannot be rebuilt from SQLite (for example a table group
 * imported once from another graph store). This script writes such tables
 * out so they survive a graph rebuild or a Kùzu upgrade, and so they can be
 * re-imported with `import-graph-tables.ts`.
 *
 * The database is ALWAYS opened read-only. Point it at a copy of a quiesced
 * snapshot, not at a graph a running daemon is writing.
 *
 * Usage:
 *   bun packages/connectome/scripts/export-graph-tables.ts --db <kuzu path> --list
 *   bun packages/connectome/scripts/export-graph-tables.ts --db <kuzu path> --out <dir> \
 *       (--tables A,B,C | --tables-file tables.txt) [--format parquet|csv] [--buffer-mb 2048]
 *
 * Output layout (format version 1):
 *   <out>/manifest.json        schema, DDL, per-file row counts, bytes and sha256
 *   <out>/SHA256SUMS           `sha256sum -c` compatible
 *   <out>/nodes/<Table>.<ext>  one file per node table, columns = properties in table order
 *   <out>/rels/<Rel>__<From>__<To>.<ext>
 *                              one file per FROM/TO pair; columns = _from, _to (the
 *                              endpoint primary keys), then the rel properties in order
 *
 * Parquet is the default: it keeps types (lists, NULLs, doubles) and Kùzu
 * reads it back with `COPY ... FROM`. CSV is offered as a fallback for types
 * the Parquet writer rejects; list values in CSV are not lossless.
 *
 * Every written file is read back with `LOAD FROM` and its row count compared
 * with the live table count. Any mismatch exits non-zero.
 */

import { Database, Connection } from 'kuzu';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

export const MANIFEST_VERSION = 1;

export type ExportFormat = 'parquet' | 'csv';

export interface PropertyInfo {
  name: string;
  type: string;
  /** Kùzu reports the literal string "NULL" when there is no default. */
  default: string | null;
}

export interface RelConnection {
  from: string;
  to: string;
  fromKey: string;
  toKey: string;
}

export interface FileEntry {
  path: string; // relative to the export dir
  rows: number;
  bytes: number;
  sha256: string;
  from?: string;
  to?: string;
}

export interface TableEntry {
  name: string;
  kind: 'NODE' | 'REL';
  primaryKey?: string;
  properties: PropertyInfo[];
  connections?: RelConnection[];
  rows: number;
  files: FileEntry[];
  ddl: string;
}

export interface Manifest {
  manifestVersion: number;
  tool: string;
  kuzuVersion: string;
  format: ExportFormat;
  exportedAt: string;
  source: string;
  tables: TableEntry[];
  totals: { nodeTables: number; relTables: number; nodes: number; rels: number };
}

// ─── Small helpers ────────────────────────────────────────────────────────────

type Row = Record<string, unknown>;

export function q(conn: Connection, cypher: string): Row[] {
  const res = conn.querySync(cypher) as unknown as { getAllSync(): Row[] } | Array<{ getAllSync(): Row[] }>;
  if (Array.isArray(res)) return res.flatMap((r) => r.getAllSync());
  return res.getAllSync();
}

/** Backtick-quote a Kùzu identifier. */
export function ident(name: string): string {
  if (name.includes('`')) throw new Error(`refusing identifier with a backtick: ${name}`);
  return '`' + name + '`';
}

/** Single-quote a file path for COPY / LOAD FROM. */
export function pathLit(p: string): string {
  if (p.includes("'") || p.includes('\\')) throw new Error(`refusing path with a quote or backslash: ${p}`);
  return `'${p}'`;
}

/** File-system-safe component for a table name. */
function fileSafe(name: string): string {
  if (!/^[A-Za-z0-9_\-]+$/.test(name)) throw new Error(`table name not file-safe: ${name}`);
  return name;
}

export async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest('hex');
}

function toNum(v: unknown): number {
  return typeof v === 'bigint' ? Number(v) : Number(v);
}

// ─── Catalogue discovery ──────────────────────────────────────────────────────

export function listTables(conn: Connection): Array<{ name: string; type: string }> {
  return q(conn, 'CALL show_tables() RETURN *').map((r) => ({ name: String(r.name), type: String(r.type) }));
}

export function describeNode(conn: Connection, table: string): { properties: PropertyInfo[]; primaryKey: string } {
  const rows = q(conn, `CALL table_info(${pathLit(table)}) RETURN *`);
  const properties = rows.map((r) => ({
    name: String(r.name),
    type: String(r.type),
    default: r['default expression'] == null || r['default expression'] === 'NULL' ? null : String(r['default expression']),
  }));
  const pk = rows.find((r) => r['primary key'] === true);
  if (!pk) throw new Error(`node table ${table} has no primary key in table_info`);
  return { properties, primaryKey: String(pk.name) };
}

export function describeRel(conn: Connection, table: string): { properties: PropertyInfo[]; connections: RelConnection[] } {
  const properties = q(conn, `CALL table_info(${pathLit(table)}) RETURN *`).map((r) => ({
    name: String(r.name),
    type: String(r.type),
    default: r['default expression'] == null || r['default expression'] === 'NULL' ? null : String(r['default expression']),
  }));
  const connections = q(conn, `CALL show_connection(${pathLit(table)}) RETURN *`).map((r) => ({
    from: String(r['source table name']),
    to: String(r['destination table name']),
    fromKey: String(r['source table primary key']),
    toKey: String(r['destination table primary key']),
  }));
  if (connections.length === 0) throw new Error(`rel table ${table} has no FROM/TO connection`);
  return { properties, connections };
}

function propDDL(p: PropertyInfo): string {
  return `${ident(p.name)} ${p.type}${p.default ? ` DEFAULT ${p.default}` : ''}`;
}

export function nodeDDL(name: string, properties: PropertyInfo[], primaryKey: string): string {
  return `CREATE NODE TABLE IF NOT EXISTS ${ident(name)}(${[...properties.map(propDDL), `PRIMARY KEY(${ident(primaryKey)})`].join(', ')})`;
}

export function relDDL(name: string, properties: PropertyInfo[], connections: RelConnection[]): string {
  const pairs = connections.map((c) => `FROM ${ident(c.from)} TO ${ident(c.to)}`);
  return `CREATE REL TABLE IF NOT EXISTS ${ident(name)}(${[...pairs, ...properties.map(propDDL)].join(', ')})`;
}

// ─── Export ───────────────────────────────────────────────────────────────────

export interface ExportOptions {
  dbPath: string;
  outDir: string;
  tables: string[];
  format?: ExportFormat;
  bufferMb?: number;
  log?: (msg: string) => void;
}

function copyTo(conn: Connection, query: string, file: string, format: ExportFormat): void {
  const opts = format === 'csv' ? ' (header=true)' : '';
  q(conn, `COPY (${query}) TO ${pathLit(file)}${opts}`);
}

function readBackCount(conn: Connection, file: string, format: ExportFormat): number {
  const opts = format === 'csv' ? ' (header=true)' : '';
  return toNum(q(conn, `LOAD FROM ${pathLit(file)}${opts} RETURN count(*) AS n`)[0].n);
}

export async function exportTables(opts: ExportOptions): Promise<Manifest> {
  const format = opts.format ?? 'parquet';
  const log = opts.log ?? ((m: string) => console.log(m));
  const outDir = resolve(opts.outDir);
  if (existsSync(outDir) && readdirSync(outDir).length > 0) {
    throw new Error(`output dir ${outDir} is not empty; refusing to overwrite`);
  }
  mkdirSync(join(outDir, 'nodes'), { recursive: true });
  mkdirSync(join(outDir, 'rels'), { recursive: true });

  const bufferBytes = (opts.bufferMb ?? 2048) * 1024 * 1024;
  // (path, bufferManagerSize, enableCompression, readOnly)
  const db = new Database(opts.dbPath, bufferBytes, true, true);
  const conn = new Connection(db);
  conn.initSync();

  const kuzuVersion = String(q(conn, 'CALL db_version() RETURN *')[0].version);
  const catalogue = new Map(listTables(conn).map((t) => [t.name, t.type]));
  const missing = opts.tables.filter((t) => !catalogue.has(t));
  if (missing.length) throw new Error(`tables not in the database: ${missing.join(', ')}`);

  // Nodes first, then rels: the import order the manifest implies.
  const ordered = [
    ...opts.tables.filter((t) => catalogue.get(t) === 'NODE'),
    ...opts.tables.filter((t) => catalogue.get(t) === 'REL'),
  ];
  const other = opts.tables.filter((t) => !['NODE', 'REL'].includes(catalogue.get(t)!));
  if (other.length) throw new Error(`unsupported table types: ${other.map((t) => `${t}=${catalogue.get(t)}`).join(', ')}`);

  const ext = format;
  const entries: TableEntry[] = [];
  const failures: string[] = [];

  for (const name of ordered) {
    const t0 = Date.now();
    if (catalogue.get(name) === 'NODE') {
      const { properties, primaryKey } = describeNode(conn, name);
      const cols = properties.map((p) => `n.${ident(p.name)} AS ${ident(p.name)}`).join(', ');
      const rel = `nodes/${fileSafe(name)}.${ext}`;
      const file = join(outDir, rel);
      copyTo(conn, `MATCH (n:${ident(name)}) RETURN ${cols}`, file, format);
      const rows = toNum(q(conn, `MATCH (n:${ident(name)}) RETURN count(n) AS n`)[0].n);
      const back = readBackCount(conn, file, format);
      if (back !== rows) failures.push(`${rel}: table has ${rows} rows, file has ${back}`);
      const fe: FileEntry = { path: rel, rows: back, bytes: statSync(file).size, sha256: await sha256File(file) };
      entries.push({ name, kind: 'NODE', primaryKey, properties, rows, files: [fe], ddl: nodeDDL(name, properties, primaryKey) });
      log(`node ${name}: ${rows} rows -> ${rel} (${fe.bytes} B, ${Date.now() - t0} ms)`);
    } else {
      const { properties, connections } = describeRel(conn, name);
      const files: FileEntry[] = [];
      let total = 0;
      for (const c of connections) {
        const cols = [
          `a.${ident(c.fromKey)} AS _from`,
          `b.${ident(c.toKey)} AS _to`,
          ...properties.map((p) => `r.${ident(p.name)} AS ${ident(p.name)}`),
        ].join(', ');
        const pattern = `(a:${ident(c.from)})-[r:${ident(name)}]->(b:${ident(c.to)})`;
        const rel = `rels/${fileSafe(name)}__${fileSafe(c.from)}__${fileSafe(c.to)}.${ext}`;
        const file = join(outDir, rel);
        copyTo(conn, `MATCH ${pattern} RETURN ${cols}`, file, format);
        const rows = toNum(q(conn, `MATCH ${pattern} RETURN count(r) AS n`)[0].n);
        const back = readBackCount(conn, file, format);
        if (back !== rows) failures.push(`${rel}: pattern has ${rows} rows, file has ${back}`);
        files.push({ path: rel, rows: back, bytes: statSync(file).size, sha256: await sha256File(file), from: c.from, to: c.to });
        total += rows;
      }
      // Cross-check: the per-pair files must add up to the whole rel table.
      const all = toNum(q(conn, `MATCH ()-[r:${ident(name)}]->() RETURN count(r) AS n`)[0].n);
      if (all !== total) failures.push(`rel ${name}: table has ${all} rows, pair files sum to ${total}`);
      entries.push({ name, kind: 'REL', properties, connections, rows: all, files, ddl: relDDL(name, properties, connections) });
      log(`rel  ${name}: ${all} rows -> ${files.length} file(s) (${Date.now() - t0} ms)`);
    }
  }

  const manifest: Manifest = {
    manifestVersion: MANIFEST_VERSION,
    tool: 'connectome/scripts/export-graph-tables.ts',
    kuzuVersion,
    format,
    exportedAt: new Date().toISOString(),
    source: basename(opts.dbPath),
    tables: entries,
    totals: {
      nodeTables: entries.filter((e) => e.kind === 'NODE').length,
      relTables: entries.filter((e) => e.kind === 'REL').length,
      nodes: entries.filter((e) => e.kind === 'NODE').reduce((s, e) => s + e.rows, 0),
      rels: entries.filter((e) => e.kind === 'REL').reduce((s, e) => s + e.rows, 0),
    },
  };
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const sums = entries.flatMap((e) => e.files).map((f) => `${f.sha256}  ${f.path}`);
  sums.push(`${await sha256File(join(outDir, 'manifest.json'))}  manifest.json`);
  writeFileSync(join(outDir, 'SHA256SUMS'), sums.join('\n') + '\n');

  if (failures.length) throw new Error(`export verification failed:\n  ${failures.join('\n  ')}`);
  log(`done: ${manifest.totals.nodes} nodes in ${manifest.totals.nodeTables} tables, ${manifest.totals.rels} rels in ${manifest.totals.relTables} tables -> ${outDir}`);
  return manifest;
}

// ─── CLI ──────────────────────────────────────────────────────────────────────

export function parseArgs(argv: string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`unexpected argument: ${a}`);
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

export function readTableList(arg: string | true | undefined, file: string | true | undefined): string[] {
  const names: string[] = [];
  if (typeof arg === 'string') names.push(...arg.split(','));
  if (typeof file === 'string') {
    for (const line of readFileSync(file, 'utf8').split('\n')) names.push(line.replace(/#.*/, ''));
  }
  return [...new Set(names.map((s) => s.trim()).filter(Boolean))];
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args.db !== 'string') {
    console.error('usage: export-graph-tables.ts --db <kuzu path> (--list | --out <dir> --tables A,B | --tables-file f) [--format parquet|csv] [--buffer-mb N]');
    process.exit(2);
  }
  if (args.list) {
    const db = new Database(args.db, (Number(args['buffer-mb']) || 2048) * 1024 * 1024, true, true);
    const conn = new Connection(db);
    for (const t of listTables(conn)) console.log(`${t.type}\t${t.name}`);
    return;
  }
  const tables = readTableList(args.tables, args['tables-file']);
  if (typeof args.out !== 'string' || tables.length === 0) {
    console.error('need --out <dir> and at least one table via --tables or --tables-file');
    process.exit(2);
  }
  const format = (args.format ?? 'parquet') as ExportFormat;
  if (format !== 'parquet' && format !== 'csv') throw new Error(`unknown --format ${format}`);
  await exportTables({
    dbPath: args.db,
    outDir: args.out,
    tables,
    format,
    bufferMb: args['buffer-mb'] ? Number(args['buffer-mb']) : undefined,
  });
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(`export failed: ${(err as Error).message}`);
    process.exit(1);
  });
}
