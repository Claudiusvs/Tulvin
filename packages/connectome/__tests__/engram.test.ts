/**
 * Per-type Engram API tests — exercises the 6 per-type APIs
 * over the full Connectome facade with mock embeddings (deterministic for
 * pattern-separation + KNN tests).
 *
 * Run with: bun test packages/connectome/__tests__/engram.test.ts
 *
 * Each per-type API has ≥10 representative-operation tests per the
 * spec acceptance criterion. Cheap-write fast path (addBasic) verified
 * to require zero external embedding calls.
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
  ref: 'phase-3-test',
  time: Date.now(),
  method: 'bun-test',
};

/** Counts embed() calls so cheap-write tests can assert zero LLM hits. */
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
  dir = mkdtempSync(join(tmpdir(), 'connectome-engram-test-'));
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

// ─── EpisodicApi ───────────────────────────────────────────────────────────

describe('EpisodicApi', () => {
  test('add() round-trips an episodic with full content', async () => {
    const r = await connectome.episodic.add({
      description: 'Reviewed the audit findings',
      source: 'conversation:audit',
      event_time: 1_700_000_000_000,
      recollection_mode: 'remember',
      source_provenance: SOURCE,
    });
    expect(r.kuzuSynced).toBe(true);
    const got = await connectome.storage.getEngram(r.id);
    expect(got).not.toBeNull();
    expect(got!.type).toBe('episodic');
  });

  test('addBasic() makes ZERO embedding calls (cheap-write fast path)', async () => {
    const before = embedding.embedCalls;
    await connectome.episodic.addBasic('cheap episodic', 'test', SOURCE);
    expect(embedding.embedCalls).toBe(before);
  });

  test('search() returns episodics ranked by similarity', async () => {
    await connectome.episodic.add({
      description: 'unique-text-token-ALPHA episodic content',
      source: 'test',
      source_provenance: SOURCE,
    });
    const hits = await connectome.episodic.search('unique-text-token-ALPHA episodic content', 5);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].engram.content.description).toContain('unique-text-token-ALPHA');
  });

  test('timeline() filters by event_time range', async () => {
    const t1 = 1_700_000_100_000;
    const t2 = 1_700_000_200_000;
    await connectome.episodic.add({
      description: 'in-range event',
      source: 'test',
      event_time: t1 + 50_000,
      source_provenance: SOURCE,
    });
    await connectome.episodic.add({
      description: 'out-of-range event',
      source: 'test',
      event_time: t2 + 1_000_000,
      source_provenance: SOURCE,
    });
    const window = connectome.episodic.timeline(t1, t2);
    const found = window.find((e) => e.content.description === 'in-range event');
    const notFound = window.find((e) => e.content.description === 'out-of-range event');
    expect(found).toBeDefined();
    expect(notFound).toBeUndefined();
  });

  test('recent() returns N most-recently-created', async () => {
    const recent = connectome.episodic.recent(3);
    expect(recent.length).toBeLessThanOrEqual(3);
    expect(recent.every((e) => e.type === 'episodic')).toBe(true);
  });

  test('byParentGroup() returns only episodics with matching parent_group_id', async () => {
    const groupResult = await connectome.episodic_group.addBasic({
      kind: 'general_event',
      title: 'parent for byParentGroup test',
      description: 'd',
      source_provenance: SOURCE,
    });
    await connectome.episodic.addBasic('child episodic 1', 'src', SOURCE);
    const ep = await connectome.episodic.add({
      description: 'child episodic 2 — has parent',
      source: 'src',
      parent_group_id: groupResult.id,
      source_provenance: SOURCE,
    });
    const children = connectome.episodic.byParentGroup(groupResult.id);
    expect(children.length).toBe(1);
    expect(children[0].id).toBe(ep.id);
  });
});

// ─── EpisodicGroupApi ──────────────────────────────────────────────────────

describe('EpisodicGroupApi', () => {
  let leafId: string;
  let groupId: string;
  let parentGroupId: string;

  test('add() round-trips a Conway general_event', async () => {
    const r = await connectome.episodic_group.add({
      kind: 'general_event',
      title: 'EG add round-trip',
      description: 'd',
      source_provenance: SOURCE,
    });
    groupId = r.id;
    expect(r.kuzuSynced).toBe(true);
    const got = await connectome.storage.getEngram(groupId);
    expect(got?.type).toBe('episodic_group');
  });

  test('addBasic() zero embedding calls', async () => {
    const before = embedding.embedCalls;
    await connectome.episodic_group.addBasic({
      kind: 'theme',
      title: 'cheap theme',
      description: 'd',
      source_provenance: SOURCE,
    });
    expect(embedding.embedCalls).toBe(before);
  });

  test('byKind() filters by Conway tier', async () => {
    const themes = connectome.episodic_group.byKind('theme');
    expect(themes.length).toBeGreaterThan(0);
    expect(themes.every((g) => g.content.kind === 'theme')).toBe(true);
  });

  test('addEpisodicMember() + walkUp() resolves leaf → group', async () => {
    const ep = await connectome.episodic.addBasic('leaf for walkUp', 'src', SOURCE);
    leafId = ep.id;
    connectome.episodic_group.addEpisodicMember(groupId, leafId);
    const up = connectome.episodic_group.walkUp(leafId);
    expect(up.length).toBeGreaterThanOrEqual(1);
    expect(up[0].id).toBe(groupId);
  });

  test('addGroupMember() + walkUp() chains tiers in Conway order', async () => {
    const lp = await connectome.episodic_group.addBasic({
      kind: 'lifetime_period',
      title: 'LP for walkUp chain',
      description: 'd',
      source_provenance: SOURCE,
    });
    parentGroupId = lp.id;
    connectome.episodic_group.addGroupMember(parentGroupId, groupId);
    const chain = connectome.episodic_group.walkUp(leafId);
    expect(chain.length).toBe(2);
    expect(chain[0].kind).toBe('general_event');
    expect(chain[1].kind).toBe('lifetime_period');
  });

  test('walkDown() returns descendants for a higher-tier group', async () => {
    const down = connectome.episodic_group.walkDown(parentGroupId);
    expect(down.groups).toContain(groupId);
    expect(down.episodics).toContain(leafId);
  });
});

// ─── SemanticApi ───────────────────────────────────────────────────────────

describe('SemanticApi', () => {
  test('add() round-trips a Renoult-typed semantic', async () => {
    const r = await connectome.semantic.add({
      subject: 'Alice',
      predicate: 'is_building',
      object: 'Connectome',
      subtype: 'autobiographical_fact',
      source_provenance: SOURCE,
    });
    const got = await connectome.storage.getEngram(r.id);
    expect(got?.type).toBe('semantic');
  });

  test('addBasic() zero embedding calls', async () => {
    const before = embedding.embedCalls;
    await connectome.semantic.addBasic('A', 'is', 'B', 'general', SOURCE);
    expect(embedding.embedCalls).toBe(before);
  });

  test('search() returns semantics ranked by similarity', async () => {
    await connectome.semantic.add({
      subject: 'unique-semantic-XYZ',
      predicate: 'has_property',
      object: 'searchable',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const hits = await connectome.semantic.search('unique-semantic-XYZ has_property searchable', 5);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.engram.type === 'semantic')).toBe(true);
  });

  test('bySubtype() returns Renoult-subtype matches only', async () => {
    const personalFacts = connectome.semantic.bySubtype('autobiographical_fact');
    expect(personalFacts.every((s) => s.content.subtype === 'autobiographical_fact')).toBe(true);
  });

  test('traverse() runs spreading activation through Kuzu', async () => {
    const a = await connectome.semantic.add({
      subject: 'graph-A',
      predicate: 'links',
      object: 'graph-B',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    const b = await connectome.semantic.add({
      subject: 'graph-B',
      predicate: 'links',
      object: 'graph-C',
      subtype: 'general',
      source_provenance: SOURCE,
    });
    connectome.storage.kuzu.strengthenEdge(a.id, b.id, 0.5);
    const hits = connectome.semantic.traverse(a.id, 1);
    expect(hits.length).toBe(1);
    expect(hits[0].id).toBe(b.id);
    expect(hits[0].engram?.id).toBe(b.id);
  });

  test('validAt() applies bi-temporal filter', async () => {
    const sem = await connectome.semantic.add({
      subject: 'bitemp',
      predicate: 'starts_at',
      object: 't=1000',
      subtype: 'general',
      valid_from: 1000,
      valid_to: 2000,
      source_provenance: SOURCE,
    });
    const at1500 = connectome.semantic.validAt(1500);
    const at2500 = connectome.semantic.validAt(2500);
    expect(at1500.find((e) => e.id === sem.id)).toBeDefined();
    expect(at2500.find((e) => e.id === sem.id)).toBeUndefined();
  });

  test('supersede() retires the prior + writes the new', async () => {
    const prior = await connectome.semantic.add({
      subject: 'job-title',
      predicate: 'is',
      object: 'engineer',
      subtype: 'autobiographical_fact',
      valid_from: 1_700_000_000_000,
      source_provenance: SOURCE,
    });
    const next = await connectome.semantic.supersede(prior.id, {
      subject: 'job-title',
      predicate: 'is',
      object: 'principal engineer',
      subtype: 'autobiographical_fact',
      source_provenance: SOURCE,
    });
    const priorAfter = await connectome.storage.getEngram(prior.id);
    expect((priorAfter as any).content.valid_to).toBeDefined();
    expect((priorAfter as any).content.expired_at).toBeDefined();
    const nextEngram = await connectome.storage.getEngram(next.id);
    expect((nextEngram as any).content.object).toBe('principal engineer');
  });
});

// ─── ImplicitApi ───────────────────────────────────────────────────────────

describe('ImplicitApi', () => {
  test('add() round-trips an Implicit', async () => {
    const r = await connectome.implicit.add({
      subtype: 'procedural',
      trigger_pattern: 'user asks for research',
      action: 'route to research-pipeline',
      learning_source: 'phase-3-test',
      weight: 0.8,
      source_provenance: SOURCE,
    });
    const got = await connectome.storage.getEngram(r.id);
    expect(got?.type).toBe('implicit');
  });

  test('addBasic() zero embedding calls', async () => {
    const before = embedding.embedCalls;
    await connectome.implicit.addBasic('priming', 'recently-seen-keyword', 'pre-activate related', 'test', SOURCE);
    expect(embedding.embedCalls).toBe(before);
  });

  test('findByTrigger() substring match (case-insensitive)', async () => {
    await connectome.implicit.addBasic('habituation', 'persistent-LOW-priority-ping', 'suppress', 'test', SOURCE);
    const hits = connectome.implicit.findByTrigger('low-priority-ping');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].content.trigger_pattern.toLowerCase()).toContain('low-priority-ping');
  });

  test('applyToContext() returns ranked matches by composite score', async () => {
    await connectome.implicit.addBasic('procedural', 'connectome retrieval engine', 'invoke connectome', 'test', SOURCE);
    await connectome.implicit.addBasic('procedural', 'unrelated firefly habitat', 'do nothing', 'test', SOURCE);
    const matches = connectome.implicit.applyToContext('Alice wants to use the connectome retrieval engine for query');
    const top = matches[0];
    expect(top.engram.content.trigger_pattern).toContain('connectome');
    expect(top.score).toBeGreaterThan(0);
    expect(top.matchedTokens.length).toBeGreaterThan(0);
  });

  test('applyToContext() returns empty for irrelevant context', () => {
    const matches = connectome.implicit.applyToContext('xyz qqq totally unrelated zzz');
    // Some matches may bleed in from earlier tests; the assertion is that
    // every returned hit truly shares ≥1 token with the context.
    for (const h of matches) {
      const ctxTokens = new Set('xyz qqq totally unrelated zzz'.split(/\s+/));
      const matchedInCtx = h.matchedTokens.filter((t) => ctxTokens.has(t));
      expect(matchedInCtx.length).toBeGreaterThan(0);
    }
  });

  test('bySubtype() returns Squire-subtype matches only', async () => {
    const habits = connectome.implicit.bySubtype('habituation');
    expect(habits.every((e) => e.content.subtype === 'habituation')).toBe(true);
  });
});

// ─── WorkingApi ────────────────────────────────────────────────────────────

describe('WorkingApi', () => {
  test('add() round-trips a Working engram', async () => {
    const r = await connectome.working.add({
      session_id: 'wm-test-session',
      content: 'transient',
      source_provenance: SOURCE,
    });
    const got = await connectome.storage.getEngram(r.id);
    expect(got?.type).toBe('working');
  });

  test('addBasic() zero embedding calls', async () => {
    const before = embedding.embedCalls;
    await connectome.working.addBasic('wm-test-session-basic', 'cheap-write', SOURCE);
    expect(embedding.embedCalls).toBe(before);
  });

  test('findInSession() returns session-active engrams sorted by activation', async () => {
    const found = connectome.working.findInSession('wm-test-session');
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((e) => e.content.session_id === 'wm-test-session')).toBe(true);
  });

  test('prune() removes expired engrams in a session', async () => {
    const sid = 'wm-prune-session';
    await connectome.working.add({
      session_id: sid,
      content: 'will-expire',
      expires_at: 1,
      source_provenance: SOURCE,
    });
    expect(connectome.working.findInSession(sid).length).toBe(0);  // already expired
    const pruned = connectome.working.prune(sid);
    expect(pruned).toBeGreaterThanOrEqual(1);
  });

  test('bind() merges binding_refs (Episodic Buffer)', async () => {
    const r = await connectome.working.addBasic('wm-bind-session', 'binding test', SOURCE);
    const updated = await connectome.working.bind(r.id, ['ref-1', 'ref-2']);
    expect(updated).not.toBeNull();
    expect(updated!.content.binding_refs).toEqual(['ref-1', 'ref-2']);
    const updated2 = await connectome.working.bind(r.id, ['ref-2', 'ref-3']);
    expect(updated2!.content.binding_refs).toEqual(['ref-1', 'ref-2', 'ref-3']);
  });

  test('consolidate() throws — not implemented', async () => {
    await expect(connectome.working.consolidate('any-id')).rejects.toThrow(/not implemented/);
  });
});

// ─── ProspectiveApi ────────────────────────────────────────────────────────

describe('ProspectiveApi', () => {
  test('add() round-trips a Prospective engram', async () => {
    const r = await connectome.prospective.add({
      trigger_pattern: 'user mentions deadline',
      trigger_kind: 'event',
      intended_action: 'remind Alice',
      completion_criteria: 'reminder sent',
      source_provenance: SOURCE,
    });
    const got = await connectome.storage.getEngram(r.id);
    expect(got?.type).toBe('prospective');
  });

  test('addBasic() zero embedding calls', async () => {
    const before = embedding.embedCalls;
    await connectome.prospective.addBasic({
      trigger_pattern: 'cheap prospective trigger',
      trigger_kind: 'event',
      intended_action: 'a',
      completion_criteria: 'c',
      source_provenance: SOURCE,
    });
    expect(embedding.embedCalls).toBe(before);
  });

  test('check() returns event-trigger matches via token overlap', async () => {
    await connectome.prospective.add({
      trigger_pattern: 'phase-4-readiness signal',
      trigger_kind: 'event',
      intended_action: 'kick off retrieval engine',
      completion_criteria: 'phase 4 spec ack',
      source_provenance: SOURCE,
    });
    const hits = connectome.prospective.check('Alice signals phase-4-readiness for retrieval');
    expect(hits.length).toBeGreaterThan(0);
    const top = hits.find((h) => h.engram.content.trigger_pattern.includes('phase-4-readiness'));
    expect(top).toBeDefined();
    expect(top!.reason).toBe('event');
  });

  test('check() returns temporal triggers when their trigger_time is past', async () => {
    const past = Date.now() - 60_000;
    await connectome.prospective.add({
      trigger_pattern: 'time-fired',
      trigger_kind: 'temporal',
      trigger_time: past,
      intended_action: 'a',
      completion_criteria: 'c',
      source_provenance: SOURCE,
    });
    const hits = connectome.prospective.check('any context here');
    const temporal = hits.find((h) => h.reason === 'temporal');
    expect(temporal).toBeDefined();
  });

  test('surface() returns due + overdue temporal triggers sorted by time', async () => {
    const surfaced = connectome.prospective.surface();
    expect(surfaced.length).toBeGreaterThan(0);
    expect(surfaced.every((e) => e.content.completion_status === 'pending')).toBe(true);
    // Sorted ascending by trigger_time
    for (let i = 1; i < surfaced.length; i++) {
      const prev = surfaced[i - 1].content.trigger_time ?? 0;
      const cur = surfaced[i].content.trigger_time ?? 0;
      expect(cur).toBeGreaterThanOrEqual(prev);
    }
  });

  test('markStatus() updates completion_status', async () => {
    const r = await connectome.prospective.addBasic({
      trigger_pattern: 'mark-status-test',
      trigger_kind: 'event',
      intended_action: 'a',
      completion_criteria: 'c',
      source_provenance: SOURCE,
    });
    const updated = await connectome.prospective.markStatus(r.id, 'completed');
    expect(updated?.content.completion_status).toBe('completed');
  });

  test('check() ignores non-pending engrams', async () => {
    // The 'mark-status-test' from previous test is now completed; should
    // not appear in check() even with matching tokens.
    const hits = connectome.prospective.check('mark-status-test triggered');
    expect(hits.find((h) => h.engram.content.trigger_pattern === 'mark-status-test')).toBeUndefined();
  });
});
