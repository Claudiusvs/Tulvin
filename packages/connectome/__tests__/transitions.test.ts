/**
 * Cross-type-transition + integration tests.
 *
 * Run with: bun test packages/connectome/__tests__/transitions.test.ts
 *
 * Covers:
 *   - Consolidation: cluster + summarize → Semantic + DERIVED_FROM edges
 *   - Automatization: high-retrieval Semantic → Implicit + AUTOMATIZED_FROM
 *   - Surfacing: high-firing Implicit → Episodic reflection (+ cooldown)
 *   - Conway aggregation: leaf episodics → general_event; tier walk-up
 *   - Prospective completion: Prospective(pending) → Prospective(completed) + Episodic
 *   - Cell assembly: PageRank centrality + reverberatory persistence
 *   - Workspace: open / bind / unbind / snapshot / close
 *   - Schema-meta: validates single layer; rejects meta-of-meta
 *   - Predictive: prefetch hits after recorded retrieval; surprise boosts salience
 *   - Uncertainty: surface high-uncertainty engrams; setUncertainty
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Connectome,
  MockSummarizer,
  isSemantic,
  isEpisodic,
  isImplicit,
  type SourceProvenance,
  type SemanticEngram,
} from '..';
import type { EmbeddingAdapter } from '../storage/embedding';

const SOURCE: SourceProvenance = {
  kind: 'agent',
  ref: 'phase-4b-test',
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
let summarizer: MockSummarizer;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'connectome-4b-test-'));
  summarizer = new MockSummarizer();
  connectome = new Connectome({
    sqlite: { path: ':memory:' },
    kuzu: { path: join(dir, 'kuzu') },
    embeddingAdapterOverride: new MockEmbeddingAdapter(),
    embeddingMode: 'eager',
    llm: summarizer,
  });
  connectome.init();
});

afterAll(async () => {
  await connectome.close();
  rmSync(dir, { recursive: true, force: true });
});

// ─── Consolidation ────────────────────────────────────────────────────────

describe('Consolidation: Episodic → Semantic', () => {
  test('clusters similar episodics + creates Semantic + DERIVED_FROM', async () => {
    // Add 5 nearly-identical episodics (same first-32-char prefix → identical embeddings)
    for (let i = 0; i < 5; i++) {
      await connectome.episodic.add({
        description: `consolidation-cluster-A pattern observation #${i}`,
        source: 'session',
        source_provenance: SOURCE,
      });
    }
    const initialCallCount = summarizer.callCount;
    const result = await connectome.consolidate({ minClusterSize: 3, clusterThreshold: 0.5 });
    expect(result.episodicsScanned).toBeGreaterThanOrEqual(5);
    expect(result.clustersConsolidated).toBeGreaterThanOrEqual(1);
    expect(result.semanticsCreated.length).toBeGreaterThanOrEqual(1);
    expect(summarizer.callCount).toBeGreaterThan(initialCallCount);
    // The created Semantic should exist in storage
    const sem = await connectome.storage.getEngram(result.semanticsCreated[0].id);
    expect(sem).not.toBeNull();
    expect(sem!.type).toBe('semantic');
  });

  test('skipLlm option produces deterministic output (no LLM call)', async () => {
    // Add fresh cluster
    for (let i = 0; i < 3; i++) {
      await connectome.episodic.add({
        description: `consolidation-cluster-B unique pattern #${i}`,
        source: 'session',
        source_provenance: SOURCE,
      });
    }
    const before = summarizer.callCount;
    const result = await connectome.consolidate({
      minClusterSize: 3,
      clusterThreshold: 0.5,
      skipLlm: true,
    });
    expect(summarizer.callCount).toBe(before);
    expect(result.clustersConsolidated).toBeGreaterThanOrEqual(1);
  });

  test('cluster too small → no consolidation', async () => {
    const tinyResult = await connectome.consolidate({ minClusterSize: 100 });
    expect(tinyResult.clustersConsolidated).toBe(0);
  });
});

// ─── Automatization ───────────────────────────────────────────────────────

describe('Automatization: Semantic → Implicit', () => {
  test('frequently-retrieved Semantic produces an Implicit + edge', async () => {
    const sem = await connectome.semantic.add({
      subject: 'automatize-test',
      predicate: 'should_become',
      object: 'implicit-procedural',
      subtype: 'general',
      source_provenance: SOURCE,
      base: { retrieval_count: 10 },
    });
    const result = await connectome.automatize({ accessThreshold: 5 });
    expect(result.candidatesAboveThreshold).toBeGreaterThan(0);
    const created = result.implicitsCreated.find((c) => c.sourceSemanticId === sem.id);
    expect(created).toBeDefined();
    const impl = await connectome.storage.getEngram(created!.id);
    expect(impl?.type).toBe('implicit');
    expect(isImplicit(impl!) && impl.content.subtype).toBe('procedural');
  });

  test('already-automatized Semantic is not double-processed', async () => {
    // Run again — same Semantic shouldn't generate another Implicit
    const result = await connectome.automatize({ accessThreshold: 5 });
    expect(result.alreadyAutomatized).toBeGreaterThan(0);
  });
});

// ─── Surfacing ────────────────────────────────────────────────────────────

describe('Surfacing: Implicit → Episodic', () => {
  test('high-firing Implicit surfaces as Episodic', async () => {
    await connectome.implicit.add({
      subtype: 'procedural',
      trigger_pattern: 'surfacing-test trigger',
      action: 'surfacing-test action',
      learning_source: 'test',
      source_provenance: SOURCE,
      base: { retrieval_count: 8 },
    });
    const result = await connectome.surfaceImplicit({ firingThreshold: 5 });
    expect(result.episodicsSurfaced.length).toBeGreaterThan(0);
    const ep = await connectome.storage.getEngram(result.episodicsSurfaced[0].id);
    expect(ep?.type).toBe('episodic');
    if (isEpisodic(ep!)) {
      expect(ep.content.description).toContain('I notice');
    }
  });

  test('cooldown prevents re-surfacing within window', async () => {
    const result = await connectome.surfaceImplicit({ firingThreshold: 5, cooldownDays: 30 });
    expect(result.cooldownSkipped).toBeGreaterThan(0);
  });
});

// ─── Conway aggregation ───────────────────────────────────────────────────

describe('Conway hierarchy aggregation', () => {
  test('orphan leaves cluster into general_event groups + walkUp resolves', async () => {
    // Three more episodics with a distinct pattern + same time bin
    const baseTime = Date.now();
    for (let i = 0; i < 3; i++) {
      await connectome.episodic.add({
        description: 'Conway-aggregation-distinct-cluster XXXX item ' + i,
        source: 'src',
        event_time: baseTime + i * 1000,
        source_provenance: SOURCE,
      });
    }
    const result = await connectome.aggregateLeaves({
      lookbackDays: 1,
      binWindowHours: 24,
      clusterThreshold: 0.5,
      minClusterSize: 2,
    });
    expect(result.groupsCreated.length).toBeGreaterThan(0);
    const groupId = result.groupsCreated[0].id;
    const memberLeaf = result.groupsCreated[0].memberIds[0];
    const up = connectome.episodic_group.walkUp(memberLeaf);
    expect(up.find((g) => g.id === groupId)).toBeDefined();
  });

  test('aggregateTier rejects non-adjacent transitions', async () => {
    await expect(
      connectome.aggregateTier('general_event', 'theme'),
    ).rejects.toThrow(/adjacent/);
  });
});

// ─── Prospective completion ──────────────────────────────────────────────

describe('Prospective → Episodic on completion', () => {
  test('completing a Prospective updates status + emits Episodic', async () => {
    const pr = await connectome.prospective.add({
      trigger_pattern: 'completion-test trigger',
      trigger_kind: 'event',
      intended_action: 'do the completion-test thing',
      completion_criteria: 'criteria met',
      source_provenance: SOURCE,
    });
    const result = await connectome.completeProspective({
      prospectiveId: pr.id,
      outcomeDescription: 'It went well.',
    });
    expect(result.prospectiveStatus).toBe('completed');
    const ep = await connectome.storage.getEngram(result.episodicId);
    expect(ep?.type).toBe('episodic');
    if (isEpisodic(ep!)) {
      expect(ep.content.description).toContain('Completed prospective');
      expect(ep.parent_id).toBe(pr.id);
    }
    const updated = await connectome.storage.getEngram(pr.id);
    if (updated && updated.type === 'prospective') {
      expect(updated.content.completion_status).toBe('completed');
    }
  });

  test('completing a non-Prospective throws', async () => {
    const ep = await connectome.episodic.addBasic('not a prospective', 'src', SOURCE);
    await expect(
      connectome.completeProspective({ prospectiveId: ep.id, outcomeDescription: 'x' }),
    ).rejects.toThrow(/not a Prospective/);
  });
});

// ─── Cell assembly + reverberatory ───────────────────────────────────────

describe('Cell assembly: PageRank centrality + reverberatory persistence', () => {
  test('PageRank assigns nonzero centrality to connected Semantics', async () => {
    const a = await connectome.semantic.add({
      subject: 'pagerank-A',
      predicate: 'p',
      object: 'X',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const b = await connectome.semantic.add({
      subject: 'pagerank-B',
      predicate: 'p',
      object: 'Y',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const c = await connectome.semantic.add({
      subject: 'pagerank-C',
      predicate: 'p',
      object: 'Z',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    // Build a small graph: A → B → C
    connectome.storage.kuzu.strengthenEdge(a.id, b.id, 0.5);
    connectome.storage.kuzu.strengthenEdge(b.id, c.id, 0.5);
    // Use a high topN so test engrams (with relatively low PR vs. the
    // many prior-test Semantics) appear in the result.
    const result = await connectome.cellAssembly({ topN: 1000 });
    expect(result.semanticsScored).toBeGreaterThanOrEqual(3);
    const aHub = result.hubs.find((h) => h.id === a.id);
    const bHub = result.hubs.find((h) => h.id === b.id);
    const cHub = result.hubs.find((h) => h.id === c.id);
    expect(aHub).toBeDefined();
    expect(bHub).toBeDefined();
    expect(cHub).toBeDefined();
    expect(cHub!.score).toBeGreaterThan(0);
    // C (sink) typically has higher PR than A (source-only)
    expect(cHub!.score).toBeGreaterThan(aHub!.score);
  });

  test('reverberatory persistence extends Working bound to a hub', async () => {
    const a = await connectome.semantic.add({
      subject: 'reverb-target',
      predicate: 'p',
      object: 'O',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const w = await connectome.working.add({
      session_id: 'reverb-session',
      content: 'bound-to-hub',
      binding_refs: [a.id],
      expires_at: Date.now() + 60_000,
      source_provenance: SOURCE,
    });
    const before = await connectome.storage.getEngram(w.id);
    const result = await connectome.cellAssembly({
      topN: 50,
      reverberatoryExtensionMs: 60 * 60 * 1000,
    });
    const boosted = result.workingBoosted.find((x) => x.id === w.id);
    expect(boosted).toBeDefined();
    expect(boosted!.newExpiresAt).toBeGreaterThan(boosted!.oldExpiresAt);
    const after = await connectome.storage.getEngram(w.id);
    if (after && after.type === 'working' && before && before.type === 'working') {
      expect(after.content.expires_at).toBeGreaterThan(before.content.expires_at);
    }
  });
});

// ─── Workspace (Episodic Buffer) ──────────────────────────────────────────

describe('Episodic Buffer workspace', () => {
  test('open / bind / snapshot / close', async () => {
    const ep = await connectome.episodic.addBasic('workspace-bind-target-1', 'src', SOURCE);
    const sem = await connectome.semantic.addBasic('workspace', 'binds', 'multimodal-content', 'general', SOURCE);
    const ws = await connectome.workspace({
      session_id: 'ws-test',
      source_provenance: SOURCE,
      description: 'composing reasoning thread',
    });
    expect(ws).toBeDefined();
    const merged = await ws.bind([ep.id, sem.id]);
    expect(merged).toEqual([ep.id, sem.id]);
    const snap = await ws.snapshot();
    expect(snap.refs.length).toBe(2);
    expect(snap.resolved.length).toBe(2);
    const closed = await ws.close();
    expect(closed).toBe(true);
    expect(connectome.storage.sqlite.get(ws.workingEngramId)).toBeNull();
  });

  test('unbind removes specific refs', async () => {
    const ep1 = await connectome.episodic.addBasic('ws-unbind-1', 'src', SOURCE);
    const ep2 = await connectome.episodic.addBasic('ws-unbind-2', 'src', SOURCE);
    const ws = await connectome.workspace({
      session_id: 'ws-unbind',
      source_provenance: SOURCE,
      initialRefs: [ep1.id, ep2.id],
    });
    const remaining = await ws.unbind([ep1.id]);
    expect(remaining).toEqual([ep2.id]);
    await ws.close();
  });
});

// ─── Schema-meta-engrams ─────────────────────────────────────────────────

describe('Schema-meta-engrams (single-layer guard)', () => {
  test('non-meta semantic passes validation', async () => {
    const r = await connectome.semantic.add({
      subject: 'plain-fact-A',
      predicate: 'is',
      object: 'a-string-not-an-id',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const engram = (await connectome.storage.getEngram(r.id))! as SemanticEngram;
    const result = connectome.validateSchemaMeta(engram);
    expect(result.isMeta).toBe(false);
    expect(result.rejected).toBe(false);
  });

  test('single-layer meta passes', async () => {
    const base = await connectome.semantic.add({
      subject: 'meta-base',
      predicate: 'is',
      object: 'a base concept',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const metaEngram: SemanticEngram = {
      ...(await connectome.storage.getEngram(
        (await connectome.semantic.add({
          subject: 'meta-relation',
          predicate: 'is_kind_of',
          object: base.id,           // points at the base Semantic
          subtype: 'general',
          source_provenance: SOURCE,
        })).id,
      ))! as SemanticEngram,
    };
    const result = connectome.validateSchemaMeta(metaEngram);
    expect(result.isMeta).toBe(true);
    expect(result.parentId).toBe(base.id);
    expect(result.rejected).toBe(false);
  });

  test('meta-of-meta is rejected', async () => {
    const base = await connectome.semantic.add({
      subject: 'meta3-base',
      predicate: 'is',
      object: 'plain string',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const meta1 = await connectome.semantic.add({
      subject: 'meta3-layer-1',
      predicate: 'is_kind_of',
      object: base.id,
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const meta2: SemanticEngram = {
      ...(await connectome.storage.getEngram(
        (await connectome.semantic.add({
          subject: 'meta3-layer-2',
          predicate: 'is_kind_of',
          object: meta1.id,
          subtype: 'general',
          source_provenance: SOURCE,
        })).id,
      ))! as SemanticEngram,
    };
    const result = connectome.validateSchemaMeta(meta2);
    expect(result.isMeta).toBe(true);
    expect(result.rejected).toBe(true);
    expect(result.rejectReason).toContain('single-layer');
  });

  test('metaChildren returns all metas pointing at a parent', async () => {
    const base = await connectome.semantic.add({
      subject: 'metachild-base',
      predicate: 'is',
      object: 'plain',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    await connectome.semantic.add({
      subject: 'metachild-1',
      predicate: 'is_kind_of',
      object: base.id,
      subtype: 'general',
      source_provenance: SOURCE,
    });
    await connectome.semantic.add({
      subject: 'metachild-2',
      predicate: 'contradicts',
      object: base.id,
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const children = connectome.metaChildren(base.id);
    expect(children.length).toBeGreaterThanOrEqual(2);
  });
});

// ─── Predictive coding (prefetch + surprise) ─────────────────────────────

describe('Predictive coding (prefetch + surprise)', () => {
  test('repeated retrieval populates prediction → prefetch returns hits', async () => {
    const r = await connectome.semantic.add({
      subject: 'predictive-test-target',
      predicate: 'p',
      object: 'predictive-test-object-zzzx',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const queryText = 'predictive-test-target predictive-test-object-zzzx';
    // First retrieve — registers in the prediction model
    await connectome.retrieve({ text: queryText, limit: 5, session_id: 'pred-1' });
    // Same context → fingerprint-match in the prediction table → prefetch hits
    const hits = connectome.prefetch(queryText, 5);
    expect(hits.length).toBeGreaterThan(0);
    // (Hits may or may not include the specific engram `r` — depends on
    // which engrams the underlying retrieve() returned, which is what the
    // predictive model actually learned. The behavior we assert: prefetch
    // returns SOMETHING for a previously-seen context fingerprint.)
  });

  test('recordSurprise increases salience for surprise engrams', async () => {
    const r = await connectome.semantic.add({
      subject: 'surprise-target',
      predicate: 'p',
      object: 'surprise-target-object',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const before = (await connectome.storage.getEngram(r.id))!;
    const beforeSalience = before.salience_score;
    const engram = (await connectome.storage.getEngram(r.id))!;
    await connectome.recordSurprise('surprise-fresh-context-XYZ', [engram]);
    const after = (await connectome.storage.getEngram(r.id))!;
    expect(after.salience_score).toBeGreaterThan(beforeSalience);
  });
});

// ─── Uncertainty surfacing ───────────────────────────────────────────────

describe('Uncertainty surfacing (free-energy reduction)', () => {
  test('engrams above threshold are surfaced', async () => {
    const r = await connectome.semantic.add({
      subject: 'uncertainty-test',
      predicate: 'p',
      object: 'o',
      subtype: 'general',
      source_provenance: SOURCE,
      base: { uncertainty: 0.8 },
    });
    const surfaced = connectome.surfaceUncertainty({ threshold: 0.5 });
    expect(surfaced.find((e) => e.id === r.id)).toBeDefined();
  });

  test('engrams below threshold are NOT surfaced', async () => {
    const r = await connectome.semantic.add({
      subject: 'low-uncertainty',
      predicate: 'p',
      object: 'o',
      subtype: 'general',
      source_provenance: SOURCE,
      base: { uncertainty: 0.1 },
    });
    const surfaced = connectome.surfaceUncertainty({ threshold: 0.5 });
    expect(surfaced.find((e) => e.id === r.id)).toBeUndefined();
  });

  test('setUncertainty + stats roundtrip', async () => {
    const r = await connectome.semantic.add({
      subject: 'set-uncertainty-test',
      predicate: 'p',
      object: 'o',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    connectome.uncertaintySurfacer.setUncertainty(r.id, 0.95);
    const updated = (await connectome.storage.getEngram(r.id))!;
    expect(updated.uncertainty).toBe(0.95);
    const stats = connectome.uncertaintySurfacer.stats();
    expect(stats.total).toBeGreaterThan(0);
    expect(stats.max).toBeGreaterThanOrEqual(0.95);
  });
});
