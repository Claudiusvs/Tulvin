/**
 * Unit tests for the SOFT forgetting penalty + the semantic decay_floor
 * default (defuse the time-only forgetting gate).
 *
 * These cover PURE functions only — no live store, no Ollama, no Kuzu, no
 * sqlite-vec. They are fully deterministic given their inputs, so they run
 * standalone:
 *
 *   bun test packages/connectome/__tests__/forgetting_soft.test.ts
 */

import { describe, expect, test } from 'bun:test';
import {
  softForgettingPenalty,
  computeSoftForgettingPenalties,
  retrievalProbability,
  applyForgettingGate,
  DEFAULT_FORGETTING_THRESHOLD,
  DEFAULT_SOFT_FORGETTING_FLOOR,
} from '../retrieval/forgetting';
import {
  createBaseEngram,
  SEMANTIC_DEFAULT_DECAY_FLOOR,
  type Engram,
  type SemanticEngram,
  type SourceProvenance,
} from '../types';

const SOURCE: SourceProvenance = {
  kind: 'agent',
  ref: 'test',
  time: 0,
  method: 'unit-test',
};

/** Build a minimal engram of the given type for gate/penalty math. */
function makeEngram(overrides: Partial<Engram> & { type: Engram['type'] }): Engram {
  return {
    id: overrides.id ?? 'e',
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
    content: { event_time: 0, description: 'x', source: 's' },
    ...overrides,
  } as Engram;
}

// ─── softForgettingPenalty (pure) ─────────────────────────────────────────────

describe('softForgettingPenalty', () => {
  test('p at/above threshold ⇒ no penalty (1.0)', () => {
    expect(softForgettingPenalty(1.0)).toBe(1.0);
    expect(softForgettingPenalty(0.5)).toBe(1.0);
    expect(softForgettingPenalty(DEFAULT_FORGETTING_THRESHOLD)).toBe(1.0);
    expect(softForgettingPenalty(DEFAULT_FORGETTING_THRESHOLD + 1e-9)).toBe(1.0);
  });

  test('p = 0 ⇒ floor penalty (never 0 — engram is demoted, not deleted)', () => {
    expect(softForgettingPenalty(0)).toBe(DEFAULT_SOFT_FORGETTING_FLOOR);
    expect(softForgettingPenalty(0)).toBeGreaterThan(0);
  });

  test('sub-threshold penalty ramps linearly between floor and 1.0', () => {
    // halfway through the [0, threshold) band → halfway between floor and 1.0
    const half = softForgettingPenalty(DEFAULT_FORGETTING_THRESHOLD / 2);
    const expected = DEFAULT_SOFT_FORGETTING_FLOOR + (1 - DEFAULT_SOFT_FORGETTING_FLOOR) * 0.5;
    expect(half).toBeCloseTo(expected, 10);
  });

  test('monotonic non-decreasing in p (lower probability ⇒ harsher penalty)', () => {
    let prev = -Infinity;
    for (let p = 0; p <= 0.12; p += 0.005) {
      const m = softForgettingPenalty(p);
      expect(m).toBeGreaterThanOrEqual(prev);
      prev = m;
    }
  });

  test('multiplier is always within [floor, 1]', () => {
    for (let p = -0.5; p <= 1.5; p += 0.05) {
      const m = softForgettingPenalty(p);
      expect(m).toBeGreaterThanOrEqual(DEFAULT_SOFT_FORGETTING_FLOOR);
      expect(m).toBeLessThanOrEqual(1);
    }
  });

  test('honours custom floor + threshold', () => {
    expect(softForgettingPenalty(0, { floor: 0.5, threshold: 0.2 })).toBe(0.5);
    expect(softForgettingPenalty(0.2, { floor: 0.5, threshold: 0.2 })).toBe(1.0);
    // midpoint of [0,0.2) with floor 0.5 → 0.75
    expect(softForgettingPenalty(0.1, { floor: 0.5, threshold: 0.2 })).toBeCloseTo(0.75, 10);
  });

  test('degenerate inputs are total (NaN/Inf ⇒ no penalty; threshold 0 ⇒ no penalty)', () => {
    expect(softForgettingPenalty(Number.NaN)).toBe(1.0);
    expect(softForgettingPenalty(Number.POSITIVE_INFINITY)).toBe(1.0);
    expect(softForgettingPenalty(0, { threshold: 0 })).toBe(1.0);
  });

  test('a strongly-relevant stale engram can still out-rank a fresh weak one', () => {
    // Stale engram: probability 0 → worst-case penalty (floor). Fresh: penalty 1.
    const staleRelevance = 0.95;
    const freshRelevance = 0.10;
    const staleScore = staleRelevance * softForgettingPenalty(0);      // 0.95 × 0.2 = 0.19
    const freshScore = freshRelevance * softForgettingPenalty(1.0);    // 0.10 × 1.0 = 0.10
    // The hard gate would have DROPPED the stale engram entirely (score 0).
    // Soft mode keeps it and it still wins on relevance.
    expect(staleScore).toBeGreaterThan(freshScore);
  });
});

// ─── computeSoftForgettingPenalties (pure) ────────────────────────────────────

describe('computeSoftForgettingPenalties', () => {
  const YEAR = 365 * 24 * 60 * 60 * 1000;

  test('only sub-threshold non-critical engrams get a penalty entry', () => {
    const fresh = makeEngram({ id: 'fresh', type: 'episodic', last_accessed: YEAR });
    const stale = makeEngram({ id: 'stale', type: 'episodic', last_accessed: 0 });
    const penalties = computeSoftForgettingPenalties([fresh, stale], { now: YEAR });
    // fresh (just accessed) is well above threshold → no entry
    expect(penalties.has('fresh')).toBe(false);
    // stale (a full year unaccessed, 7-day half-life) is far below → penalised
    expect(penalties.has('stale')).toBe(true);
    expect(penalties.get('stale')!).toBeGreaterThanOrEqual(DEFAULT_SOFT_FORGETTING_FLOOR);
    expect(penalties.get('stale')!).toBeLessThan(1);
  });

  test('priority=critical is never penalised (matches hard-gate exemption)', () => {
    const crit = makeEngram({
      id: 'crit',
      type: 'episodic',
      last_accessed: 0,
      priority: 'critical',
    });
    const penalties = computeSoftForgettingPenalties([crit], { now: YEAR });
    expect(penalties.has('crit')).toBe(false);
  });

  test('keeps every candidate the hard gate would have DROPPED', () => {
    // Same input the hard gate filters to empty → soft mode keeps it (penalised).
    const stale = makeEngram({ id: 'stale', type: 'episodic', last_accessed: 0 });
    const hard = applyForgettingGate([stale], { now: YEAR, threshold: 0.5 });
    expect(hard.kept.length).toBe(0); // hard gate drops it

    const penalties = computeSoftForgettingPenalties([stale], { now: YEAR, threshold: 0.5 });
    expect(penalties.has('stale')).toBe(true); // soft mode keeps + demotes it
  });

  test('empty input ⇒ empty map', () => {
    expect(computeSoftForgettingPenalties([], { now: YEAR }).size).toBe(0);
  });
});

// ─── Semantic decay_floor default (Bahrick permastore, write path) ────────────

describe('semantic decay_floor default', () => {
  test('semantic engrams created via the factory default to the permastore floor', () => {
    const base = createBaseEngram('semantic', SOURCE);
    expect(base.decay_floor).toBe(SEMANTIC_DEFAULT_DECAY_FLOOR);
  });

  test('the default floor sits ABOVE the gate threshold (cannot be gated out)', () => {
    expect(SEMANTIC_DEFAULT_DECAY_FLOOR).toBeGreaterThan(DEFAULT_FORGETTING_THRESHOLD);
  });

  test('non-semantic engrams keep an undefined floor (full decay possible)', () => {
    for (const t of ['episodic', 'episodic_group', 'implicit', 'working', 'prospective'] as const) {
      expect(createBaseEngram(t, SOURCE).decay_floor).toBeUndefined();
    }
  });

  test('an explicit decay_floor (including 0) overrides the default', () => {
    expect(createBaseEngram('semantic', SOURCE, { decay_floor: 0 }).decay_floor).toBe(0);
    expect(createBaseEngram('semantic', SOURCE, { decay_floor: 0.9 }).decay_floor).toBe(0.9);
  });

  test('floored semantic engram survives the forgetting gate even when fully aged', () => {
    // A semantic engram with the default floor, never accessed for a decade.
    const sem: SemanticEngram = {
      ...createBaseEngram('semantic', SOURCE, { id: 'old-knowledge', last_accessed: 0 }),
      type: 'semantic',
      content: {
        subtype: 'general',
        subject: 'permastore',
        predicate: 'is',
        object: 'durable',
        valid_from: 0,
        assertion_confidence: 1,
        sources: [],
      },
    } as SemanticEngram;
    const decade = 10 * 365 * 24 * 60 * 60 * 1000;
    const p = retrievalProbability(sem, { now: decade });
    // Probability is floored at the permastore value, which is above the gate
    // threshold → the hard gate keeps it.
    expect(p).toBe(SEMANTIC_DEFAULT_DECAY_FLOOR);
    const gate = applyForgettingGate([sem], { now: decade });
    expect(gate.kept.map((e) => e.id)).toContain('old-knowledge');
  });
});
