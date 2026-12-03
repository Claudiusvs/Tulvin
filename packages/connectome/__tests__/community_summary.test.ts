/**
 * Community summary tests.
 *
 * Run: bun test packages/connectome/__tests__/community_summary.test.ts
 *
 * Tests:
 *   - summarizeCommunity() with a MockSummarizer returns the LLM-generated label
 *   - LLM call receives a prompt containing the community members' triples
 *   - Fallback when LLM is null: returns "Community <id>: N members" format
 *   - Fallback when LLM throws: returns fallback without propagating error
 *   - Empty community (no members): fallback immediately (no LLM call needed)
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome, type SourceProvenance } from '..';
import { CommunityDetection } from '../integration/community_detection';
import type { LlmSummarizer } from '../transitions/llm';
import type { EmbeddingAdapter } from '../storage/embedding';

const SOURCE: SourceProvenance = {
  kind: 'agent',
  ref: 'community-summary-test',
  time: 1_700_000_000_000,
  method: 'bun-test',
};

class MockEmbeddingAdapter implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock';
  async embed(text: string): Promise<Float32Array> {
    const v = new Float32Array(1024);
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
    for (let i = 0; i < 1024; i++) {
      h = (h * 1664525 + 1013904223) >>> 0;
      v[i] = ((h % 2000) - 1000) / 1000;
    }
    return v;
  }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return Promise.all(texts.map((t) => this.embed(t)));
  }
}

/** Deterministic mock summarizer that captures what it was called with. */
class CapturingSummarizer implements LlmSummarizer {
  readonly model = 'mock-capturing';
  public capturedPrompts: string[] = [];
  public callCount = 0;

  async summarize(prompt: string): Promise<string> {
    this.capturedPrompts.push(prompt);
    this.callCount++;
    return 'mock community label';
  }
}

/** Summarizer that always throws */
class ThrowingSummarizer implements LlmSummarizer {
  readonly model = 'mock-throwing';
  async summarize(_prompt: string): Promise<string> {
    throw new Error('LLM unavailable');
  }
}

describe('CommunityDetection.summarizeCommunity', () => {
  let dir: string;
  let connectome: Connectome;

  // A community with 4 members
  let communityId: string | undefined;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'connectome-summary-test-'));
    connectome = new Connectome({
      sqlite: { path: ':memory:' },
      kuzu: { path: join(dir, 'kuzu') },
      embeddingAdapterOverride: new MockEmbeddingAdapter(),
      embeddingMode: 'eager',
    });
    connectome.init();

    // Insert 4 engrams in two tight clusters so run() produces communities
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await connectome.semantic.add({
        subject: `alpha_concept_${i}`,
        predicate: 'is_related_to',
        object: `beta_concept_${i}`,
        subtype: 'general',
        source_provenance: SOURCE,
      });
      ids.push(r.id);
    }

    // Wire dense intra-cluster edges so Louvain produces a stable community
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        connectome.storage.kuzu.conn.querySync(`
          MATCH (a:SemanticEngram {id: '${ids[i]}'}), (b:SemanticEngram {id: '${ids[j]}'})
          MERGE (a)-[r:RELATED]->(b)
          ON CREATE SET r.weight = 2.0, r.edge_type = 'ltp',
                        r.last_updated = ${Date.now()}, r.retrieval_count = 1
          ON MATCH SET r.weight = 2.0
        `);
        connectome.storage.kuzu.conn.querySync(`
          MATCH (a:SemanticEngram {id: '${ids[j]}'}), (b:SemanticEngram {id: '${ids[i]}'})
          MERGE (a)-[r:RELATED]->(b)
          ON CREATE SET r.weight = 2.0, r.edge_type = 'ltp',
                        r.last_updated = ${Date.now()}, r.retrieval_count = 1
          ON MATCH SET r.weight = 2.0
        `);
      }
    }

    // Run detection to populate community_id on the engrams
    const detector = new CommunityDetection(connectome.storage, null);
    await detector.run();

    // Pick the community_id from the first engram
    const firstEngram = await connectome.storage.getEngram(ids[0]);
    communityId = firstEngram?.metadata?.community_id as string | undefined;
  });

  afterAll(async () => {
    await connectome.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('with MockSummarizer: returns LLM-generated label', async () => {
    if (!communityId) return; // Skip if community detection produced no id
    const mock = new CapturingSummarizer();
    const detector = new CommunityDetection(connectome.storage, mock);
    const label = await detector.summarizeCommunity(communityId);
    expect(label).toBe('mock community label');
    expect(mock.callCount).toBe(1);
  });

  test('with MockSummarizer: prompt contains member subject/predicate/object triples', async () => {
    if (!communityId) return;
    const mock = new CapturingSummarizer();
    const detector = new CommunityDetection(connectome.storage, mock);
    await detector.summarizeCommunity(communityId);

    const prompt = mock.capturedPrompts[0];
    expect(typeof prompt).toBe('string');
    // Prompt must mention at least one of the subject strings we inserted
    const hasTriple = prompt.includes('alpha_concept_') || prompt.includes('is_related_to');
    expect(hasTriple).toBe(true);
  });

  test('with null LLM: returns fallback "Community <id>: N members"', async () => {
    if (!communityId) return;
    const detector = new CommunityDetection(connectome.storage, null);
    const label = await detector.summarizeCommunity(communityId);
    expect(label).toMatch(/^Community/);
    expect(label).toContain(communityId);
    // Should contain member count
    expect(label).toMatch(/\d+ members/);
  });

  test('with ThrowingSummarizer: returns fallback without propagating error', async () => {
    if (!communityId) return;
    const thrower = new ThrowingSummarizer();
    const detector = new CommunityDetection(connectome.storage, thrower);
    // Must not throw
    const label = await detector.summarizeCommunity(communityId);
    expect(typeof label).toBe('string');
    expect(label.length).toBeGreaterThan(0);
    // Should be the fallback format
    expect(label).toMatch(/^Community/);
  });

  test('unknown community_id with no members: fallback with 0 members', async () => {
    const detector = new CommunityDetection(connectome.storage, null);
    const label = await detector.summarizeCommunity('nonexistent-community-9999');
    expect(label).toBe('Community nonexistent-community-9999: 0 members');
  });

  test('unknown community_id with MockSummarizer: fallback (no triples to build prompt)', async () => {
    // Empty member set → skip LLM → fallback
    const mock = new CapturingSummarizer();
    const detector = new CommunityDetection(connectome.storage, mock);
    const label = await detector.summarizeCommunity('nonexistent-community-8888');
    // Should be fallback (no triples); LLM should NOT have been called
    expect(mock.callCount).toBe(0);
    expect(label).toBe('Community nonexistent-community-8888: 0 members');
  });
});
