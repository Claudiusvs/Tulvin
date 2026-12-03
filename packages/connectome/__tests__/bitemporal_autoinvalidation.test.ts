/**
 * Bi-temporal as-of + automatic edge-invalidation-on-contradiction.
 * Connectome graph-harvest.
 *
 * Run with: bun test packages/connectome/__tests__/bitemporal_autoinvalidation.test.ts
 *
 * Tests:
 *   - Adding a contradicting fact auto-invalidates the prior (same
 *     subject+predicate, different object → prior gets valid_to + expired_at).
 *   - The prior is excluded from validAt() after auto-invalidation.
 *   - The new fact IS included in validAt().
 *   - A non-contradicting add (different predicate) does NOT invalidate.
 *   - autoInvalidate: false skips the auto-invalidation pass.
 *   - listBySubjectPredicate() returns only currently-active facts.
 *   - The asOf axis: validAt(T) returns the correct temporal slice.
 *   - Multiple priors for same subject+predicate are ALL invalidated.
 *   - supersede() explicit call still retires the prior (unchanged behaviour).
 *   - Namespace scoping: contradiction detection is namespace-scoped.
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome } from '../engram';
import type { EmbeddingAdapter } from '../storage/embedding';
import type { SourceProvenance } from '../types';

const SOURCE: SourceProvenance = {
  kind: 'agent',
  ref: 'p3-test',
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
  dir = mkdtempSync(join(tmpdir(), 'connectome-p3-test-'));
  connectome = new Connectome({
    sqlite: { path: ':memory:' },
    kuzu: { path: join(dir, 'kuzu') },
    embeddingAdapterOverride: new MockEmbeddingAdapter(),
    embeddingMode: 'lazy',
  });
  connectome.init();
});

afterAll(async () => {
  await connectome.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('auto-invalidation on contradiction', () => {
  test('contradicting fact auto-invalidates the prior', async () => {
    // Write initial fact: Alice lives_in "Cambridge"
    const prior = await connectome.semantic.add({
      subject: 'Alice',
      predicate: 'lives_in',
      object: 'Cambridge',
      subtype: 'autobiographical_fact',
      source_provenance: SOURCE,
    });

    // Write contradicting fact: Alice lives_in "Lisbon"
    await connectome.semantic.add({
      subject: 'Alice',
      predicate: 'lives_in',
      object: 'Lisbon',
      subtype: 'autobiographical_fact',
      source_provenance: SOURCE,
    });

    // Prior should now have valid_to and expired_at set
    const priorAfter = await connectome.storage.getEngram(prior.id) as any;
    expect(priorAfter).not.toBeNull();
    expect(priorAfter.content.valid_to).toBeDefined();
    expect(priorAfter.content.expired_at).toBeDefined();
    expect(typeof priorAfter.content.valid_to).toBe('number');
  });

  test('prior is excluded from validAt() after auto-invalidation', async () => {
    const priorResult = await connectome.semantic.add({
      subject: 'Grace',
      predicate: 'role_is',
      object: 'butler',
      subtype: 'autobiographical_fact',
      source_provenance: SOURCE,
    });

    // Introduce contradiction
    await connectome.semantic.add({
      subject: 'Grace',
      predicate: 'role_is',
      object: 'head_of_staff',
      subtype: 'autobiographical_fact',
      source_provenance: SOURCE,
    });

    const now = Date.now();
    const valid = connectome.semantic.validAt(now);
    // The prior (butler) should NOT appear in the current valid snapshot
    expect(valid.find((e) => e.id === priorResult.id)).toBeUndefined();
  });

  test('new contradicting fact IS included in validAt()', async () => {
    const _prior = await connectome.semantic.add({
      subject: 'Ada',
      predicate: 'base_is',
      object: 'clock_tower',
      subtype: 'autobiographical_fact',
      source_provenance: SOURCE,
    });

    const newResult = await connectome.semantic.add({
      subject: 'Ada',
      predicate: 'base_is',
      object: 'lab',
      subtype: 'autobiographical_fact',
      source_provenance: SOURCE,
    });

    const now = Date.now();
    const valid = connectome.semantic.validAt(now);
    expect(valid.find((e) => e.id === newResult.id)).toBeDefined();
  });

  test('non-contradicting add (different predicate) does NOT invalidate', async () => {
    const fact1 = await connectome.semantic.add({
      subject: 'Ada',
      predicate: 'drives',
      object: 'Batmobile',
      subtype: 'autobiographical_fact',
      source_provenance: SOURCE,
    });

    // Different predicate — NOT a contradiction for 'drives'
    await connectome.semantic.add({
      subject: 'Ada',
      predicate: 'wears',
      object: 'cape',
      subtype: 'autobiographical_fact',
      source_provenance: SOURCE,
    });

    const fact1After = await connectome.storage.getEngram(fact1.id) as any;
    // fact1 should still be active (valid_to and expired_at not set)
    expect(fact1After.content.valid_to).toBeUndefined();
    expect(fact1After.content.expired_at).toBeUndefined();
  });

  test('autoInvalidate: false skips the auto-invalidation pass', async () => {
    const prior = await connectome.semantic.add({
      subject: 'Edsger',
      predicate: 'rank_is',
      object: 'commissioner',
      subtype: 'autobiographical_fact',
      source_provenance: SOURCE,
    });

    // Same subject+predicate, different object, but autoInvalidate: false
    await connectome.semantic.add({
      subject: 'Edsger',
      predicate: 'rank_is',
      object: 'detective',  // different object, would normally invalidate
      subtype: 'autobiographical_fact',
      source_provenance: SOURCE,
      autoInvalidate: false,
    });

    // Prior should still be active
    const priorAfter = await connectome.storage.getEngram(prior.id) as any;
    expect(priorAfter.content.valid_to).toBeUndefined();
    expect(priorAfter.content.expired_at).toBeUndefined();
  });

  test('listBySubjectPredicate() returns only currently-active facts', async () => {
    const prior = await connectome.semantic.add({
      subject: 'Margaret',
      predicate: 'title_is',
      object: 'CEO',
      subtype: 'autobiographical_fact',
      source_provenance: SOURCE,
    });

    // Contradiction → prior auto-invalidated
    const current = await connectome.semantic.add({
      subject: 'Margaret',
      predicate: 'title_is',
      object: 'CTO',
      subtype: 'autobiographical_fact',
      source_provenance: SOURCE,
    });

    const active = connectome.semantic.listBySubjectPredicate('Margaret', 'title_is');
    expect(active.find((e) => e.id === prior.id)).toBeUndefined();  // retired
    expect(active.find((e) => e.id === current.id)).toBeDefined();  // active
    expect(active.length).toBe(1);
  });

  test('asOf axis: validAt(T) returns the correct temporal slice', async () => {
    const t0 = 1_000_000;
    const t1 = 2_000_000;
    const t2 = 3_000_000;

    const factA = await connectome.semantic.add({
      subject: 'Lab',
      predicate: 'security_level_is',
      object: 'alpha',
      subtype: 'general',
      valid_from: t0,
      valid_to: t1,         // expired at t1
      source_provenance: SOURCE,
      autoInvalidate: false,
    });

    const factB = await connectome.semantic.add({
      subject: 'Lab',
      predicate: 'security_level_is',
      object: 'omega',
      subtype: 'general',
      valid_from: t1,       // starts at t1
      source_provenance: SOURCE,
      autoInvalidate: false,
    });

    // At t0+500 (between t0 and t1): factA valid, factB not yet
    const atT0mid = connectome.semantic.validAt(t0 + 500);
    expect(atT0mid.find((e) => e.id === factA.id)).toBeDefined();
    expect(atT0mid.find((e) => e.id === factB.id)).toBeUndefined();

    // At t2 (after t1): factA expired, factB valid
    const atT2 = connectome.semantic.validAt(t2);
    expect(atT2.find((e) => e.id === factA.id)).toBeUndefined();
    expect(atT2.find((e) => e.id === factB.id)).toBeDefined();
  });

  test('multiple priors for same subject+predicate are ALL invalidated', async () => {
    // Write two "parallel" facts (autoInvalidate: false to avoid cascade)
    const prior1 = await connectome.semantic.add({
      subject: 'Linus',
      predicate: 'suit_color_is',
      object: 'red',
      subtype: 'general',
      source_provenance: SOURCE,
      autoInvalidate: false,
    });

    const prior2 = await connectome.semantic.add({
      subject: 'Linus',
      predicate: 'suit_color_is',
      object: 'green',
      subtype: 'general',
      source_provenance: SOURCE,
      autoInvalidate: false,
    });

    // Now write the real one with autoInvalidate (should blow away both)
    const current = await connectome.semantic.add({
      subject: 'Linus',
      predicate: 'suit_color_is',
      object: 'blue',
      subtype: 'general',
      source_provenance: SOURCE,
      autoInvalidate: true,
    });

    const prior1After = await connectome.storage.getEngram(prior1.id) as any;
    const prior2After = await connectome.storage.getEngram(prior2.id) as any;
    expect(prior1After.content.valid_to).toBeDefined();
    expect(prior2After.content.valid_to).toBeDefined();

    const active = connectome.semantic.listBySubjectPredicate('Linus', 'suit_color_is');
    expect(active.length).toBe(1);
    expect(active[0].id).toBe(current.id);
  });

  test('supersede() explicit call still retires the prior', async () => {
    const prior = await connectome.semantic.add({
      subject: 'Lab',
      predicate: 'location_is',
      object: 'beneath_the_old_library',
      subtype: 'autobiographical_fact',
      source_provenance: SOURCE,
    });

    const next = await connectome.semantic.supersede(prior.id, {
      subject: 'Lab',
      predicate: 'location_is',
      object: 'beneath_the_tower',
      subtype: 'autobiographical_fact',
      source_provenance: SOURCE,
    });

    const priorAfter = await connectome.storage.getEngram(prior.id) as any;
    expect(priorAfter.content.valid_to).toBeDefined();
    expect(priorAfter.content.expired_at).toBeDefined();
    const newEngram = await connectome.storage.getEngram(next.id) as any;
    expect(newEngram.content.object).toBe('beneath_the_tower');
  });

  test('same-object add does NOT trigger auto-invalidation (idempotent)', async () => {
    const first = await connectome.semantic.add({
      subject: 'Barbara',
      predicate: 'manages_is',
      object: 'AcmeTech',
      subtype: 'general',
      source_provenance: SOURCE,
    });

    // Same subject+predicate+object — should NOT invalidate
    await connectome.semantic.add({
      subject: 'Barbara',
      predicate: 'manages_is',
      object: 'AcmeTech',
      subtype: 'general',
      source_provenance: SOURCE,
    });

    const firstAfter = await connectome.storage.getEngram(first.id) as any;
    // Should still be active
    expect(firstAfter.content.valid_to).toBeUndefined();
  });

  test('namespace-scoped: contradiction detection isolated per namespace', async () => {
    // Namespace A: Alice is "engineer"
    const aliceA = await connectome.semantic.add({
      subject: 'Hart',
      predicate: 'identity_is',
      object: 'engineer',
      subtype: 'conceptual_self',
      namespace: 'ns-grace',
      source_provenance: SOURCE,
    });

    // Namespace B: Hart is "engineer" — different namespace, should NOT invalidate aliceA
    const adaB = await connectome.semantic.add({
      subject: 'Hart',
      predicate: 'identity_is',
      object: 'engineer',
      subtype: 'conceptual_self',
      namespace: 'ns-ada',
      source_provenance: SOURCE,
    });

    // aliceA (ns-grace) should still be active
    const aliceAAfter = await connectome.storage.getEngram(aliceA.id) as any;
    expect(aliceAAfter.content.valid_to).toBeUndefined();

    // adaB (ns-ada) should also be active
    const adaBAfter = await connectome.storage.getEngram(adaB.id) as any;
    expect(adaBAfter.content.valid_to).toBeUndefined();
  });
});
