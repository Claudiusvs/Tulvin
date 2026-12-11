/**
 * #112 task 12a — the code graph closes its Kuzu results too.
 *
 * kuzu-rows re-exports the core result helpers, so the ingester and the code_*
 * tools release each QueryResult after reading it. The behaviour itself is
 * tested in packages/connectome/__tests__/kuzu_result_close.test.ts; this file
 * pins the wiring and runs the code-graph query shape on a small buffer pool.
 *
 * Run: bun test packages/connectome-code/__tests__/kuzu_rows_close.test.ts
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KuzuAdapter } from '@connectome/storage/kuzu';
import * as core from '@connectome/storage/kuzu-result';
import { CODE_GRAPH_SCHEMA } from '../index';
import { cy, queryRows, rowsOf, runQuery } from '../kuzu-rows';

describe('kuzu-rows result helpers', () => {
  test('are the core closing helpers, not a local copy', () => {
    expect(rowsOf).toBe(core.rowsOf);
    expect(queryRows).toBe(core.queryRows);
    expect(runQuery).toBe(core.runQuery);
  });

  const dir = mkdtempSync(join(tmpdir(), 'connectome-code-kuzu-close-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test('2500 symbol lookups on a 32 MiB buffer pool without exhausting it', () => {
    const k = new KuzuAdapter({ path: join(dir, 'graph.kuzu'), bufferManagerSize: 32 * 1024 * 1024 });
    k.init();
    k.applySchema(CODE_GRAPH_SCHEMA);
    for (let i = 0; i < 10; i++) {
      runQuery(k.conn, `MERGE (s:CodeSymbol {id: ${cy(`sym${i}`)}}) SET s.name = ${cy(`f${i}`)}, s.repo_id = 'r'`);
    }
    for (let i = 0; i < 2500; i++) {
      const rows = queryRows(k.conn, `MATCH (s:CodeSymbol {repo_id: 'r'}) WHERE s.name = ${cy(`f${i % 10}`)} RETURN s.id AS id`);
      expect(rows).toEqual([{ id: `sym${i % 10}` }]);
    }
  }, 120_000);
});
