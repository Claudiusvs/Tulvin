/**
 * Community detection tests.
 *
 * Run with: bun test packages/connectome/__tests__/community_detection.test.ts
 *
 * Tests:
 *   - CommunityDetection.run() produces > 1 community for a graph with
 *     clearly distinct clusters
 *   - Within-cluster nodes share the same community_id
 *   - getCommunityMembers() returns the right set of ids
 *   - getCommunityCount() matches run() result
 *   - summarizeCommunity() returns fallback placeholder when LLM is null
 *   - Empty graph returns 0 communities
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome, createBaseEngram, type SourceProvenance } from '..';
import { CommunityDetection } from '../integration/community_detection';
import type { EmbeddingAdapter } from '../storage/embedding';

const SOURCE: SourceProvenance = {
  kind: 'agent',
  ref: 'community-detection-test',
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

describe('CommunityDetection', () => {
  let dir: string;
  let connectome: Connectome;
  let detector: CommunityDetection;

  // Node IDs for the three synthetic clusters
  let cluster1: string[] = [];
  let cluster2: string[] = [];
  let cluster3: string[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'connectome-community-test-'));
    connectome = new Connectome({
      sqlite: { path: ':memory:' },
      kuzu: { path: join(dir, 'kuzu') },
      embeddingAdapterOverride: new MockEmbeddingAdapter(),
      embeddingMode: 'eager',
    });
    connectome.init();
    // Pass null to disable LLM so summarizeCommunity() uses the fallback path
    // (avoids a real Ollama network call in unit tests).
    detector = new CommunityDetection(connectome.storage, null);

    // Build 3 tight clusters of 4 semantic engrams each, with dense intra-cluster
    // edges (weight 2.0) and no inter-cluster edges.  Louvain should find exactly
    // 3 communities.
    for (let c = 0; c < 3; c++) {
      const ids: string[] = [];
      for (let n = 0; n < 4; n++) {
        const r = await connectome.semantic.add({
          subject: `cluster${c}_node${n}`,
          predicate: 'belongs_to',
          object: `cluster${c}`,
          subtype: 'general',
          source_provenance: SOURCE,
        });
        ids.push(r.id);
      }
      // Wire dense intra-cluster edges: fully-connected within each cluster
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
      if (c === 0) cluster1 = ids;
      else if (c === 1) cluster2 = ids;
      else cluster3 = ids;
    }
  });

  afterAll(async () => {
    await connectome.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('run() finds more than 1 community in a clustered graph', async () => {
    const result = await detector.run();
    expect(result.nodesProcessed).toBe(12);
    expect(result.communityCount).toBeGreaterThan(1);
  });

  test('nodes within the same synthetic cluster share a community_id', async () => {
    // run() was already called in the previous test; run again to be safe
    const result = await detector.run();

    // For each synthetic cluster, all 4 members should share one community_id
    for (const clusterIds of [cluster1, cluster2, cluster3]) {
      const communityIds = new Set<string>();
      for (const id of clusterIds) {
        const engram = await connectome.storage.getEngram(id);
        const cid = engram?.metadata?.community_id;
        if (typeof cid === 'string') communityIds.add(cid);
      }
      // All 4 nodes in a tight cluster should land in the same community
      expect(communityIds.size).toBe(1);
    }
  });

  test('getCommunityCount() matches run() communityCount', async () => {
    const result = await detector.run();
    const storedCount = detector.getCommunityCount();
    expect(storedCount).toBe(result.communityCount);
  });

  test('getCommunityMembers() returns all members of a community', async () => {
    await detector.run();
    // Pick any community_id from cluster1
    const firstEngram = await connectome.storage.getEngram(cluster1[0]);
    const cid = firstEngram?.metadata?.community_id as string | undefined;
    if (!cid) {
      // If community_id wasn't set (edge case with no clustering), skip
      return;
    }
    const members = detector.getCommunityMembers(cid);
    // All cluster1 nodes should be in this community's member list
    for (const id of cluster1) {
      expect(members).toContain(id);
    }
  });

  test('summarizeCommunity() returns fallback placeholder string (null LLM mode)', async () => {
    await detector.run();
    const firstEngram = await connectome.storage.getEngram(cluster1[0]);
    const cid = (firstEngram?.metadata?.community_id as string) ?? 'test-cid';
    const summary = await detector.summarizeCommunity(cid);
    expect(typeof summary).toBe('string');
    expect(summary.length).toBeGreaterThan(0);
    // Stub format: "Community <cid>: N members"
    expect(summary).toMatch(/^Community/);
  });

  test('empty graph returns 0 communities', async () => {
    // Create a fresh detector against an empty connectome
    const emptyDir = mkdtempSync(join(tmpdir(), 'connectome-empty-community-'));
    const emptyConnectome = new Connectome({
      sqlite: { path: ':memory:' },
      kuzu: { path: join(emptyDir, 'kuzu') },
      embeddingAdapterOverride: new MockEmbeddingAdapter(),
      embeddingMode: 'eager',
    });
    emptyConnectome.init();
    const emptyDetector = new CommunityDetection(emptyConnectome.storage);
    try {
      const result = await emptyDetector.run();
      expect(result.nodesProcessed).toBe(0);
      expect(result.communityCount).toBe(0);
    } finally {
      await emptyConnectome.close();
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});
