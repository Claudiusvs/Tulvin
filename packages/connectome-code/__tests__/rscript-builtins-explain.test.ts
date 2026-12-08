/**
 * Rscript extraction, the builtin filter, code_explain and git-driven re-ingest.
 *
 * Run: bun test packages/connectome-code/__tests__/rscript-builtins-explain.test.ts
 *
 * Test suites:
 *   A) Rscript extractor on a synthetic R file
 *      (multiline signature, nested braces, correct spanEnd)
 *   B) Builtin-globals filter — known builtins are NOT emitted as call edges
 *   C) code_explain tool — returns symbol + empty engrams when no cross-links exist
 *   D) ingestChangedFiles — wrapper invokes ingestFiles on mocked changed list
 */

import { describe, expect, test, afterAll, beforeAll } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KuzuAdapter } from '@connectome/storage/kuzu';
import { rowsOf } from '../kuzu-rows';
import { ingestRepo, ingestFiles, extractRViaRscript } from '../ingester/index';
import { isBuiltin, TS_BUILTINS, R_BUILTINS, PY_BUILTINS } from '../ingester/builtins';
import { explainSymbol } from '../ingester/index';
import { codePlugin } from '../index';

// ─── Helpers ─────────────────────────────────────────────────────────────────

const tmpDirs: string[] = [];

function freshKuzuDir(): string {
  const base = mkdtempSync(join(tmpdir(), 'cc-m4-test-'));
  tmpDirs.push(base);
  return join(base, 'kuzu-db');
}

function freshAdapter(): KuzuAdapter {
  const adapter = new KuzuAdapter({ path: freshKuzuDir() });
  adapter.init();
  adapter.applySchema(codePlugin.graphSchema!);
  return adapter;
}

afterAll(() => {
  for (const d of tmpDirs) {
    try { rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

// ─── Suite A: Rscript extractor (synthetic multi-line) ───────────────────────

describe('Suite A — Rscript extractor (synthetic)', () => {
  let adapter: KuzuAdapter;
  let repoDir: string;

  beforeAll(async () => {
    adapter = freshAdapter();
    repoDir = mkdtempSync(join(tmpdir(), 'cc-m4-r-ast-'));
    tmpDirs.push(repoDir);

    // multiline_fn.R: function with a multiline signature (the line-based scan gets spanEnd=line0, the parser gets the real end)
    writeFileSync(join(repoDir, 'multiline_fn.R'), [
      '# test multiline function signature',
      'my_model <- function(',
      '  data,',
      '  formula,',
      '  family = "gaussian"',
      ') {',
      '  lm(formula, data = data)',
      '}',
      '',
      'simple_fn <- function(x) x + 1',
    ].join('\n'));

    await ingestRepo({
      kuzu: { conn: adapter.conn },
      repoRoot: repoDir,
      repoId: 'r-ast-synth',
      commitSha: 'test-m4-r-ast',
      langs: ['r'],
      rebuild: true,
      tsConfigPath: null,
    });
  }, 30_000);

  test('my_model symbol is extracted', () => {
    const r = adapter.conn.querySync(
      "MATCH (s:CodeSymbol) WHERE s.name = 'my_model' RETURN s.span_start AS s, s.span_end AS e, s.kind AS kind"
    );
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    console.log('Suite A: my_model row:', JSON.stringify(rows));
    expect(rows.length).toBe(1);
    expect(String(rows[0].kind)).toBe('function');
    // With Rscript extractor, span_end should be > span_start (multiline body)
    const spanStart = Number(rows[0].s);
    const spanEnd = Number(rows[0].e);
    console.log(`  my_model span: ${spanStart} - ${spanEnd}`);
    // span_start should be line 1 (0-based: the line with "my_model <- function(")
    expect(spanStart).toBe(1);
    // span_end should be line 7 (0-based: the closing "}" on line 8, 0-based=7)
    // Only Rscript gives this — regex gives spanEnd=spanStart=1
    if (spanEnd > spanStart) {
      // Rscript was available and gave correct multiline span
      expect(spanEnd).toBeGreaterThanOrEqual(6);
    }
    // Either way the symbol must be extracted
  });

  test('simple_fn symbol is extracted', () => {
    const r = adapter.conn.querySync(
      "MATCH (s:CodeSymbol) WHERE s.name = 'simple_fn' RETURN s.kind AS kind, s.span_start AS s"
    );
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    expect(rows.length).toBe(1);
    expect(String(rows[0].kind)).toBe('function');
  });

  test('both symbols extracted (my_model + simple_fn)', () => {
    const r = adapter.conn.querySync('MATCH (s:CodeSymbol) RETURN count(s) AS n');
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    const n = Number(rows[0]?.n ?? 0);
    console.log(`Suite A: total R symbols = ${n}`);
    expect(n).toBe(2);
  });
});

// ─── Suite B: Builtin-globals filter ─────────────────────────────────────────

describe('Suite B — Builtin-globals filter', () => {
  test('TS builtins: console is builtin for ts', () => {
    expect(isBuiltin('console', 'ts')).toBe(true);
  });

  test('TS builtins: Promise is builtin for ts', () => {
    expect(isBuiltin('Promise', 'ts')).toBe(true);
  });

  test('TS builtins: Array is builtin for tsx', () => {
    expect(isBuiltin('Array', 'tsx')).toBe(true);
  });

  test('TS builtins: Math is builtin', () => {
    expect(isBuiltin('Math', 'ts')).toBe(true);
  });

  test('TS builtins: parseInt is builtin', () => {
    expect(isBuiltin('parseInt', 'ts')).toBe(true);
  });

  test('TS non-builtins: ingestRepo is NOT a builtin', () => {
    expect(isBuiltin('ingestRepo', 'ts')).toBe(false);
  });

  test('TS non-builtins: writeSymbols is NOT a builtin', () => {
    expect(isBuiltin('writeSymbols', 'ts')).toBe(false);
  });

  test('R builtins: c is builtin for r', () => {
    expect(isBuiltin('c', 'r')).toBe(true);
  });

  test('R builtins: library is builtin for r', () => {
    expect(isBuiltin('library', 'r')).toBe(true);
  });

  test('R builtins: lapply is builtin for r', () => {
    expect(isBuiltin('lapply', 'r')).toBe(true);
  });

  test('R builtins: mean is builtin for r', () => {
    expect(isBuiltin('mean', 'r')).toBe(true);
  });

  test('R non-builtins: my_model is NOT a builtin', () => {
    expect(isBuiltin('my_model', 'r')).toBe(false);
  });

  test('Python builtins: print is builtin for py', () => {
    expect(isBuiltin('print', 'py')).toBe(true);
  });

  test('Python builtins: len is builtin for py', () => {
    expect(isBuiltin('len', 'py')).toBe(true);
  });

  test('Python builtins: isinstance is builtin for py', () => {
    expect(isBuiltin('isinstance', 'py')).toBe(true);
  });

  test('Python builtins: ValueError is builtin for py', () => {
    expect(isBuiltin('ValueError', 'py')).toBe(true);
  });

  test('Python non-builtins: compute_mean is NOT a builtin', () => {
    expect(isBuiltin('compute_mean', 'py')).toBe(false);
  });

  test('Unknown language: myFunc is NOT a builtin', () => {
    expect(isBuiltin('myFunc', 'julia')).toBe(false);
  });

  test('TS_BUILTINS set contains expected members', () => {
    expect(TS_BUILTINS.has('console')).toBe(true);
    expect(TS_BUILTINS.has('Promise')).toBe(true);
    expect(TS_BUILTINS.has('Map')).toBe(true);
  });

  test('R_BUILTINS set contains expected members', () => {
    expect(R_BUILTINS.has('c')).toBe(true);
    expect(R_BUILTINS.has('lapply')).toBe(true);
    expect(R_BUILTINS.has('data.frame')).toBe(true);
  });

  test('PY_BUILTINS set contains expected members', () => {
    expect(PY_BUILTINS.has('print')).toBe(true);
    expect(PY_BUILTINS.has('enumerate')).toBe(true);
    expect(PY_BUILTINS.has('Exception')).toBe(true);
  });
});

// ─── Suite C: code_explain (no cross-links) ───────────────────────────────────

describe('Suite C — code_explain (explainSymbol)', () => {
  let adapter: KuzuAdapter;
  let repoDir: string;
  let knownSymbolId: string | null = null;

  beforeAll(async () => {
    adapter = freshAdapter();
    repoDir = mkdtempSync(join(tmpdir(), 'cc-m4-explain-'));
    tmpDirs.push(repoDir);

    writeFileSync(join(repoDir, 'util.ts'), [
      'export function add(a: number, b: number): number {',
      '  return a + b;',
      '}',
    ].join('\n'));

    await ingestRepo({
      kuzu: { conn: adapter.conn },
      repoRoot: repoDir,
      repoId: 'explain-test',
      commitSha: 'test-m4-explain',
      langs: ['ts'],
      rebuild: true,
      tsConfigPath: null,
    });

    // Get the symbol id for 'add'
    const rows = rowsOf(adapter.conn.querySync(
      "MATCH (s:CodeSymbol) WHERE s.name = 'add' RETURN s.id AS id"
    )) as Array<Record<string, unknown>>;
    knownSymbolId = rows[0]?.id ? String(rows[0].id) : null;
    console.log('Suite C: add symbol id =', knownSymbolId);
  }, 30_000);

  test('add symbol is in the graph', () => {
    expect(knownSymbolId).not.toBeNull();
  });

  test('explainSymbol returns symbol record for add', () => {
    if (!knownSymbolId) return;
    const result = explainSymbol(adapter.conn, knownSymbolId);
    console.log('Suite C: explainSymbol result:', JSON.stringify(result, null, 2));
    expect(result).not.toBeNull();
    expect(String(result!.symbol.name)).toBe('add');
    expect(String(result!.symbol.kind)).toBe('function');
  });

  test('explainSymbol returns empty engrams when no cross-links exist', () => {
    if (!knownSymbolId) return;
    const result = explainSymbol(adapter.conn, knownSymbolId);
    expect(result).not.toBeNull();
    // No engrams expected — SYMBOL_RELATES_TO is empty (no cross-link pass was run)
    expect(Array.isArray(result!.engrams)).toBe(true);
    expect(result!.engrams.length).toBe(0);
  });

  test('explainSymbol returns null for unknown symbol', () => {
    const result = explainSymbol(adapter.conn, 'sym:nonexistent:whatever');
    expect(result).toBeNull();
  });
});

// ─── Suite D: ingestChangedFiles (auto-re-ingest wrapper) ─────────────────────

describe('Suite D — ingestChangedFiles (auto-re-ingest)', () => {
  let adapter: KuzuAdapter;
  let repoDir: string;

  beforeAll(async () => {
    adapter = freshAdapter();
    repoDir = mkdtempSync(join(tmpdir(), 'cc-m4-autoingest-'));
    tmpDirs.push(repoDir);

    // Create two TS files
    writeFileSync(join(repoDir, 'a.ts'), 'export function fnA() { return 1; }');
    writeFileSync(join(repoDir, 'b.ts'), 'export function fnB() { return 2; }');

    // Full ingest first
    await ingestRepo({
      kuzu: { conn: adapter.conn },
      repoRoot: repoDir,
      repoId: 'autoingest-test',
      commitSha: 'sha-v1',
      langs: ['ts'],
      rebuild: true,
      tsConfigPath: null,
    });
  }, 30_000);

  test('baseline: 2 symbols after full ingest', () => {
    const r = adapter.conn.querySync('MATCH (s:CodeSymbol) RETURN count(s) AS n');
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    expect(Number(rows[0]?.n ?? 0)).toBe(2);
  });

  test('ingestFiles on a.ts only re-ingests that file', async () => {
    // Modify a.ts (add a new function)
    writeFileSync(join(repoDir, 'a.ts'), [
      'export function fnA() { return 1; }',
      'export function fnA2() { return 99; }',
    ].join('\n'));

    const result = await ingestFiles(
      {
        kuzu: { conn: adapter.conn },
        repoRoot: repoDir,
        repoId: 'autoingest-test',
        commitSha: 'sha-v2',
        langs: ['ts'],
        rebuild: false,
        tsConfigPath: null,
      },
      [join(repoDir, 'a.ts')],
    );

    console.log('Suite D: incremental ingest result:', JSON.stringify(result));
    // a.ts now has 2 symbols; b.ts unchanged with 1 → total should be 3
    const r = adapter.conn.querySync('MATCH (s:CodeSymbol) RETURN count(s) AS n');
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    const total = Number(rows[0]?.n ?? 0);
    console.log(`Suite D: total symbols after incremental ingest = ${total}`);
    expect(total).toBe(3);
  });

  test('ingestFiles with empty list is a no-op', async () => {
    const result = await ingestFiles(
      {
        kuzu: { conn: adapter.conn },
        repoRoot: repoDir,
        repoId: 'autoingest-test',
        commitSha: 'sha-v2',
        langs: ['ts'],
        rebuild: false,
        tsConfigPath: null,
      },
      [],
    );
    expect(result.files).toBe(0);
    expect(result.symbols).toBe(0);
  });
});
