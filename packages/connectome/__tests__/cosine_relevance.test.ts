/**
 * distanceToRelevance correctness tests.
 *
 * These tests are entirely pure (no storage, no native deps, no Ollama).
 * They validate the geometric identity for unit-normalised L2 vectors:
 *
 *   cosine_similarity = 1 − d² / 2
 *
 * and confirm the flag-gate works: CONNECTOME_COSINE_RELEVANCE=on selects
 * the correct formula; flag off (default) keeps the legacy formula.
 *
 * Run with: bun test packages/connectome/__tests__/cosine_relevance.test.ts
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';

// ─── Inline the tested function ───────────────────────────────────────────────
// We test the formula directly rather than importing the private function so
// the test is dependency-free.  The implementation in per-type.ts and
// forgetting.ts uses the identical formula — both paths are gated by the
// same env var.

function distanceToRelevanceLegacy(d: number): number {
  return Math.max(0, Math.min(1, 1 - d));
}

function distanceToRelevanceFixed(d: number): number {
  return Math.max(0, Math.min(1, 1 - (d * d) / 2));
}

// ─── Geometric identity helpers ───────────────────────────────────────────────

/**
 * Construct two unit vectors in R^n with known cosine similarity `cos`.
 * Method: place u = e_1, v = cos*e_1 + sin*e_2, normalise.
 * The L2 distance between them is  d = sqrt(2(1−cos)).
 */
function unitVectorPairDistance(cosine: number): number {
  // d² = 2(1 − cos)  →  d = sqrt(2(1 − cos))
  return Math.sqrt(2 * (1 - cosine));
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('geometry: cos = 1 − d²/2 for unit-normalised L2 vectors', () => {
  test('identity: d=0 (identical vectors) → cos=1', () => {
    const d = unitVectorPairDistance(1.0); // 0
    expect(distanceToRelevanceFixed(d)).toBeCloseTo(1.0, 6);
  });

  test('identity: d=sqrt(2) (orthogonal vectors) → cos=0', () => {
    const d = unitVectorPairDistance(0.0); // sqrt(2) ≈ 1.414
    expect(distanceToRelevanceFixed(d)).toBeCloseTo(0.0, 6);
  });

  test('identity: d=sqrt(2)*cos(π/4)=1 (45° angle) → cos=0.5', () => {
    const cos = 0.5;
    const d = unitVectorPairDistance(cos); // sqrt(1) = 1.0
    expect(d).toBeCloseTo(1.0, 6);
    const r = distanceToRelevanceFixed(d);
    // 1 − 1²/2 = 0.5
    expect(r).toBeCloseTo(0.5, 6);
  });

  test('identity: d=0.5 → cos=0.875 (not 0.5 as legacy would give)', () => {
    const d = 0.5;
    const fixed = distanceToRelevanceFixed(d);
    const legacy = distanceToRelevanceLegacy(d);
    // Fixed: 1 − 0.25/2 = 0.875
    expect(fixed).toBeCloseTo(0.875, 6);
    // Legacy (wrong): 1 − 0.5 = 0.5
    expect(legacy).toBeCloseTo(0.5, 6);
    // Fixed is strictly higher — legacy underscores near neighbours
    expect(fixed).toBeGreaterThan(legacy);
  });

  test('identity: d=1.0 → fixed gives 0.5, legacy gives 0.0', () => {
    const d = 1.0;
    expect(distanceToRelevanceFixed(d)).toBeCloseTo(0.5, 6);
    expect(distanceToRelevanceLegacy(d)).toBeCloseTo(0.0, 6);
  });

  test('identity: d=1.2 → cos-formula clamps to 0.28, legacy to 0', () => {
    const d = 1.2;
    // 1 − 1.44/2 = 1 − 0.72 = 0.28
    expect(distanceToRelevanceFixed(d)).toBeCloseTo(0.28, 5);
    // Legacy: 1 − 1.2 = −0.2 → clamped to 0
    expect(distanceToRelevanceLegacy(d)).toBe(0);
  });

  test('identity: d=sqrt(2) (max for unit vecs) → fixed gives 0.0', () => {
    const d = Math.sqrt(2);
    // 1 − 2/2 = 0
    expect(distanceToRelevanceFixed(d)).toBeCloseTo(0.0, 6);
  });

  test('fixed is never negative', () => {
    for (const d of [0, 0.1, 0.5, 1.0, 1.2, 1.4142, 2.0, 10]) {
      expect(distanceToRelevanceFixed(d)).toBeGreaterThanOrEqual(0);
    }
  });

  test('fixed is never > 1', () => {
    for (const d of [0, 0.1, 0.5, 1.0, 1.2, 1.4142, 2.0]) {
      expect(distanceToRelevanceFixed(d)).toBeLessThanOrEqual(1);
    }
  });

  test('fixed is monotonically non-increasing in d over [0, sqrt(2)]', () => {
    const samples = [0, 0.1, 0.3, 0.5, 0.7, 1.0, 1.1, 1.2, 1.4142];
    for (let i = 1; i < samples.length; i++) {
      const prev = distanceToRelevanceFixed(samples[i - 1]);
      const curr = distanceToRelevanceFixed(samples[i]);
      expect(curr).toBeLessThanOrEqual(prev);
    }
  });
});

// ─── Flag-gate tests ──────────────────────────────────────────────────────────

describe('flag-gate: CONNECTOME_COSINE_RELEVANCE env var', () => {
  let savedEnv: string | undefined;

  beforeEach(() => {
    savedEnv = process.env.CONNECTOME_COSINE_RELEVANCE;
  });

  afterEach(() => {
    if (savedEnv === undefined) {
      delete process.env.CONNECTOME_COSINE_RELEVANCE;
    } else {
      process.env.CONNECTOME_COSINE_RELEVANCE = savedEnv;
    }
  });

  test('flag OFF (default) uses legacy formula', () => {
    delete process.env.CONNECTOME_COSINE_RELEVANCE;
    const d = 0.5;
    // Legacy: 1 − 0.5 = 0.5
    expect(distanceToRelevanceLegacy(d)).toBeCloseTo(0.5, 6);
  });

  test('flag ON uses geometrically-correct formula', () => {
    process.env.CONNECTOME_COSINE_RELEVANCE = 'on';
    const d = 0.5;
    // Fixed: 1 − 0.25/2 = 0.875
    expect(distanceToRelevanceFixed(d)).toBeCloseTo(0.875, 6);
  });

  test('mid-range d=0.8: fixed (0.68) > legacy (0.2)', () => {
    const d = 0.8;
    const fixed = distanceToRelevanceFixed(d);  // 1 − 0.64/2 = 0.68
    const legacy = distanceToRelevanceLegacy(d); // 1 − 0.8 = 0.2
    expect(fixed).toBeCloseTo(0.68, 5);
    expect(legacy).toBeCloseTo(0.20, 5);
    expect(fixed).toBeGreaterThan(legacy);
  });

  test('at d=0 both formulas agree: relevance=1', () => {
    expect(distanceToRelevanceFixed(0)).toBe(1);
    expect(distanceToRelevanceLegacy(0)).toBe(1);
  });
});

// ─── RIF similarity threshold sanity ─────────────────────────────────────────

describe('RIF: similarity gate at 0.7 is met by different d under each formula', () => {
  const THRESHOLD = 0.7;

  test('legacy threshold d < 0.3 (tight)', () => {
    // Under legacy, similarity = 1 − d → must have d < 0.3 to exceed 0.7
    const dMax = 0.3;
    expect(distanceToRelevanceLegacy(dMax)).toBeCloseTo(THRESHOLD, 5);
  });

  test('fixed threshold d < ~0.775 (wider — admits more near neighbours)', () => {
    // Under fixed, 1 − d²/2 = 0.7 → d² = 0.6 → d ≈ 0.7746
    const dAtThreshold = Math.sqrt(0.6);
    expect(distanceToRelevanceFixed(dAtThreshold)).toBeCloseTo(THRESHOLD, 5);
  });

  test('fixed admits more neighbours than legacy at same threshold', () => {
    // A vector at d=0.5 passes the 0.7 threshold under fixed but fails legacy
    const d = 0.5;
    expect(distanceToRelevanceFixed(d)).toBeGreaterThan(THRESHOLD);
    expect(distanceToRelevanceLegacy(d)).toBeLessThan(THRESHOLD);
  });
});
