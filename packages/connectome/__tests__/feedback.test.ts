/**
 * Eligibility-trace + feedback API tests.
 *
 * Run with: bun test packages/connectome/__tests__/feedback.test.ts
 *
 * Covers:
 *   - retrieval bumps eligibility_trace to 1.0
 *   - effectiveTrace decays exponentially
 *   - feedback PASS strengthens activation + edges
 *   - feedback FAIL weakens activation + edges
 *   - critical-priority engrams exempt from feedback
 *   - decay_floor honored on feedback adjustments
 *   - decayEligibilityTraces persists decay
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome, effectiveTrace, type SourceProvenance } from '..';
import type { EmbeddingAdapter } from '../storage/embedding';

const SOURCE: SourceProvenance = {
  kind: 'agent',
  ref: 'phase-5-feedback-test',
  time: 1_700_000_000_000,
  method: 'bun-test',
};

class MockEmbeddingAdapter implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock';
  async embed(text: string): Promise<Float32Array> {
    return MockEmbeddingAdapter.deriveVector(text);
  }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return texts.map(MockEmbeddingAdapter.deriveVector);
  }
  static deriveVector(text: string): Float32Array {
    const seed = text.slice(0, 32);
    const v = new Float32Array(1024);
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
    for (let i = 0; i < 1024; i++) {
      h = (h * 1664525 + 1013904223) >>> 0;
      v[i] = ((h % 2000) - 1000) / 1000;
    }
    return v;
  }
}

let dir: string;
let connectome: Connectome;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'connectome-feedback-test-'));
  connectome = new Connectome({
    sqlite: { path: ':memory:' },
    kuzu: { path: join(dir, 'kuzu') },
    embeddingAdapterOverride: new MockEmbeddingAdapter(),
    embeddingMode: 'eager',
  });
  connectome.init();
});

afterAll(async () => {
  await connectome.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Eligibility traces', () => {
  test('retrieval bumps eligibility_trace to 1.0', async () => {
    const r = await connectome.semantic.add({
      subject: 'eligibility-test',
      predicate: 'p',
      object: 'unique-eligibility-test-marker',
      subtype: 'general',
      source_provenance: SOURCE,
      base: { activation_strength: 0.5 },
    });
    const before = (await connectome.storage.getEngram(r.id))!;
    expect(before.eligibility_trace).toBe(0);
    await connectome.retrieve({ text: 'unique-eligibility-test-marker', session_id: 'elig-1' });
    const after = (await connectome.storage.getEngram(r.id))!;
    expect(after.eligibility_trace).toBe(1.0);
  });

  test('effectiveTrace decays exponentially per half-life', () => {
    const fake = {
      id: 'x',
      type: 'semantic' as const,
      created_at: 0,
      updated_at: 0,
      last_accessed: 0,
      group_id: 'g',
      activation_strength: 1,
      retrieval_count: 0,
      content_confidence: 1,
      source_confidence: 1,
      uncertainty: 0,
      source_provenance: SOURCE,
      priority: 'normal' as const,
      salience_score: 0.5,
      eligibility_trace: 1.0,
      content: { subtype: 'general' as const, subject: 'a', predicate: 'b', object: 'c', valid_from: 0, assertion_confidence: 1, sources: [] },
    };
    const halfLifeMs = 5 * 60 * 1000;
    expect(effectiveTrace(fake, { traceHalfLifeMs: halfLifeMs }, 0)).toBeCloseTo(1.0, 5);
    expect(effectiveTrace(fake, { traceHalfLifeMs: halfLifeMs }, halfLifeMs)).toBeCloseTo(0.5, 5);
    expect(effectiveTrace(fake, { traceHalfLifeMs: halfLifeMs }, halfLifeMs * 2)).toBeCloseTo(0.25, 5);
  });

  test('decayEligibilityTraces persists decay across ALL engrams with trace > 0', async () => {
    // Force one engram to have a non-zero trace
    const r = await connectome.semantic.add({
      subject: 'decay-traces-test',
      predicate: 'p',
      object: 'oo',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    connectome.storage.sqlite.db
      .prepare('UPDATE engrams SET eligibility_trace = 1.0, last_accessed = $t WHERE id = $id')
      .run({ $t: 0, $id: r.id });
    const result = connectome.decayTraces({ traceHalfLifeMs: 1000, now: 5000 });
    expect(result.scanned).toBeGreaterThan(0);
    expect(result.decayed).toBeGreaterThan(0);
    const after = (await connectome.storage.getEngram(r.id))!;
    // 5 half-lives of decay → ≈ 1/32 ≈ 0.031 (but threshold zeros out below 1e-6)
    expect(after.eligibility_trace).toBeLessThan(0.05);
  });
});

describe('Feedback API', () => {
  test('PASS feedback strengthens activation + edges between Semantic pairs', async () => {
    const a = await connectome.semantic.add({
      subject: 'fb-PASS-A',
      predicate: 'p',
      object: 'fb-PASS-shared-marker',
      subtype: 'general',
      source_provenance: SOURCE,
      base: { activation_strength: 0.4 },
    });
    const b = await connectome.semantic.add({
      subject: 'fb-PASS-B',
      predicate: 'p',
      object: 'fb-PASS-shared-marker',
      subtype: 'general',
      source_provenance: SOURCE,
      base: { activation_strength: 0.4 },
    });
    await connectome.retrieve({ text: 'fb-PASS-shared-marker', session_id: 'fb-pass' });
    const beforeWeight = connectome.storage.kuzu.getEdgeWeight(a.id, b.id);
    const result = connectome.feedback('pass', undefined, { delta: 0.3, edgeDelta: 0.2 });
    expect(result.adjusted.length).toBeGreaterThanOrEqual(2);
    const after = (await connectome.storage.getEngram(a.id))!;
    expect(after.activation_strength).toBeGreaterThan(0.4);
    const afterWeight = connectome.storage.kuzu.getEdgeWeight(a.id, b.id);
    if (beforeWeight !== null) {
      expect(afterWeight).toBeGreaterThan(beforeWeight);
    } else {
      // beforeWeight may be null if no LTP edge existed yet — feedback creates it
      expect(afterWeight).not.toBeNull();
    }
  });

  test('FAIL feedback weakens activation + edges', async () => {
    const a = await connectome.semantic.add({
      subject: 'fb-FAIL-A',
      predicate: 'p',
      object: 'fb-FAIL-shared-marker',
      subtype: 'general',
      source_provenance: SOURCE,
      base: { activation_strength: 0.6 },
    });
    const b = await connectome.semantic.add({
      subject: 'fb-FAIL-B',
      predicate: 'p',
      object: 'fb-FAIL-shared-marker',
      subtype: 'general',
      source_provenance: SOURCE,
      base: { activation_strength: 0.6 },
    });
    // Pre-strengthen the edge
    connectome.storage.kuzu.strengthenEdge(a.id, b.id, 0.5);
    connectome.storage.kuzu.strengthenEdge(b.id, a.id, 0.5);
    await connectome.retrieve({ text: 'fb-FAIL-shared-marker', session_id: 'fb-fail' });
    const beforeA = (await connectome.storage.getEngram(a.id))!.activation_strength;
    const beforeWeight = connectome.storage.kuzu.getEdgeWeight(a.id, b.id)!;
    const result = connectome.feedback('fail', undefined, { delta: 0.2, edgeDelta: 0.2 });
    expect(result.adjusted.length).toBeGreaterThan(0);
    const afterA = (await connectome.storage.getEngram(a.id))!.activation_strength;
    expect(afterA).toBeLessThan(beforeA);
    const afterWeight = connectome.storage.kuzu.getEdgeWeight(a.id, b.id)!;
    expect(afterWeight).toBeLessThan(beforeWeight);
  });

  test('feedback with explicit engram_refs adjusts only those engrams', async () => {
    const a = await connectome.semantic.add({
      subject: 'fb-explicit-A',
      predicate: 'p',
      object: 'distinct-A',
      subtype: 'general',
      source_provenance: SOURCE,
      base: { activation_strength: 0.4 },
    });
    const b = await connectome.semantic.add({
      subject: 'fb-explicit-B',
      predicate: 'p',
      object: 'distinct-B',
      subtype: 'general',
      source_provenance: SOURCE,
      base: { activation_strength: 0.4 },
    });
    // Manually set traces (no retrieve to keep it deterministic)
    connectome.storage.sqlite.db
      .prepare('UPDATE engrams SET eligibility_trace = 1.0 WHERE id IN ($a, $b)')
      .run({ $a: a.id, $b: b.id });
    const beforeA = (await connectome.storage.getEngram(a.id))!.activation_strength;
    const beforeB = (await connectome.storage.getEngram(b.id))!.activation_strength;
    // Explicit refs: only A
    const result = connectome.feedback('pass', [a.id], { delta: 0.3 });
    expect(result.adjusted.length).toBe(1);
    expect(result.adjusted[0].id).toBe(a.id);
    const afterA = (await connectome.storage.getEngram(a.id))!.activation_strength;
    const afterB = (await connectome.storage.getEngram(b.id))!.activation_strength;
    expect(afterA).toBeGreaterThan(beforeA);
    expect(afterB).toBe(beforeB);
  });

  test('priority=critical engrams are exempt from feedback adjustments', async () => {
    const r = await connectome.semantic.add({
      subject: 'critical-fb',
      predicate: 'p',
      object: 'never-adjusted',
      subtype: 'general',
      source_provenance: SOURCE,
      base: { priority: 'critical', activation_strength: 0.5 },
    });
    connectome.storage.sqlite.db
      .prepare('UPDATE engrams SET eligibility_trace = 1.0 WHERE id = $id')
      .run({ $id: r.id });
    connectome.feedback('fail', [r.id], { delta: 0.5 });
    const after = (await connectome.storage.getEngram(r.id))!;
    expect(after.activation_strength).toBe(0.5);
  });

  test('feedback honors decay_floor on FAIL', async () => {
    const r = await connectome.semantic.add({
      subject: 'floor-fb',
      predicate: 'p',
      object: 'asymptote-test',
      subtype: 'general',
      source_provenance: SOURCE,
      base: { decay_floor: 0.4, activation_strength: 0.5 },
    });
    connectome.storage.sqlite.db
      .prepare('UPDATE engrams SET eligibility_trace = 1.0 WHERE id = $id')
      .run({ $id: r.id });
    connectome.feedback('fail', [r.id], { delta: 1.0 });
    const after = (await connectome.storage.getEngram(r.id))!;
    expect(after.activation_strength).toBeGreaterThanOrEqual(0.4);
  });
});
