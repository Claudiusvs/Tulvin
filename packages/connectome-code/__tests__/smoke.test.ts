/**
 * connectome-code smoke test.
 *
 * Run with: bun test packages/connectome-code/__tests__/smoke.test.ts
 *
 * Verifies:
 *   1. Code schema applies cleanly onto a fresh Kuzu DB (after core engram schema).
 *   2. ingestRepo runs on a small real target (packages/connectome-code itself).
 *   3. CodeFile + CodeSymbol counts > 0.
 *   4. code_search finds a known symbol ("ingestRepo").
 *   5. SYMBOL_RELATES_TO DDL was applied (references SemanticEngram).
 */

import { describe, expect, test, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { KuzuAdapter } from '@connectome/storage/kuzu';
import { rowsOf } from '../kuzu-rows';
import { ingestRepo } from '../ingester/index';
import { codePlugin } from '../index';

// ─── Helpers ─────────────────────────────────────────────────────────────────

const tmpDirs: string[] = [];

function freshKuzuDir(): string {
  const base = mkdtempSync(join(tmpdir(), 'connectome-code-test-'));
  tmpDirs.push(base);
  return join(base, 'kuzu-db');
}

afterAll(() => {
  for (const d of tmpDirs) {
    try { rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

// ─── Schema apply ─────────────────────────────────────────────────────────────

describe('Code schema', () => {
  test('codePlugin.graphSchema is non-empty and contains expected node tables', () => {
    const schema = codePlugin.graphSchema ?? '';
    expect(schema.length).toBeGreaterThan(0);
    expect(schema).toMatch(/CREATE\s+NODE\s+TABLE\s+CodeRepo\b/);
    expect(schema).toMatch(/CREATE\s+NODE\s+TABLE\s+CodeFile\b/);
    expect(schema).toMatch(/CREATE\s+NODE\s+TABLE\s+CodeSymbol\b/);
    expect(schema).toMatch(/CREATE\s+NODE\s+TABLE\s+CodeModule\b/);
  });

  test('codePlugin.graphSchema contains expected relation tables', () => {
    const schema = codePlugin.graphSchema ?? '';
    expect(schema).toMatch(/CREATE\s+REL\s+TABLE\s+FILE_CONTAINS_SYMBOL\b/);
    expect(schema).toMatch(/CREATE\s+REL\s+TABLE\s+IMPORTS\b/);
    expect(schema).toMatch(/CREATE\s+REL\s+TABLE\s+CALLS\b/);
    expect(schema).toMatch(/CREATE\s+REL\s+TABLE\s+SYMBOL_RELATES_TO\b/);
  });

  test('SYMBOL_RELATES_TO cross-links CodeSymbol → SemanticEngram', () => {
    const schema = codePlugin.graphSchema ?? '';
    // Should contain: FROM CodeSymbol TO SemanticEngram
    expect(schema).toMatch(/FROM\s+CodeSymbol\s+TO\s+SemanticEngram/);
  });

  test('schema applies idempotently onto Kuzu with core engram schema pre-applied', () => {
    const adapter = new KuzuAdapter({ path: freshKuzuDir() });
    // Apply core engram schema first (SYMBOL_RELATES_TO references SemanticEngram)
    adapter.init();
    // Apply code schema — should not throw
    expect(() => {
      adapter.applySchema(codePlugin.graphSchema!);
    }).not.toThrow();
    // Applying again is idempotent
    expect(() => {
      adapter.applySchema(codePlugin.graphSchema!);
    }).not.toThrow();
    // Verify CodeRepo table exists by querying it
    const result = adapter.conn.querySync('MATCH (r:CodeRepo) RETURN count(r) AS n');
    const rows = rowsOf(result) as Array<Record<string, unknown>>;
    expect(rows[0]?.n).toBeDefined();
  });
});

// ─── Ingester ─────────────────────────────────────────────────────────────────

describe('ingestRepo', () => {
  // Shared state set up in the first test, reused in subsequent ones
  let adapter: KuzuAdapter;
  let ingestResult: Awaited<ReturnType<typeof ingestRepo>>;
  const TARGET_REPO = resolve(import.meta.dir, '..'); // packages/connectome-code

  test('ingests the connectome-code package itself', async () => {
    adapter = new KuzuAdapter({ path: freshKuzuDir() });
    adapter.init(); // core engram schema
    adapter.applySchema(codePlugin.graphSchema!); // code schema

    ingestResult = await ingestRepo({
      kuzu: { conn: adapter.conn },
      repoRoot: TARGET_REPO,
      repoId: 'connectome-code',
      commitSha: 'test',
      langs: ['ts'],
      rebuild: true,
    });

    // Non-zero counts
    expect(ingestResult.repos).toBe(1);
    expect(ingestResult.files).toBeGreaterThan(0);
    expect(ingestResult.symbols).toBeGreaterThan(0);
    // No fatal errors (parse errors are non-fatal but should be rare here)
    if (ingestResult.errors.length > 0) {
      console.warn('Ingest parse errors:', ingestResult.errors);
    }
  }, 30_000); // 30s timeout for parse + write

  test('CodeFile nodes exist in Kuzu after ingest', () => {
    const result = adapter.conn.querySync('MATCH (f:CodeFile) RETURN count(f) AS n');
    const rows = rowsOf(result) as Array<Record<string, unknown>>;
    const count = Number(rows[0]?.n ?? 0);
    expect(count).toBeGreaterThan(0);
    console.log(`CodeFile nodes: ${count}`);
  });

  test('CodeSymbol nodes exist in Kuzu after ingest', () => {
    const result = adapter.conn.querySync('MATCH (s:CodeSymbol) RETURN count(s) AS n');
    const rows = rowsOf(result) as Array<Record<string, unknown>>;
    const count = Number(rows[0]?.n ?? 0);
    expect(count).toBeGreaterThan(0);
    console.log(`CodeSymbol nodes: ${count}`);
  });

  test('code_search finds the "ingestRepo" function', () => {
    const result = adapter.conn.querySync(
      `MATCH (s:CodeSymbol) WHERE s.name CONTAINS 'ingestRepo' RETURN s.name AS name, s.kind AS kind LIMIT 5`,
    );
    const rows = rowsOf(result) as Array<Record<string, unknown>>;
    expect(rows.length).toBeGreaterThan(0);
    const names = rows.map((r) => String(r.name));
    expect(names.some((n) => n.includes('ingestRepo'))).toBe(true);
    console.log('code_search ingestRepo hits:', names);
  });

  test('FILE_CONTAINS_SYMBOL edges exist', () => {
    const result = adapter.conn.querySync(
      'MATCH (f:CodeFile)-[:FILE_CONTAINS_SYMBOL]->(s:CodeSymbol) RETURN count(s) AS n',
    );
    const rows = rowsOf(result) as Array<Record<string, unknown>>;
    const count = Number(rows[0]?.n ?? 0);
    expect(count).toBeGreaterThan(0);
    console.log(`FILE_CONTAINS_SYMBOL edges: ${count}`);
  });

  test('CodeModule nodes exist (directory grouping)', () => {
    const result = adapter.conn.querySync('MATCH (m:CodeModule) RETURN m.name AS name');
    const rows = rowsOf(result) as Array<Record<string, unknown>>;
    expect(rows.length).toBeGreaterThan(0);
    console.log('CodeModules:', rows.map((r) => r.name));
  });

  test('ingest result summary is sane', () => {
    console.log('Ingest result:', JSON.stringify({
      repos: ingestResult.repos,
      modules: ingestResult.modules,
      files: ingestResult.files,
      symbols: ingestResult.symbols,
      imports: ingestResult.imports,
      errors: ingestResult.errors.length,
      elapsedMs: ingestResult.elapsedMs,
    }, null, 2));
    expect(ingestResult.repos).toBe(1);
    expect(ingestResult.files).toBeGreaterThan(0);
    expect(ingestResult.symbols).toBeGreaterThan(0);
  });
});

// ─── Rebuild idempotency ──────────────────────────────────────────────────────

describe('rebuild idempotency', () => {
  test('running ingestRepo twice with rebuild=true produces the same counts', async () => {
    const adapter2 = new KuzuAdapter({ path: freshKuzuDir() });
    adapter2.init();
    adapter2.applySchema(codePlugin.graphSchema!);

    const TARGET_REPO = resolve(import.meta.dir, '..'); // packages/connectome-code
    const config = {
      kuzu: { conn: adapter2.conn },
      repoRoot: TARGET_REPO,
      repoId: 'connectome-code-idem',
      commitSha: 'test',
      langs: ['ts' as const],
      rebuild: true,
    };

    const r1 = await ingestRepo(config);
    const r2 = await ingestRepo(config);

    expect(r2.files).toBe(r1.files);
    expect(r2.symbols).toBe(r1.symbols);
    expect(r2.repos).toBe(1);
  }, 60_000);
});
