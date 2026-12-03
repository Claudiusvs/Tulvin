/**
 * Cognitive Map Layer — tests.
 *
 * Run: bun test packages/connectome/cognitive_map/cognitive_map.test.ts
 */

import { describe, expect, test } from 'bun:test';
import { computeLoci, spatialProximityScore, generateAtlasHTML } from '../cognitive_map';
import type { LocusInput, AtlasNode } from '../cognitive_map';

// ─── computeLoci ──────────────────────────────────────────────────────────────

describe('computeLoci', () => {
  test('T1: every engram in a set of 8 gets a locus', () => {
    // 8 random 4-dim embeddings
    const engrams: LocusInput[] = Array.from({ length: 8 }, (_, i) => ({
      id: `e-${i}`,
      embedding: [Math.sin(i), Math.cos(i), Math.sin(i * 2), Math.cos(i * 2)],
    }));
    const loci = computeLoci(engrams);
    expect(loci.size).toBe(8);
    for (const [, locus] of loci) {
      expect(Array.isArray(locus)).toBe(true);
      expect(locus.length).toBe(2);
      expect(Number.isFinite(locus[0])).toBe(true);
      expect(Number.isFinite(locus[1])).toBe(true);
    }
  });

  test('T2: nearby embeddings produce nearby loci', () => {
    // Two clusters: A-cluster (embeddings ~[1,0,0,…]) and B-cluster (~[0,1,0,…])
    // Each cluster's within-cluster distances should be smaller than cross-cluster.
    const dim = 16;
    const makeEmbedding = (base: number[], noise: number, seed: number): number[] =>
      base.map((v, j) => v + noise * Math.sin(seed * 7 + j));

    const baseA = Array.from({ length: dim }, (_, j) => (j < dim / 2 ? 1.0 : 0.0));
    const baseB = Array.from({ length: dim }, (_, j) => (j < dim / 2 ? 0.0 : 1.0));

    const engrams: LocusInput[] = [
      ...Array.from({ length: 4 }, (_, i) => ({ id: `a-${i}`, embedding: makeEmbedding(baseA, 0.05, i) })),
      ...Array.from({ length: 4 }, (_, i) => ({ id: `b-${i}`, embedding: makeEmbedding(baseB, 0.05, i + 4) })),
    ];

    const loci = computeLoci(engrams);

    // Compute average within-A and within-B distances
    const euclidean = (p: [number, number], q: [number, number]) =>
      Math.hypot(p[0] - q[0], p[1] - q[1]);

    const aLoci = ['a-0', 'a-1', 'a-2', 'a-3'].map((id) => loci.get(id)!);
    const bLoci = ['b-0', 'b-1', 'b-2', 'b-3'].map((id) => loci.get(id)!);

    let withinA = 0, withinB = 0, crossAB = 0;
    let countIn = 0, countCross = 0;

    for (let i = 0; i < aLoci.length; i++) {
      for (let j = i + 1; j < aLoci.length; j++) {
        withinA += euclidean(aLoci[i], aLoci[j]);
        countIn++;
      }
    }
    for (let i = 0; i < bLoci.length; i++) {
      for (let j = i + 1; j < bLoci.length; j++) {
        withinB += euclidean(bLoci[i], bLoci[j]);
        countIn++;
      }
    }
    for (const a of aLoci) {
      for (const b of bLoci) {
        crossAB += euclidean(a, b);
        countCross++;
      }
    }

    const avgWithin = (withinA + withinB) / countIn;
    const avgCross = crossAB / countCross;

    // Nearby embeddings should produce nearby loci:
    // cross-cluster distance should exceed within-cluster distance.
    expect(avgCross).toBeGreaterThan(avgWithin);
  });

  test('T3: edge case — 0 engrams returns empty Map', () => {
    const loci = computeLoci([]);
    expect(loci.size).toBe(0);
  });

  test('T4: edge case — 1 engram gets locus [0, 0]', () => {
    const loci = computeLoci([{ id: 'single', embedding: [1, 2, 3] }]);
    expect(loci.size).toBe(1);
    expect(loci.get('single')).toEqual([0, 0]);
  });

  test('T5: edge case — 2 engrams both get valid loci', () => {
    const loci = computeLoci([
      { id: 'x', embedding: [1, 0] },
      { id: 'y', embedding: [0, 1] },
    ]);
    expect(loci.size).toBe(2);
    const lx = loci.get('x')!;
    const ly = loci.get('y')!;
    expect(Number.isFinite(lx[0]) && Number.isFinite(lx[1])).toBe(true);
    expect(Number.isFinite(ly[0]) && Number.isFinite(ly[1])).toBe(true);
  });
});

// ─── spatialProximityScore ────────────────────────────────────────────────────

describe('spatialProximityScore', () => {
  test('T6: same location → score === 1.0', () => {
    const p: [number, number] = [3.14, -2.72];
    expect(spatialProximityScore(p, p)).toBe(1.0);
  });

  test('T7: far points score lower than near points', () => {
    const origin: [number, number] = [0, 0];
    const near: [number, number] = [0.1, 0.1];
    const far: [number, number] = [100, 100];
    const scoreNear = spatialProximityScore(origin, near);
    const scoreFar = spatialProximityScore(origin, far);
    expect(scoreNear).toBeGreaterThan(scoreFar);
  });

  test('T8: score is in [0, 1]', () => {
    const pairs: Array<[[number, number], [number, number]]> = [
      [[0, 0], [0, 0]],
      [[1, 0], [0, 1]],
      [[-100, 50], [200, -300]],
    ];
    for (const [a, b] of pairs) {
      const s = spatialProximityScore(a, b);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(1);
    }
  });

  test('T9: symmetry — score(a, b) === score(b, a)', () => {
    const a: [number, number] = [1.5, -2.3];
    const b: [number, number] = [-0.5, 4.1];
    expect(spatialProximityScore(a, b)).toBe(spatialProximityScore(b, a));
  });
});

// ─── generateAtlasHTML ───────────────────────────────────────────────────────

describe('generateAtlasHTML', () => {
  test('T10: HTML atlas contains <svg and correct node count', () => {
    const nodes: AtlasNode[] = Array.from({ length: 6 }, (_, i) => ({
      id: `n-${i}`,
      locus: [Math.cos(i), Math.sin(i)],
      community_id: i % 3,
      content_preview: `Preview for node ${i}`,
    }));
    const html = generateAtlasHTML(nodes);
    expect(html).toContain('<svg');
    expect(html).toContain('</svg>');
    // Should have 6 circle elements
    const circleMatches = html.match(/<circle/g) ?? [];
    expect(circleMatches.length).toBe(6);
    // Should mention the node count
    expect(html).toContain('6 engrams');
  });

  test('T11: empty node list returns minimal HTML without crash', () => {
    const html = generateAtlasHTML([]);
    expect(typeof html).toBe('string');
    expect(html.length).toBeGreaterThan(0);
  });

  test('T12: content_preview is included as tooltip', () => {
    const nodes: AtlasNode[] = [
      { id: 'a', locus: [0, 0], content_preview: 'hello world' },
    ];
    const html = generateAtlasHTML(nodes);
    expect(html).toContain('hello world');
  });
});
