/**
 * #112 task B — the append-only graph event log (`engram_events`).
 *
 *   bun test packages/connectome/__tests__/engram_events.test.ts
 *
 * Covers the SQLite side (schema, migration of an older DB, append-only
 * triggers, ordering) and the Kùzu side (every applied, non-derivable edge
 * change is journaled exactly once; no-ops are not; a failing sink never fails
 * the graph write). One Kùzu database for the whole file (see run-all.sh).
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Connectome, type SourceProvenance } from '..';
import { SqliteAdapter } from '../storage/sqlite';
import { ltpCoActivate, ltdFailureFeedback } from '../retrieval/plasticity';
import type { EngramEventInput } from '../storage/engram-events';
import type { EmbeddingAdapter } from '../storage/embedding';

const SOURCE: SourceProvenance = { kind: 'agent', ref: 'engram-events-test', time: 1_700_000_000_000, method: 'bun-test' };

class MockEmbeddingAdapter implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock';
  async embed(text: string): Promise<Float32Array> {
    const v = new Float32Array(1024);
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
    for (let i = 0; i < 1024; i++) {
      h = (h * 1664525 + 1013904223) >>> 0;
      v[i] = ((h % 2000) - 1000) / 1000;
    }
    return v;
  }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return Promise.all(texts.map((t) => this.embed(t)));
  }
}

describe('engram_events (SQLite)', () => {
  test('a fresh adapter has the table; seq grows; list returns seq order', () => {
    const s = new SqliteAdapter({ path: ':memory:' });
    expect(s.countEngramEvents()).toBe(0);
    const a = s.appendEngramEvent({ kind: 'edge_manual_add', ts: 10, payload: { from: 'a', to: 'b', weight: 1 } });
    const b = s.appendEngramEvent({ kind: 'edge_remove', ts: 5, payload: { from: 'a', to: 'b' } });
    expect(b).toBeGreaterThan(a);
    const all = s.listEngramEvents();
    expect(all.map((e) => e.seq)).toEqual([a, b]);
    expect(all[0]).toEqual({ seq: a, ts: 10, kind: 'edge_manual_add', payload: { from: 'a', to: 'b', weight: 1 } });
    expect(s.listEngramEvents({ afterSeq: a }).map((e) => e.seq)).toEqual([b]);
    s.close();
  });

  test('append-only: UPDATE and DELETE abort; unknown kinds and bad JSON are refused', () => {
    const s = new SqliteAdapter({ path: ':memory:' });
    s.appendEngramEvent({ kind: 'edge_remove', ts: 1, payload: { from: 'a', to: 'b' } });
    expect(() => s.db.exec("UPDATE engram_events SET ts = 2")).toThrow('append-only');
    expect(() => s.db.exec('DELETE FROM engram_events')).toThrow('append-only');
    expect(() => s.appendEngramEvent({ kind: 'nope', ts: 1, payload: {} } as unknown as EngramEventInput)).toThrow('unknown kind');
    expect(() => s.db.exec("INSERT INTO engram_events (ts, kind, payload) VALUES (1, 'edge_remove', 'not json')")).toThrow();
    expect(() => s.db.exec("INSERT INTO engram_events (ts, kind, payload) VALUES (1, 'other', '{}')")).toThrow();
    expect(s.countEngramEvents()).toBe(1);
    s.close();
  });

  test('batch append is one transaction and keeps order', () => {
    const s = new SqliteAdapter({ path: ':memory:' });
    const seqs = s.appendEngramEvents([
      { kind: 'edge_manual_add', ts: 1, payload: { from: 'x', to: 'y', weight: 2 } },
      { kind: 'edge_weight_delta', ts: 2, payload: { from: 'x', to: 'y', op: 'weaken', delta: 0.5, edge_type: 'ltd' } },
    ]);
    expect(seqs).toHaveLength(2);
    expect(s.listEngramEvents().map((e) => e.kind)).toEqual(['edge_manual_add', 'edge_weight_delta']);
    s.close();
  });

  test('migration: an existing database without the table gains it, idempotently', () => {
    const dir = mkdtempSync(join(tmpdir(), 'engram-events-mig-'));
    try {
      const path = join(dir, 'old.sqlite');
      // An "old" database: the canonical schema with the event-log section cut off.
      const full = readFileSync(resolve(import.meta.dir, '..', 'schema', 'sqlite.sql'), 'utf8');
      const old = new Database(path);
      old.exec(full.slice(0, full.indexOf('-- Append-only graph event log')).replace(/-- ─+\s*$/, ''));
      old.exec("INSERT INTO p3_shadow_log (detected_at, subject, predicate, prior_object, new_object, prior_engram_id) VALUES (1,'s','p','a','b','x')");
      expect(old.query("SELECT name FROM sqlite_master WHERE name = 'engram_events'").all()).toHaveLength(0);
      old.close();

      for (let i = 0; i < 2; i++) {
        const s = new SqliteAdapter({ path });
        s.appendEngramEvent({ kind: 'edge_remove', ts: i, payload: { from: 'a', to: String(i) } });
        expect(s.countEngramEvents()).toBe(i + 1);
        expect(s.countP3ShadowLog()).toBe(1);
        s.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('engram_events (journaling from the graph writer)', () => {
  let dir: string;
  let c: Connectome;
  const ids: string[] = [];
  const events = () => c.storage.sqlite.listEngramEvents();

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'engram-events-kuzu-'));
    c = new Connectome({
      sqlite: { path: ':memory:' },
      kuzu: { path: join(dir, 'kuzu') },
      embeddingAdapterOverride: new MockEmbeddingAdapter(),
      embeddingMode: 'lazy',
    });
    c.init();
    for (let i = 0; i < 4; i++) {
      const r = await c.semantic.add({ subject: `s${i}`, predicate: 'p', object: `o${i}`, subtype: 'general', source_provenance: SOURCE });
      ids.push(r.id);
    }
  });

  afterAll(async () => {
    await c.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('strengthenEdge journals one edge_weight_delta per applied write', () => {
    const before = c.storage.sqlite.countEngramEvents();
    c.storage.kuzu.strengthenEdge(ids[0], ids[1], 0.2, 'ltp', 1000);
    c.storage.kuzu.strengthenEdge(ids[0], ids[1], 0.3, 'feedback', 2000);
    const ev = events().slice(before);
    expect(ev.map((e): unknown[] => [e.kind, e.ts, e.payload])).toEqual([
      ['edge_weight_delta', 1000, { from: ids[0], to: ids[1], op: 'strengthen', delta: 0.2, edge_type: 'ltp' }],
      ['edge_weight_delta', 2000, { from: ids[0], to: ids[1], op: 'strengthen', delta: 0.3, edge_type: 'feedback' }],
    ]);
    expect(c.storage.kuzu.getEdgeWeight(ids[0], ids[1])).toBeCloseTo(1.5, 10);
  });

  test('no-ops are not journaled: missing endpoint, weakening a missing edge, removing a missing edge', () => {
    const before = c.storage.sqlite.countEngramEvents();
    c.storage.kuzu.strengthenEdge(ids[0], 'does-not-exist', 0.1);
    c.storage.kuzu.weakenEdge(ids[2], ids[3], 0.1);
    expect(c.storage.kuzu.removeEdge(ids[2], ids[3])).toBe(false);
    expect(c.storage.kuzu.addManualEdge(ids[2], 'does-not-exist', 1)).toBe(false);
    expect(c.storage.sqlite.countEngramEvents()).toBe(before);
  });

  test('weakenEdge, addManualEdge and removeEdge each journal their kind', () => {
    const before = c.storage.sqlite.countEngramEvents();
    c.storage.kuzu.weakenEdge(ids[0], ids[1], 0.25, 3000);
    expect(c.storage.kuzu.addManualEdge(ids[2], ids[3], 0.7, 4000)).toBe(true);
    expect(c.storage.kuzu.removeEdge(ids[2], ids[3], 5000)).toBe(true);
    expect(c.storage.kuzu.getEdgeWeight(ids[2], ids[3])).toBeNull();
    const ev = events().slice(before);
    expect(ev.map((e): unknown[] => [e.kind, e.ts, e.payload])).toEqual([
      ['edge_weight_delta', 3000, { from: ids[0], to: ids[1], op: 'weaken', delta: 0.25, edge_type: 'ltd' }],
      ['edge_manual_add', 4000, { from: ids[2], to: ids[3], weight: 0.7 }],
      ['edge_remove', 5000, { from: ids[2], to: ids[3] }],
    ]);
  });

  test('plasticity rules (LTP co-activation, LTD feedback) reach the log through the adapter', async () => {
    const before = c.storage.sqlite.countEngramEvents();
    const engrams = (await Promise.all(ids.slice(0, 3).map((id) => c.storage.getEngram(id)))).filter((e) => e !== null);
    const { pairsStrengthened } = ltpCoActivate(c.storage, engrams);
    expect(pairsStrengthened).toBe(3);
    const ltp = events().slice(before);
    expect(ltp).toHaveLength(6); // both directions per pair
    expect(ltp.every((e) => e.kind === 'edge_weight_delta' && (e.payload as { op?: string }).op === 'strengthen')).toBe(true);
    const mid = c.storage.sqlite.countEngramEvents();
    const { edgesWeakened } = ltdFailureFeedback(c.storage, engrams);
    expect(edgesWeakened).toBe(3);
    expect(events().slice(mid).every((e) => e.kind === 'edge_weight_delta' && (e.payload as { op?: string }).op === 'weaken')).toBe(true);
    expect(c.storage.sqlite.countEngramEvents() - mid).toBe(6);
  });

  test('a failing sink does not fail or undo the graph write', () => {
    const sink = c.storage.kuzu.eventSink;
    const warn = console.warn;
    const warnings: string[] = [];
    console.warn = (m: string) => warnings.push(String(m));
    try {
      c.storage.kuzu.eventSink = () => { throw new Error('disk full'); };
      const w0 = c.storage.kuzu.getEdgeWeight(ids[1], ids[2]) ?? 1;
      expect(() => c.storage.kuzu.strengthenEdge(ids[1], ids[2], 0.5)).not.toThrow();
      expect(c.storage.kuzu.getEdgeWeight(ids[1], ids[2])).toBeCloseTo(w0 + 0.5, 10);
      expect(warnings.some((w) => w.includes('disk full'))).toBe(true);
    } finally {
      c.storage.kuzu.eventSink = sink;
      console.warn = warn;
    }
  });

  test('replaying the log onto the same starting state reproduces the weights (applyEvent)', () => {
    // Snapshot the journaled edges' weights, then replay their events on a
    // scratch pair of nodes with no sink and compare one representative edge.
    const ev = events().filter((e) => e.payload.from === ids[0] && e.payload.to === ids[1]);
    const live = c.storage.kuzu.getEdgeWeight(ids[0], ids[1]);
    c.storage.kuzu.removeEdge(ids[0], ids[1]);
    const sink = c.storage.kuzu.eventSink;
    c.storage.kuzu.eventSink = null;
    try {
      const before = c.storage.sqlite.countEngramEvents();
      for (const e of ev) c.storage.kuzu.applyEvent(e);
      expect(c.storage.sqlite.countEngramEvents()).toBe(before); // replay journals nothing
    } finally {
      c.storage.kuzu.eventSink = sink;
    }
    expect(c.storage.kuzu.getEdgeWeight(ids[0], ids[1])).toBeCloseTo(live!, 10);
  });
});
