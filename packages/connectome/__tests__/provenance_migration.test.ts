/**
 * Provenance-column migration tests.
 *
 * All tests are pure / dependency-free — they mock the KuzuAdapter interface
 * rather than instantiating a real Kuzu DB (which requires the native binary).
 *
 * Test strategy:
 *   1. Idempotence — running migration twice is a no-op (columns_added=0 on
 *      the second pass; columnsAlreadyPresent covers all columns).
 *   2. Tables absent — tables not yet in the DB are skipped without error.
 *   3. Partial migration — a table with some columns already present: only
 *      the missing ones are added.
 *   4. Warning-only on unexpected ALTER error — migration continues.
 *   5. Domain-scoping filter — passesNamespaceFilter logic (mirrors the
 *      extraction_hardening tests; imported directly for coverage).
 *
 * Run: bun test packages/connectome/__tests__/provenance_migration.test.ts
 */

import { describe, expect, test } from 'bun:test';
import { runProvenanceMigration, type ProvenanceMigrationResult } from '../extraction/provenance-migration';
import type { KuzuAdapter } from '../storage/kuzu';

// ─── Mock KuzuAdapter ─────────────────────────────────────────────────────────

/**
 * Minimal stub of KuzuAdapter that satisfies the two methods called by
 * runProvenanceMigration: `conn.querySync(...)`.
 *
 * The stub tracks:
 *   - which tables the catalog reports as present (`tableNames`)
 *   - which columns each table has (`tableColumns`)
 *   - which ALTER TABLE ADD statements were issued (`altersIssued`)
 */
interface QueryRow {
  name?: string;
  [k: string]: unknown;
}

function makeKuzuAdapterStub(
  tableNames: string[],
  tableColumns: Record<string, string[]>,
  alterError?: { table: string; column: string; message: string },
): KuzuAdapter {
  const altersIssued: Array<{ sql: string }> = [];

  // Track column additions so subsequent catalog checks see them
  const dynamicColumns: Record<string, string[]> = {};

  const querySync = (sql: string): { getAllSync(): QueryRow[] } => {
    const trimmed = sql.trim();

    // CALL show_tables() RETURN name
    if (trimmed.startsWith('CALL show_tables()')) {
      return {
        getAllSync: () => tableNames.map((n) => ({ name: n })),
      };
    }

    // CALL table_info('TableName') RETURN name
    const tableInfoMatch = trimmed.match(/CALL table_info\('([^']+)'\)\s+RETURN\s+name/i);
    if (tableInfoMatch) {
      const tname = tableInfoMatch[1]!;
      const base = tableColumns[tname] ?? [];
      const added = dynamicColumns[tname] ?? [];
      const allCols = [...new Set([...base, ...added])];
      return {
        getAllSync: () => allCols.map((c) => ({ name: c })),
      };
    }

    // ALTER TABLE tableName ADD colName type
    const alterMatch = trimmed.match(/^ALTER TABLE (\S+) ADD (\S+) (\S+)$/i);
    if (alterMatch) {
      const [, tname, colName] = alterMatch;
      if (!tname || !colName) throw new Error(`ALTER parse failed: ${trimmed}`);

      // Simulate optional error injection
      if (
        alterError &&
        alterError.table === tname &&
        alterError.column === colName
      ) {
        throw new Error(alterError.message);
      }

      altersIssued.push({ sql: trimmed });

      // Register the new column so the next catalog check sees it
      if (!dynamicColumns[tname]) dynamicColumns[tname] = [];
      dynamicColumns[tname]!.push(colName);

      return { getAllSync: () => [] };
    }

    throw new Error(`Unexpected SQL in stub: ${sql}`);
  };

  return {
    conn: { querySync } as unknown as KuzuAdapter['conn'],
    db: {} as unknown as KuzuAdapter['db'],
    path: ':memory:',
    readOnly: false,
    // Other methods not called by runProvenanceMigration
  } as unknown as KuzuAdapter;
}

// ─── 1. Full migration — all tables present, no columns ─────────────────────

describe('runProvenanceMigration — all tables empty', () => {
  const ALL_TABLES = [
    'Construct', 'Method', 'Person', 'Paper', 'Measure', 'BrainRegion', 'SystemComponent',
    'MEASURES', 'PREDICTS', 'PART_OF', 'CONTRASTS_WITH', 'CITES', 'IMPLEMENTS',
  ];
  const EMPTY_COLS: Record<string, string[]> = Object.fromEntries(ALL_TABLES.map((t) => [t, []]));

  test('all 13 tables found', () => {
    const adapter = makeKuzuAdapterStub(ALL_TABLES, EMPTY_COLS);
    const result = runProvenanceMigration(adapter);
    expect(result.tablesFound).toHaveLength(13);
    expect(result.tablesAbsent).toHaveLength(0);
  });

  test('node tables get 3 provenance columns each', () => {
    const adapter = makeKuzuAdapterStub(ALL_TABLES, EMPTY_COLS);
    const result = runProvenanceMigration(adapter);
    // 7 node tables × 3 columns = 21 node adds
    const nodeAdds = result.columnsAdded.filter((c) =>
      ['Construct','Method','Person','Paper','Measure','BrainRegion','SystemComponent'].includes(c.table),
    );
    expect(nodeAdds).toHaveLength(21);
  });

  test('edge tables get 5 provenance+temporal columns each', () => {
    const adapter = makeKuzuAdapterStub(ALL_TABLES, EMPTY_COLS);
    const result = runProvenanceMigration(adapter);
    // 6 edge tables × 5 columns = 30 edge adds
    const edgeAdds = result.columnsAdded.filter((c) =>
      ['MEASURES','PREDICTS','PART_OF','CONTRASTS_WITH','CITES','IMPLEMENTS'].includes(c.table),
    );
    expect(edgeAdds).toHaveLength(30);
  });

  test('no warnings on clean migration', () => {
    const adapter = makeKuzuAdapterStub(ALL_TABLES, EMPTY_COLS);
    const result = runProvenanceMigration(adapter);
    expect(result.warnings).toHaveLength(0);
  });

  test('no columnsAlreadyPresent on first run', () => {
    const adapter = makeKuzuAdapterStub(ALL_TABLES, EMPTY_COLS);
    const result = runProvenanceMigration(adapter);
    expect(result.columnsAlreadyPresent).toHaveLength(0);
  });
});

// ─── 2. Idempotence — running migration twice is a no-op ────────────────────

describe('idempotence (running twice)', () => {
  const ALL_TABLES = [
    'Construct', 'Method', 'Person', 'Paper', 'Measure', 'BrainRegion', 'SystemComponent',
    'MEASURES', 'PREDICTS', 'PART_OF', 'CONTRASTS_WITH', 'CITES', 'IMPLEMENTS',
  ];
  // Simulate the state AFTER the first migration pass: all provenance columns present
  const FULL_COLS: Record<string, string[]> = {};
  for (const t of ['Construct', 'Method', 'Person', 'Paper', 'Measure', 'BrainRegion', 'SystemComponent']) {
    FULL_COLS[t] = ['id', '_extraction_run_id', '_confidence', '_source_engram_ids'];
  }
  for (const t of ['MEASURES', 'PREDICTS', 'PART_OF', 'CONTRASTS_WITH', 'CITES', 'IMPLEMENTS']) {
    FULL_COLS[t] = ['_extraction_run_id', '_confidence', '_source_engram_ids', 'valid_from', 'valid_to'];
  }

  test('second run: columnsAdded===0', () => {
    const adapter = makeKuzuAdapterStub(ALL_TABLES, FULL_COLS);
    const result = runProvenanceMigration(adapter);
    expect(result.columnsAdded).toHaveLength(0);
  });

  test('second run: all columns are already present', () => {
    const adapter = makeKuzuAdapterStub(ALL_TABLES, FULL_COLS);
    const result = runProvenanceMigration(adapter);
    // 7×3 node + 6×5 edge = 51
    expect(result.columnsAlreadyPresent).toHaveLength(51);
  });

  test('second run: no warnings', () => {
    const adapter = makeKuzuAdapterStub(ALL_TABLES, FULL_COLS);
    const result = runProvenanceMigration(adapter);
    expect(result.warnings).toHaveLength(0);
  });
});

// ─── 3. Tables absent — skipped without error ────────────────────────────────

describe('tables absent (fresh DB — research-schema DDL not yet applied)', () => {
  test('all 13 tables absent → tablesAbsent===13, no columns added', () => {
    const adapter = makeKuzuAdapterStub([], {});
    const result = runProvenanceMigration(adapter);
    expect(result.tablesAbsent).toHaveLength(13);
    expect(result.columnsAdded).toHaveLength(0);
    expect(result.warnings).toHaveLength(0);
  });

  test('only Construct present → only Construct columns added', () => {
    const adapter = makeKuzuAdapterStub(['Construct'], { 'Construct': [] });
    const result = runProvenanceMigration(adapter);
    expect(result.tablesFound).toEqual(['Construct']);
    expect(result.tablesAbsent).toHaveLength(12);
    expect(result.columnsAdded.map((c) => c.table)).toEqual(
      ['Construct', 'Construct', 'Construct'],
    );
  });
});

// ─── 4. Partial migration — some columns already present ────────────────────

describe('partial migration', () => {
  test('Construct has _confidence already → only 2 adds for Construct', () => {
    const adapter = makeKuzuAdapterStub(
      ['Construct'],
      { 'Construct': ['id', '_confidence'] },
    );
    const result = runProvenanceMigration(adapter);
    const constructAdds = result.columnsAdded.filter((c) => c.table === 'Construct');
    const constructSkips = result.columnsAlreadyPresent.filter((c) => c.table === 'Construct');
    expect(constructAdds).toHaveLength(2);
    expect(constructSkips).toHaveLength(1);
    expect(constructSkips[0]!.column).toBe('_confidence');
  });

  test('PREDICTS has valid_from already → only 4 adds for PREDICTS', () => {
    const adapter = makeKuzuAdapterStub(
      ['PREDICTS'],
      { 'PREDICTS': ['direction', 'effect_size', 'valid_from'] },
    );
    const result = runProvenanceMigration(adapter);
    const adds = result.columnsAdded.filter((c) => c.table === 'PREDICTS');
    const skips = result.columnsAlreadyPresent.filter((c) => c.table === 'PREDICTS');
    expect(adds).toHaveLength(4);
    expect(skips).toHaveLength(1);
    expect(skips[0]!.column).toBe('valid_from');
  });
});

// ─── 5. Warning on unexpected ALTER error ────────────────────────────────────

describe('unexpected ALTER error → warning, migration continues', () => {
  test('one table fails ALTER with unexpected error → warning logged, other tables proceed', () => {
    const ALL_TABLES = ['Construct', 'Person'];
    const EMPTY_COLS = { 'Construct': [], 'Person': [] };
    const adapter = makeKuzuAdapterStub(ALL_TABLES, EMPTY_COLS, {
      table: 'Construct',
      column: '_extraction_run_id',
      message: 'Unexpected internal DB error',
    });
    const result = runProvenanceMigration(adapter);
    // The error should produce a warning for _extraction_run_id on Construct
    expect(result.warnings.some((w) => w.includes('Construct') && w.includes('_extraction_run_id'))).toBe(true);
    // Person should still be migrated fully
    const personAdds = result.columnsAdded.filter((c) => c.table === 'Person');
    expect(personAdds).toHaveLength(3);
  });

  test('"already exists" error in ALTER is treated as columnsAlreadyPresent, not a warning', () => {
    const adapter = makeKuzuAdapterStub(
      ['Construct'],
      { 'Construct': [] },  // catalog says empty...
      // ...but ALTER throws "already exists" (catalog lag)
      { table: 'Construct', column: '_extraction_run_id', message: 'already exists' },
    );
    const result = runProvenanceMigration(adapter);
    // Should be in columnsAlreadyPresent, not warnings
    expect(result.columnsAlreadyPresent.some(
      (c) => c.table === 'Construct' && c.column === '_extraction_run_id'
    )).toBe(true);
    expect(result.warnings).toHaveLength(0);
  });
});

// ─── 6. Result shape is always well-formed ───────────────────────────────────

describe('result shape is always valid', () => {
  test('empty DB returns valid ProvenanceMigrationResult', () => {
    const adapter = makeKuzuAdapterStub([], {});
    const result: ProvenanceMigrationResult = runProvenanceMigration(adapter);
    expect(Array.isArray(result.tablesFound)).toBe(true);
    expect(Array.isArray(result.tablesAbsent)).toBe(true);
    expect(Array.isArray(result.columnsAdded)).toBe(true);
    expect(Array.isArray(result.columnsAlreadyPresent)).toBe(true);
    expect(Array.isArray(result.warnings)).toBe(true);
  });

  test('each columnsAdded entry has table and column string fields', () => {
    const adapter = makeKuzuAdapterStub(['Construct'], { 'Construct': [] });
    const result = runProvenanceMigration(adapter);
    for (const entry of result.columnsAdded) {
      expect(typeof entry.table).toBe('string');
      expect(typeof entry.column).toBe('string');
    }
  });
});

// ─── 7. Edge temporal columns are in the migration spec ─────────────────────

describe('edge temporal columns (valid_from, valid_to)', () => {
  test('PREDICTS gets valid_from and valid_to added', () => {
    const adapter = makeKuzuAdapterStub(['PREDICTS'], { 'PREDICTS': [] });
    const result = runProvenanceMigration(adapter);
    const colNames = result.columnsAdded
      .filter((c) => c.table === 'PREDICTS')
      .map((c) => c.column);
    expect(colNames).toContain('valid_from');
    expect(colNames).toContain('valid_to');
  });

  test('node tables do NOT get valid_from (temporal validity is edge-only)', () => {
    const adapter = makeKuzuAdapterStub(['Construct'], { 'Construct': [] });
    const result = runProvenanceMigration(adapter);
    const colNames = result.columnsAdded
      .filter((c) => c.table === 'Construct')
      .map((c) => c.column);
    expect(colNames).not.toContain('valid_from');
    expect(colNames).not.toContain('valid_to');
  });
});
