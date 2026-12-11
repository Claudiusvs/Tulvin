/**
 * #112 task 12a — every Kuzu QueryResult is closed after it is read.
 *
 * An unclosed QueryResult pins buffer-pool pages until close(); garbage
 * collection does not release them. The engine-spike benchmark ran out of a
 * 256 MiB pool after about 900 unclosed reads (bench/engine-spike/RESULTS.md).
 *
 * Here the pool is 32 MiB. The control at the end shows that, at this size, a
 * loop of unclosed reads fails within a few hundred queries; the real adapter
 * paths must run thousands of reads on the same pool without error.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KuzuAdapter } from '../storage/kuzu';
import { allRowsOf, closeResult, queryRows, rowsOf, runQuery } from '../storage/kuzu-result';
import { readCentralityForCandidates } from '../retrieval/compose';
import type { Candidate } from '../retrieval/per-type';
import { createBaseEngram, type SemanticEngram, type SourceProvenance } from '../types';

const POOL = 32 * 1024 * 1024;
const READS = 2500;
const N = 20;
const TIMEOUT_MS = 120_000;
/**
 * Writes on a pool this small have a separate limit: they fail after a few
 * hundred MERGEs even with every result closed, and a CHECKPOINT every 100
 * writes removes the failure (observed; that committed dirty pages stay in the
 * pool until a checkpoint is the likely mechanism, untested here). The write
 * paths below therefore checkpoint as they go, so they test only result closing.
 */
const CHECKPOINT_EVERY = 100;

const SOURCE: SourceProvenance = { kind: 'agent', ref: 'kuzu-close-test', time: Date.now(), method: 'bun-test' };

function makeSemantic(id: string): SemanticEngram {
  return {
    ...createBaseEngram('semantic', SOURCE, { id }),
    type: 'semantic',
    content: {
      subtype: 'general',
      subject: id,
      predicate: 'is_related_to',
      object: 'x',
      valid_from: Date.now(),
      assertion_confidence: 1,
      sources: ['test'],
    },
  };
}

const dirs: string[] = [];
function openSmallPool(): KuzuAdapter {
  const dir = mkdtempSync(join(tmpdir(), 'connectome-kuzu-close-'));
  dirs.push(dir);
  const k = new KuzuAdapter({ path: join(dir, 'graph.kuzu'), bufferManagerSize: POOL });
  k.init();
  for (let i = 0; i < N; i++) k.upsertSemantic(makeSemantic(`s${i}`));
  for (let i = 0; i < N - 1; i++) k.strengthenEdge(`s${i}`, `s${i + 1}`);
  return k;
}

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('closeResult / rowsOf (unit, test doubles)', () => {
  const fake = (rows: unknown[], opts: { throwOnRead?: boolean } = {}) => {
    const r = {
      closed: 0,
      getAllSync: () => {
        if (opts.throwOnRead) throw new Error('read failed');
        return rows;
      },
      close: () => { r.closed++; },
    };
    return r;
  };

  test('rowsOf reads the first result and closes every result of a multi-statement query', () => {
    const a = fake([{ n: 1 }]);
    const b = fake([{ n: 2 }]);
    expect(rowsOf([a, b] as never)).toEqual([{ n: 1 }]);
    expect(a.closed).toBe(1);
    expect(b.closed).toBe(1);
  });

  test('rowsOf closes the result when reading throws', () => {
    const a = fake([], { throwOnRead: true });
    expect(() => rowsOf(a as never)).toThrow('read failed');
    expect(a.closed).toBe(1);
  });

  test('allRowsOf concatenates every statement and closes them all', () => {
    const a = fake([{ n: 1 }]);
    const b = fake([{ n: 2 }]);
    expect(allRowsOf([a, b] as never)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(a.closed + b.closed).toBe(2);
  });

  test('closeResult tolerates doubles without close() and a throwing close()', () => {
    const noClose = { getAllSync: () => [] };
    const throwing = { getAllSync: () => [], close: () => { throw new Error('boom'); } };
    const ok = fake([]);
    expect(() => closeResult([noClose, throwing, ok] as never)).not.toThrow();
    expect(ok.closed).toBe(1);
    expect(() => closeResult(null)).not.toThrow();
  });
});

describe(`real Kuzu, ${POOL / 1024 / 1024} MiB buffer pool: ${READS} reads per path without exhausting it`, () => {
  const k = openSmallPool();

  test('getEdgeWeight', () => {
    for (let i = 0; i < READS; i++) expect(k.getEdgeWeight(`s${i % (N - 1)}`, `s${(i % (N - 1)) + 1}`)).not.toBeNull();
  }, TIMEOUT_MS);

  test('spreadingActivation (1-hop neighbours)', () => {
    for (let i = 0; i < READS; i++) expect(k.spreadingActivation(`s${i % (N - 1)}`, 1).length).toBe(1);
  }, TIMEOUT_MS);

  test('spreadingActivation (3 hops)', () => {
    for (let i = 0; i < READS / 3; i++) expect(k.spreadingActivation('s0', 3).length).toBe(3);
  }, TIMEOUT_MS);

  test('countNodes / walkUp / walkDown', () => {
    for (let i = 0; i < READS; i++) {
      expect(k.countNodes('SemanticEngram')).toBe(N);
      expect(k.walkUp('no-such-episodic')).toEqual([]);
      expect(k.walkDown('no-such-group').groups).toEqual([]);
    }
  }, TIMEOUT_MS);

  test('strengthenEdge (MERGE ... RETURN read on the write path)', () => {
    for (let i = 0; i < READS; i++) {
      k.strengthenEdge('s0', 's1', 0.001);
      if ((i + 1) % CHECKPOINT_EVERY === 0) k.checkpoint();
    }
    expect(k.getEdgeWeight('s0', 's1')).toBeGreaterThan(1.1 + 0.001 * (READS - 1));
  }, TIMEOUT_MS);

  test('readCentralityForCandidates (retrieval/compose)', () => {
    const candidates: Candidate[] = Array.from({ length: N }, (_, i) => ({ engram: makeSemantic(`s${i}`), relevance: 1 }));
    const storage = { kuzu: k } as unknown as Parameters<typeof readCentralityForCandidates>[0];
    // Errors are swallowed there, so a pool failure would show as missing ids.
    for (let i = 0; i < Math.ceil(READS / N); i++) expect(readCentralityForCandidates(storage, candidates).size).toBe(N);
  }, TIMEOUT_MS);

  test('queryRows / runQuery / multi-statement rowsOf', () => {
    for (let i = 0; i < READS; i++) {
      expect(queryRows(k.conn, `MATCH (n:SemanticEngram {id: 's${i % N}'}) RETURN n.id AS id`)).toEqual([{ id: `s${i % N}` }]);
      runQuery(k.conn, `MATCH (n:SemanticEngram {id: 's${i % N}'}) SET n.centrality_score = ${i}`);
      expect(rowsOf(k.conn.querySync('RETURN 1 AS a; RETURN 2 AS b;'))).toEqual([{ a: 1 }]);
      if ((i + 1) % CHECKPOINT_EVERY === 0) k.checkpoint();
    }
  }, TIMEOUT_MS);
});

describe('control: at this pool size, unclosed reads DO exhaust the pool', () => {
  // Proves the pool above is small enough for the regression test to bite. If
  // a binding upgrade stops results from pinning pages, this control fails and
  // can be dropped; the tests above stay valid either way.
  test('a raw querySync().getAllSync() loop without close() fails well before the read count above', () => {
    const k = openSmallPool();
    const leaked: unknown[] = [];
    let failedAt = -1;
    for (let i = 0; i < READS; i++) {
      try {
        const r = k.conn.querySync(`MATCH (a:SemanticEngram {id: 's${i % (N - 1)}'})-[r:RELATED]->(b) RETURN b.id AS id`);
        (Array.isArray(r) ? r[0] : r).getAllSync();
        leaked.push(r);
      } catch (err) {
        expect(String(err)).toContain('buffer pool is full');
        failedAt = i;
        break;
      }
    }
    expect(failedAt).toBeGreaterThan(0);
    expect(failedAt).toBeLessThan(READS);
    for (const r of leaked) closeResult(r as never);
  }, TIMEOUT_MS);
});
