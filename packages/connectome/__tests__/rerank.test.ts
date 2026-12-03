/**
 * Cross-encoder rerank stage tests.
 *
 * Run with: bun test packages/connectome/__tests__/rerank.test.ts
 *
 * Pure / dependency-free: imports ONLY `../retrieval/rerank` (no Storage,
 * no Connectome, no reranker service, no sqlite-vec / kuzu native deps). The
 * reranker is a hand-stubbed `Reranker` so the scoring/merge logic is tested
 * in isolation.
 *
 * Coverage:
 *   - isRerankEnabled() flag gate (default off; only 'on' enables)
 *   - rerankPoolSize() over-fetch sizing + ceiling
 *   - extractEngramText() per engram type
 *   - mergeRerankScores() re-ordering, blend, fail-soft on length mismatch /
 *     NaN, no-mutation, sigmoid normalisation
 *   - applyCrossEncoderRerank() async orchestration: no-op guards, fail-soft
 *     on reject, truncation to limit, real re-ordering
 */

import { describe, expect, test, afterEach } from 'bun:test';
import {
  isRerankEnabled,
  rerankPoolSize,
  extractEngramText,
  mergeRerankScores,
  applyCrossEncoderRerank,
  RERANK_POOL,
  MAX_RERANK_POOL,
  type Reranker,
} from '../retrieval/rerank';
import type { RetrieveResult } from '../retrieval/types';
import type { Engram } from '../types';

// ─── Fixtures ───────────────────────────────────────────────────────────────

function makeResult(
  id: string,
  score: number,
  content: Record<string, unknown>,
  type: Engram['type'] = 'semantic',
): RetrieveResult {
  const engram = {
    id,
    type,
    group_id: 'test',
    activation_strength: 0.5,
    uncertainty: 0,
    last_accessed: Date.now(),
    tags: [],
    metadata: undefined,
    content,
  } as unknown as Engram;
  return {
    engram,
    score,
    relevance: score,
    recencyFactor: 1,
    activationFactor: 1,
    centralityFactor: 1,
    emotionFactor: 1,
    uncertaintyFactor: 1,
    diversityFactor: 1,
    passedForgettingGate: true,
    spreadingPreActivated: false,
  };
}

function semantic(id: string, score: number, s = 'cats', p = 'are', o = 'mammals') {
  return makeResult(id, score, { subtype: 'general', subject: s, predicate: p, object: o });
}

/** A stub reranker that returns a fixed score per (document index). */
class StubReranker implements Reranker {
  available = true;
  calls: Array<{ query: string; documents: string[] }> = [];
  constructor(private scorer: (doc: string, i: number) => number) {}
  isAvailable(): boolean {
    return this.available;
  }
  async rerank(query: string, documents: string[]): Promise<number[]> {
    this.calls.push({ query, documents });
    return documents.map((d, i) => this.scorer(d, i));
  }
}

// ─── Flag gate ────────────────────────────────────────────────────────────────

describe('isRerankEnabled — flag gate (default OFF)', () => {
  const saved = process.env.CONNECTOME_RERANK;
  afterEach(() => {
    if (saved === undefined) delete process.env.CONNECTOME_RERANK;
    else process.env.CONNECTOME_RERANK = saved;
  });

  test('false when unset', () => {
    delete process.env.CONNECTOME_RERANK;
    expect(isRerankEnabled()).toBe(false);
  });
  test("false when 'off'", () => {
    process.env.CONNECTOME_RERANK = 'off';
    expect(isRerankEnabled()).toBe(false);
  });
  test("false when 'true' / '1' (only 'on' counts)", () => {
    process.env.CONNECTOME_RERANK = 'true';
    expect(isRerankEnabled()).toBe(false);
    process.env.CONNECTOME_RERANK = '1';
    expect(isRerankEnabled()).toBe(false);
  });
  test("true only when exactly 'on'", () => {
    process.env.CONNECTOME_RERANK = 'on';
    expect(isRerankEnabled()).toBe(true);
  });
});

// ─── Over-fetch sizing ──────────────────────────────────────────────────────

describe('rerankPoolSize', () => {
  test('limit × RERANK_POOL for normal limits', () => {
    expect(rerankPoolSize(10)).toBe(10 * RERANK_POOL);
    expect(rerankPoolSize(1)).toBe(1 * RERANK_POOL);
  });
  test('clamped at MAX_RERANK_POOL', () => {
    expect(rerankPoolSize(1000)).toBe(MAX_RERANK_POOL);
    expect(rerankPoolSize(MAX_RERANK_POOL)).toBe(MAX_RERANK_POOL);
  });
  test('never returns below the requested limit', () => {
    // (when limit alone already exceeds MAX, the pool is MAX but ≥ ... we
    // simply guarantee ≥ 1 and ≤ MAX; for limit ≤ MAX it is ≥ limit)
    expect(rerankPoolSize(20)).toBeGreaterThanOrEqual(20);
  });
  test('handles 0 / negative limit defensively (≥ 1 pool)', () => {
    expect(rerankPoolSize(0)).toBeGreaterThanOrEqual(1);
    expect(rerankPoolSize(-5)).toBeGreaterThanOrEqual(1);
  });
});

// ─── Engram → document text ──────────────────────────────────────────────────

describe('extractEngramText', () => {
  test('semantic → "subject predicate object"', () => {
    const r = semantic('s1', 0.9, 'memory', 'is', 'reconstructive');
    expect(extractEngramText(r.engram)).toBe('memory is reconstructive');
  });
  test('episodic → description', () => {
    const r = makeResult('e1', 0.8, { description: 'met Alice at the library', source: 'x', event_time: 1 }, 'episodic');
    expect(extractEngramText(r.engram)).toBe('met Alice at the library');
  });
  test('episodic_group → "title — description"', () => {
    const r = makeResult('g1', 0.8, { kind: 'theme', title: 'Cambridge', description: 'the workspace', member_engram_ids: [] }, 'episodic_group');
    expect(extractEngramText(r.engram)).toBe('Cambridge — the workspace');
  });
  test('working → content', () => {
    const r = makeResult('w1', 0.8, { session_id: 's', content: 'draft note', consolidation_score: 0, expires_at: 0 }, 'working');
    expect(extractEngramText(r.engram)).toBe('draft note');
  });
  test('implicit → "trigger → action"', () => {
    const r = makeResult('i1', 0.8, { subtype: 'procedural', trigger_pattern: 'deploy', action: 'vibe-check first', learning_source: 'x', weight: 1 }, 'implicit');
    expect(extractEngramText(r.engram)).toBe('deploy → vibe-check first');
  });
  test('prospective → "action @ trigger"', () => {
    const r = makeResult('p1', 0.8, { trigger_pattern: 'morning', trigger_kind: 'time', intended_action: 'read brief', completion_criteria: 'x', completion_status: 'pending' }, 'prospective');
    expect(extractEngramText(r.engram)).toBe('read brief @ morning');
  });
  test('empty content → empty string', () => {
    const r = makeResult('z1', 0.5, {});
    expect(extractEngramText(r.engram)).toBe('');
  });
  test('missing content object → empty string', () => {
    const e = { id: 'x', type: 'semantic' } as unknown as Engram;
    expect(extractEngramText(e)).toBe('');
  });
});

// ─── mergeRerankScores ────────────────────────────────────────────────────────

describe('mergeRerankScores', () => {
  test('re-orders by cross-encoder score (default λ=1, pre-normalised)', () => {
    // C ranked highest by composite, but cross-encoder prefers B.
    const results = [semantic('A', 0.9), semantic('B', 0.7), semantic('C', 0.95)];
    // pre-normalised scores aligned to [A, B, C]
    const reranked = mergeRerankScores(results, [0.1, 0.99, 0.2], { scoresArePreNormalised: true });
    expect(reranked.map((r) => r.engram.id)).toEqual(['B', 'C', 'A']);
  });

  test('empty results → unchanged', () => {
    expect(mergeRerankScores([], [], {})).toEqual([]);
  });

  test('length mismatch → returns input unchanged (no re-order)', () => {
    const results = [semantic('A', 0.9), semantic('B', 0.7)];
    const out = mergeRerankScores(results, [0.5], { scoresArePreNormalised: true });
    expect(out.map((r) => r.engram.id)).toEqual(['A', 'B']);
    expect(out).toBe(results); // same reference — truly untouched
  });

  test('does not mutate the input array or elements', () => {
    const results = [semantic('A', 0.9), semantic('B', 0.7)];
    const snapshotScores = results.map((r) => r.score);
    mergeRerankScores(results, [0.1, 0.99], { scoresArePreNormalised: true });
    expect(results.map((r) => r.score)).toEqual(snapshotScores);
    expect(results.map((r) => r.engram.id)).toEqual(['A', 'B']);
  });

  test('NaN / non-finite score for one result keeps its composite score', () => {
    const results = [semantic('A', 0.9), semantic('B', 0.2)];
    // A gets NaN (keeps 0.9); B gets a strong 0.99 → B should beat A.
    const reranked = mergeRerankScores(results, [NaN, 0.99], { scoresArePreNormalised: true });
    expect(reranked[0].engram.id).toBe('B');
    const a = reranked.find((r) => r.engram.id === 'A')!;
    expect(a.score).toBeCloseTo(0.9, 6); // composite preserved
  });

  test('records cross-encoder score on relevance, ordering key on score', () => {
    const results = [semantic('A', 0.5)];
    const reranked = mergeRerankScores(results, [0.42], { scoresArePreNormalised: true });
    expect(reranked[0].relevance).toBeCloseTo(0.42, 6);
    expect(reranked[0].score).toBeCloseTo(0.42, 6);
  });

  test('sigmoid normalisation applied to raw logits by default', () => {
    const results = [semantic('A', 0.5)];
    // logit 0 → sigmoid 0.5
    const reranked = mergeRerankScores(results, [0]);
    expect(reranked[0].score).toBeCloseTo(0.5, 6);
    // large positive logit → ~1
    const r2 = mergeRerankScores([semantic('A', 0.5)], [20]);
    expect(r2[0].score).toBeGreaterThan(0.99);
    // large negative logit → ~0
    const r3 = mergeRerankScores([semantic('A', 0.5)], [-20]);
    expect(r3[0].score).toBeLessThan(0.01);
  });

  test('blend λ mixes composite + cross-encoder', () => {
    const results = [semantic('A', 0.8)];
    // λ=0.5, ce(pre-normalised)=0.2 → 0.5*0.8 + 0.5*0.2 = 0.5
    const reranked = mergeRerankScores(results, [0.2], { scoresArePreNormalised: true, blendWeight: 0.5 });
    expect(reranked[0].score).toBeCloseTo(0.5, 6);
  });

  test('blend λ=0 ignores cross-encoder ordering (keeps composite score)', () => {
    const results = [semantic('A', 0.95), semantic('B', 0.10)];
    // cross-encoder strongly prefers B, but λ=0 → composite score wins → A first
    const reranked = mergeRerankScores(results, [0.0, 1.0], { scoresArePreNormalised: true, blendWeight: 0 });
    expect(reranked[0].engram.id).toBe('A');
    expect(reranked[0].score).toBeCloseTo(0.95, 6);
  });

  test('tie on merged score preserves incoming order (stable)', () => {
    const results = [semantic('A', 0.5), semantic('B', 0.5)];
    const reranked = mergeRerankScores(results, [0.5, 0.5], { scoresArePreNormalised: true });
    expect(reranked.map((r) => r.engram.id)).toEqual(['A', 'B']);
  });
});

// ─── applyCrossEncoderRerank (async orchestrator) ─────────────────────────────

describe('applyCrossEncoderRerank — fail-soft + truncation', () => {
  const results = () => [semantic('A', 0.9), semantic('B', 0.7), semantic('C', 0.95)];

  test('no-op (truncate only) when queryText empty', async () => {
    const out = await applyCrossEncoderRerank(results(), new StubReranker(() => 1), '', { limit: 2 });
    expect(out.map((r) => r.engram.id)).toEqual(['A', 'B']); // composite order, truncated
  });

  test('no-op when results empty', async () => {
    const out = await applyCrossEncoderRerank([], new StubReranker(() => 1), 'q', { limit: 5 });
    expect(out).toEqual([]);
  });

  test('no-op when reranker undefined', async () => {
    const out = await applyCrossEncoderRerank(results(), undefined, 'q', { limit: 3 });
    expect(out.map((r) => r.engram.id)).toEqual(['A', 'B', 'C']);
  });

  test('no-op when reranker not available', async () => {
    const stub = new StubReranker(() => 1);
    stub.available = false;
    const out = await applyCrossEncoderRerank(results(), stub, 'q', { limit: 3 });
    expect(out.map((r) => r.engram.id)).toEqual(['A', 'B', 'C']);
    expect(stub.calls).toHaveLength(0); // never invoked
  });

  test('fail-soft to composite order when reranker rejects', async () => {
    const throwing: Reranker = {
      isAvailable: () => true,
      rerank: async () => {
        throw new Error('sidecar crashed');
      },
    };
    const out = await applyCrossEncoderRerank(results(), throwing, 'q', { limit: 2 });
    expect(out.map((r) => r.engram.id)).toEqual(['A', 'B']);
  });

  test('fail-soft when reranker returns wrong-length scores', async () => {
    const wrongLen: Reranker = {
      isAvailable: () => true,
      rerank: async () => [0.9], // one score for 3 docs
    };
    const out = await applyCrossEncoderRerank(results(), wrongLen, 'q', { limit: 3 });
    expect(out.map((r) => r.engram.id)).toEqual(['A', 'B', 'C']);
  });

  test('real re-order: cross-encoder promotes B, truncates to limit', async () => {
    // Stub scores by document text: give B (object "mammals" present in all)
    // — instead score by id encoded in subject. Build distinct subjects.
    const rs = [
      semantic('A', 0.95, 'apples'),
      semantic('B', 0.70, 'bananas'),
      semantic('C', 0.90, 'cherries'),
    ];
    const stub = new StubReranker((doc) => (doc.includes('bananas') ? 5 : 0)); // raw logits
    const out = await applyCrossEncoderRerank(rs, stub, 'fruit', { limit: 2 });
    expect(out[0].engram.id).toBe('B'); // promoted by cross-encoder
    expect(out).toHaveLength(2); // truncated
    expect(stub.calls[0].documents).toEqual(['apples are mammals', 'bananas are mammals', 'cherries are mammals']);
  });

  test('limit defaults to results.length when unset', async () => {
    const out = await applyCrossEncoderRerank(results(), new StubReranker(() => 1), 'q');
    expect(out).toHaveLength(3);
  });

  test('candidate with no text still gets aligned score slot (space doc)', async () => {
    const rs = [semantic('A', 0.9, 'apples'), makeResult('B', 0.8, {})]; // B has no text
    const stub = new StubReranker((doc) => (doc.trim() === '' ? 9 : 0)); // pretend empty doc scores high
    const out = await applyCrossEncoderRerank(rs, stub, 'q', { limit: 2 });
    // The empty-text doc is sent as ' ' so the reranker still scores both;
    // alignment preserved (2 docs in, 2 scores out, merged without mismatch).
    expect(out).toHaveLength(2);
    expect(stub.calls[0].documents).toHaveLength(2);
  });

  test('all-empty-text candidates → no-op (cross-encoder cannot help)', async () => {
    const rs = [makeResult('A', 0.9, {}), makeResult('B', 0.8, {})];
    const stub = new StubReranker(() => 1);
    const out = await applyCrossEncoderRerank(rs, stub, 'q', { limit: 2 });
    expect(out.map((r) => r.engram.id)).toEqual(['A', 'B']);
    expect(stub.calls).toHaveLength(0); // skipped — no text to score
  });
});
