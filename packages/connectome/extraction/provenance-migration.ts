/**
 * Idempotent provenance-column migration for pre-existing research-schema Kuzu tables.
 *
 * Context:
 *   An early extraction sample wrote 8 Construct nodes and PREDICTS
 *   edges into the Kuzu graph BEFORE the GraphSchemaRegistry.PROVENANCE_COLS were
 *   added to the DDL generator.  Those pre-existing tables lack the three
 *   extraction provenance columns that every subsequent extraction upsert writes:
 *
 *     _extraction_run_id STRING
 *     _confidence        DOUBLE
 *     _source_engram_ids STRING    (JSON-encoded string array)
 *
 *   Without these columns on the node/rel tables, `upsertTypedNode` and
 *   `upsertTypedEdge` throw Binder exceptions ("property `_extraction_run_id`
 *   not found in table") which is why the two sample runs wrote 0 PREDICTS edges.
 *
 *   In addition, edges need `valid_from` and `valid_to` columns (temporal
 *   validity) which were also absent.
 *
 * This module provides `runProvenanceMigration(conn)` — the idempotent one-time
 * migration that adds the missing columns to the affected tables.
 *
 * ─── Safety + idempotence proof ──────────────────────────────────────────────
 *
 *   Kuzu supports `ALTER TABLE t ADD col_name type` (added in 0.4.x; this
 *   codebase uses ^0.11.3).  If the column already exists, Kuzu throws an error
 *   whose message contains "already exists" or "Binder exception".  We catch
 *   that error and move on — exactly the same pattern the KuzuAdapter uses for
 *   `applySchema()` / `CREATE TABLE`.
 *
 *   Running the migration twice is therefore a no-op.  Running it against a
 *   fresh DB (tables just created with full provenance columns already in the
 *   DDL) is equally a no-op — every `ALTER TABLE ADD` is swallowed.
 *
 * ─── Affected tables ─────────────────────────────────────────────────────────
 *
 *   Node tables that may lack provenance columns (7 research-schema entity kinds):
 *     Construct, Method, Person, Paper, Measure, BrainRegion, SystemComponent
 *
 *   Rel tables that may lack provenance columns + temporal columns (6 edge kinds):
 *     MEASURES, PREDICTS, PART_OF, CONTRASTS_WITH, CITES, IMPLEMENTS
 *
 *   The migration is UNCONDITIONAL for all 13 tables — it does NOT check whether
 *   a table actually exists before issuing the ALTER.  A missing table means the
 *   relevant ALTER will throw a Kuzu error, which is CAUGHT (because any non-"already
 *   exists" error from ALTER means either the table isn't there yet — the DDL apply
 *   above will create it with the right columns — or there's a genuine schema
 *   problem that should surface as a warning, not a crash).
 *
 *   Wait — actually we ONLY try to migrate tables that exist.  We therefore
 *   first check table existence via `CALL show_tables()` and only issue ALTERs
 *   for tables that are present.
 *
 * ─── Column catalog check ─────────────────────────────────────────────────────
 *
 *   To determine whether a column already exists we use:
 *     CALL table_info('TableName') RETURN name
 *   which returns one row per column.  If a required column is absent we ALTER.
 *   This avoids relying solely on exception-swallowing and makes the migration
 *   fully diagnostic (logged per column).
 *
 * ─── What this migration does NOT do ─────────────────────────────────────────
 *
 *   - It does NOT backfill existing rows — rows already in the DB keep NULL
 *     for the new columns (Kuzu default).  This is safe: upsertTypedNode uses
 *     MERGE + SET, which will write real values on the next extraction run.
 *   - It does NOT touch the core engram tables (SemanticEngram, EpisodicEngram, …).
 *   - It does NOT drop or rename any column.
 *
 * ─── Rollback ─────────────────────────────────────────────────────────────────
 *
 *   Kuzu does not support DROP COLUMN (as of 0.11.x).  The migration is therefore
 *   irreversible at the column level.  However:
 *   - Adding a STRING/DOUBLE column with NULL default has no semantic impact on
 *     existing rows or queries that do not reference those columns.
 *   - The only rollback that matters in practice is the whole-extraction rollback:
 *     use `connectome_purge_extraction_run` (the run-id tool) to remove nodes/edges
 *     by run-id, then disable extraction.  The column additions themselves are benign.
 *
 * Usage (called by the host process at startup, before MCP server binds port):
 * ```ts
 * import { runProvenanceMigration } from '@connectome/extraction/provenance-migration';
 * await runProvenanceMigration(connectome.storage.kuzu);
 * ```
 */

import type { QueryResult } from 'kuzu';
import type { KuzuAdapter } from '../storage/kuzu';

// ─── Public types ─────────────────────────────────────────────────────────────

export interface ProvenanceMigrationResult {
  /** Tables that were present in the DB. */
  tablesFound: string[];
  /** Tables that were NOT present (migration skipped for them). */
  tablesAbsent: string[];
  /** Each ALTER that was successfully applied. */
  columnsAdded: Array<{ table: string; column: string }>;
  /** Each ALTER that was skipped because the column already existed. */
  columnsAlreadyPresent: Array<{ table: string; column: string }>;
  /** Warnings (non-fatal errors). */
  warnings: string[];
}

// ─── Migration specification ──────────────────────────────────────────────────

/** Columns required on every entity node table. */
const NODE_PROVENANCE_COLUMNS: Array<{ name: string; type: string }> = [
  { name: '_extraction_run_id', type: 'STRING' },
  { name: '_confidence',        type: 'DOUBLE'  },
  { name: '_source_engram_ids', type: 'STRING'  },   // JSON-encoded string array
];

/** Columns required on every edge rel table. */
const EDGE_PROVENANCE_COLUMNS: Array<{ name: string; type: string }> = [
  { name: '_extraction_run_id', type: 'STRING' },
  { name: '_confidence',        type: 'DOUBLE'  },
  { name: '_source_engram_ids', type: 'STRING'  },
  { name: 'valid_from',         type: 'INT64'   },   // epoch-ms; temporal validity
  { name: 'valid_to',           type: 'INT64'   },   // epoch-ms; NULL = currently valid
];

/** All 7 research-schema node table names. */
const RESEARCH_NODE_TABLES: readonly string[] = [
  'Construct',
  'Method',
  'Person',
  'Paper',
  'Measure',
  'BrainRegion',
  'SystemComponent',
];

/** All 6 research-schema edge rel table names. */
const RESEARCH_EDGE_TABLES: readonly string[] = [
  'MEASURES',
  'PREDICTS',
  'PART_OF',
  'CONTRASTS_WITH',
  'CITES',
  'IMPLEMENTS',
];

// ─── Catalog helpers ──────────────────────────────────────────────────────────

/**
 * List all table names present in the Kuzu catalog.
 *
 * Uses `CALL show_tables() RETURN name` (Kuzu catalog function available since 0.3+).
 * Returns an empty array if the call fails (e.g. catalog is unavailable).
 */
function listKuzuTables(adapter: KuzuAdapter): string[] {
  try {
    // A single Cypher statement yields a single QueryResult.
    const rows = (adapter.conn.querySync(
      'CALL show_tables() RETURN name',
    ) as QueryResult).getAllSync() as Array<Record<string, unknown>>;
    return rows.map((r) => String(r['name'] ?? '')).filter(Boolean);
  } catch (err) {
    // If show_tables() is unavailable (unexpected), fall back to empty — callers
    // will treat all tables as absent and skip their migrations.
    return [];
  }
}

/**
 * List columns present on a single Kuzu table.
 *
 * Uses `CALL table_info('TableName') RETURN name` (Kuzu catalog function).
 * Returns an empty array on any error (table absent, catalog unavailable).
 */
function listTableColumns(adapter: KuzuAdapter, tableName: string): string[] {
  try {
    // A single Cypher statement yields a single QueryResult.
    const rows = (adapter.conn.querySync(
      `CALL table_info('${tableName}') RETURN name`,
    ) as QueryResult).getAllSync() as Array<Record<string, unknown>>;
    return rows.map((r) => String(r['name'] ?? '')).filter(Boolean);
  } catch {
    return [];
  }
}

// ─── Migration runner ─────────────────────────────────────────────────────────

/**
 * Run the idempotent provenance-column migration against the live Kuzu graph.
 *
 * Safe to call at every startup — any column that already exists is skipped
 * (the ALTER error is swallowed, same pattern as KuzuAdapter.applySchema).
 *
 * @param adapter  The KuzuAdapter instance from `connectome.storage.kuzu`.
 * @returns        Diagnostic summary (log-friendly).
 */
export function runProvenanceMigration(adapter: KuzuAdapter): ProvenanceMigrationResult {
  const result: ProvenanceMigrationResult = {
    tablesFound: [],
    tablesAbsent: [],
    columnsAdded: [],
    columnsAlreadyPresent: [],
    warnings: [],
  };

  // Discover which tables actually exist in this DB.
  const existingTables = new Set(listKuzuTables(adapter));

  // Helper — add a single column to a table, idempotently.
  const addColumn = (tableName: string, colName: string, colType: string): void => {
    // Check via catalog first — avoids relying solely on exception swallowing
    // and makes the migration fully diagnostic (logs what changed vs. what was
    // already there).
    const existingCols = listTableColumns(adapter, tableName);
    if (existingCols.includes(colName)) {
      result.columnsAlreadyPresent.push({ table: tableName, column: colName });
      return;
    }

    try {
      adapter.conn.querySync(
        `ALTER TABLE ${tableName} ADD ${colName} ${colType}`,
      );
      result.columnsAdded.push({ table: tableName, column: colName });
    } catch (err) {
      const msg = (err as Error).message ?? '';
      // Kuzu may still report "already exists" even if catalog check missed it
      // (race condition is impossible here, but defensive).
      if (
        msg.includes('already exists') ||
        msg.includes('Binder exception') ||
        msg.includes('Catalog exception')
      ) {
        result.columnsAlreadyPresent.push({ table: tableName, column: colName });
      } else {
        result.warnings.push(
          `ALTER TABLE ${tableName} ADD ${colName} ${colType}: ${msg}`,
        );
      }
    }
  };

  // Migrate node tables
  for (const tableName of RESEARCH_NODE_TABLES) {
    if (!existingTables.has(tableName)) {
      result.tablesAbsent.push(tableName);
      continue;
    }
    result.tablesFound.push(tableName);
    for (const col of NODE_PROVENANCE_COLUMNS) {
      addColumn(tableName, col.name, col.type);
    }
  }

  // Migrate edge rel tables
  for (const tableName of RESEARCH_EDGE_TABLES) {
    if (!existingTables.has(tableName)) {
      result.tablesAbsent.push(tableName);
      continue;
    }
    result.tablesFound.push(tableName);
    for (const col of EDGE_PROVENANCE_COLUMNS) {
      addColumn(tableName, col.name, col.type);
    }
  }

  return result;
}
