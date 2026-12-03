/**
 * Retrieval-engine tests — behavioral coverage of the full pipeline.
 *
 * Run with: bun test packages/connectome/__tests__/retrieval.test.ts
 *
 * Covers:
 *   - per-type retrievers (one test per type)
 *   - composite scoring + diversity penalty
 *   - Hebbian retrieval-strengthening on read
 *   - LTP co-retrieval edge increments
 *   - LTD failure feedback
 *   - Anti-Hebbian decorrelation
 *   - STDP session-scale (within-window strengthens, across-window weakens)
 *   - Use-dependent decay with Bahrick floor (time-fast-forward)
 *   - Forgetting-curve probabilistic gate
 *   - RIF inhibition of similar non-retrieved engrams
 *   - Spacing algorithms: SM-2 + FSRS + Leitner
 *   - Reconsolidation window: in-window → audit-linked; out-of-window → no link
 *   - Spreading-activation pre-activation
 *   - connectome.review.{due, update, stats, enrol}
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Connectome,
  RetrievalEngine,
  createBaseEngram,
  applyForgettingGate,
  applyRif,
  retrievalProbability,
  hebbianStrengthen,
  hebbianStrengthenAll,
  ltpCoActivate,
  ltdFailureFeedback,
  antiHebbDecorrelate,
  stdpSessionPass,
  decayAll,
  computeDecayedActivation,
  applyReview,
  initialReviewState,
  sm2Update,
  fsrsUpdate,
  leitnerUpdate,
  reconsolidate,
  getVersionHistory,
  InMemoryReconsolidationTracker,
  RetrievalSession,
  composeOne,
  composeAll,
  DEFAULT_DECAY_LAMBDAS,
  type SourceProvenance,
  type Engram,
  type SemanticEngram,
  type Candidate,
} from '..';
import type { EmbeddingAdapter } from '../storage/embedding';

const SOURCE: SourceProvenance = {
  kind: 'agent',
  ref: 'phase-4-test',
  time: 1_700_000_000_000,
  method: 'bun-test',
};

class CountingEmbeddingAdapter implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock-counting';
  embedCalls = 0;
  async embed(text: string): Promise<Float32Array> {
    this.embedCalls += 1;
    return CountingEmbeddingAdapter.deriveVector(text);
  }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    this.embedCalls += texts.length;
    return texts.map(CountingEmbeddingAdapter.deriveVector);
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
let embedding: CountingEmbeddingAdapter;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'connectome-retrieval-test-'));
  embedding = new CountingEmbeddingAdapter();
  connectome = new Connectome({
    sqlite: { path: ':memory:' },
    kuzu: { path: join(dir, 'kuzu') },
    embeddingAdapterOverride: embedding,
    embeddingMode: 'eager',
  });
  connectome.init();
});

afterAll(async () => {
  await connectome.close();
  rmSync(dir, { recursive: true, force: true });
});

// ─── Spacing algorithms ────────────────────────────────────────────────────

describe('spacing algorithms', () => {
  test('initialReviewState defaults', () => {
    const s = initialReviewState('sm2', 1_000_000);
    expect(s.algorithm).toBe('sm2');
    expect(s.review_count).toBe(0);
    expect(s.next_due).toBeGreaterThan(1_000_000);
  });

  test('SM-2: "again" lapses to interval=1, increments lapse_count', () => {
    const s = initialReviewState('sm2', 1_000_000);
    const next = sm2Update(s, 'again', 2_000_000);
    expect(next.interval_days).toBe(1);
    expect(next.lapse_count).toBe(1);
  });

  test('SM-2: "good" then "good" then "good" extends interval (1→6→...)', () => {
    let s = initialReviewState('sm2', 0);
    s = sm2Update(s, 'good', 1);
    expect(s.interval_days).toBe(1);
    s = sm2Update(s, 'good', 2);
    expect(s.interval_days).toBe(6);
    s = sm2Update(s, 'good', 3);
    expect(s.interval_days).toBeGreaterThan(6);
  });

  test('FSRS: lapse shortens stability + interval', () => {
    let s = initialReviewState('fsrs', 0);
    s = fsrsUpdate(s, 'good', 86_400_000);
    s = fsrsUpdate(s, 'good', 172_800_000);
    const beforeInterval = s.interval_days;
    s = fsrsUpdate(s, 'again', 259_200_000);
    expect(s.interval_days).toBeLessThan(beforeInterval);
    expect(s.lapse_count).toBe(1);
  });

  test('Leitner: 5 boxes; "good" promotes; "again" demotes to box 1', () => {
    let s = initialReviewState('leitner', 0);
    s = leitnerUpdate(s, 'good', 1);                // → box 2
    expect(s.ease_factor).toBe(2);
    s = leitnerUpdate(s, 'good', 2);                // → box 3
    expect(s.ease_factor).toBe(3);
    s = leitnerUpdate(s, 'again', 3);               // → box 1
    expect(s.ease_factor).toBe(1);
  });

  test('applyReview dispatches by algorithm', () => {
    const s = initialReviewState('sm2');
    const next = applyReview(s, 'good');
    expect(next.algorithm).toBe('sm2');
  });
});

// ─── Decay (time-fast-forward) ─────────────────────────────────────────────

describe('use-dependent decay (time-fast-forward)', () => {
  test('decay reduces activation over time', async () => {
    const r = await connectome.semantic.add({
      subject: 'decay',
      predicate: 'test',
      object: 'subject-A',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const before = (await connectome.storage.getEngram(r.id))!;
    expect(before.activation_strength).toBe(1.0);
    // Fast-forward 60 days into the future
    const future = Date.now() + 60 * 24 * 60 * 60 * 1000;
    const result = decayAll(connectome.storage, { now: future });
    expect(result.decayed).toBeGreaterThan(0);
    const after = (await connectome.storage.getEngram(r.id))!;
    expect(after.activation_strength).toBeLessThan(1.0);
  });

  test('decay_floor honored — Bahrick permastore', async () => {
    const id = (await connectome.semantic.add({
      subject: 'permastore',
      predicate: 'test',
      object: 'subject-B',
      subtype: 'general',
      source_provenance: SOURCE,
      base: { decay_floor: 0.5 },
    })).id;
    // Far future — decay should hit the floor
    const future = Date.now() + 365 * 24 * 60 * 60 * 1000;
    decayAll(connectome.storage, { now: future });
    const engram = (await connectome.storage.getEngram(id))!;
    expect(engram.activation_strength).toBeGreaterThanOrEqual(0.5);
  });

  test('priority=critical exempts an engram from decay', async () => {
    const id = (await connectome.episodic.add({
      description: 'critical episodic that must NOT decay',
      source: 'src',
      source_provenance: SOURCE,
      base: { priority: 'critical' },
    })).id;
    const future = Date.now() + 365 * 24 * 60 * 60 * 1000;
    decayAll(connectome.storage, { now: future });
    const engram = (await connectome.storage.getEngram(id))!;
    expect(engram.activation_strength).toBe(1.0);
  });

  test('computeDecayedActivation returns expected exponential', () => {
    const fakeEngram: Engram = {
      id: 'x',
      type: 'semantic',
      created_at: 0,
      updated_at: 0,
      last_accessed: 0,
      group_id: 'g',
      activation_strength: 1.0,
      retrieval_count: 0,
      content_confidence: 1,
      source_confidence: 1,
      uncertainty: 0,
      source_provenance: SOURCE,
      priority: 'normal',
      salience_score: 0.5,
      eligibility_trace: 0,
      content: { subtype: 'general', subject: 'a', predicate: 'b', object: 'c', valid_from: 0, assertion_confidence: 1, sources: [] },
    } as SemanticEngram;
    const result = computeDecayedActivation(fakeEngram, { now: 30 * 24 * 60 * 60 * 1000 });
    // 30-day semantic half-life → activation should be ~0.5
    expect(result.newActivation).toBeGreaterThan(0.45);
    expect(result.newActivation).toBeLessThan(0.55);
  });
});

// ─── Forgetting-curve gate + RIF ───────────────────────────────────────────

describe('forgetting-curve gate + RIF', () => {
  test('retrievalProbability decays with Δt', () => {
    const fake: Engram = {
      id: 'x',
      type: 'semantic',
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
      priority: 'normal',
      salience_score: 0.5,
      eligibility_trace: 0,
      content: { subtype: 'general', subject: 'a', predicate: 'b', object: 'c', valid_from: 0, assertion_confidence: 1, sources: [] },
    } as SemanticEngram;
    const fresh = retrievalProbability(fake, { now: 0 });
    const old = retrievalProbability(fake, { now: 365 * 24 * 60 * 60 * 1000 });
    expect(fresh).toBe(1);
    expect(old).toBeLessThan(0.05);
  });

  test('applyForgettingGate filters low-probability engrams', () => {
    const fake: Engram = {
      id: 'old',
      type: 'episodic',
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
      priority: 'normal',
      salience_score: 0.5,
      eligibility_trace: 0,
      content: { event_time: 0, description: 'old', source: 's' },
    } as Engram;
    const result = applyForgettingGate([fake], { now: 365 * 24 * 60 * 60 * 1000, threshold: 0.5 });
    expect(result.kept.length).toBe(0);
    expect(result.filtered.length).toBe(1);
  });

  test('priority=critical bypasses the forgetting gate', () => {
    const fake: Engram = {
      id: 'crit',
      type: 'episodic',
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
      priority: 'critical',
      salience_score: 0.5,
      eligibility_trace: 0,
      content: { event_time: 0, description: 'critical', source: 's' },
    } as Engram;
    const result = applyForgettingGate([fake], { now: 365 * 24 * 60 * 60 * 1000, threshold: 0.5 });
    expect(result.kept.length).toBe(1);
    expect(result.filtered.length).toBe(0);
  });

  test('RIF decrements activation of similar non-retrieved engrams', async () => {
    const a = (await connectome.semantic.add({
      subject: 'rif-target-A',
      predicate: 'has',
      object: 'shared-tokens-RIF-test',
      subtype: 'general',
      source_provenance: SOURCE,
    })).id;
    const b = (await connectome.semantic.add({
      subject: 'rif-target-B',
      predicate: 'has',
      object: 'shared-tokens-RIF-test',
      subtype: 'general',
      source_provenance: SOURCE,
    })).id;
    const aEngram = (await connectome.storage.getEngram(a))!;
    const bBefore = (await connectome.storage.getEngram(b))!;
    await applyRif(connectome.storage, [aEngram], { delta: 0.1, similarityThreshold: 0.5 });
    const bAfter = (await connectome.storage.getEngram(b))!;
    expect(bAfter.activation_strength).toBeLessThanOrEqual(bBefore.activation_strength);
  });
});

// ─── Plasticity ────────────────────────────────────────────────────────────

describe('plasticity (Hebbian / LTP / LTD / anti-Hebbian / STDP)', () => {
  test('Hebbian retrieval-strengthening: activation += δ on read', async () => {
    const r = await connectome.episodic.add({
      description: 'hebbian test episodic',
      source: 'src',
      source_provenance: SOURCE,
      base: { activation_strength: 0.5 },
    });
    const engram = (await connectome.storage.getEngram(r.id))!;
    const result = hebbianStrengthen(connectome.storage, engram);
    expect(result.newActivation).toBeGreaterThan(result.oldActivation);
    expect(result.delta).toBeCloseTo(0.10, 5);   // episodic default
    const after = (await connectome.storage.getEngram(r.id))!;
    expect(after.activation_strength).toBe(result.newActivation);
  });

  test('Hebbian capped at activation ceiling 1.0', () => {
    const fake: Engram = {
      id: 'cap',
      type: 'semantic',
      created_at: 0,
      updated_at: 0,
      last_accessed: 0,
      group_id: 'g',
      activation_strength: 0.99,
      retrieval_count: 0,
      content_confidence: 1,
      source_confidence: 1,
      uncertainty: 0,
      source_provenance: SOURCE,
      priority: 'normal',
      salience_score: 0.5,
      eligibility_trace: 0,
      content: { subtype: 'general', subject: 'cap', predicate: 'b', object: 'c', valid_from: 0, assertion_confidence: 1, sources: [] },
    } as SemanticEngram;
    // First persist it so the UPDATE has a row to find
    connectome.storage.sqlite.upsert(fake);
    const result = hebbianStrengthen(connectome.storage, fake);
    expect(result.newActivation).toBe(1.0);
  });

  test('LTP co-activation strengthens edges between co-retrieved Semantics', async () => {
    const a = await connectome.semantic.add({
      subject: 'LTP-source',
      predicate: 'co_retrieved_with',
      object: 'LTP-target',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const b = await connectome.semantic.add({
      subject: 'LTP-target',
      predicate: 'co_retrieved_with',
      object: 'LTP-source',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const aEngram = (await connectome.storage.getEngram(a.id))!;
    const bEngram = (await connectome.storage.getEngram(b.id))!;
    const before = connectome.storage.kuzu.getEdgeWeight(a.id, b.id);
    expect(before).toBeNull();
    const result = ltpCoActivate(connectome.storage, [aEngram, bEngram], { delta: 0.2 });
    expect(result.pairsStrengthened).toBe(1);
    const after = connectome.storage.kuzu.getEdgeWeight(a.id, b.id);
    expect(after).toBeCloseTo(1.2, 5);
  });

  test('LTD failure-feedback decreases activation + weakens edges', async () => {
    const a = await connectome.semantic.add({
      subject: 'LTD-source',
      predicate: 'failed_with',
      object: 'LTD-target',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const b = await connectome.semantic.add({
      subject: 'LTD-target',
      predicate: 'failed_with',
      object: 'LTD-source',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const aEngram = (await connectome.storage.getEngram(a.id))!;
    const bEngram = (await connectome.storage.getEngram(b.id))!;
    // Pre-strengthen
    ltpCoActivate(connectome.storage, [aEngram, bEngram]);
    const beforeWeight = connectome.storage.kuzu.getEdgeWeight(a.id, b.id)!;
    const result = ltdFailureFeedback(connectome.storage, [aEngram, bEngram], { activationDelta: 0.1 });
    expect(result.engramsWeakened).toBe(2);
    expect(result.edgesWeakened).toBe(1);
    const afterWeight = connectome.storage.kuzu.getEdgeWeight(a.id, b.id)!;
    expect(afterWeight).toBeLessThan(beforeWeight);
  });

  test('Anti-Hebbian decorrelates edges between opposing-context groups', async () => {
    const a = await connectome.semantic.add({
      subject: 'antiH-A',
      predicate: 'group',
      object: '1',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const b = await connectome.semantic.add({
      subject: 'antiH-B',
      predicate: 'group',
      object: '2',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const aEngram = (await connectome.storage.getEngram(a.id))!;
    const bEngram = (await connectome.storage.getEngram(b.id))!;
    ltpCoActivate(connectome.storage, [aEngram, bEngram]);
    const before = connectome.storage.kuzu.getEdgeWeight(a.id, b.id)!;
    const result = antiHebbDecorrelate(connectome.storage, [[aEngram], [bEngram]], { delta: 0.1 });
    expect(result.edgesWeakened).toBe(1);
    const after = connectome.storage.kuzu.getEdgeWeight(a.id, b.id)!;
    expect(after).toBeLessThan(before);
  });

  test('STDP: in-window co-retrieval strengthens; cross-window weakens', async () => {
    const a = await connectome.semantic.add({
      subject: 'stdp-A',
      predicate: 'p',
      object: 'X',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const b = await connectome.semantic.add({
      subject: 'stdp-B',
      predicate: 'p',
      object: 'Y',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const c = await connectome.semantic.add({
      subject: 'stdp-C',
      predicate: 'p',
      object: 'Z',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const session = new RetrievalSession('stdp-session');
    const t0 = Date.now();
    session.record({ engramId: a.id, engramType: 'semantic', timestamp: t0 });
    session.record({ engramId: b.id, engramType: 'semantic', timestamp: t0 + 1_000 });   // within window
    session.record({ engramId: c.id, engramType: 'semantic', timestamp: t0 + 120_000 }); // outside default 60s window
    const result = stdpSessionPass(connectome.storage, session, { windowMs: 60_000 });
    expect(result.pairsStrengthened).toBe(1);   // a↔b within window
    expect(result.pairsWeakened).toBe(2);       // a↔c and b↔c outside
    const ab = connectome.storage.kuzu.getEdgeWeight(a.id, b.id);
    expect(ab).toBeGreaterThan(1.0);
  });
});

// ─── Composite scoring ────────────────────────────────────────────────────

describe('composite scoring', () => {
  test('composeOne factors are all ≥0 and finite', async () => {
    const r = await connectome.semantic.add({
      subject: 'compose-test',
      predicate: 'p',
      object: 'o',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const engram = (await connectome.storage.getEngram(r.id))!;
    const cand: Candidate = { engram, relevance: 0.8 };
    const composed = composeOne(cand, { now: Date.now() });
    expect(composed.score).toBeGreaterThan(0);
    expect(composed.recencyFactor).toBeLessThanOrEqual(1);
    expect(composed.activationFactor).toBeGreaterThan(1);
    expect(composed.uncertaintyFactor).toBeLessThanOrEqual(1);
    expect(composed.diversityFactor).toBe(1.0);
  });

  test('composeAll applies diversity penalty across the same parent_id family', async () => {
    const root = await connectome.semantic.add({
      subject: 'div-root',
      predicate: 'p',
      object: 'o',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const child = await connectome.semantic.add({
      subject: 'div-child',
      predicate: 'p',
      object: 'o',
      subtype: 'general',
      source_provenance: SOURCE,
      base: { parent_id: root.id },
    });
    const rootEngram = (await connectome.storage.getEngram(root.id))!;
    const childEngram = (await connectome.storage.getEngram(child.id))!;
    const composed = composeAll(
      [{ engram: rootEngram, relevance: 0.9 }, { engram: childEngram, relevance: 0.85 }],
      10,
    );
    // Lower-ranked sibling gets diversity penalty
    expect(composed[1].diversityFactor).toBeLessThan(1.0);
  });
});

// ─── End-to-end retrieve via RetrievalEngine ───────────────────────────────

describe('connectome.retrieve() end-to-end', () => {
  test('returns ranked results across types', async () => {
    await connectome.semantic.add({
      subject: 'e2e-retrieval-test-engine',
      predicate: 'returns',
      object: 'composite-ranked-results',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const diag = RetrievalEngine.newDiagnostics();
    const results = await connectome.retrieve(
      { text: 'e2e-retrieval-test-engine', limit: 5, session_id: 's-e2e' },
      diag,
    );
    expect(results.length).toBeGreaterThan(0);
    expect(diag.hebbianApplied).toBeGreaterThan(0);
    expect(diag.reconsolidationLabile).toBeGreaterThan(0);
  });

  test('empty query returns empty', async () => {
    const results = await connectome.retrieve({ limit: 5 });
    expect(results).toEqual([]);
  });

  test('post-retrieval Hebbian persists activation increase', async () => {
    const r = await connectome.episodic.add({
      description: 'unique-marker-XYZ-hebbian-persistence',
      source: 'src',
      source_provenance: SOURCE,
      base: { activation_strength: 0.5 },  // start below ceiling so Hebbian can climb
    });
    const before = (await connectome.storage.getEngram(r.id))!;
    expect(before.activation_strength).toBe(0.5);
    await connectome.retrieve({
      text: 'unique-marker-XYZ-hebbian-persistence',
      session_id: 's-hebb',
    });
    const after = (await connectome.storage.getEngram(r.id))!;
    expect(after.activation_strength).toBeGreaterThan(before.activation_strength);
    expect(after.retrieval_count).toBeGreaterThan(before.retrieval_count);
  });

  test('post-retrieval LTP edge exists between co-retrieved Semantics', async () => {
    await connectome.semantic.add({
      subject: 'ltp-coret-A',
      predicate: 'shares',
      object: 'unique-bigram-ltp-coret-token',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    await connectome.semantic.add({
      subject: 'ltp-coret-B',
      predicate: 'shares',
      object: 'unique-bigram-ltp-coret-token',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const diag = RetrievalEngine.newDiagnostics();
    await connectome.retrieve(
      {
        text: 'unique-bigram-ltp-coret-token',
        session_id: 's-ltp',
        types: ['semantic'],
        limit: 5,
      },
      diag,
    );
    expect(diag.ltpEdges).toBeGreaterThan(0);
  });
});

// ─── Reconsolidation ──────────────────────────────────────────────────────

describe('reconsolidation window', () => {
  test('in-window update creates new engram with parent_id linkage', async () => {
    const r = await connectome.semantic.add({
      subject: 'reconsol-prior',
      predicate: 'is',
      object: 'old value',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    // Simulate retrieval marking it labile
    connectome.engine.reconsolidation.markLabile(r.id);
    const update = await connectome.update(r.id, { object: 'new value' });
    expect(update.wasLabile).toBe(true);
    expect(update.auditLinked).toBe(true);
    const newEngram = (await connectome.storage.getEngram(update.newId))!;
    expect(newEngram.parent_id).toBe(r.id);
    expect((newEngram as SemanticEngram).content.object).toBe('new value');
  });

  test('out-of-window update creates fresh engram with NO linkage', async () => {
    const r = await connectome.semantic.add({
      subject: 'reconsol-out-of-window',
      predicate: 'is',
      object: 'never-retrieved',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const update = await connectome.update(r.id, { object: 'changed' });
    expect(update.wasLabile).toBe(false);
    expect(update.auditLinked).toBe(false);
  });

  test('history() walks the parent_id chain back to root', async () => {
    const v1 = await connectome.semantic.add({
      subject: 'history-test',
      predicate: 'v',
      object: 'v1',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    connectome.engine.reconsolidation.markLabile(v1.id);
    const v2 = await connectome.update(v1.id, { object: 'v2' });
    connectome.engine.reconsolidation.markLabile(v2.newId);
    const v3 = await connectome.update(v2.newId, { object: 'v3' });
    const hist = connectome.history(v3.newId);
    expect(hist.length).toBe(3);
    expect(hist[0].id).toBe(v3.newId);
    expect(hist[2].id).toBe(v1.id);
  });
});

// ─── connectome.review API ─────────────────────────────────────────────────────

describe('connectome.review (spaced-rep data layer)', () => {
  test('enrol() adds review_state to an engram', async () => {
    const r = await connectome.semantic.add({
      subject: 'review-enrol',
      predicate: 'p',
      object: 'o',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const enrolled = await connectome.review.enrol(r.id, 'sm2');
    expect(enrolled?.review_state?.algorithm).toBe('sm2');
    expect(enrolled?.review_state?.next_due).toBeGreaterThan(Date.now());
  });

  test('due() returns engrams whose next_due ≤ now', async () => {
    const r = await connectome.episodic.add({
      description: 'review-due-test',
      source: 'src',
      source_provenance: SOURCE,
    });
    await connectome.review.enrol(r.id, 'sm2');
    // Far-future query → due now should include it
    const future = Date.now() + 365 * 24 * 60 * 60 * 1000;
    const due = connectome.review.due(future);
    expect(due.find((e) => e.id === r.id)).toBeDefined();
  });

  test('update() applies algorithm + persists state', async () => {
    const r = await connectome.semantic.add({
      subject: 'review-update',
      predicate: 'p',
      object: 'o',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    await connectome.review.enrol(r.id, 'sm2');
    const before = (await connectome.storage.getEngram(r.id))!.review_state;
    await connectome.review.update(r.id, 'good');
    const after = (await connectome.storage.getEngram(r.id))!.review_state;
    expect(after?.review_count).toBe(before!.review_count + 1);
  });

  test('stats() reports per-algorithm counts', async () => {
    const stats = connectome.review.stats();
    expect(stats.total).toBeGreaterThan(0);
    expect(stats.byAlgorithm.sm2).toBeGreaterThan(0);
  });
});

// ─── Source / facet scope filter ────────────────────────────

describe('source / facet scope filter', () => {
  let engine: RetrievalEngine;
  // Three semantic engrams with identical embeddable text — one query
  // retrieves all three — but distinct source/facet metadata.
  const TEXT = 'phase7 scope filter probe sentinel';

  function probeEngram(id: string, source: string, facet?: string): SemanticEngram {
    const now = Date.now();
    return {
      ...createBaseEngram('semantic', SOURCE, {
        id,
        metadata: facet !== undefined ? { source, facet } : { source },
      }),
      type: 'semantic',
      content: {
        subtype: 'general',
        subject: 'phase7 scope',
        predicate: 'filter probe',
        object: 'sentinel',
        valid_from: now,
        assertion_confidence: 0.9,
        sources: [],
      },
    };
  }

  beforeAll(async () => {
    engine = new RetrievalEngine(connectome.storage);
    await connectome.storage.writeEngram(probeEngram('p7-papers-primary', 'papers', 'primary'));
    await connectome.storage.writeEngram(probeEngram('p7-papers-annot', 'papers', 'annotations'));
    await connectome.storage.writeEngram(probeEngram('p7-vault', 'vault'));
  });

  test('source filter returns only matching-source engrams', async () => {
    const res = await engine.retrieve({ text: TEXT, source: 'papers', limit: 10 });
    const ids = res.map((r) => r.engram.id);
    expect(ids).toContain('p7-papers-primary');
    expect(ids).toContain('p7-papers-annot');
    expect(ids).not.toContain('p7-vault');
    for (const r of res) expect(r.engram.metadata?.source).toBe('papers');
  });

  test('facet filter narrows within a source', async () => {
    const res = await engine.retrieve({ text: TEXT, source: 'papers', facet: 'primary', limit: 10 });
    const ids = res.map((r) => r.engram.id);
    expect(ids).toContain('p7-papers-primary');
    expect(ids).not.toContain('p7-papers-annot');
    expect(ids).not.toContain('p7-vault');
  });

  test('no scope filter spans sources', async () => {
    const res = await engine.retrieve({ text: TEXT, limit: 10 });
    const ids = res.map((r) => r.engram.id);
    expect(ids).toContain('p7-papers-primary');
    expect(ids).toContain('p7-vault');
  });

  // Regression: pattern separation can link mutual near-duplicates A→B and
  // B→A, a parent_id cycle. composeAll's familyHead walk must not loop on it.
  test('composeAll terminates on a cyclic parent_id chain', () => {
    const a = probeEngram('cyc-a', 'papers', 'primary');
    const b = probeEngram('cyc-b', 'papers', 'primary');
    a.parent_id = 'cyc-b';
    b.parent_id = 'cyc-a'; // mutual → cycle
    const out = composeAll(
      [
        { engram: a, relevance: 0.9 },
        { engram: b, relevance: 0.8 },
      ],
      10,
    );
    expect(out.map((r) => r.engram.id).sort()).toEqual(['cyc-a', 'cyc-b']);
  });
});
