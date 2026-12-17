/**
 * Connectome Kuzu adapter.
 *
 * Embedded graph store. Wraps the `kuzu` npm package using the SYNC API
 * (`querySync` / `getAllSync`) — Bun's async path with the kuzu native
 * binding segfaults after a small number of queries.
 * The sync API works reliably; matches SqliteAdapter's bun:sqlite sync
 * pattern; simplifies the 2-phase commit in storage/index.ts.
 *
 * Schema lives in `packages/connectome/schema/kuzu.cypher`; we apply it
 * idempotently here (Kuzu doesn't support IF NOT EXISTS, so we catch
 * the "already exists" / Catalog / Binder errors per statement).
 *
 * Kuzu serves graph-traversal queries that SQLite can't do efficiently:
 *   - spreading activation (Collins & Loftus 1975) via 2-hop traversals
 *   - cell-assembly hub detection via PageRank (Hebb 1949)
 *   - Conway hierarchy walks (general_event → lifetime_period → ...)
 *   - automatization provenance (Sem→Implicit; Schneider & Shiffrin 1977)
 *
 * Configurable via env:
 *   CONNECTOME_KUZU_PATH — DB directory path. Kuzu creates the directory on
 *                     open if it doesn't exist; will error if path points
 *                     at an existing non-Kuzu directory.
 */

import { Database, Connection } from 'kuzu';
import { queryRows, runQuery } from './kuzu-result';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  type EpisodicEngram,
  type EpisodicGroupEngram,
  type SemanticEngram,
  type ImplicitEngram,
} from '../types';
import type { TypedNode, TypedEdge } from '../plugin';
import type { EngramEventInput, EngramEventSink } from './engram-events';

const SCHEMA_PATH = resolve(import.meta.dir, '..', 'schema', 'kuzu.cypher');

export interface KuzuAdapterConfig {
  /** Path to the Kuzu DB directory. Kuzu creates it; must NOT exist as a
   *  non-Kuzu directory. */
  path?: string;
  /** Pre-loaded schema Cypher. If omitted, read from the canonical file. */
  schemaCypher?: string;
  /**
   * Open the database read-only. Required when another process holds
   * the writer lock (e.g., the launchd MCP service). In read-only mode
   * the schema-apply step is also skipped (assumed already-applied by
   * the writer). All write methods will throw at Kuzu level if invoked.
   */
  readOnly?: boolean;
  /**
   * Buffer-pool size in bytes. Omitted = Kuzu's default (a share of host RAM).
   * Tests set a small pool to prove that reads release what they pin (#112).
   */
  bufferManagerSize?: number;
}

/**
 * Split the canonical Cypher schema into individual statements (semicolon-
 * delimited), stripping `//`-style line comments. Kuzu's parser handles
 * multi-line statements but not multi-statement scripts.
 */
function splitCypherStatements(cypher: string): string[] {
  return cypher
    .split('\n')
    .map((line) => {
      const idx = line.indexOf('//');
      return idx >= 0 ? line.slice(0, idx) : line;
    })
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Cypher string-escape — wraps a JS value in single quotes (or emits NULL
 * / numeric literal). The Kuzu JS bindings don't yet have a complete
 * parameter-binding API for all statement shapes, so we string-escape for
 * the small set of CRUD operations the adapter runs.
 */
function cy(value: string | number | bigint | null | undefined): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  const escaped = String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return `'${escaped}'`;
}

/**
 * Thrown when the graph database cannot be opened. A NORMAL error, which is the
 * entire point: without the preflight below, this condition is a segfault, and a
 * segfault in a native binding is not catchable — the process is simply gone.
 */
export class KuzuOpenError extends Error {
  constructor(readonly dbPath: string, readonly detail: string) {
    super(`Kuzu graph at ${dbPath} could not be opened: ${detail}`);
    this.name = 'KuzuOpenError';
  }
}

const PROBE = resolve(import.meta.dir, 'kuzu-open-probe.ts');
/** One probe per path per process. The check is for a corrupt file on disk, and
 *  that does not change between two constructions in the same run. */
const probed = new Map<string, void>();

/**
 * Open the graph in a DISPOSABLE CHILD FIRST, so a crash is an exit code here
 * rather than the death of the daemon there.
 *
 * Why: a corrupt Kuzu write-ahead log can segfault Kuzu's WAL replay at open,
 * and because that is native code there is nothing to catch: the server would
 * die on every boot.
 *
 * The graph is usually the only broken part; SQLite and the vector index are
 * fine. So a daemon that can SURVIVE a bad graph
 * stays up, keeps serving semantic search, and reports one clear error. That is
 * what this buys, and it costs one short-lived process per path per boot.
 *
 * Opt out with CONNECTOME_KUZU_PREFLIGHT=off. In-memory databases are skipped:
 * there is no file to be corrupt.
 */
function preflightOpen(dbPath: string): void {
  if (dbPath === ':memory:' || probed.has(dbPath)) return;
  if (process.env.CONNECTOME_KUZU_PREFLIGHT === 'off') return;
  const timeoutMs = Number(process.env.CONNECTOME_KUZU_PREFLIGHT_TIMEOUT_MS ?? 60_000);
  const r = spawnSync(process.execPath, [PROBE, dbPath], { timeout: timeoutMs, encoding: 'utf8' });
  // A signal death IS the case this exists for -- SIGSEGV/SIGILL -- so it must be
  // reported distinctly from a non-zero exit, or the log will not say what happened.
  if (r.signal) {
    throw new KuzuOpenError(dbPath, `probe died on signal ${r.signal} (the graph crashes the engine on open)`);
  }
  if (r.status !== 0) {
    const detail = (r.stderr || r.stdout || `probe exited ${r.status}`).toString().trim().slice(0, 400);
    throw new KuzuOpenError(dbPath, detail);
  }
  probed.set(dbPath, undefined);
}

export class KuzuAdapter {
  readonly db: Database;
  readonly conn: Connection;
  readonly path: string;
  readonly readOnly: boolean;
  private schemaApplied = false;
  /**
   * Where applied, non-derivable edge changes are journaled (#112): plasticity
   * weight deltas, manual edge adds, manual edge removals. Storage wires this
   * to the SQLite `engram_events` log. Unset (a bare adapter, or a rebuild
   * target replaying the log) means nothing is journaled.
   */
  eventSink: EngramEventSink | null = null;

  constructor(config: KuzuAdapterConfig = {}) {
    this.path = config.path ?? process.env.CONNECTOME_KUZU_PATH ?? ':memory:';
    this.readOnly = config.readOnly ?? false;
    // Kuzu Database constructor: (path, bufferManagerSize?, enableCompression?, readOnly?)
    preflightOpen(this.path);
    this.db = new Database(this.path, config.bufferManagerSize, undefined, this.readOnly);
    this.conn = new Connection(this.db);
  }

  /**
   * Apply the canonical Kuzu schema idempotently. Must be called once
   * before any CRUD operation. Skipped in read-only mode (schema is
   * assumed already applied by the writer).
   */
  init(schemaCypher?: string): void {
    if (this.schemaApplied) return;
    this.conn.initSync();
    if (this.readOnly) {
      this.schemaApplied = true;
      return;
    }
    this.applySchema(schemaCypher ?? readFileSync(SCHEMA_PATH, 'utf8'));
    this.schemaApplied = true;
  }

  /**
   * Apply a Cypher DDL schema idempotently — each statement runs
   * independently and the "already exists" / Binder / Catalog errors are
   * swallowed (Kuzu has no IF NOT EXISTS). Used for the core engram schema
   * (via `init`) and for plugin-contributed graph schema (the
   * `ConnectomePlugin.graphSchema` seam). A no-op in read-only mode (the writer
   * is assumed to have already applied every schema).
   *
   * Plugin schema must be applied AFTER `init` — a plugin table may
   * reference a core node table (e.g. a papers plugin's `HAS_CHUNK` → `SemanticEngram`)
   * and a forward reference would be swallowed as a Binder exception.
   */
  applySchema(cypher: string): void {
    if (this.readOnly) return;
    const statements = splitCypherStatements(cypher);
    for (const stmt of statements) {
      try {
        runQuery(this.conn, stmt);
      } catch (err) {
        const msg = (err as Error).message ?? '';
        if (
          msg.includes('already exists') ||
          msg.includes('Binder exception') ||
          msg.includes('Catalog exception')
        ) {
          continue;
        }
        throw err;
      }
    }
  }

  // ─── Node CRUD ─────────────────────────────────────────────────────────

  upsertSemantic(engram: SemanticEngram, centralityScore = 0): void {
    const c = engram.content;
    runQuery(this.conn, `
      MERGE (n:SemanticEngram {id: ${cy(engram.id)}})
      SET n.subtype = ${cy(c.subtype)},
          n.subject = ${cy(c.subject)},
          n.predicate = ${cy(c.predicate)},
          n.object = ${cy(c.object)},
          n.valid_from = ${cy(c.valid_from)},
          n.valid_to = ${cy(c.valid_to ?? null)},
          n.expired_at = ${cy(c.expired_at ?? null)},
          n.assertion_confidence = ${cy(c.assertion_confidence)},
          n.group_id = ${cy(engram.group_id)},
          n.namespace = ${cy(engram.namespace ?? null)},
          n.activation_strength = ${cy(engram.activation_strength)},
          n.centrality_score = ${cy(centralityScore)}
    `);
  }

  upsertEpisodic(engram: EpisodicEngram): void {
    const c = engram.content;
    runQuery(this.conn, `
      MERGE (n:EpisodicEngram {id: ${cy(engram.id)}})
      SET n.event_time = ${cy(c.event_time)},
          n.description = ${cy(c.description)},
          n.recollection_mode = ${cy(c.recollection_mode ?? null)},
          n.group_id = ${cy(engram.group_id)},
          n.namespace = ${cy(engram.namespace ?? null)},
          n.activation_strength = ${cy(engram.activation_strength)}
    `);
  }

  upsertEpisodicGroup(engram: EpisodicGroupEngram): void {
    const c = engram.content;
    runQuery(this.conn, `
      MERGE (n:EpisodicGroupEngram {id: ${cy(engram.id)}})
      SET n.kind = ${cy(c.kind)},
          n.title = ${cy(c.title)},
          n.description = ${cy(c.description)},
          n.range_start = ${cy(c.time_range?.start ?? null)},
          n.range_end = ${cy(c.time_range?.end ?? null)},
          n.group_id = ${cy(engram.group_id)},
          n.namespace = ${cy(engram.namespace ?? null)},
          n.activation_strength = ${cy(engram.activation_strength)}
    `);
  }

  upsertImplicit(engram: ImplicitEngram): void {
    const c = engram.content;
    runQuery(this.conn, `
      MERGE (n:ImplicitEngram {id: ${cy(engram.id)}})
      SET n.subtype = ${cy(c.subtype)},
          n.trigger_pattern = ${cy(c.trigger_pattern)},
          n.action = ${cy(c.action)},
          n.weight = ${cy(c.weight)},
          n.group_id = ${cy(engram.group_id)},
          n.namespace = ${cy(engram.namespace ?? null)},
          n.activation_strength = ${cy(engram.activation_strength)}
    `);
  }

  deleteNode(label: string, id: string): void {
    runQuery(this.conn, `MATCH (n:${label} {id: ${cy(id)}}) DETACH DELETE n`);
  }

  // ─── Typed entity/edge write-back (extraction persistence) ─────────────
  //
  // These methods persist extracted TypedNode / TypedEdge instances (produced
  // by EntityRelationExtractor) into Kuzu node/rel tables whose DDL was
  // contributed by GraphSchemaRegistry.toDDL() and applied via applySchema().
  //
  // UPSERT semantics: MERGE on (label, id) for nodes; MERGE on
  // (fromNode, toNode, rel-label) for edges.  Provenance properties
  // (_source_engram_ids, _confidence, _extraction_run_id, valid_from,
  // valid_to) are stored as STRING columns — they are declared in the DDL
  // by GraphSchemaRegistry and tolerated via the wide-open property set
  // Kuzu allows per table.
  //
  // Single-writer guarantee: the caller (Connectome.extractRecent) always
  // uses THIS adapter instance — the same Connection that serves every other
  // Kuzu write.  No second Connection is opened.

  /**
   * UPSERT a TypedNode (extracted entity) into its registered Kuzu node table.
   *
   * MERGE on `(kind, id)` — re-runs update properties without duplicating the
   * node.  Properties are serialised to STRING (Kuzu coerces scalar types at
   * query time; provenance arrays are JSON-stringified).
   *
   * `table` is the Kuzu node table for the kind (`GraphSchemaRegistry.tableFor`);
   * it defaults to `node.kind`. The table must already exist (applied via
   * KuzuAdapter.applySchema with the registry DDL) — if the table is absent
   * the Kuzu engine will throw a Binder exception, which the caller must
   * catch.
   */
  upsertTypedNode(node: TypedNode, table: string = node.kind): void {
    // Serialise properties into SET assignments.
    // Array values (e.g. _source_engram_ids string[]) are JSON-encoded.
    const setParts: string[] = [];
    for (const [k, v] of Object.entries(node.properties)) {
      if (v === null || v === undefined) {
        setParts.push(`n.${k} = NULL`);
      } else if (Array.isArray(v)) {
        setParts.push(`n.${k} = ${cy(JSON.stringify(v))}`);
      } else if (typeof v === 'number') {
        setParts.push(`n.${k} = ${cy(v)}`);
      } else if (typeof v === 'boolean') {
        setParts.push(`n.${k} = ${v ? 'true' : 'false'}`);
      } else {
        setParts.push(`n.${k} = ${cy(String(v))}`);
      }
    }
    const setClause = setParts.length > 0 ? `\n      SET ${setParts.join(',\n          ')}` : '';
    runQuery(this.conn, `
      MERGE (n:${table} {id: ${cy(node.id)}})${setClause}
    `);
  }

  /**
   * UPSERT a TypedEdge (extracted relation) into its registered Kuzu rel table.
   *
   * MERGE on `(fromNode, toNode, rel-label)` — deduplicates edges between the
   * same pair of nodes of the same kind.  The endpoint nodes must already
   * exist in their respective tables (written via upsertTypedNode before this
   * call) — if either is absent Kuzu's MATCH returns no rows and no edge is
   * written. The caller must therefore persist all nodes before persisting
   * edges, and should treat a `false` return as a failed write.
   *
   * `fromKind` / `toKind` are the Kuzu table names for the endpoint nodes
   * (e.g. `'Person'`, `'Construct'`).
   *
   * Returns true when the edge exists after the call, false when either
   * endpoint was not found.
   */
  upsertTypedEdge(
    edge: TypedEdge,
    fromKind: string,
    toKind: string,
  ): boolean {
    const setParts: string[] = [];
    for (const [k, v] of Object.entries(edge.properties ?? {})) {
      if (v === null || v === undefined) {
        setParts.push(`r.${k} = NULL`);
      } else if (Array.isArray(v)) {
        setParts.push(`r.${k} = ${cy(JSON.stringify(v))}`);
      } else if (typeof v === 'number') {
        setParts.push(`r.${k} = ${cy(v)}`);
      } else if (typeof v === 'boolean') {
        setParts.push(`r.${k} = ${v ? 'true' : 'false'}`);
      } else {
        setParts.push(`r.${k} = ${cy(String(v))}`);
      }
    }
    const setClause = setParts.length > 0 ? `\n      SET ${setParts.join(',\n          ')}` : '';
    const rows = queryRows(this.conn, `
      MATCH (a:${fromKind} {id: ${cy(edge.fromId)}}), (b:${toKind} {id: ${cy(edge.toId)}})
      MERGE (a)-[r:${edge.kind}]->(b)${setClause}
      RETURN count(r) AS n
    `);
    return Number(rows[0]?.n ?? 0) > 0;
  }

  /**
   * Delete all extracted nodes (of the given entity node tables) and edges (of the
   * given edge kinds) tagged with `_extraction_run_id === runId`.
   *
   * Because Kuzu does not support cross-table WHERE queries, we iterate each
   * registered table individually.  Deletion is DETACH DELETE for nodes
   * (removes incident edges too); edges are matched and deleted directly.
   *
   * Returns the total number of rows deleted.
   *
   * Used by `Connectome.purgeExtractionRun()` as the rollback/kill-switch.
   */
  deleteExtractedByRunId(
    runId: string,
    entityKinds: string[],
    edgeKinds: string[],
  ): number {
    let purged = 0;

    // Delete entity nodes tagged with this run id.
    // We match on the _extraction_run_id property and DETACH DELETE so that
    // any incident edges are removed along with the node.
    for (const kind of entityKinds) {
      try {
        const rows = queryRows(this.conn, `
          MATCH (n:${kind}) WHERE n._extraction_run_id = ${cy(runId)}
          RETURN n.id AS id
        `);
        for (const row of rows) {
          runQuery(this.conn, `
            MATCH (n:${kind} {id: ${cy(String(row.id))}})
            DETACH DELETE n
          `);
          purged++;
        }
      } catch {
        // Table may not exist yet (schema not applied) — skip gracefully.
      }
    }

    // Delete typed edges tagged with this run id.
    // We must iterate per edge kind; DETACH DELETE on the node handles
    // standard edges, but explicitly deleting typed extraction edges is
    // correct because their endpoint nodes may NOT be tagged with this
    // run id (e.g. a re-run may have hit the same entity node).
    for (const kind of edgeKinds) {
      try {
        const count = queryRows(this.conn, `
          MATCH ()-[r:${kind}]->() WHERE r._extraction_run_id = ${cy(runId)}
          RETURN r
        `).length;
        if (count > 0) {
          runQuery(this.conn, `
            MATCH ()-[r:${kind}]->() WHERE r._extraction_run_id = ${cy(runId)}
            DELETE r
          `);
          purged += count;
        }
      } catch {
        // Table may not exist yet — skip gracefully.
      }
    }

    return purged;
  }

  // ─── Edge CRUD ─────────────────────────────────────────────────────────

  /**
   * Hand an applied change to the event sink. A failing sink must never undo
   * or fail the graph write it describes: the edge change already happened,
   * so the error is logged and swallowed (the change is then missing from the
   * log, which only costs a warm rebuild that one delta).
   */
  private journal(event: EngramEventInput): void {
    if (!this.eventSink) return;
    try {
      this.eventSink(event);
    } catch (err) {
      console.warn(`[connectome/kuzu] event log append failed (${event.kind}): ${(err as Error).message}`);
    }
  }

  /**
   * Increment (or create) an LTP edge between two semantic engrams
   * (Bliss & Lømo 1973 co-activation strengthening).
   *
   * `at` is the timestamp written as `last_updated` (default now); the warm
   * rebuild passes the journaled time so replay is deterministic. The change is
   * journaled only when an edge was actually written (both endpoints exist).
   */
  strengthenEdge(fromId: string, toId: string, delta = 0.1, edgeType = 'ltp', at = Date.now()): void {
    const rows = queryRows(this.conn, `
      MATCH (a:SemanticEngram {id: ${cy(fromId)}}), (b:SemanticEngram {id: ${cy(toId)}})
      MERGE (a)-[r:RELATED]->(b)
      ON CREATE SET r.weight = ${cy(1.0 + delta)},
                    r.edge_type = ${cy(edgeType)},
                    r.last_updated = ${cy(at)},
                    r.retrieval_count = 1
      ON MATCH  SET r.weight = r.weight + ${cy(delta)},
                    r.edge_type = ${cy(edgeType)},
                    r.last_updated = ${cy(at)},
                    r.retrieval_count = r.retrieval_count + 1
      RETURN count(r) AS n
    `);
    if (rows.length > 0 && Number(rows[0].n) > 0) {
      this.journal({
        kind: 'edge_weight_delta',
        ts: at,
        payload: { from: fromId, to: toId, op: 'strengthen', delta, edge_type: edgeType },
      });
    }
  }

  /**
   * Decrement an existing edge weight (LTD; Ito 1989). Bounded at 0.
   *
   * Implementation note: read-modify-write rather than a single Cypher
   * SET clause. Kuzu (0.11.3) mis-evaluates CASE expressions inside SET
   * (verified: `SET w = CASE WHEN w - 0.5 < 0 THEN 0 ELSE
   * w - 0.5 END` zeros the column instead of preserving the positive
   * branch). Floor + write in JS until the upstream is fixed.
   *
   * No-op (and nothing journaled) when the edge does not exist.
   */
  weakenEdge(fromId: string, toId: string, delta = 0.1, at = Date.now()): void {
    const current = this.getEdgeWeight(fromId, toId);
    if (current === null) return;
    const next = Math.max(0, current - delta);
    runQuery(this.conn, `
      MATCH (a:SemanticEngram {id: ${cy(fromId)}})-[r:RELATED]->(b:SemanticEngram {id: ${cy(toId)}})
      SET r.weight = ${cy(next)},
          r.edge_type = 'ltd',
          r.last_updated = ${cy(at)}
    `);
    this.journal({
      kind: 'edge_weight_delta',
      ts: at,
      payload: { from: fromId, to: toId, op: 'weaken', delta, edge_type: 'ltd' },
    });
  }

  /**
   * Create (or overwrite) a RELATED edge by hand, `edge_type = 'manual'`.
   * Manual edges exist only in the graph, so the add is journaled.
   * Returns false when an endpoint is missing (nothing written, nothing logged).
   */
  addManualEdge(fromId: string, toId: string, weight = 1.0, at = Date.now()): boolean {
    const rows = queryRows(this.conn, `
      MATCH (a:SemanticEngram {id: ${cy(fromId)}}), (b:SemanticEngram {id: ${cy(toId)}})
      MERGE (a)-[r:RELATED]->(b)
      ON CREATE SET r.weight = ${cy(weight)},
                    r.edge_type = 'manual',
                    r.last_updated = ${cy(at)},
                    r.retrieval_count = 0
      ON MATCH  SET r.weight = ${cy(weight)},
                    r.edge_type = 'manual',
                    r.last_updated = ${cy(at)}
      RETURN count(r) AS n
    `);
    const written = rows.length > 0 && Number(rows[0].n) > 0;
    if (written) {
      this.journal({ kind: 'edge_manual_add', ts: at, payload: { from: fromId, to: toId, weight } });
    }
    return written;
  }

  /**
   * Delete the RELATED edge from → to by hand. Journaled when an edge was
   * removed, so a rebuild (which re-derives similarity edges) can delete it
   * again. Returns false when there was no such edge.
   */
  removeEdge(fromId: string, toId: string, at = Date.now()): boolean {
    if (this.getEdgeWeight(fromId, toId) === null) return false;
    runQuery(this.conn, `
      MATCH (a:SemanticEngram {id: ${cy(fromId)}})-[r:RELATED]->(b:SemanticEngram {id: ${cy(toId)}})
      DELETE r
    `);
    this.journal({ kind: 'edge_remove', ts: at, payload: { from: fromId, to: toId } });
    return true;
  }

  /**
   * Apply one journaled event to this graph (warm rebuild). Uses the same
   * write paths as the live daemon with the event's own timestamp. Call it on
   * an adapter WITHOUT an event sink, or the replay would journal itself.
   */
  applyEvent(event: EngramEventInput): void {
    switch (event.kind) {
      case 'edge_weight_delta': {
        const p = event.payload;
        if (p.op === 'strengthen') this.strengthenEdge(p.from, p.to, p.delta, p.edge_type, event.ts);
        else this.weakenEdge(p.from, p.to, p.delta, event.ts);
        return;
      }
      case 'edge_manual_add':
        this.addManualEdge(event.payload.from, event.payload.to, event.payload.weight, event.ts);
        return;
      case 'edge_remove':
        this.removeEdge(event.payload.from, event.payload.to, event.ts);
        return;
    }
  }

  deriveSemanticFromEpisodic(semId: string, epId: string, clusterScore = 1.0): void {
    runQuery(this.conn, `
      MATCH (s:SemanticEngram {id: ${cy(semId)}}), (e:EpisodicEngram {id: ${cy(epId)}})
      MERGE (s)-[r:DERIVED_FROM]->(e)
      ON CREATE SET r.cluster_score = ${cy(clusterScore)},
                    r.consolidation_time = ${cy(Date.now())}
    `);
  }

  automatizeImplicitFromSemantic(impId: string, semId: string, accessCount = 1): void {
    runQuery(this.conn, `
      MATCH (i:ImplicitEngram {id: ${cy(impId)}}), (s:SemanticEngram {id: ${cy(semId)}})
      MERGE (i)-[r:AUTOMATIZED_FROM]->(s)
      ON CREATE SET r.access_count = ${cy(accessCount)},
                    r.automatization_time = ${cy(Date.now())}
      ON MATCH  SET r.access_count = r.access_count + ${cy(accessCount)}
    `);
  }

  /** Conway hierarchy: aggregate a leaf episodic into a group. */
  aggregateEpisodicIntoGroup(episodicId: string, groupId: string, strength = 1.0): void {
    runQuery(this.conn, `
      MATCH (e:EpisodicEngram {id: ${cy(episodicId)}}), (g:EpisodicGroupEngram {id: ${cy(groupId)}})
      MERGE (e)-[r:AGGREGATES_INTO]->(g)
      ON CREATE SET r.membership_strength = ${cy(strength)},
                    r.added_at = ${cy(Date.now())}
    `);
  }

  /** Conway hierarchy: aggregate a lower-tier group into a higher-tier group. */
  aggregateGroupIntoGroup(childId: string, parentId: string, strength = 1.0): void {
    runQuery(this.conn, `
      MATCH (c:EpisodicGroupEngram {id: ${cy(childId)}}), (p:EpisodicGroupEngram {id: ${cy(parentId)}})
      MERGE (c)-[r:GROUP_AGGREGATES_INTO]->(p)
      ON CREATE SET r.membership_strength = ${cy(strength)},
                    r.added_at = ${cy(Date.now())}
    `);
  }

  // ─── Read queries ──────────────────────────────────────────────────────

  getEdgeWeight(fromId: string, toId: string): number | null {
    const rows = queryRows(this.conn, `
      MATCH (a:SemanticEngram {id: ${cy(fromId)}})-[r:RELATED]->(b:SemanticEngram {id: ${cy(toId)}})
      RETURN r.weight AS weight
    `);
    return rows.length > 0 ? Number(rows[0].weight) : null;
  }

  /**
   * Up-to-`hops`-hop spreading activation (Collins & Loftus 1975).
   *
   * Aggregates contributions per target node in JS (Kuzu's variable-length
   * list-aggregation syntax is still evolving). 1-hop neighbours
   * contribute their direct edge weight; deeper neighbours contribute
   * the path-product × per-hop falloff (default 0.5 ^ (hop - 1)).
   * Per-target weights are summed when multiple paths exist.
   */
  spreadingActivation(
    seedId: string,
    hops = 2,
    falloff = 0.5,
  ): Array<{ id: string; weight: number; hops: number }> {
    if (hops < 1 || hops > 3) {
      throw new Error('spreadingActivation: hops must be 1, 2, or 3');
    }
    const aggregated = new Map<string, { weight: number; hops: number }>();
    let frontier: Array<{ id: string; pathWeight: number }> = [
      { id: seedId, pathWeight: 1.0 },
    ];
    const seen = new Set<string>([seedId]);
    for (let h = 1; h <= hops; h++) {
      const next: Array<{ id: string; pathWeight: number }> = [];
      for (const node of frontier) {
        const rows = queryRows(this.conn, `
          MATCH (a:SemanticEngram {id: ${cy(node.id)}})-[r:RELATED]->(b:SemanticEngram)
          RETURN b.id AS id, r.weight AS weight
        `);
        for (const row of rows) {
          const targetId = String(row.id);
          if (targetId === seedId) continue;
          const edgeWeight = Number(row.weight);
          const contribution = node.pathWeight * edgeWeight * Math.pow(falloff, h - 1);
          const prior = aggregated.get(targetId);
          if (prior) {
            prior.weight += contribution;
            prior.hops = Math.min(prior.hops, h);
          } else {
            aggregated.set(targetId, { weight: contribution, hops: h });
          }
          if (!seen.has(targetId)) {
            seen.add(targetId);
            next.push({ id: targetId, pathWeight: contribution });
          }
        }
      }
      frontier = next;
      if (frontier.length === 0) break;
    }
    return Array.from(aggregated.entries())
      .map(([id, v]) => ({ id, weight: v.weight, hops: v.hops }))
      .sort((a, b) => b.weight - a.weight);
  }

  /**
   * Walk the Conway hierarchy upward from a leaf episodic, returning the
   * chain of enclosing groups in order (general_event → lifetime_period
   * → theme → life_story).
   */
  walkUp(episodicId: string): Array<{ id: string; kind: string; title: string }> {
    // Resolve the immediate parent first
    const direct = queryRows(this.conn, `
      MATCH (e:EpisodicEngram {id: ${cy(episodicId)}})-[:AGGREGATES_INTO]->(g:EpisodicGroupEngram)
      RETURN g.id AS id, g.kind AS kind, g.title AS title
    `);
    const chain: Array<{ id: string; kind: string; title: string }> = [];
    if (direct.length === 0) return chain;
    let current = String(direct[0].id);
    chain.push({
      id: current,
      kind: String(direct[0].kind),
      title: String(direct[0].title),
    });
    // Walk upward through GROUP_AGGREGATES_INTO one tier at a time
    while (true) {
      const rows = queryRows(this.conn, `
        MATCH (g:EpisodicGroupEngram {id: ${cy(current)}})-[:GROUP_AGGREGATES_INTO]->(parent:EpisodicGroupEngram)
        RETURN parent.id AS id, parent.kind AS kind, parent.title AS title
      `);
      if (rows.length === 0) break;
      const parentId = String(rows[0].id);
      chain.push({
        id: parentId,
        kind: String(rows[0].kind),
        title: String(rows[0].title),
      });
      current = parentId;
    }
    return chain;
  }

  /**
   * Walk the Conway hierarchy downward from a higher-tier group, returning
   * descendant groups + leaf episodics.
   */
  walkDown(groupId: string): { groups: string[]; episodics: string[] } {
    // BFS through GROUP_AGGREGATES_INTO (children point UP, so traverse
    // incoming edges), one tier at a time
    const groups: string[] = [];
    const episodics: string[] = [];
    const seenGroups = new Set<string>([groupId]);
    let frontier = [groupId];
    while (frontier.length > 0) {
      const next: string[] = [];
      for (const gid of frontier) {
        // Find direct child groups
        for (const row of queryRows(this.conn, `
          MATCH (child:EpisodicGroupEngram)-[:GROUP_AGGREGATES_INTO]->(parent:EpisodicGroupEngram {id: ${cy(gid)}})
          RETURN child.id AS id
        `)) {
          const cid = String(row.id);
          if (seenGroups.has(cid)) continue;
          seenGroups.add(cid);
          groups.push(cid);
          next.push(cid);
        }
        // Find leaf episodics directly in this group
        for (const row of queryRows(this.conn, `
          MATCH (e:EpisodicEngram)-[:AGGREGATES_INTO]->(g:EpisodicGroupEngram {id: ${cy(gid)}})
          RETURN e.id AS id
        `)) {
          episodics.push(String(row.id));
        }
      }
      frontier = next;
    }
    return { groups, episodics };
  }

  /** Count nodes of a given label. Helper for tests. */
  countNodes(label: string): number {
    const rows = queryRows(this.conn, `MATCH (n:${label}) RETURN count(n) AS n`);
    return rows.length > 0 ? Number(rows[0].n) : 0;
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────────

  /**
   * Soft-close. Kuzu's `Connection.close()` + `Database.close()` segfault on
   * Bun's native-binding path (kuzu 0.11.3 + Bun 1.3.13).
   * The native objects are released on process exit; until the upstream binding
   * bug is resolved we mark the adapter closed without invoking the underlying
   * close() calls. Tests must not assume close() actually frees resources;
   * use `closed === true` to guard against post-close usage.
   */
  closed = false;

  /**
   * Fold the WAL into the main database file (Kùzu `CHECKPOINT`, #112 A4).
   * Kùzu only auto-checkpoints when the WAL passes CHECKPOINT_THRESHOLD (16 MB)
   * and close() never closes the DB, so a stopped daemon leaves up to 16 MB of
   * WAL behind — exactly what a torn-WAL crash replays. Kùzu refuses to
   * checkpoint while a transaction is active; this method does not retry —
   * callers (the MCP tool) own the retry policy. Runs on the daemon's own
   * connection: never open a second connection to checkpoint.
   */
  checkpoint(): { ok: true; durationMs: number } {
    if (this.closed) throw new Error('KuzuAdapter is closed');
    const t0 = Date.now();
    runQuery(this.conn, 'CHECKPOINT;');
    return { ok: true, durationMs: Date.now() - t0 };
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}
