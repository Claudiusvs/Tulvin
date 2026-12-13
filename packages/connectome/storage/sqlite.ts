/**
 * Connectome SQLite adapter.
 *
 * Canonical Engram store. Wraps `bun:sqlite` + the `sqlite-vec` extension.
 * Schema lives in `packages/connectome/schema/sqlite.sql`; the `engrams_vec`
 * virtual table is created here at runtime (because it depends on the
 * extension being loaded).
 *
 * Design notes:
 *   - SQLite is the canonical store. Kuzu is a derived
 *     graph index for spreading-activation + cell-assembly + Conway-walk
 *     queries. Two-phase commit lives in storage/index.ts.
 *   - Engrams are stored with type-specific extracted columns for fast
 *     indexed lookups + a JSON `content` blob for the per-type shape.
 *   - Embeddings are stored in a separate `engrams_vec` virtual table
 *     keyed by engram id; written eagerly when the storage layer's
 *     embedding mode is `eager`, or lazily on first retrieval otherwise.
 *
 * Configurable via env:
 *   CONNECTOME_SQLITE_PATH — DB file path (default: in-memory ':memory:')
 *   CONNECTOME_WAL_SIZE_LIMIT_BYTES — `PRAGMA journal_size_limit`: the size the
 *     WAL file is cut back to each time SQLite restarts it after a complete
 *     checkpoint (default 256 MiB; -1 = never shrink, SQLite's own default).
 */

// Bootstrap MUST be imported before bun:sqlite Database to set the custom
// system SQLite that supports loadable extensions (sqlite-vec).
import './_sqlite-bootstrap';
import { Database } from 'bun:sqlite';
import * as sqliteVec from 'sqlite-vec';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildFtsMatchExpr } from './fts-query';
export { buildFtsMatchExpr } from './fts-query';
import {
  ENGRAM_EVENTS_DDL,
  isEngramEventKind,
  type EngramEvent,
  type EngramEventInput,
} from './engram-events';
import {
  EMBEDDING_DIM,
  embeddingToBytes,
  bytesToEmbedding,
  type EmbeddingAdapter,
} from './embedding';
import {
  type Engram,
  type EngramType,
  type EpisodicEngram,
  type EpisodicGroupEngram,
  type SemanticEngram,
  type ImplicitEngram,
  type WorkingEngram,
  type ProspectiveEngram,
  ENGRAM_TYPES,
} from '../types';

const SCHEMA_PATH = resolve(import.meta.dir, '..', 'schema', 'sqlite.sql');

export interface SqliteAdapterConfig {
  /** Path to the SQLite file. Use ':memory:' for ephemeral in-memory DBs. */
  path?: string;
  /** Pre-loaded schema SQL. If omitted, read from the canonical schema file. */
  schemaSql?: string;
  /**
   * `PRAGMA journal_size_limit` in bytes. Overrides CONNECTOME_WAL_SIZE_LIMIT_BYTES.
   * -1 keeps SQLite's default (the WAL file never shrinks).
   */
  walSizeLimitBytes?: number;
}

// ─── WAL housekeeping ──────────────────────────────────────────────────────

/** Default WAL size limit: 256 MiB. */
export const DEFAULT_WAL_SIZE_LIMIT_BYTES = 256 * 1024 * 1024;

export type WalCheckpointMode = 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE';

export interface WalCheckpointResult {
  mode: WalCheckpointMode;
  /** 1 when a blocking mode could not finish (a reader or writer held it off). */
  busy: number;
  /** Frames in the WAL when the checkpoint ran (-1 when not in WAL mode). */
  logFrames: number;
  /** Frames copied back into the database file (-1 when not in WAL mode). */
  checkpointedFrames: number;
  durationMs: number;
}

/**
 * Parse a non-negative byte count (or -1) from an env value. Anything else
 * falls back to `fallback`, so a typo never disables the limit by accident.
 */
export function parseByteLimit(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < -1) return fallback;
  return n;
}

// ─── Row → Engram hydration ────────────────────────────────────────────────

interface EngramRow {
  id: string;
  type: EngramType;
  created_at: number;
  updated_at: number;
  last_accessed: number;
  group_id: string;
  namespace: string | null;
  tags: string | null;
  metadata: string | null;
  content: string;
  activation_strength: number;
  decay_rate: number | null;
  decay_floor: number | null;
  retrieval_count: number;
  content_confidence: number;
  source_confidence: number;
  feeling_of_knowing_score: number | null;
  uncertainty: number;
  source_provenance: string;
  priority: 'critical' | 'normal' | 'low';
  salience_score: number;
  identity_relevance_score: number | null;
  emotional_valence: string | null;
  review_state: string | null;
  eligibility_trace: number;
  parent_id: string | null;
}

function hydrateEngram(row: EngramRow): Engram {
  const base = {
    id: row.id,
    type: row.type,
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_accessed: row.last_accessed,
    group_id: row.group_id,
    namespace: row.namespace ?? undefined,
    tags: row.tags ? (JSON.parse(row.tags) as string[]) : undefined,
    metadata: row.metadata ? (JSON.parse(row.metadata) as Record<string, unknown>) : undefined,
    activation_strength: row.activation_strength,
    decay_rate: row.decay_rate ?? undefined,
    decay_floor: row.decay_floor ?? undefined,
    retrieval_count: row.retrieval_count,
    content_confidence: row.content_confidence,
    source_confidence: row.source_confidence,
    feeling_of_knowing_score: row.feeling_of_knowing_score ?? undefined,
    uncertainty: row.uncertainty,
    source_provenance: JSON.parse(row.source_provenance),
    priority: row.priority,
    salience_score: row.salience_score,
    identity_relevance_score: row.identity_relevance_score ?? undefined,
    emotional_valence: row.emotional_valence ? JSON.parse(row.emotional_valence) : undefined,
    review_state: row.review_state ? JSON.parse(row.review_state) : undefined,
    eligibility_trace: row.eligibility_trace,
    parent_id: row.parent_id ?? undefined,
  };

  const content = JSON.parse(row.content);

  switch (row.type) {
    case 'episodic':
      return { ...base, type: 'episodic', content } as EpisodicEngram;
    case 'episodic_group':
      return { ...base, type: 'episodic_group', content } as EpisodicGroupEngram;
    case 'semantic':
      return { ...base, type: 'semantic', content } as SemanticEngram;
    case 'implicit':
      return { ...base, type: 'implicit', content } as ImplicitEngram;
    case 'working':
      return { ...base, type: 'working', content } as WorkingEngram;
    case 'prospective':
      return { ...base, type: 'prospective', content } as ProspectiveEngram;
    default:
      throw new Error(`hydrateEngram: unknown type '${row.type}'`);
  }
}

// ─── Extract FTS text from engram content ──────────────────────────────────

function extractFtsText(engram: Engram): string {
  switch (engram.type) {
    case 'semantic': {
      // SemanticContent declares no `description`, but stored rows may carry one.
      const c: SemanticEngram['content'] & { description?: string } = (engram as SemanticEngram).content;
      return `${c.subject} ${c.predicate} ${c.object} ${c.description ?? ''}`.trim();
    }
    case 'episodic':
      return (engram as EpisodicEngram).content.description;
    case 'episodic_group': {
      const c = (engram as EpisodicGroupEngram).content;
      return `${c.title} ${c.description ?? ''}`.trim();
    }
    case 'implicit': {
      const c = (engram as ImplicitEngram).content;
      return `${c.trigger_pattern} ${c.action}`.trim();
    }
    case 'working': {
      const c = (engram as WorkingEngram).content;
      return c.content;
    }
    case 'prospective': {
      const c = (engram as ProspectiveEngram).content;
      return `${c.intended_action} ${c.trigger_pattern} ${c.completion_criteria}`.trim();
    }
    default:
      return '';
  }
}

// ─── Extract type-specific indexed columns from per-type content ────────────

function extractColumns(engram: Engram): {
  event_time: number | null;
  recollection_mode: string | null;
  parent_group_id: string | null;
  group_kind: string | null;
  semantic_subtype: string | null;
  valid_from: number | null;
  valid_to: number | null;
  expired_at: number | null;
  valid_until: number | null;
  session_id: string | null;
  expires_at: number | null;
  trigger_time: number | null;
  completion_status: string | null;
  next_due: number | null;
} {
  const cols = {
    event_time: null as number | null,
    recollection_mode: null as string | null,
    parent_group_id: null as string | null,
    group_kind: null as string | null,
    semantic_subtype: null as string | null,
    valid_from: null as number | null,
    valid_to: null as number | null,
    expired_at: null as number | null,
    valid_until: null as number | null,
    session_id: null as string | null,
    expires_at: null as number | null,
    trigger_time: null as number | null,
    completion_status: null as string | null,
    next_due: null as number | null,
  };
  switch (engram.type) {
    case 'episodic':
      cols.event_time = engram.content.event_time;
      cols.recollection_mode = engram.content.recollection_mode ?? null;
      cols.parent_group_id = engram.content.parent_group_id ?? null;
      break;
    case 'episodic_group':
      cols.group_kind = engram.content.kind;
      cols.parent_group_id = engram.content.parent_group_id ?? null;
      break;
    case 'semantic':
      cols.semantic_subtype = engram.content.subtype;
      cols.valid_from = engram.content.valid_from;
      cols.valid_to = engram.content.valid_to ?? null;
      cols.expired_at = engram.content.expired_at ?? null;
      cols.valid_until = engram.content.valid_until ?? null;
      break;
    case 'working':
      cols.session_id = engram.content.session_id;
      cols.expires_at = engram.content.expires_at;
      break;
    case 'prospective':
      cols.trigger_time = engram.content.trigger_time ?? null;
      cols.completion_status = engram.content.completion_status;
      break;
  }
  if (engram.review_state?.next_due) {
    cols.next_due = engram.review_state.next_due;
  }
  return cols;
}

// ─── Adapter ───────────────────────────────────────────────────────────────

export class SqliteAdapter {
  readonly db: Database;
  readonly path: string;
  /** The journal_size_limit applied to this connection, in bytes (-1 = none). */
  readonly walSizeLimitBytes: number;
  private vecLoaded = false;

  constructor(config: SqliteAdapterConfig = {}) {
    this.path = config.path ?? process.env.CONNECTOME_SQLITE_PATH ?? ':memory:';
    this.db = new Database(this.path);
    // Connection-level pragmas. journal_mode=WAL is set in the
    // schema, but busy_timeout defaulted to 0 (a 2nd writer fails instantly
    // with SQLITE_BUSY) and synchronous defaulted to FULL. Under WAL,
    // synchronous=NORMAL is the recommended safe+fast setting; busy_timeout
    // lets concurrent writers wait instead of erroring.
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
    // journal_size_limit: SQLite never shrinks the WAL file on its own — it
    // reuses it from the start after each complete checkpoint, so one large
    // transaction leaves the file at its high-water mark for good (#112: a
    // 1.17 GB WAL holding ~4 MB of live frames). With a limit set, SQLite cuts
    // the file back to the limit every time it restarts the log.
    const limit = Math.trunc(
      config.walSizeLimitBytes ??
        parseByteLimit(process.env.CONNECTOME_WAL_SIZE_LIMIT_BYTES, DEFAULT_WAL_SIZE_LIMIT_BYTES),
    );
    this.walSizeLimitBytes = limit < -1 ? DEFAULT_WAL_SIZE_LIMIT_BYTES : limit;
    this.db.exec(`PRAGMA journal_size_limit = ${this.walSizeLimitBytes};`);
    this.applySchema(config.schemaSql);
    this.tryLoadSqliteVec();
    if (this.vecLoaded) {
      this.createVecTable();
    }
    this.createFtsTable();
    this.createP3ShadowLogTable();
    this.migrateLocusColumn();
    this.migrateEngramEventsTable();
  }

  /**
   * Apply the canonical SQLite schema (idempotent — uses CREATE IF NOT EXISTS).
   */
  private applySchema(schemaSql?: string): void {
    const sql = schemaSql ?? readFileSync(SCHEMA_PATH, 'utf8');
    this.db.exec(sql);
  }

  /**
   * Load the sqlite-vec extension. Failure is non-fatal: we surface it
   * as `vecLoaded = false` so callers can fall back to text-only retrieval
   * and keep the full feature set degradable.
   */
  private tryLoadSqliteVec(): void {
    try {
      const extensionPath = sqliteVec.getLoadablePath();
      // bun:sqlite supports loadExtension via the same API.
      this.db.loadExtension(extensionPath);
      this.vecLoaded = true;
    } catch (err) {
      // Surface a single-line warning; tests will assert vecLoaded explicitly.
      console.warn(`[connectome/sqlite] sqlite-vec load failed: ${(err as Error).message}`);
      this.vecLoaded = false;
    }
  }

  /**
   * Create the vec0 virtual table for ANN search. Only runs after
   * sqlite-vec is loaded successfully.
   */
  private createVecTable(): void {
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS engrams_vec USING vec0(
        id TEXT PRIMARY KEY,
        embedding FLOAT[${EMBEDDING_DIM}]
      );
    `);
  }

  isVectorReady(): boolean {
    return this.vecLoaded;
  }

  // ─── FTS5 (BM25) ──────────────────────────────────────────────────────

  private ftsReady = false;

  /**
   * Create the FTS5 virtual table for BM25 full-text search.
   * Called once at construction time. Non-fatal on failure.
   */
  private createFtsTable(): void {
    try {
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS engrams_fts USING fts5(
          id UNINDEXED,
          content_text,
          tokenize='unicode61'
        );
      `);
      this.ftsReady = true;
    } catch (err) {
      console.warn(`[connectome/sqlite] FTS5 table creation failed: ${(err as Error).message}`);
      this.ftsReady = false;
    }
  }

  isFtsReady(): boolean {
    return this.ftsReady;
  }

  /**
   * Insert or replace the FTS index entry for an engram.
   * Idempotent — deletes any existing entry then inserts fresh.
   */
  upsertFts(id: string, text: string): void {
    if (!this.ftsReady) return;
    try {
      this.db.prepare('DELETE FROM engrams_fts WHERE id = $id').run({ $id: id });
      this.db.prepare('INSERT INTO engrams_fts (id, content_text) VALUES ($id, $text)')
        .run({ $id: id, $text: text });
    } catch {
      // Non-fatal — FTS is an enhancement, not a requirement
    }
  }

  deleteFts(id: string): void {
    if (!this.ftsReady) return;
    try {
      this.db.prepare('DELETE FROM engrams_fts WHERE id = $id').run({ $id: id });
    } catch {
      // Non-fatal
    }
  }



  /**
   * BM25 full-text search. FTS5's `rank` column emits negative BM25 scores
   * (more negative = more relevant). Returns results ordered best-first with
   * a normalised [0,1] relevance estimate.
   */
  bm25Search(query: string, k: number): Array<{ id: string; rank: number }> {
    if (!this.ftsReady) return [];
    const matchExpr = buildFtsMatchExpr(query);
    if (matchExpr === null) return [];
    try {
      const rows = this.db
        .prepare(
          `SELECT id, rank FROM engrams_fts WHERE content_text MATCH $q ORDER BY rank LIMIT $k`,
        )
        .all({ $q: matchExpr, $k: k }) as Array<{ id: string; rank: number }>;
      return rows;
    } catch {
      // Query syntax errors (e.g. special FTS chars) — fall back gracefully
      return [];
    }
  }

  // ─── Transactions ─────────────────────────────────────────────────────

  begin(): void {
    this.db.exec('BEGIN');
  }
  commit(): void {
    this.db.exec('COMMIT');
  }
  rollback(): void {
    this.db.exec('ROLLBACK');
  }

  /**
   * Run `fn` inside a transaction. Commits on success; rolls back on throw.
   */
  transaction<T>(fn: () => T): T {
    this.begin();
    try {
      const result = fn();
      this.commit();
      return result;
    } catch (err) {
      this.rollback();
      throw err;
    }
  }

  // ─── CRUD ─────────────────────────────────────────────────────────────

  upsert(engram: Engram): void {
    const cols = extractColumns(engram);
    // A TRUE upsert — `INSERT … ON CONFLICT(id) DO UPDATE`, NOT `INSERT OR
    // REPLACE`. REPLACE deletes the old row before re-inserting, and engrams
    // carries a self-referential FK `parent_id → engrams(id) ON DELETE SET
    // NULL`: a REPLACE of an engram that is a parent would cascade-null the
    // `parent_id` of every child pointing at it. ON CONFLICT DO UPDATE edits
    // the row in place — no delete, no cascade.
    const stmt = this.db.prepare(`
      INSERT INTO engrams (
        id, type, created_at, updated_at, last_accessed,
        group_id, namespace, tags, metadata, content,
        activation_strength, decay_rate, decay_floor, retrieval_count,
        content_confidence, source_confidence, feeling_of_knowing_score, uncertainty,
        source_provenance, priority, salience_score, identity_relevance_score,
        emotional_valence, review_state, eligibility_trace, parent_id,
        event_time, recollection_mode, parent_group_id, group_kind, semantic_subtype,
        valid_from, valid_to, expired_at, valid_until,
        session_id, expires_at, trigger_time, completion_status, next_due
      ) VALUES (
        $id, $type, $created_at, $updated_at, $last_accessed,
        $group_id, $namespace, $tags, $metadata, $content,
        $activation_strength, $decay_rate, $decay_floor, $retrieval_count,
        $content_confidence, $source_confidence, $feeling_of_knowing_score, $uncertainty,
        $source_provenance, $priority, $salience_score, $identity_relevance_score,
        $emotional_valence, $review_state, $eligibility_trace, $parent_id,
        $event_time, $recollection_mode, $parent_group_id, $group_kind, $semantic_subtype,
        $valid_from, $valid_to, $expired_at, $valid_until,
        $session_id, $expires_at, $trigger_time, $completion_status, $next_due
      )
      ON CONFLICT(id) DO UPDATE SET
        type=excluded.type, created_at=excluded.created_at, updated_at=excluded.updated_at,
        last_accessed=excluded.last_accessed, group_id=excluded.group_id,
        namespace=excluded.namespace, tags=excluded.tags, metadata=excluded.metadata,
        content=excluded.content, activation_strength=excluded.activation_strength,
        decay_rate=excluded.decay_rate, decay_floor=excluded.decay_floor,
        retrieval_count=excluded.retrieval_count, content_confidence=excluded.content_confidence,
        source_confidence=excluded.source_confidence,
        feeling_of_knowing_score=excluded.feeling_of_knowing_score, uncertainty=excluded.uncertainty,
        source_provenance=excluded.source_provenance, priority=excluded.priority,
        salience_score=excluded.salience_score,
        identity_relevance_score=excluded.identity_relevance_score,
        emotional_valence=excluded.emotional_valence, review_state=excluded.review_state,
        eligibility_trace=excluded.eligibility_trace, parent_id=excluded.parent_id,
        event_time=excluded.event_time, recollection_mode=excluded.recollection_mode,
        parent_group_id=excluded.parent_group_id, group_kind=excluded.group_kind,
        semantic_subtype=excluded.semantic_subtype, valid_from=excluded.valid_from,
        valid_to=excluded.valid_to, expired_at=excluded.expired_at,
        valid_until=excluded.valid_until, session_id=excluded.session_id,
        expires_at=excluded.expires_at, trigger_time=excluded.trigger_time,
        completion_status=excluded.completion_status, next_due=excluded.next_due
    `);
    stmt.run({
      $id: engram.id,
      $type: engram.type,
      $created_at: engram.created_at,
      $updated_at: engram.updated_at,
      $last_accessed: engram.last_accessed,
      $group_id: engram.group_id,
      $namespace: engram.namespace ?? null,
      $tags: engram.tags ? JSON.stringify(engram.tags) : null,
      $metadata: engram.metadata ? JSON.stringify(engram.metadata) : null,
      $content: JSON.stringify(engram.content),
      $activation_strength: engram.activation_strength,
      $decay_rate: engram.decay_rate ?? null,
      $decay_floor: engram.decay_floor ?? null,
      $retrieval_count: engram.retrieval_count,
      $content_confidence: engram.content_confidence,
      $source_confidence: engram.source_confidence,
      $feeling_of_knowing_score: engram.feeling_of_knowing_score ?? null,
      $uncertainty: engram.uncertainty,
      $source_provenance: JSON.stringify(engram.source_provenance),
      $priority: engram.priority,
      $salience_score: engram.salience_score,
      $identity_relevance_score: engram.identity_relevance_score ?? null,
      $emotional_valence: engram.emotional_valence ? JSON.stringify(engram.emotional_valence) : null,
      $review_state: engram.review_state ? JSON.stringify(engram.review_state) : null,
      $eligibility_trace: engram.eligibility_trace,
      $parent_id: engram.parent_id ?? null,
      $event_time: cols.event_time,
      $recollection_mode: cols.recollection_mode,
      $parent_group_id: cols.parent_group_id,
      $group_kind: cols.group_kind,
      $semantic_subtype: cols.semantic_subtype,
      $valid_from: cols.valid_from,
      $valid_to: cols.valid_to,
      $expired_at: cols.expired_at,
      $valid_until: cols.valid_until,
      $session_id: cols.session_id,
      $expires_at: cols.expires_at,
      $trigger_time: cols.trigger_time,
      $completion_status: cols.completion_status,
      $next_due: cols.next_due,
    });
    // Keep FTS index in sync
    const ftsText = extractFtsText(engram);
    if (ftsText) this.upsertFts(engram.id, ftsText);
  }

  get(id: string): Engram | null {
    const row = this.db.prepare('SELECT * FROM engrams WHERE id = $id').get({ $id: id }) as
      | EngramRow
      | undefined;
    return row ? hydrateEngram(row) : null;
  }

  delete(id: string): boolean {
    const res = this.db.prepare('DELETE FROM engrams WHERE id = $id').run({ $id: id });
    if (this.vecLoaded) {
      try {
        this.db.prepare('DELETE FROM engrams_vec WHERE id = $id').run({ $id: id });
      } catch {
        // table may not have a row; non-fatal
      }
    }
    this.deleteFts(id);
    return (res.changes ?? 0) > 0;
  }

  count(): number {
    const r = this.db.prepare('SELECT COUNT(*) AS n FROM engrams').get() as { n: number };
    return r.n;
  }

  countByType(type: EngramType): number {
    if (!ENGRAM_TYPES.includes(type)) {
      throw new Error(`countByType: unknown type '${type}'`);
    }
    const r = this.db.prepare('SELECT COUNT(*) AS n FROM engrams WHERE type = $t').get({ $t: type }) as { n: number };
    return r.n;
  }

  /**
   * Count engrams written at or after `sinceMs` (Unix ms), grouped by
   * `source_provenance.method`. Uses `json_extract` to read the method
   * field directly from the stored JSON column without hydrating full engrams.
   *
   * Used by the ingestion-health-canary to measure true per-pipeline activity.
   * The method string is the canonical provenance identifier stamped at ingest
   * time (e.g. 'folder-ingest').
   *
   * Returns an array of { method, count } rows, ordered by count DESC.
   * Rows with a null method field (engrams without source_provenance.method)
   * are included under method=null so callers can detect legacy engrams.
   */
  countByProvenanceMethodSince(sinceMs: number): Array<{ method: string | null; count: number }> {
    const rows = this.db
      .prepare(
        `SELECT json_extract(source_provenance, '$.method') AS method,
                COUNT(*) AS count
         FROM engrams
         WHERE created_at >= $since
         GROUP BY json_extract(source_provenance, '$.method')
         ORDER BY count DESC`,
      )
      .all({ $since: sinceMs }) as Array<{ method: string | null; count: number }>;
    return rows;
  }

  list(limit = 100, offset = 0): Engram[] {
    const rows = this.db
      .prepare('SELECT * FROM engrams ORDER BY created_at DESC LIMIT $limit OFFSET $offset')
      .all({ $limit: limit, $offset: offset }) as EngramRow[];
    return rows.map(hydrateEngram);
  }

  listByType(type: EngramType, limit = 100): Engram[] {
    const rows = this.db
      .prepare('SELECT * FROM engrams WHERE type = $t ORDER BY created_at DESC LIMIT $limit')
      .all({ $t: type, $limit: limit }) as EngramRow[];
    return rows.map(hydrateEngram);
  }

  /**
   * All engrams that carry the given tag (exact JSON value match).
   * Uses json_each so "quarantine" does not accidentally match "quarantine:rejected".
   */
  listTagged(tag: string, limit = 100, type?: EngramType): Engram[] {
    // `type` first: without it the scan reads the tags of every semantic engram.
    const rows = this.db
      .prepare(
        `SELECT e.* FROM engrams e WHERE ${type ? 'e.type = $type AND ' : ''}e.tags IS NOT NULL AND EXISTS (
           SELECT 1 FROM json_each(e.tags) jt WHERE jt.value = $tag
         ) ORDER BY e.created_at DESC LIMIT $limit`,
      )
      .all({ $tag: tag, $limit: limit, ...(type ? { $type: type } : {}) }) as EngramRow[];
    return rows.map(hydrateEngram);
  }

  /**
   * In-place tag patch: updates the tags and updated_at fields for an existing
   * engram WITHOUT creating a new versioned copy. Admin-only operation used by
   * the quarantine promote/reject flow.
   * Returns true when the row existed and was updated; false when id not found.
   */
  patchTags(id: string, tags: string[], now = Date.now()): boolean {
    const result = this.db
      .prepare(`UPDATE engrams SET tags = $tags, updated_at = $updated_at WHERE id = $id`)
      .run({ $id: id, $tags: JSON.stringify(tags), $updated_at: now });
    return (result.changes ?? 0) > 0;
  }

  // ─── Embeddings ───────────────────────────────────────────────────────

  /**
   * Upsert an embedding row in the engrams_vec virtual table.
   * Throws if sqlite-vec is not loaded.
   */
  upsertEmbedding(id: string, embedding: Float32Array): void {
    if (!this.vecLoaded) {
      throw new Error('upsertEmbedding: sqlite-vec is not loaded');
    }
    if (embedding.length !== EMBEDDING_DIM) {
      throw new Error(`upsertEmbedding: expected ${EMBEDDING_DIM}-dim vector, got ${embedding.length}`);
    }
    // vec0 doesn't support REPLACE on the primary key; delete then insert.
    this.db.prepare('DELETE FROM engrams_vec WHERE id = $id').run({ $id: id });
    this.db
      .prepare('INSERT INTO engrams_vec (id, embedding) VALUES ($id, $emb)')
      .run({ $id: id, $emb: embeddingToBytes(embedding) });
  }

  getEmbedding(id: string): Float32Array | null {
    if (!this.vecLoaded) return null;
    const row = this.db
      .prepare('SELECT embedding FROM engrams_vec WHERE id = $id')
      .get({ $id: id }) as { embedding: Uint8Array } | undefined;
    return row ? bytesToEmbedding(row.embedding) : null;
  }

  /**
   * k-nearest-neighbor search over the embedding space.
   * Returns rows ranked by cosine distance (lower = more similar).
   */
  knn(query: Float32Array, k: number): Array<{ id: string; distance: number }> {
    if (!this.vecLoaded) {
      throw new Error('knn: sqlite-vec is not loaded');
    }
    if (query.length !== EMBEDDING_DIM) {
      throw new Error(`knn: expected ${EMBEDDING_DIM}-dim vector, got ${query.length}`);
    }
    const rows = this.db
      .prepare(
        `SELECT id, distance FROM engrams_vec WHERE embedding MATCH $q AND k = $k ORDER BY distance`,
      )
      .all({ $q: embeddingToBytes(query), $k: k }) as Array<{ id: string; distance: number }>;
    return rows;
  }

  /**
   * Return the count of rows in engrams_vec (used by the ANN sidecar to
   * check staleness). Returns 0 when sqlite-vec is not loaded.
   */
  countEmbeddings(): number {
    if (!this.vecLoaded) return 0;
    try {
      const r = this.db.prepare('SELECT COUNT(*) AS n FROM engrams_vec').get() as { n: number };
      return r.n;
    } catch {
      return 0;
    }
  }

  // ─── Locus  ────────────────────────────────

  // ─── Shadow log ───────────────────────────────────────────────────

  /**
   * Create the p3_shadow_log table if it does not already exist.
   * Idempotent — safe to call multiple times (uses CREATE TABLE IF NOT EXISTS).
   * Called once at construction time so the table is always available even on
   * older databases that pre-date the schema update.
   */
  createP3ShadowLogTable(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS p3_shadow_log (
        rowid      INTEGER PRIMARY KEY AUTOINCREMENT,
        detected_at     INTEGER NOT NULL,
        subject         TEXT NOT NULL,
        predicate       TEXT NOT NULL,
        prior_object    TEXT NOT NULL,
        new_object      TEXT NOT NULL,
        prior_engram_id TEXT NOT NULL,
        namespace       TEXT
      );
    `);
  }

  /**
   * Append one row to the shadow log.
   * Called by SemanticApi._autoInvalidateContradictions in 'shadow' mode.
   */
  insertP3ShadowRow(row: {
    detected_at: number;
    subject: string;
    predicate: string;
    prior_object: string;
    new_object: string;
    prior_engram_id: string;
    namespace: string | null;
  }): void {
    this.db.prepare(`
      INSERT INTO p3_shadow_log
        (detected_at, subject, predicate, prior_object, new_object, prior_engram_id, namespace)
      VALUES
        ($detected_at, $subject, $predicate, $prior_object, $new_object, $prior_engram_id, $namespace)
    `).run({
      $detected_at: row.detected_at,
      $subject: row.subject,
      $predicate: row.predicate,
      $prior_object: row.prior_object,
      $new_object: row.new_object,
      $prior_engram_id: row.prior_engram_id,
      $namespace: row.namespace ?? null,
    });
  }

  /**
   * Return up to `limit` rows from the shadow log, most-recent first.
   */
  getP3ShadowLog(limit = 100): Array<{
    rowid: number;
    detected_at: number;
    subject: string;
    predicate: string;
    prior_object: string;
    new_object: string;
    prior_engram_id: string;
    namespace: string | null;
  }> {
    return this.db
      .prepare(
        `SELECT rowid, detected_at, subject, predicate, prior_object, new_object,
                prior_engram_id, namespace
         FROM p3_shadow_log
         ORDER BY rowid DESC
         LIMIT $limit`,
      )
      .all({ $limit: limit }) as Array<{
        rowid: number;
        detected_at: number;
        subject: string;
        predicate: string;
        prior_object: string;
        new_object: string;
        prior_engram_id: string;
        namespace: string | null;
      }>;
  }

  /**
   * Return the total number of rows in the shadow log.
   * Cheap COUNT(*) — safe to call frequently for monitoring.
   */
  countP3ShadowLog(): number {
    const r = this.db
      .prepare(`SELECT COUNT(*) AS n FROM p3_shadow_log`)
      .get() as { n: number };
    return r.n;
  }

  // ─── Graph event log (#112) ─────────────────────────────────────────

  /**
   * Migration: create the append-only `engram_events` table + its no-update /
   * no-delete triggers on databases that pre-date it (or were opened with a
   * custom schema). Idempotent.
   */
  private migrateEngramEventsTable(): void {
    this.db.exec(ENGRAM_EVENTS_DDL);
  }

  private appendEventStmt: ReturnType<Database['prepare']> | null = null;

  /**
   * Append one event to the graph event log and return its `seq`. One INSERT
   * through a cached prepared statement; it joins any transaction the caller
   * has open. Only the daemon (the Kùzu writer) appends.
   */
  appendEngramEvent(event: EngramEventInput): number {
    if (!isEngramEventKind(event.kind)) {
      throw new Error(`appendEngramEvent: unknown kind '${event.kind}'`);
    }
    this.appendEventStmt ??= this.db.prepare(
      'INSERT INTO engram_events (ts, kind, payload) VALUES ($ts, $kind, $payload)',
    );
    const r = this.appendEventStmt.run({
      $ts: Math.trunc(event.ts),
      $kind: event.kind,
      $payload: JSON.stringify(event.payload),
    });
    return Number(r.lastInsertRowid);
  }

  /** Append several events in one transaction (one commit for the batch). */
  appendEngramEvents(events: EngramEventInput[]): number[] {
    if (events.length === 0) return [];
    if (this.db.inTransaction) return events.map((e) => this.appendEngramEvent(e));
    return this.transaction(() => events.map((e) => this.appendEngramEvent(e)));
  }

  /** Events with `seq > afterSeq`, in `seq` order (the replay order). */
  listEngramEvents(opts: { afterSeq?: number; limit?: number } = {}): EngramEvent[] {
    const rows = this.db
      .prepare(
        `SELECT seq, ts, kind, payload FROM engram_events
         WHERE seq > $after ORDER BY seq LIMIT $limit`,
      )
      .all({ $after: opts.afterSeq ?? 0, $limit: opts.limit ?? -1 }) as Array<{
        seq: number;
        ts: number;
        kind: string;
        payload: string;
      }>;
    return rows.map((r) => ({ seq: r.seq, ts: r.ts, kind: r.kind, payload: JSON.parse(r.payload) }) as EngramEvent);
  }

  countEngramEvents(): number {
    const r = this.db.prepare('SELECT COUNT(*) AS n FROM engram_events').get() as { n: number };
    return r.n;
  }

  // ─── Locus  ────────────────────────────────

  /**
   * Migration: add `locus` column to existing databases that pre-date the cognitive map.
   * Idempotent — silently skips if the column already exists.
   */
  private migrateLocusColumn(): void {
    try {
      this.db.exec(`ALTER TABLE engrams ADD COLUMN locus TEXT`);
    } catch {
      // Column already exists — expected for DBs created with the updated schema.
    }
  }

  /**
   * Write the 2D locus for an engram. JSON-serializes [x, y].
   * Non-fatal on failure — locus is a derived, recomputable field.
   */
  upsertLocus(id: string, locus: [number, number]): void {
    try {
      this.db
        .prepare(`UPDATE engrams SET locus = $locus WHERE id = $id`)
        .run({ $locus: JSON.stringify(locus), $id: id });
    } catch {
      // Non-fatal
    }
  }

  /**
   * Retrieve the stored locus for an engram. Returns null if absent or
   * if the column is not yet populated for this engram.
   */
  getLocus(id: string): [number, number] | null {
    try {
      const row = this.db
        .prepare(`SELECT locus FROM engrams WHERE id = $id`)
        .get({ $id: id }) as { locus: string | null } | undefined;
      if (!row?.locus) return null;
      const parsed = JSON.parse(row.locus) as unknown;
      if (Array.isArray(parsed) && parsed.length === 2) {
        return [Number(parsed[0]), Number(parsed[1])];
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Fetch all (id, locus) pairs that have a locus stored.
   * Used by the atlas generator and spatial retrieval.
   */
  getAllLoci(): Array<{ id: string; locus: [number, number] }> {
    try {
      const rows = this.db
        .prepare(`SELECT id, locus FROM engrams WHERE locus IS NOT NULL`)
        .all() as Array<{ id: string; locus: string }>;
      return rows.flatMap((r) => {
        try {
          const parsed = JSON.parse(r.locus) as unknown;
          if (Array.isArray(parsed) && parsed.length === 2) {
            return [{ id: r.id, locus: [Number(parsed[0]), Number(parsed[1])] as [number, number] }];
          }
          return [];
        } catch {
          return [];
        }
      });
    } catch {
      return [];
    }
  }

  /**
   * Return all engram IDs that have a stored embedding in engrams_vec.
   * Used by CognitiveMapScheduler to build the full locus pass.
   */
  getAllEmbeddingIds(): string[] {
    if (!this.vecLoaded) return [];
    try {
      const rows = this.db
        .prepare('SELECT id FROM engrams_vec')
        .all() as Array<{ id: string }>;
      return rows.map((r) => r.id);
    } catch {
      return [];
    }
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────

  /** True when the adapter is backed by a file (not an in-memory DB). */
  isFileBacked(): boolean {
    return this.path !== '' && this.path !== ':memory:' && !this.path.startsWith('file::memory:');
  }

  /** Current size of the `-wal` file in bytes (0 when absent or in-memory). */
  walFileBytes(): number {
    if (!this.isFileBacked()) return 0;
    try {
      return statSync(`${this.path}-wal`).size;
    } catch {
      return 0;
    }
  }

  /** Current size of the main database file in bytes (0 when in-memory). */
  dbFileBytes(): number {
    if (!this.isFileBacked()) return 0;
    try {
      return statSync(this.path).size;
    } catch {
      return 0;
    }
  }

  /**
   * A cheap marker that changes whenever this database is written: our own
   * connection's `total_changes()` plus `PRAGMA data_version` (bumped by
   * commits from other connections). Two equal markers taken some time apart
   * mean nothing was written in between.
   */
  activityMarker(): string {
    try {
      const dv = this.db.prepare('PRAGMA data_version').get() as { data_version: number };
      const tc = this.db.prepare('SELECT total_changes() AS n').get() as { n: number };
      return `${dv.data_version}:${tc.n}`;
    } catch {
      return '';
    }
  }

  /**
   * Run `PRAGMA wal_checkpoint(<mode>)`. PASSIVE never waits on locks. For
   * the blocking modes pass `busyTimeoutMs` to bound how long the call may
   * wait for readers/writers; the connection's busy_timeout is restored
   * afterwards. Returns null when the pragma fails (e.g. the DB is closed).
   */
  walCheckpoint(
    mode: WalCheckpointMode,
    opts: { busyTimeoutMs?: number } = {},
  ): WalCheckpointResult | null {
    let restoreTimeout: number | null = null;
    const started = performance.now();
    try {
      if (opts.busyTimeoutMs !== undefined) {
        const cur = this.db.prepare('PRAGMA busy_timeout').get() as { timeout: number } | undefined;
        restoreTimeout = cur?.timeout ?? 5000;
        this.db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(opts.busyTimeoutMs))};`);
      }
      const row = this.db.prepare(`PRAGMA wal_checkpoint(${mode})`).get() as
        | { busy: number; log: number; checkpointed: number }
        | undefined;
      if (!row) return null;
      return {
        mode,
        busy: row.busy,
        logFrames: row.log,
        checkpointedFrames: row.checkpointed,
        durationMs: Math.round((performance.now() - started) * 10) / 10,
      };
    } catch {
      return null;
    } finally {
      if (restoreTimeout !== null) {
        try {
          this.db.exec(`PRAGMA busy_timeout = ${restoreTimeout};`);
        } catch {
          // DB closed underneath us — nothing to restore.
        }
      }
    }
  }

  /**
   * Flush the WAL back into the main DB file and truncate it
   * (`PRAGMA wal_checkpoint(TRUNCATE)`). Used by the graceful-shutdown
   * sequence so the next boot does no WAL replay (the 1 GB Kuzu cold-load +
   * WAL replay is the dominant boot cost — p10 / ). No-op-safe on a
   * `:memory:` DB (the pragma simply returns busy=0 / no frames). Returns the
   * pragma's result row so callers can log frames-checkpointed; swallows the
   * "no such table"-class errors that a memory DB or a DB opened without WAL
   * can raise, so shutdown never fails on the checkpoint.
   */
  walCheckpointTruncate(): { busy: number; logFrames: number; checkpointedFrames: number } | null {
    const r = this.walCheckpoint('TRUNCATE');
    if (!r) return null;
    return { busy: r.busy, logFrames: r.logFrames, checkpointedFrames: r.checkpointedFrames };
  }

  close(): void {
    this.db.close();
  }
}
