#!/usr/bin/env bun
/**
 * Rebuild the Connectome Kùzu graph from `connectome.sqlite` into a FRESH
 * database (#112 task C). The graph is a cache: everything in it except
 * runtime-learned edge state is a projection of SQLite, and that learned state
 * is journaled in SQLite's `engram_events` log (task B).
 *
 * Phases, in this order (the order is load-bearing):
 *   1. schema    apply schema/kuzu.cypher to the new database.
 *   2. nodes     project SemanticEngram / EpisodicEngram / EpisodicGroupEngram /
 *                ImplicitEngram from `engrams`, with the mirrored
 *                `centrality_score` (from metadata). `community_id` and `locus`
 *                have no Kùzu column: they live in SQLite only and every reader
 *                reads them there, so there is nothing to project.
 *   3. academic  (optional, --academic <export dir>) load a dump written by
 *                export-graph-tables.ts. HARD RULE: this runs only after phase 2,
 *                because HAS_CHUNK (214,605 edges in the 2026-12 export) ends on
 *                SemanticEngram nodes; loaded before them, every edge is lost.
 *                import-graph-tables.ts refuses an empty endpoint table as well.
 *   4. structural
 *                AGGREGATES_INTO / GROUP_AGGREGATES_INTO from `parent_group_id`;
 *                DERIVED_FROM from `content.sources` of consolidation semantics
 *                (`source_provenance.kind = 'consolidation'`; provenance itself
 *                carries no ids); AUTOMATIZED_FROM from implicit
 *                `content.learning_source`; REFERENCES where a semantic's
 *                `content.object` is the id of another semantic engram.
 *   5. similarity
 *                kNN RELATED edges, the semantic-edge-bootstrap pass
 *                (`seedNeighbors`, same k / cosine floor / seed order / edge
 *                direction), written in bulk instead of one MERGE per edge.
 *   6. warm      (only with --warm) replay `engram_events` in seq order. AFTER
 *                phase 5, because the bootstrap overwrites weight and edge_type
 *                of any edge it touches; replaying first would erase the
 *                learned deltas.
 *   7. checkpoint the new database (WAL folded in), then count every table.
 *
 * Not rebuilt here, by design:
 *   - the code graph (connectome-code: CodeRepo/CodeFile/CodeSymbol/...). It is
 *     re-derived by re-indexing the repos: with the code plugin on, the daemon
 *     indexes every configured repo that is not yet in the graph on start, and
 *     `code_ingest_changed` keeps it current. Its code->engram links
 *     (SYMBOL_RELATES_TO) come back with `code_crosslink_backfill`; they depend
 *     on recall ranking at run time, so they are not byte-reproducible.
 *   - plugin-contributed extraction tables (re-run extraction).
 *
 * Determinism: every phase reads in a stable order (ids sorted; events by seq),
 * and derived timestamps come from the data (`--as-of`, default the newest
 * `engrams.updated_at`), so two rebuilds of the same SQLite file give the same
 * nodes, edges and properties. Two known non-identities with the live graph:
 * an empty string is written as NULL (Kùzu CSV), and AUTOMATIZED_FROM
 * `access_count` is reconstructed as round(weight x 10) (the live value is the
 * semantic's retrieval count at automatization time, which is not stored).
 *
 * Safety: the target must not exist (or be an empty file/dir), must not have a
 * WAL beside it, and must not be the live graph (CONNECTOME_KUZU_PATH or
 * --live). The SQLite source is opened read-only. Never point --to at a graph a
 * daemon has open.
 *
 * Usage:
 *   bun packages/connectome/scripts/rebuild-graph.ts --sqlite <connectome.sqlite> --to <new kuzu path>
 *       [--cold | --warm] [--academic <export dir>] [--academic-skip-missing-endpoints]
 *       [--reference <counts.json>] [--fail-on-diff] [--report <out.json>]
 *       [--k 8] [--cosine-floor 0.6] [--as-of <epoch ms>] [--skip-similarity]
 *       [--live <live kuzu path>] [--tmp-dir <dir>]
 *   bun packages/connectome/scripts/rebuild-graph.ts --count <kuzu path>   (read-only; prints counts JSON)
 */

import '../storage/_sqlite-bootstrap';
import { Database } from 'bun:sqlite';
import * as sqliteVec from 'sqlite-vec';
import { Database as KuzuDatabase, Connection } from 'kuzu';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { KuzuAdapter } from '../storage/kuzu';
import { bytesToEmbedding, embeddingToBytes } from '../storage/embedding';
import type { EngramEvent } from '../storage/engram-events';
import { seedNeighbors } from '../integration/semantic-edge-bootstrap';
import { importTables, type ImportResult } from './import-graph-tables';
import { ident, listTables, parseArgs, pathLit, q } from './export-graph-tables';

// ─── Options / report ─────────────────────────────────────────────────────────

export interface RebuildOptions {
  /** connectome.sqlite to read (opened read-only). One of sqlitePath / sqliteDb. */
  sqlitePath?: string;
  /**
   * An already-open SQLite handle (in-process use, e.g. the daemon's
   * `storage.sqlite.db`, with sqlite-vec loaded). Only read from.
   */
  sqliteDb?: Database;
  /** Path of the NEW Kùzu database. Must not exist (or be empty). */
  target: string;
  /** The live graph path; the target may never resolve to it. Default CONNECTOME_KUZU_PATH. */
  livePath?: string;
  /** Replay engram_events after the similarity pass. Default false (cold). */
  warm?: boolean;
  /** export-graph-tables dump to load after the engram nodes (academic graph). */
  academicDir?: string;
  academicSkipMissingEndpoints?: boolean;
  /** kNN neighbours per seed. Default 8 (the bootstrap default). */
  k?: number;
  /** Minimum true cosine for a similarity edge. Default 0.6. */
  cosineFloor?: number;
  /** edge_type of similarity edges. Default 'similarity'. */
  edgeType?: string;
  /** last_updated for derived edges. Default max(engrams.updated_at). */
  asOf?: number;
  /** Skip phase 5 (no similarity edges). For structure-only tests. */
  skipSimilarity?: boolean;
  /** kNN override (e.g. an ANN index). Default: exact sqlite-vec search. */
  knn?: (vec: Float32Array, k: number) => Array<{ id: string; distance: number }>;
  /** Where the bulk-load CSVs go. Default `<target>.rebuild-tmp`. Removed at the end. */
  tmpDir?: string;
  /** Yield the event loop every N similarity seeds (in-process use). Default 500; 0 = never. */
  yieldEvery?: number;
  /** Reference counts ({table: n} or {counts: {...}}) to diff against. */
  reference?: Record<string, number>;
  log?: (msg: string) => void;
}

export interface CountDiff {
  table: string;
  expected: number | null;
  actual: number | null;
  delta: number | null;
}

export interface RebuildReport {
  target: string;
  mode: 'cold' | 'warm';
  asOf: number;
  /** Per-table counts plus `RELATED[<edge_type>]` breakdown. Keys sorted. */
  counts: Record<string, number>;
  /** Only present when a reference was given; lists every mismatching key. */
  diff?: CountDiff[];
  /** Milliseconds per phase. */
  phases: Record<string, number>;
  stats: {
    similaritySeeds: number;
    similarityEdges: number;
    similarityBelowFloor: number;
    similarityNonSemanticNeighbors: number;
    derivedFromDangling: number;
    automatizedFromDangling: number;
    aggregatesDangling: number;
    eventsReplayed: number;
    eventsByKind: Record<string, number>;
    academic?: ImportResult;
    /** Mirrored node properties, SQLite side (community_id and locus are not in Kùzu). */
    mirrored: { centralityNonZero: number; communityIdSqlite: number; locusSqlite: number };
  };
  notes: string[];
}

// ─── SQLite source ────────────────────────────────────────────────────────────

class Source {
  readonly vecReady: boolean;
  private embStmt;

  constructor(readonly db: Database) {
    this.vecReady = this.tableExists('engrams_vec') && this.probeVec();
    this.embStmt = this.vecReady ? db.prepare('SELECT embedding FROM engrams_vec WHERE id = $id') : null;
  }

  static open(path: string): Source {
    if (!existsSync(path)) throw new Error(`sqlite source ${path} does not exist`);
    const db = new Database(path, { readonly: true });
    // The similarity pass re-scans every stored vector once per seed (exact
    // sqlite-vec kNN). Through the default 2 MB page cache each scan is
    // re-read from the OS; memory-mapping the file makes the scans read
    // straight from the page cache. Connection-level only; nothing is written.
    db.exec(`PRAGMA mmap_size = ${16 * 1024 ** 3}; PRAGMA cache_size = -262144;`);
    try {
      db.loadExtension(sqliteVec.getLoadablePath());
    } catch (err) {
      console.warn(`[rebuild-graph] sqlite-vec load failed: ${(err as Error).message}`);
    }
    return new Source(db);
  }

  tableExists(name: string): boolean {
    return this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = $n").get({ $n: name }) != null;
  }

  private probeVec(): boolean {
    try {
      this.db.prepare('SELECT count(*) FROM engrams_vec').get();
      return true;
    } catch {
      return false;
    }
  }

  getEmbedding(id: string): Float32Array | null {
    const row = this.embStmt?.get({ $id: id }) as { embedding: Uint8Array } | undefined;
    return row ? bytesToEmbedding(row.embedding) : null;
  }

  private knnStmt: ReturnType<Database['prepare']> | null = null;

  knn(vec: Float32Array, k: number): Array<{ id: string; distance: number }> {
    this.knnStmt ??= this.db.prepare(
      'SELECT id, distance FROM engrams_vec WHERE embedding MATCH $q AND k = $k ORDER BY distance',
    );
    return this.knnStmt.all({ $q: embeddingToBytes(vec), $k: k }) as Array<{ id: string; distance: number }>;
  }

  allEmbeddingIds(): string[] {
    return (this.db.prepare('SELECT id FROM engrams_vec').all() as Array<{ id: string }>).map((r) => r.id);
  }
}

/**
 * Keyset-paged read: `sql` must filter on `<key> > $after`, `ORDER BY <key>`
 * and `LIMIT $limit`. Each page is one `.all()`, which releases its read
 * snapshot at once; a long-lived iterator cursor would pin the WAL of the
 * daemon's live database for the whole rebuild (see wal_maintenance.test.ts).
 */
function* pages<T extends Record<string, unknown>>(
  db: Database,
  sql: string,
  key: string,
  params: Record<string, string | number> = {},
  after: string | number = '',
  pageSize = 5000,
): Generator<T> {
  const stmt = db.prepare(sql);
  for (;;) {
    const rows = stmt.all({ ...params, $after: after, $limit: pageSize }) as T[];
    for (const r of rows) yield r;
    if (rows.length < pageSize) return;
    after = rows[rows.length - 1][key] as string | number;
  }
}

// ─── CSV bulk writer ──────────────────────────────────────────────────────────

type ColType = 'S' | 'I' | 'D';

/** One CSV field. NULL is an empty unquoted field; strings are quoted with "" doubling. */
function field(v: unknown, t: ColType): string {
  if (v === null || v === undefined) return '';
  if (t === 'S') {
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return '"' + s.replace(/"/g, '""') + '"';
  }
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return '';
  return String(t === 'I' ? Math.trunc(n) : n);
}

class CsvSink {
  private fd: number;
  private buf: string[] = [];
  rows = 0;

  constructor(readonly path: string, private readonly types: ColType[]) {
    this.fd = openSync(path, 'w');
  }

  add(values: unknown[]): void {
    this.buf.push(values.map((v, i) => field(v, this.types[i])).join(','));
    this.rows++;
    if (this.buf.length >= 5000) this.flush();
  }

  private flush(): void {
    if (this.buf.length === 0) return;
    writeSync(this.fd, this.buf.join('\n') + '\n');
    this.buf = [];
  }

  close(): void {
    this.flush();
    closeSync(this.fd);
  }
}

/**
 * COPY a CSV into a table. `parallel=false` is required: the parallel CSV
 * reader cannot split rows that contain quoted newlines.
 */
function copyCsv(conn: Connection, table: string, sink: CsvSink, columns?: string[]): void {
  sink.close();
  if (sink.rows === 0) return;
  const cols = columns ? `(${columns.map(ident).join(', ')})` : '';
  q(conn, `COPY ${ident(table)}${cols} FROM ${pathLit(sink.path)} (header=false, parallel=false)`);
}

// ─── Node projection ──────────────────────────────────────────────────────────

interface NodeSpec {
  table: string;
  type: string;
  columns: Array<[name: string, t: ColType, sql: string]>;
}

const NODE_SPECS: NodeSpec[] = [
  {
    table: 'SemanticEngram',
    type: 'semantic',
    columns: [
      ['id', 'S', 'id'],
      ['subtype', 'S', "json_extract(content, '$.subtype')"],
      ['subject', 'S', "json_extract(content, '$.subject')"],
      ['predicate', 'S', "json_extract(content, '$.predicate')"],
      ['object', 'S', "json_extract(content, '$.object')"],
      ['valid_from', 'I', "json_extract(content, '$.valid_from')"],
      ['valid_to', 'I', "json_extract(content, '$.valid_to')"],
      ['expired_at', 'I', "json_extract(content, '$.expired_at')"],
      ['assertion_confidence', 'D', "json_extract(content, '$.assertion_confidence')"],
      ['group_id', 'S', 'group_id'],
      ['namespace', 'S', 'namespace'],
      ['activation_strength', 'D', 'activation_strength'],
      ['centrality_score', 'D', "COALESCE(json_extract(metadata, '$.centrality_score'), 0)"],
    ],
  },
  {
    table: 'EpisodicEngram',
    type: 'episodic',
    columns: [
      ['id', 'S', 'id'],
      ['event_time', 'I', "json_extract(content, '$.event_time')"],
      ['description', 'S', "json_extract(content, '$.description')"],
      ['recollection_mode', 'S', "json_extract(content, '$.recollection_mode')"],
      ['group_id', 'S', 'group_id'],
      ['namespace', 'S', 'namespace'],
      ['activation_strength', 'D', 'activation_strength'],
    ],
  },
  {
    table: 'EpisodicGroupEngram',
    type: 'episodic_group',
    columns: [
      ['id', 'S', 'id'],
      ['kind', 'S', "json_extract(content, '$.kind')"],
      ['title', 'S', "json_extract(content, '$.title')"],
      ['description', 'S', "json_extract(content, '$.description')"],
      ['range_start', 'I', "json_extract(content, '$.time_range.start')"],
      ['range_end', 'I', "json_extract(content, '$.time_range.end')"],
      ['group_id', 'S', 'group_id'],
      ['namespace', 'S', 'namespace'],
      ['activation_strength', 'D', 'activation_strength'],
    ],
  },
  {
    table: 'ImplicitEngram',
    type: 'implicit',
    columns: [
      ['id', 'S', 'id'],
      ['subtype', 'S', "json_extract(content, '$.subtype')"],
      ['trigger_pattern', 'S', "json_extract(content, '$.trigger_pattern')"],
      ['action', 'S', "json_extract(content, '$.action')"],
      ['weight', 'D', "json_extract(content, '$.weight')"],
      ['group_id', 'S', 'group_id'],
      ['namespace', 'S', 'namespace'],
      ['activation_strength', 'D', 'activation_strength'],
    ],
  },
];

// ─── Counting / diffing ───────────────────────────────────────────────────────

function num(v: unknown): number {
  return typeof v === 'bigint' ? Number(v) : Number(v);
}

/** Row count of every node and rel table, plus RELATED by edge_type. Keys sorted. */
export function countGraph(conn: Connection): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of listTables(conn)) {
    if (t.type === 'NODE') out[t.name] = num(q(conn, `MATCH (n:${ident(t.name)}) RETURN count(n) AS n`)[0].n);
    else if (t.type === 'REL') out[t.name] = num(q(conn, `MATCH ()-[r:${ident(t.name)}]->() RETURN count(r) AS n`)[0].n);
  }
  if ('RELATED' in out) {
    for (const r of q(conn, 'MATCH ()-[r:RELATED]->() RETURN r.edge_type AS t, count(r) AS n')) {
      out[`RELATED[${r.t ?? 'null'}]`] = num(r.n);
    }
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Accepts `{table: n}` or `{counts: {table: n}}` (a previous report works as a reference). */
export function normalizeReference(raw: unknown): Record<string, number> {
  const obj = (raw && typeof raw === 'object' && 'counts' in raw ? (raw as { counts: unknown }).counts : raw) as Record<string, unknown>;
  if (!obj || typeof obj !== 'object') throw new Error('reference counts must be a JSON object');
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'number') out[k] = v;
  }
  return out;
}

export function diffCounts(expected: Record<string, number>, actual: Record<string, number>): CountDiff[] {
  const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
  const out: CountDiff[] = [];
  for (const k of keys) {
    const e = k in expected ? expected[k] : null;
    const a = k in actual ? actual[k] : null;
    if (e === a) continue;
    out.push({ table: k, expected: e, actual: a, delta: e !== null && a !== null ? a - e : null });
  }
  return out;
}

// ─── Target safety ────────────────────────────────────────────────────────────

/** Throws unless `target` is safe to build into. Removes an EMPTY placeholder file/dir. */
export function assertFreshTarget(target: string, livePath?: string): void {
  const abs = resolve(target);
  const live = livePath ?? process.env.CONNECTOME_KUZU_PATH;
  if (live && live !== ':memory:' && resolve(live) === abs) {
    throw new Error(`refusing to rebuild into the live graph ${abs}; choose a new path`);
  }
  if (existsSync(abs + '.wal')) throw new Error(`refusing: ${abs}.wal exists (a graph lives here)`);
  if (!existsSync(abs)) return;
  const st = statSync(abs);
  if (st.isDirectory()) {
    if (readdirSync(abs).length > 0) throw new Error(`refusing: target ${abs} is a non-empty directory`);
    rmdirSync(abs);
  } else {
    if (st.size > 0) throw new Error(`refusing: target ${abs} exists and is not empty`);
    unlinkSync(abs);
  }
}

// ─── The rebuild ──────────────────────────────────────────────────────────────

export async function rebuildGraph(opts: RebuildOptions): Promise<RebuildReport> {
  const log = opts.log ?? ((m: string) => console.log(m));
  if (!opts.sqlitePath === !opts.sqliteDb) throw new Error('give exactly one of sqlitePath / sqliteDb');
  const target = resolve(opts.target);
  assertFreshTarget(target, opts.livePath);
  const tmp = resolve(opts.tmpDir ?? `${target}.rebuild-tmp`);
  if (existsSync(tmp) && readdirSync(tmp).length > 0) throw new Error(`refusing: temp dir ${tmp} is not empty`);
  const src = opts.sqliteDb ? new Source(opts.sqliteDb) : Source.open(opts.sqlitePath!);
  mkdirSync(tmp, { recursive: true });
  mkdirSync(dirname(target), { recursive: true });
  const k = opts.k ?? 8;
  const floor = opts.cosineFloor ?? 0.6;
  const edgeType = opts.edgeType ?? 'similarity';
  const asOf =
    opts.asOf ??
    num((src.db.prepare('SELECT COALESCE(max(updated_at), 0) AS t FROM engrams').get() as { t: number }).t);
  const yieldEvery = opts.yieldEvery ?? 500;

  const phases: Record<string, number> = {};
  const notes: string[] = [];
  const stats: RebuildReport['stats'] = {
    similaritySeeds: 0,
    similarityEdges: 0,
    similarityBelowFloor: 0,
    similarityNonSemanticNeighbors: 0,
    derivedFromDangling: 0,
    automatizedFromDangling: 0,
    aggregatesDangling: 0,
    eventsReplayed: 0,
    eventsByKind: {},
    mirrored: { centralityNonZero: 0, communityIdSqlite: 0, locusSqlite: 0 },
  };
  let t0 = performance.now();
  const lap = (name: string) => {
    const now = performance.now();
    phases[name] = Math.round(now - t0);
    t0 = now;
    log(`[rebuild-graph] ${name}: ${phases[name]} ms`);
  };

  try {
    // 1. Schema. No event sink: the new graph must not journal its own build.
    const kuzu = new KuzuAdapter({ path: target });
    kuzu.init();
    const conn = kuzu.conn;
    lap('schema');

    // 2. Nodes.
    const ids: Record<string, Set<string>> = {};
    for (const spec of NODE_SPECS) {
      const sink = new CsvSink(join(tmp, `${spec.table}.csv`), spec.columns.map((c) => c[1]));
      // Paged by id, aliased c0..cN so the row maps back to column order (c0 = id).
      const sql =
        `SELECT ${spec.columns.map((c, i) => `${c[2]} AS c${i}`).join(', ')} FROM engrams ` +
        'WHERE type = $type AND id > $after ORDER BY id LIMIT $limit';
      const set = new Set<string>();
      const width = spec.columns.length;
      for (const row of pages<Record<string, unknown>>(src.db, sql, 'c0', { $type: spec.type })) {
        const values = new Array<unknown>(width);
        for (let i = 0; i < width; i++) values[i] = row[`c${i}`];
        sink.add(values);
        set.add(String(values[0]));
      }
      copyCsv(conn, spec.table, sink, spec.columns.map((c) => c[0]));
      ids[spec.table] = set;
      log(`[rebuild-graph] node ${spec.table}: ${set.size}`);
    }
    const semantic = ids.SemanticEngram;
    lap('nodes');

    // 3. Academic graph: strictly after the engram nodes (HAS_CHUNK endpoints).
    if (opts.academicDir) {
      stats.academic = await importTables({
        dbPath: target,
        conn,
        inDir: opts.academicDir,
        skipMissingEndpoints: opts.academicSkipMissingEndpoints,
        log,
      });
      lap('academic');
    }

    // 4. Structural edges.
    const relSink = (name: string, types: ColType[]) => new CsvSink(join(tmp, `${name}.csv`), ['S', 'S', ...types]);

    const agg = relSink('AGGREGATES_INTO', ['D', 'I']);
    const gagg = relSink('GROUP_AGGREGATES_INTO', ['D', 'I']);
    for (const [id, type, parent, created] of src.db
      .prepare(
        `SELECT id, type, parent_group_id, created_at FROM engrams
         WHERE type IN ('episodic', 'episodic_group') AND parent_group_id IS NOT NULL ORDER BY id`,
      )
      .values() as Array<[string, string, string, number]>) {
      if (!ids.EpisodicGroupEngram.has(parent)) {
        stats.aggregatesDangling++;
        continue;
      }
      (type === 'episodic' ? agg : gagg).add([id, parent, 1.0, created]);
    }
    copyCsv(conn, 'AGGREGATES_INTO', agg);
    copyCsv(conn, 'GROUP_AGGREGATES_INTO', gagg);

    const derived = relSink('DERIVED_FROM', ['D', 'I']);
    for (const [id, sources, time] of src.db
      .prepare(
        `SELECT id, json_extract(content, '$.sources'), COALESCE(json_extract(source_provenance, '$.time'), created_at)
         FROM engrams
         WHERE type = 'semantic' AND json_extract(source_provenance, '$.kind') = 'consolidation'
         ORDER BY id`,
      )
      .values() as Array<[string, string | null, number]>) {
      let list: unknown = null;
      try {
        list = sources ? JSON.parse(sources) : null;
      } catch {
        list = null;
      }
      if (!Array.isArray(list)) continue;
      for (const ep of [...new Set(list.map(String))].sort()) {
        if (!ids.EpisodicEngram.has(ep)) {
          stats.derivedFromDangling++;
          continue;
        }
        derived.add([id, ep, 1.0, time]);
      }
    }
    copyCsv(conn, 'DERIVED_FROM', derived);

    const automatized = relSink('AUTOMATIZED_FROM', ['I', 'I']);
    for (const [id, learned, weight, created] of src.db
      .prepare(
        `SELECT id, json_extract(content, '$.learning_source'), json_extract(content, '$.weight'), created_at
         FROM engrams WHERE type = 'implicit' ORDER BY id`,
      )
      .values() as Array<[string, string | null, number | null, number]>) {
      if (learned == null) continue;
      if (!semantic.has(learned)) {
        stats.automatizedFromDangling++;
        continue;
      }
      automatized.add([id, learned, Math.round((weight ?? 0) * 10), created]);
    }
    copyCsv(conn, 'AUTOMATIZED_FROM', automatized);

    const refs = relSink('REFERENCES', ['S']);
    for (const r of pages<{ id: string; object: unknown; predicate: string | null }>(
      src.db,
      `SELECT id, json_extract(content, '$.object') AS object, json_extract(content, '$.predicate') AS predicate
       FROM engrams WHERE type = 'semantic' AND id > $after ORDER BY id LIMIT $limit`,
      'id',
    )) {
      if (typeof r.object === 'string' && r.object !== r.id && semantic.has(r.object)) refs.add([r.id, r.object, r.predicate]);
    }
    copyCsv(conn, 'REFERENCES', refs);
    lap('structural');

    // 5. Similarity edges: the bootstrap's per-seed step over every embedded
    // id in sorted order, edges seed->neighbour. Seeds and neighbours that are
    // not SemanticEngram nodes are skipped exactly where the bootstrap's MERGE
    // would bind nothing.
    if (opts.skipSimilarity) {
      notes.push('similarity phase skipped (skipSimilarity)');
    } else if (!src.vecReady) {
      throw new Error('engrams_vec is unavailable in the source (sqlite-vec not loaded or no table); pass --skip-similarity to build without similarity edges');
    } else {
      const deps = {
        getEmbedding: (id: string) => src.getEmbedding(id),
        knn: opts.knn ?? ((vec: Float32Array, kk: number) => src.knn(vec, kk)),
      };
      const sim = relSink('RELATED', ['D', 'S', 'I', 'I']);
      const seeds = src.allEmbeddingIds().sort();
      let n = 0;
      for (const seedId of seeds) {
        if (!semantic.has(seedId)) continue;
        const vec = src.getEmbedding(seedId);
        if (!vec) continue;
        stats.similaritySeeds++;
        const { qualified, belowFloor } = seedNeighbors(deps, seedId, vec, k, floor);
        stats.similarityBelowFloor += belowFloor;
        for (const nb of qualified) {
          if (!semantic.has(nb.id)) {
            stats.similarityNonSemanticNeighbors++;
            continue;
          }
          sim.add([seedId, nb.id, nb.cosine, edgeType, asOf, 0]);
        }
        if (yieldEvery > 0 && ++n % yieldEvery === 0) await new Promise<void>((r) => setTimeout(r, 0));
      }
      stats.similarityEdges = sim.rows;
      copyCsv(conn, 'RELATED', sim);
      lap('similarity');
    }

    // 6. Warm: replay the journal after the bootstrap (which overwrites weights).
    if (opts.warm) {
      if (!src.tableExists('engram_events')) {
        notes.push('warm requested but the source has no engram_events table: nothing replayed');
      } else {
        for (const r of pages<{ seq: number; ts: number; kind: string; payload: string }>(
          src.db,
          'SELECT seq, ts, kind, payload FROM engram_events WHERE seq > $after ORDER BY seq LIMIT $limit',
          'seq',
          {},
          0,
        )) {
          const event = { seq: r.seq, ts: r.ts, kind: r.kind, payload: JSON.parse(r.payload) } as EngramEvent;
          kuzu.applyEvent(event);
          stats.eventsReplayed++;
          stats.eventsByKind[event.kind] = (stats.eventsByKind[event.kind] ?? 0) + 1;
        }
      }
      lap('warm');
    } else {
      notes.push('cold rebuild: learned plasticity (LTP/LTD/feedback weights) and manual edges are reset; replay engram_events with --warm to restore them');
    }

    // 7. Checkpoint + count.
    kuzu.checkpoint();
    const counts = countGraph(conn);
    stats.mirrored.centralityNonZero = num(
      q(conn, 'MATCH (n:SemanticEngram) WHERE n.centrality_score <> 0 RETURN count(n) AS n')[0].n,
    );
    stats.mirrored.communityIdSqlite = num(
      (src.db.prepare("SELECT count(*) AS n FROM engrams WHERE json_extract(metadata, '$.community_id') IS NOT NULL").get() as { n: number }).n,
    );
    stats.mirrored.locusSqlite = num(
      (src.db.prepare('SELECT count(*) AS n FROM engrams WHERE locus IS NOT NULL').get() as { n: number }).n,
    );
    lap('checkpoint+count');
    notes.push('code graph not rebuilt: re-index the repos (daemon start / code_ingest_changed), then code_crosslink_backfill');

    const report: RebuildReport = {
      target,
      mode: opts.warm ? 'warm' : 'cold',
      asOf,
      counts,
      phases,
      stats,
      notes,
    };
    if (opts.reference) report.diff = diffCounts(opts.reference, counts);
    return report;
  } catch (err) {
    // Leave the partial graph where it is (move it aside, never delete blind),
    // but say so: it is not a usable cache.
    (err as Error).message += ` (the graph at ${target} is incomplete; move it aside before retrying)`;
    throw err;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    if (opts.sqlitePath) src.db.close();
  }
}

// ─── CLI ──────────────────────────────────────────────────────────────────────

function printCounts(counts: Record<string, number>, diff?: CountDiff[]): void {
  const width = Math.max(...Object.keys(counts).map((k) => k.length), 10);
  for (const [k, v] of Object.entries(counts)) console.log(`  ${k.padEnd(width)}  ${String(v).padStart(10)}`);
  if (diff) {
    if (diff.length === 0) console.log('diff vs reference: identical');
    else {
      console.log('diff vs reference (table: expected -> actual, delta):');
      for (const d of diff) console.log(`  ${d.table}: ${d.expected ?? '-'} -> ${d.actual ?? '-'}${d.delta !== null ? ` (${d.delta > 0 ? '+' : ''}${d.delta})` : ''}`);
    }
  }
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args.count === 'string') {
    const db = new KuzuDatabase(args.count, 1 << 30, true, true);
    const conn = new Connection(db);
    conn.initSync();
    console.log(JSON.stringify({ counts: countGraph(conn) }, null, 2));
    return 0;
  }
  if (typeof args.sqlite !== 'string' || typeof args.to !== 'string' || (args.cold && args.warm)) {
    console.error(
      'usage: rebuild-graph.ts --sqlite <connectome.sqlite> --to <new kuzu path> [--cold|--warm] [--academic <dir>] ' +
        '[--academic-skip-missing-endpoints] [--reference <counts.json>] [--fail-on-diff] [--report <out.json>] ' +
        '[--k N] [--cosine-floor X] [--as-of MS] [--skip-similarity] [--live <path>] [--tmp-dir <dir>]\n' +
        '       rebuild-graph.ts --count <kuzu path>',
    );
    return 2;
  }
  const started = performance.now();
  const report = await rebuildGraph({
    sqlitePath: args.sqlite,
    target: args.to,
    warm: args.warm === true,
    academicDir: typeof args.academic === 'string' ? args.academic : undefined,
    academicSkipMissingEndpoints: args['academic-skip-missing-endpoints'] === true,
    reference: typeof args.reference === 'string' ? normalizeReference(JSON.parse(readFileSync(args.reference, 'utf8'))) : undefined,
    k: typeof args.k === 'string' ? Number(args.k) : undefined,
    cosineFloor: typeof args['cosine-floor'] === 'string' ? Number(args['cosine-floor']) : undefined,
    asOf: typeof args['as-of'] === 'string' ? Number(args['as-of']) : undefined,
    skipSimilarity: args['skip-similarity'] === true,
    livePath: typeof args.live === 'string' ? args.live : undefined,
    tmpDir: typeof args['tmp-dir'] === 'string' ? args['tmp-dir'] : undefined,
    yieldEvery: 0,
  });
  console.log(`rebuilt ${report.mode} graph at ${report.target} in ${Math.round(performance.now() - started)} ms`);
  printCounts(report.counts, report.diff);
  for (const n of report.notes) console.log(`note: ${n}`);
  if (typeof args.report === 'string') writeFileSync(args.report, JSON.stringify(report, null, 2) + '\n');
  else console.log(JSON.stringify({ phases: report.phases, stats: report.stats }));
  return args['fail-on-diff'] && report.diff && report.diff.length > 0 ? 3 : 0;
}

if (import.meta.main) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`rebuild failed: ${(err as Error).message}`);
      process.exit(1);
    });
}
