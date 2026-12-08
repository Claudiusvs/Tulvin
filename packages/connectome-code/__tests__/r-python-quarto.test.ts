/**
 * R, Python and Quarto ingestion.
 *
 * Run: bun test packages/connectome-code/__tests__/r-python-quarto.test.ts
 *
 * Test suites:
 *   A) R extraction (synthetic) — function defs, source(), library() IMPORTS
 *   B) Python extraction (synthetic) — def/class/method symbols, import edges
 *   C) Quarto .qmd extraction (synthetic) — chunk symbols, embedded defs,
 *      source()/library() IMPORTS from chunk body
 */

import { describe, expect, test, afterAll, beforeAll } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KuzuAdapter } from '@connectome/storage/kuzu';
import { rowsOf } from '../kuzu-rows';
import { ingestRepo } from '../ingester/index';
import { codePlugin } from '../index';

// ─── Helpers ─────────────────────────────────────────────────────────────────

const tmpDirs: string[] = [];

function freshKuzuDir(): string {
  const base = mkdtempSync(join(tmpdir(), 'cc-m3-test-'));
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

// ─── Suite A: R extraction (synthetic) ──────────────────────────────────────

describe('Suite A — R extraction (synthetic)', () => {
  let adapter: KuzuAdapter;
  let repoDir: string;

  beforeAll(async () => {
    adapter = freshAdapter();

    // Create synthetic R repo
    repoDir = mkdtempSync(join(tmpdir(), 'cc-m3-r-'));
    tmpDirs.push(repoDir);

    // utils.R: two top-level function defs
    writeFileSync(join(repoDir, 'utils.R'), [
      'compute_mean <- function(x) {',
      '  mean(x)',
      '}',
      '',
      'compute_sd <- function(x) {',
      '  sd(x)',
      '}',
    ].join('\n'));

    // analysis.R: library, source, call
    writeFileSync(join(repoDir, 'analysis.R'), [
      'library(tidyverse)',
      'source("utils.R")',
      'library(mgcv)',
      '',
      'result <- compute_mean(data)',
    ].join('\n'));

    await ingestRepo({
      kuzu: { conn: adapter.conn },
      repoRoot: repoDir,
      repoId: 'r-synth',
      commitSha: 'test-m3-r',
      langs: ['r'],
      rebuild: true,
      tsConfigPath: null,
    });
  }, 30_000);

  test('exactly 2 CodeSymbols extracted (compute_mean + compute_sd from utils.R)', () => {
    const r = adapter.conn.querySync('MATCH (s:CodeSymbol) RETURN count(s) AS n');
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    const count = Number(rows[0]?.n ?? 0);
    console.log(`Suite A: R symbol count = ${count}`);
    expect(count).toBe(2);
  });

  test('compute_mean symbol has kind=function', () => {
    const r = adapter.conn.querySync(
      "MATCH (s:CodeSymbol) WHERE s.name = 'compute_mean' RETURN s.kind AS kind"
    );
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    expect(rows.length).toBe(1);
    expect(String(rows[0].kind)).toBe('function');
  });

  test('source("utils.R") produces an IMPORTS edge from analysis.R to utils.R', () => {
    const r = adapter.conn.querySync(`
      MATCH (from:CodeFile)-[imp:IMPORTS]->(to:CodeFile)
      WHERE from.lang = 'r' AND to.lang = 'r' AND to.repo_id = 'r-synth'
      RETURN imp.import_specifier AS spec, to.path AS target_path
    `);
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    console.log('Suite A: intra-repo IMPORTS edges:', JSON.stringify(rows));
    const found = rows.some(
      (row) =>
        String(row.spec ?? '').includes('utils.R') ||
        String(row.target_path ?? '').includes('utils.R'),
    );
    expect(found).toBe(true);
  });

  test('library(tidyverse) produces an IMPORTS edge to ext:pkg:tidyverse', () => {
    const r = adapter.conn.querySync(`
      MATCH (from:CodeFile)-[imp:IMPORTS]->(to:CodeFile)
      WHERE to.id = 'ext:pkg:tidyverse'
      RETURN from.path AS from_path, imp.import_specifier AS spec
    `);
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    console.log('Suite A: tidyverse IMPORTS:', JSON.stringify(rows));
    expect(rows.length).toBeGreaterThan(0);
  });

  test('ext:pkg:tidyverse node has lang=r-pkg', () => {
    const r = adapter.conn.querySync(
      "MATCH (f:CodeFile {id: 'ext:pkg:tidyverse'}) RETURN f.lang AS lang"
    );
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    expect(rows.length).toBe(1);
    expect(String(rows[0].lang)).toBe('r-pkg');
  });

  test('library(mgcv) also produces an IMPORTS edge to ext:pkg:mgcv', () => {
    const r = adapter.conn.querySync(
      "MATCH (f:CodeFile {id: 'ext:pkg:mgcv'}) RETURN f.lang AS lang"
    );
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    expect(rows.length).toBe(1);
  });
});

// ─── Suite B: Python extraction (synthetic) ──────────────────────────────────

describe('Suite B — Python extraction (synthetic)', () => {
  let adapter: KuzuAdapter;
  let repoDir: string;

  beforeAll(async () => {
    adapter = freshAdapter();
    repoDir = mkdtempSync(join(tmpdir(), 'cc-m3-py-'));
    tmpDirs.push(repoDir);

    writeFileSync(join(repoDir, 'processor.py'), [
      'import pandas as pd',
      'from scipy import stats',
      '',
      'def compute_mean(values):',
      '    return sum(values) / len(values)',
      '',
      'class DataModel:',
      '    def transform(self):',
      '        pass',
      '',
      'from . import utils',
    ].join('\n'));

    await ingestRepo({
      kuzu: { conn: adapter.conn },
      repoRoot: repoDir,
      repoId: 'py-synth',
      commitSha: 'test-m3-py',
      langs: ['py'],
      rebuild: true,
      tsConfigPath: null,
    });
  }, 30_000);

  test('compute_mean symbol found with kind=function', () => {
    const r = adapter.conn.querySync(
      "MATCH (s:CodeSymbol) WHERE s.name = 'compute_mean' RETURN s.kind AS kind"
    );
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    expect(rows.length).toBe(1);
    expect(String(rows[0].kind)).toBe('function');
  });

  test('DataModel symbol found with kind=class', () => {
    const r = adapter.conn.querySync(
      "MATCH (s:CodeSymbol) WHERE s.name = 'DataModel' RETURN s.kind AS kind"
    );
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    expect(rows.length).toBe(1);
    expect(String(rows[0].kind)).toBe('class');
  });

  test('DataModel#transform symbol found with kind=method', () => {
    const r = adapter.conn.querySync(
      "MATCH (s:CodeSymbol) WHERE s.name = 'DataModel#transform' RETURN s.kind AS kind"
    );
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    console.log(`Suite B: DataModel#transform rows = ${JSON.stringify(rows)}`);
    expect(rows.length).toBe(1);
    expect(String(rows[0].kind)).toBe('method');
  });

  test('IMPORTS edge to ext:pkg:pandas exists', () => {
    const r = adapter.conn.querySync(
      "MATCH (from:CodeFile)-[:IMPORTS]->(to:CodeFile {id: 'ext:pkg:pandas'}) RETURN count(from) AS n"
    );
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    expect(Number(rows[0]?.n ?? 0)).toBeGreaterThan(0);
  });

  test('IMPORTS edge to ext:pkg:scipy exists', () => {
    const r = adapter.conn.querySync(
      "MATCH (from:CodeFile)-[:IMPORTS]->(to:CodeFile {id: 'ext:pkg:scipy'}) RETURN count(from) AS n"
    );
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    expect(Number(rows[0]?.n ?? 0)).toBeGreaterThan(0);
  });

  test('ext:pkg:pandas node has lang=py-pkg', () => {
    const r = adapter.conn.querySync(
      "MATCH (f:CodeFile {id: 'ext:pkg:pandas'}) RETURN f.lang AS lang"
    );
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    expect(rows.length).toBe(1);
    expect(String(rows[0].lang)).toBe('py-pkg');
  });

  test('total symbols count: compute_mean + DataModel + DataModel#transform = 3', () => {
    const r = adapter.conn.querySync(
      "MATCH (s:CodeSymbol) RETURN count(s) AS n"
    );
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    const count = Number(rows[0]?.n ?? 0);
    console.log(`Suite B: total Python symbols = ${count}`);
    expect(count).toBe(3);
  });
});

// ─── Suite C: Quarto .qmd extraction (synthetic) ────────────────────────────

describe('Suite C — Quarto .qmd extraction (synthetic)', () => {
  let adapter: KuzuAdapter;
  let repoDir: string;

  beforeAll(async () => {
    adapter = freshAdapter();
    repoDir = mkdtempSync(join(tmpdir(), 'cc-m3-qmd-'));
    tmpDirs.push(repoDir);

    // utils.R with a helper function
    writeFileSync(join(repoDir, 'utils.R'), [
      'helper_fn <- function(x) x * 2',
    ].join('\n'));

    // analysis.qmd with two R chunks
    writeFileSync(join(repoDir, 'analysis.qmd'), [
      '---',
      'title: Test',
      '---',
      '',
      '```{r setup}',
      'library(tidyverse)',
      'source("utils.R")',
      '```',
      '',
      '```{r compute-results}',
      'helper_fn(data)',
      'result <- compute_mean(values)',
      '```',
    ].join('\n'));

    await ingestRepo({
      kuzu: { conn: adapter.conn },
      repoRoot: repoDir,
      repoId: 'qmd-synth',
      commitSha: 'test-m3-qmd',
      langs: ['qmd', 'r'],
      rebuild: true,
      tsConfigPath: null,
    });
  }, 30_000);

  test('CodeFile for analysis.qmd exists with lang=qmd', () => {
    const r = adapter.conn.querySync(
      "MATCH (f:CodeFile) WHERE f.path = 'analysis.qmd' RETURN f.lang AS lang"
    );
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    expect(rows.length).toBe(1);
    expect(String(rows[0].lang)).toBe('qmd');
  });

  test('chunk symbol "setup" exists with kind=chunk', () => {
    const r = adapter.conn.querySync(
      "MATCH (s:CodeSymbol) WHERE s.name = 'setup' AND s.kind = 'chunk' RETURN s.kind AS kind"
    );
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    expect(rows.length).toBeGreaterThan(0);
    expect(String(rows[0].kind)).toBe('chunk');
  });

  test('chunk symbol "compute-results" exists with kind=chunk', () => {
    const r = adapter.conn.querySync(
      "MATCH (s:CodeSymbol) WHERE s.name = 'compute-results' AND s.kind = 'chunk' RETURN s.kind AS kind"
    );
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    expect(rows.length).toBeGreaterThan(0);
    expect(String(rows[0].kind)).toBe('chunk');
  });

  test('chunk symbols are FILE_CONTAINS_SYMBOL from analysis.qmd', () => {
    const r = adapter.conn.querySync(`
      MATCH (f:CodeFile)-[:FILE_CONTAINS_SYMBOL]->(s:CodeSymbol)
      WHERE f.path = 'analysis.qmd' AND s.kind = 'chunk'
      RETURN s.name AS name
    `);
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    const names = rows.map((row) => String(row.name));
    console.log('Suite C: QMD chunk symbols:', names);
    expect(names).toContain('setup');
    expect(names).toContain('compute-results');
  });

  test('IMPORTS edge from analysis.qmd to utils.R (via source("utils.R"))', () => {
    const r = adapter.conn.querySync(`
      MATCH (from:CodeFile)-[imp:IMPORTS]->(to:CodeFile)
      WHERE from.path = 'analysis.qmd' AND to.path = 'utils.R'
      RETURN imp.import_specifier AS spec
    `);
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    console.log('Suite C: qmd→utils.R IMPORTS:', JSON.stringify(rows));
    expect(rows.length).toBeGreaterThan(0);
  });

  test('IMPORTS edge from analysis.qmd to ext:pkg:tidyverse (via library(tidyverse))', () => {
    const r = adapter.conn.querySync(`
      MATCH (from:CodeFile)-[:IMPORTS]->(to:CodeFile)
      WHERE from.path = 'analysis.qmd' AND to.id = 'ext:pkg:tidyverse'
      RETURN count(from) AS n
    `);
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    expect(Number(rows[0]?.n ?? 0)).toBeGreaterThan(0);
  });

  test('CodeFile for utils.R exists', () => {
    const r = adapter.conn.querySync(
      "MATCH (f:CodeFile) WHERE f.path = 'utils.R' RETURN f.lang AS lang"
    );
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    expect(rows.length).toBe(1);
  });

  test('helper_fn function symbol exists from utils.R', () => {
    const r = adapter.conn.querySync(
      "MATCH (s:CodeSymbol) WHERE s.name = 'helper_fn' AND s.kind = 'function' RETURN s.name AS name"
    );
    const rows = rowsOf(r) as Array<Record<string, unknown>>;
    expect(rows.length).toBe(1);
  });
});
