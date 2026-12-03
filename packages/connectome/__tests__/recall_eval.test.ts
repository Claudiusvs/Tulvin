/**
 * Unit tests for the recall-eval scoring functions.
 *
 * These tests cover the pure mathematical functions in eval/metrics.ts:
 * engramText, matchesEngram, gradedRelevance, hitRate, precisionAtK, mrr,
 * recallAtK, dcgAtK, idealDcgAtK, ndcgAtK, checkRankConstraints.
 *
 * IMPORTANT: these import from `../eval/metrics`, NOT `../scripts/recall-eval`.
 * The script pulls in the Connectome class (→ ollama / sqlite-vec / kuzu native
 * deps) at import time, which is not installed in a local/CI checkout and made
 * the test un-runnable. The metric functions were extracted into the pure
 * `eval/metrics` module precisely so they can be unit-tested with hand-built
 * fixtures and zero native dependencies.
 *
 * No live store or Ollama required — the scoring functions are entirely
 * deterministic given a list of Engrams and expected matches.
 *
 * Run with:
 *   bun test packages/connectome/__tests__/recall_eval.test.ts
 */

import { describe, expect, test } from 'bun:test';
import {
  engramText,
  matchesEngram,
  gradedRelevance,
  hitRate,
  precisionAtK,
  mrr,
  recallAtK,
  dcgAtK,
  idealDcgAtK,
  ndcgAtK,
  checkRankConstraints,
  canaryFailures,
  type ExpectedMatch,
} from '../eval/metrics';
import type { Engram } from '../types';

// ─── Engram fixtures ──────────────────────────────────────────────────────────
// Partial fixtures: the metric functions read only id, type and content.

const BASE: Pick<Engram, 'id' | 'activation_strength' | 'created_at' | 'updated_at' | 'namespace' | 'group_id'> = {
  id: 'test-id',
  activation_strength: 0.5,
  created_at: 1_000_000,
  updated_at: 1_000_000,
  namespace: 'alice',
  group_id: 'cambridge',
};

function makeSemantic(subject: string, predicate: string, object: string): Engram {
  return {
    ...BASE,
    id: `sem-${subject.slice(0, 8)}`,
    type: 'semantic',
    content: { subject, predicate, object, description: '' },
    provenance: { kind: 'agent', ref: 'test', time: 1_000_000, method: 'unit-test' },
  } as unknown as Engram;
}

function makeEpisodic(description: string): Engram {
  return {
    ...BASE,
    id: `epi-${description.slice(0, 8)}`,
    type: 'episodic',
    content: { description, occurred_at: 1_000_000 },
    provenance: { kind: 'agent', ref: 'test', time: 1_000_000, method: 'unit-test' },
  } as unknown as Engram;
}

function makeWorking(content: string): Engram {
  return {
    ...BASE,
    id: `wrk-${content.slice(0, 8)}`,
    type: 'working',
    content: { content, session_id: 'sess-1' },
    provenance: { kind: 'agent', ref: 'test', time: 1_000_000, method: 'unit-test' },
  } as unknown as Engram;
}

function makeImplicit(trigger_pattern: string, action: string): Engram {
  return {
    ...BASE,
    id: `imp-${trigger_pattern.slice(0, 8)}`,
    type: 'implicit',
    content: {
      trigger_pattern,
      action,
      subtype: 'habit',
      confidence: 0.8,
      fired_count: 0,
    },
    provenance: { kind: 'agent', ref: 'test', time: 1_000_000, method: 'unit-test' },
  } as unknown as Engram;
}

function makeProspective(intended_action: string): Engram {
  return {
    ...BASE,
    id: `pro-${intended_action.slice(0, 8)}`,
    type: 'prospective',
    content: {
      intended_action,
      trigger_kind: 'time',
      status: 'pending',
    },
    provenance: { kind: 'agent', ref: 'test', time: 1_000_000, method: 'unit-test' },
  } as unknown as Engram;
}

// ─── engramText tests ─────────────────────────────────────────────────────────

describe('engramText', () => {
  test('semantic: concatenates subject + predicate + object', () => {
    const e = makeSemantic('photosynthesis', 'relates-to', 'chlorophyll');
    const t = engramText(e);
    expect(t).toContain('photosynthesis');
    expect(t).toContain('relates-to');
    expect(t).toContain('chlorophyll');
  });

  test('episodic: returns lowercased description', () => {
    const e = makeEpisodic('Ran fMRI analysis on the connectivity data');
    expect(engramText(e)).toContain('fmri');
    expect(engramText(e)).toContain('connectivity');
  });

  test('working: returns lowercased content', () => {
    const e = makeWorking('Stomatal conductance scale results');
    expect(engramText(e)).toContain('stomatal conductance');
  });

  test('implicit: returns trigger_pattern + action', () => {
    const e = makeImplicit('when deploy runs', 'check docker logs');
    const t = engramText(e);
    expect(t).toContain('deploy');
    expect(t).toContain('docker');
  });

  test('prospective: returns intended_action', () => {
    const e = makeProspective('Submit pre-registration to OSF');
    expect(engramText(e)).toContain('pre-registration');
  });

  test('includes metadata title if present', () => {
    const e: Engram = {
      ...makeSemantic('x', 'y', 'z'),
      metadata: { title: 'Zettelkasten system' } as Record<string, unknown>,
    };
    expect(engramText(e)).toContain('zettelkasten');
  });

  test('tolerates a missing content object', () => {
    const e = { ...BASE, type: 'semantic', content: undefined } as unknown as Engram;
    expect(engramText(e)).toBe('');
  });
});

// ─── matchesEngram tests ──────────────────────────────────────────────────────

describe('matchesEngram', () => {
  test('matches case-insensitively', () => {
    const e = makeSemantic('Photosynthesis', 'is', 'a construct');
    expect(matchesEngram(e, 'photosynthesis')).toBe(true);
    expect(matchesEngram(e, 'PHOTOSYNTHESIS')).toBe(true);
  });

  test('returns false when substring absent', () => {
    const e = makeSemantic('memory', 'underlies', 'learning');
    expect(matchesEngram(e, 'stomatal conductance')).toBe(false);
  });

  test('partial substring match works', () => {
    const e = makeEpisodic('stomatal conductance scale administered');
    // 'stomat' is a prefix of the word
    expect(matchesEngram(e, 'stomat')).toBe(true);
  });
});

// ─── gradedRelevance tests ────────────────────────────────────────────────────

describe('gradedRelevance', () => {
  test('returns 0 when no predicate matches', () => {
    const e = makeSemantic('memory', 'is', 'reconstructive');
    expect(gradedRelevance(e, [{ match: 'photosynthesis', gain: 3 }])).toBe(0);
  });

  test('defaults gain to 1 when omitted', () => {
    const e = makeSemantic('photosynthesis', 'is', 'a construct');
    expect(gradedRelevance(e, [{ match: 'photosynthesis' }])).toBe(1);
  });

  test('returns the MAX gain over all satisfied predicates', () => {
    const e = makeSemantic('chlorophyll', 'causes', 'photosynthesis');
    const expected: ExpectedMatch[] = [
      { match: 'chlorophyll', gain: 1 },
      { match: 'photosynthesis', gain: 3 },
    ];
    expect(gradedRelevance(e, expected)).toBe(3);
  });
});

// ─── hitRate tests ────────────────────────────────────────────────────────────

describe('hitRate', () => {
  test('returns 1.0 for empty expected list', () => {
    const results = [makeSemantic('a', 'b', 'c')];
    expect(hitRate(results, [])).toBe(1.0);
  });

  test('returns 0 when no results match', () => {
    const results = [makeSemantic('memory', 'is', 'reconstructive')];
    const expected: ExpectedMatch[] = [{ match: 'photosynthesis' }];
    expect(hitRate(results, expected)).toBe(0);
  });

  test('returns 1.0 when all expected matches are satisfied', () => {
    const results = [
      makeSemantic('photosynthesis', 'correlates', 'stomatal conductance'),
      makeEpisodic('chlorophyll session notes'),
    ];
    const expected: ExpectedMatch[] = [
      { match: 'photosynthesis' },
      { match: 'chlorophyll' },
    ];
    expect(hitRate(results, expected)).toBe(1.0);
  });

  test('returns 0.5 when only one of two matches found', () => {
    const results = [makeSemantic('photosynthesis', 'is', 'a thing')];
    const expected: ExpectedMatch[] = [
      { match: 'photosynthesis' },
      { match: 'stomatal conductance' },
    ];
    expect(hitRate(results, expected)).toBe(0.5);
  });

  test('returns 0 with empty results', () => {
    const expected: ExpectedMatch[] = [{ match: 'anything' }];
    expect(hitRate([], expected)).toBe(0);
  });
});

// ─── recallAtK tests ──────────────────────────────────────────────────────────

describe('recallAtK', () => {
  test('returns 1.0 for empty expected list', () => {
    const results = [makeSemantic('a', 'b', 'c')];
    expect(recallAtK(results, [], 10)).toBe(1.0);
  });

  test('returns 0 when no expected predicate is satisfied', () => {
    const results = [makeSemantic('memory', 'is', 'reconstructive')];
    expect(recallAtK(results, [{ match: 'photosynthesis' }], 10)).toBe(0);
  });

  test('1.0 when all predicates satisfied within k', () => {
    const results = [
      makeSemantic('photosynthesis', 'is', 'x'),
      makeSemantic('stomatal conductance', 'is', 'y'),
    ];
    const expected: ExpectedMatch[] = [{ match: 'photosynthesis' }, { match: 'stomat' }];
    expect(recallAtK(results, expected, 10)).toBe(1.0);
  });

  test('0.5 when one of two predicates satisfied', () => {
    const results = [makeSemantic('photosynthesis', 'is', 'x')];
    const expected: ExpectedMatch[] = [{ match: 'photosynthesis' }, { match: 'stomat' }];
    expect(recallAtK(results, expected, 10)).toBe(0.5);
  });

  test('enforces the @k slice: a match BELOW k does not count', () => {
    const results = [
      makeSemantic('aaa', 'b', 'c'), // rank 1
      makeSemantic('bbb', 'b', 'c'), // rank 2
      makeSemantic('photosynthesis', 'is', 'x'), // rank 3 — outside k=2
    ];
    expect(recallAtK(results, [{ match: 'photosynthesis' }], 2)).toBe(0);
    expect(recallAtK(results, [{ match: 'photosynthesis' }], 3)).toBe(1.0);
  });

  test('counts each predicate at most once even if multiple results match it', () => {
    const results = [
      makeSemantic('photosynthesis', 'a', 'b'),
      makeSemantic('photosynthesis', 'c', 'd'),
    ];
    expect(recallAtK(results, [{ match: 'photosynthesis' }], 10)).toBe(1.0);
  });
});

// ─── precisionAtK tests ───────────────────────────────────────────────────────

describe('precisionAtK', () => {
  test('returns 1.0 for empty expected list', () => {
    const results = [makeSemantic('x', 'y', 'z')];
    expect(precisionAtK(results, [])).toBe(1.0);
  });

  test('returns 0 for empty results', () => {
    const expected: ExpectedMatch[] = [{ match: 'photosynthesis' }];
    expect(precisionAtK([], expected)).toBe(0);
  });

  test('1/3 when one of three results is relevant', () => {
    const results = [
      makeSemantic('fMRI', 'measures', 'BOLD signal'),
      makeSemantic('memory', 'is', 'reconstructive'),
      makeEpisodic('coffee meeting'),
    ];
    const expected: ExpectedMatch[] = [{ match: 'fmri' }];
    expect(precisionAtK(results, expected)).toBeCloseTo(1 / 3, 5);
  });

  test('2/3 when two of three results match any expected', () => {
    const results = [
      makeSemantic('photosynthesis', 'is', 'a thing'),
      makeSemantic('fMRI', 'shows', 'connectivity'),
      makeEpisodic('deploy ran successfully'),
    ];
    const expected: ExpectedMatch[] = [
      { match: 'photosynthesis' },
      { match: 'fmri' },
    ];
    expect(precisionAtK(results, expected)).toBeCloseTo(2 / 3, 5);
  });
});

// ─── mrr tests ────────────────────────────────────────────────────────────────

describe('mrr', () => {
  test('returns 1.0 for empty expected list', () => {
    expect(mrr([makeSemantic('a', 'b', 'c')], [])).toBe(1.0);
  });

  test('returns 0 when no match in results', () => {
    const results = [makeSemantic('memory', 'is', 'constructive')];
    expect(mrr(results, [{ match: 'stomatal conductance' }])).toBe(0);
  });

  test('returns 1.0 when first result matches', () => {
    const results = [
      makeSemantic('photosynthesis', 'has', 'subtypes'),
      makeSemantic('memory', 'has', 'phases'),
    ];
    expect(mrr(results, [{ match: 'photosynthesis' }])).toBe(1.0);
  });

  test('returns 0.5 when match is at rank 2', () => {
    const results = [
      makeSemantic('memory', 'has', 'phases'),
      makeSemantic('photosynthesis', 'has', 'subtypes'),
    ];
    expect(mrr(results, [{ match: 'photosynthesis' }])).toBe(0.5);
  });

  test('returns 1/3 when match is at rank 3', () => {
    const results = [
      makeSemantic('a', 'b', 'c'),
      makeSemantic('d', 'e', 'f'),
      makeSemantic('stomatal conductance', 'predicts', 'outcomes'),
    ];
    expect(mrr(results, [{ match: 'stomatal conductance' }])).toBeCloseTo(1 / 3, 5);
  });

  test('returns reciprocal of FIRST match rank when multiple expected', () => {
    const results = [
      makeSemantic('a', 'b', 'c'),
      makeSemantic('chlorophyll', 'causes', 'photosynthesis'), // rank 2 — matches BOTH
      makeSemantic('d', 'e', 'f'),
    ];
    const expected: ExpectedMatch[] = [
      { match: 'photosynthesis' },
      { match: 'chlorophyll' },
    ];
    // First match is at rank 2 → MRR = 0.5
    expect(mrr(results, expected)).toBe(0.5);
  });
});

// ─── dcgAtK / idealDcgAtK / ndcgAtK tests ─────────────────────────────────────

describe('dcgAtK', () => {
  test('rank-1 relevant gives gain/log2(2) = gain (discount 1)', () => {
    const results = [makeSemantic('photosynthesis', 'a', 'b')];
    // gain default 1, discount log2(1+1)=1 → DCG = 1
    expect(dcgAtK(results, [{ match: 'photosynthesis' }], 10)).toBeCloseTo(1, 5);
  });

  test('rank-2 relevant gives gain/log2(3)', () => {
    const results = [
      makeSemantic('irrelevant', 'a', 'b'),
      makeSemantic('photosynthesis', 'a', 'b'),
    ];
    expect(dcgAtK(results, [{ match: 'photosynthesis' }], 10)).toBeCloseTo(1 / Math.log2(3), 6);
  });

  test('uses graded gain — higher gain → higher DCG at same rank', () => {
    const results = [makeSemantic('photosynthesis', 'a', 'b')];
    expect(dcgAtK(results, [{ match: 'photosynthesis', gain: 3 }], 10)).toBeCloseTo(3, 5);
  });

  test('honours the @k cutoff', () => {
    const results = [
      makeSemantic('x', 'a', 'b'),
      makeSemantic('y', 'a', 'b'),
      makeSemantic('photosynthesis', 'a', 'b'), // rank 3
    ];
    expect(dcgAtK(results, [{ match: 'photosynthesis' }], 2)).toBe(0);
  });

  test('sums gains across multiple relevant ranks', () => {
    const results = [
      makeSemantic('photosynthesis', 'a', 'b'), // rank1, gain1
      makeSemantic('chlorophyll', 'a', 'b'),       // rank2, gain1
    ];
    const expected: ExpectedMatch[] = [{ match: 'photosynthesis' }, { match: 'chlorophyll' }];
    // 1/log2(2) + 1/log2(3) = 1 + 0.6309
    expect(dcgAtK(results, expected, 10)).toBeCloseTo(1 + 1 / Math.log2(3), 6);
  });
});

describe('idealDcgAtK', () => {
  test('places highest gain first', () => {
    const expected: ExpectedMatch[] = [
      { match: 'a', gain: 1 },
      { match: 'b', gain: 3 },
    ];
    // ideal: 3/log2(2) + 1/log2(3) = 3 + 0.6309
    expect(idealDcgAtK(expected, 10)).toBeCloseTo(3 + 1 / Math.log2(3), 6);
  });

  test('truncates to k slots', () => {
    const expected: ExpectedMatch[] = [
      { match: 'a', gain: 2 },
      { match: 'b', gain: 2 },
      { match: 'c', gain: 2 },
    ];
    // k=1 → only the first (best) slot counts
    expect(idealDcgAtK(expected, 1)).toBeCloseTo(2, 5);
  });

  test('all-default-gain set: ideal = Σ 1/log2(i+1)', () => {
    const expected: ExpectedMatch[] = [{ match: 'a' }, { match: 'b' }];
    expect(idealDcgAtK(expected, 10)).toBeCloseTo(1 + 1 / Math.log2(3), 6);
  });
});

describe('ndcgAtK', () => {
  test('returns 1.0 for empty expected list', () => {
    expect(ndcgAtK([makeSemantic('a', 'b', 'c')], [], 10)).toBe(1.0);
  });

  test('perfect ranking → nDCG 1.0', () => {
    // expected gains: photosynthesis=3 (best), chlorophyll=1
    const expected: ExpectedMatch[] = [
      { match: 'photosynthesis', gain: 3 },
      { match: 'chlorophyll', gain: 1 },
    ];
    const results = [
      makeSemantic('photosynthesis', 'a', 'b'), // rank1 — highest gain first
      makeSemantic('chlorophyll', 'a', 'b'),       // rank2
    ];
    expect(ndcgAtK(results, expected, 10)).toBeCloseTo(1.0, 6);
  });

  test('inverted ranking (lower gain first) → nDCG < 1', () => {
    const expected: ExpectedMatch[] = [
      { match: 'photosynthesis', gain: 3 },
      { match: 'chlorophyll', gain: 1 },
    ];
    const inverted = [
      makeSemantic('chlorophyll', 'a', 'b'),       // rank1, gain1
      makeSemantic('photosynthesis', 'a', 'b'), // rank2, gain3
    ];
    const ndcg = ndcgAtK(inverted, expected, 10);
    // DCG = 1/1 + 3/log2(3) ; IDCG = 3/1 + 1/log2(3)
    const dcg = 1 + 3 / Math.log2(3);
    const idcg = 3 + 1 / Math.log2(3);
    expect(ndcg).toBeCloseTo(dcg / idcg, 6);
    expect(ndcg).toBeLessThan(1);
    expect(ndcg).toBeGreaterThan(0);
  });

  test('no relevant results → nDCG 0', () => {
    const expected: ExpectedMatch[] = [{ match: 'photosynthesis' }];
    const results = [makeSemantic('memory', 'a', 'b')];
    expect(ndcgAtK(results, expected, 10)).toBe(0);
  });

  test('stays within [0,1]', () => {
    const expected: ExpectedMatch[] = [
      { match: 'photosynthesis', gain: 2 },
      { match: 'chlorophyll', gain: 5 },
      { match: 'memory', gain: 1 },
    ];
    const results = [
      makeSemantic('memory', 'a', 'b'),
      makeSemantic('photosynthesis', 'a', 'b'),
      makeSemantic('chlorophyll', 'a', 'b'),
    ];
    const ndcg = ndcgAtK(results, expected, 10);
    expect(ndcg).toBeGreaterThanOrEqual(0);
    expect(ndcg).toBeLessThanOrEqual(1);
  });
});

// ─── checkRankConstraints tests ───────────────────────────────────────────────

describe('checkRankConstraints', () => {
  test('ok when no mustRank constraints exist', () => {
    const results = [makeSemantic('x', 'y', 'z')];
    const { ok, violations } = checkRankConstraints(results, [{ match: 'anything' }]);
    expect(ok).toBe(true);
    expect(violations).toHaveLength(0);
  });

  test('ok when mustRank constraint is satisfied', () => {
    const results = [
      makeSemantic('photosynthesis', 'is', 'a construct'),
      makeSemantic('memory', 'has', 'phases'),
    ];
    const { ok } = checkRankConstraints(results, [{ match: 'photosynthesis', mustRank: 2 }]);
    expect(ok).toBe(true);
  });

  test('fail when mustRank constraint is violated', () => {
    const results = [
      makeSemantic('memory', 'has', 'phases'),
      makeSemantic('photosynthesis', 'is', 'a construct'), // at rank 2
    ];
    const { ok, violations } = checkRankConstraints(results, [{ match: 'photosynthesis', mustRank: 1 }]);
    expect(ok).toBe(false);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain('photosynthesis');
  });

  test('multiple constraints — one pass one fail', () => {
    const results = [
      makeSemantic('photosynthesis', 'is', 'construct'), // rank 1
      makeSemantic('memory', 'has', 'phases'),          // rank 2
      makeSemantic('chlorophyll', 'causes', 'symptoms'),     // rank 3
    ];
    const expected: ExpectedMatch[] = [
      { match: 'photosynthesis', mustRank: 1 },  // satisfied
      { match: 'chlorophyll', mustRank: 2 },         // violated — at rank 3
    ];
    const { ok, violations } = checkRankConstraints(results, expected);
    expect(ok).toBe(false);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain('chlorophyll');
  });

  test('empty results fail mustRank constraints', () => {
    const { ok, violations } = checkRankConstraints(
      [],
      [{ match: 'photosynthesis', mustRank: 3 }],
    );
    expect(ok).toBe(false);
    expect(violations).toHaveLength(1);
  });
});

// ─── canaryFailures (forgetting-gate false-negative guard) ────────────────────

describe('canaryFailures', () => {
  test('no missing anchors ⇒ empty array (canary satisfied)', () => {
    const results = [
      makeSemantic('photosynthesis', 'is', 'a construct'),
      makeSemantic('stomatal conductance', 'is', 'a trait'),
    ];
    const expected: ExpectedMatch[] = [{ match: 'photosynth' }, { match: 'stomat' }];
    expect(canaryFailures(results, expected)).toHaveLength(0);
  });

  test('reports each missing anchor (the silent false-negative the gate causes)', () => {
    // 'photosynthesis' present, 'stomatal conductance' hidden → canary catches it.
    const results = [makeSemantic('photosynthesis', 'is', 'a construct')];
    const expected: ExpectedMatch[] = [{ match: 'photosynth' }, { match: 'stomat' }];
    const missing = canaryFailures(results, expected);
    expect(missing).toEqual(['stomat']);
  });

  test('empty results ⇒ every anchor is a failure', () => {
    const expected: ExpectedMatch[] = [{ match: 'photosynth' }, { match: 'stomat' }];
    expect(canaryFailures([], expected)).toEqual(['photosynth', 'stomat']);
  });
});
