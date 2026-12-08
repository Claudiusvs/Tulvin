/**
 * Cortex MCP tools.
 *
 * Run with: bun test packages/cortex/__tests__/cortex-tools.test.ts
 *
 * Covers `searchCore` (scoped to the papers source), the `ToolProvider`
 * registration surface, the async start → status → results lifecycle,
 * summarize / explore-graph / export / manage-database cores, reranking, and
 * collection-scoped search. Uses a mock embedder and summarizer: no network,
 * no Ollama, no Python.
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Connectome, createBaseEngram, MockSummarizer } from '@connectome';
import type { EmbeddingAdapter } from '@connectome/storage/embedding';
import type { Engram, SourceProvenance } from '@connectome';
import { searchCore, CollectionResolver, type CollectionMembershipSource } from '../tools/search';
import { summarizeCore } from '../tools/summarize';
import { exploreGraphCore } from '../tools/explore-graph';
import { exportCore } from '../tools/export';
import { manageDatabaseCore } from '../tools/manage-database';
import { RerankerBridge, type Reranker } from '../tools/reranker-bridge';
import { createCortexToolProvider } from '../tools/provider';
import { ZoteroWebClient } from '../clients/zotero-web-client';

class MockEmbeddingAdapter implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock';
  async embed(): Promise<Float32Array> {
    return new Float32Array(1024).fill(0.01);
  }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return texts.map(() => new Float32Array(1024).fill(0.01));
  }
}

const PROV: SourceProvenance = { kind: 'document', ref: 'test', time: Date.now(), method: 'test' };

/** Build a Semantic engram, optionally tagged with a `source`. */
function semantic(id: string, text: string, source?: string, itemKey?: string): Engram {
  const now = Date.now();
  return {
    ...createBaseEngram('semantic', PROV, {
      id,
      metadata: source
        ? { source, item_key: itemKey ?? id, title: `Title ${id}`, chunk_content: text, chunk_index: 0 }
        : undefined,
    }),
    type: 'semantic',
    content: {
      subtype: 'general',
      subject: id,
      predicate: '(body)',
      object: text.slice(0, 240),
      valid_from: now,
      assertion_confidence: 0.85,
      sources: [id],
    },
  };
}

/** A spy McpServer that records every registered tool. */
function spyServer() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const server = {
    registerTool(name: string, _schema: unknown, cb: (args: Record<string, unknown>) => Promise<unknown>) {
      tools.set(name, cb);
    },
  };
  return { server: server as unknown as McpServer, tools };
}

/** Stub ZoteroWebClient — satisfies the interface without real credentials. */
const stubZotero = new ZoteroWebClient({ apiKey: 'TEST_KEY', libraryId: '0' });

/**
 * A Cortex tool provider with a disabled reranker and stub Zotero client —
 * keeps provider-level tests off the real bge-reranker sidecar (which would
 * download a ~600 MB model) and off real Zotero credentials.
 */
function toolProvider() {
  return createCortexToolProvider({
    reranker: { isAvailable: () => false, rerank: async () => [] },
    zoteroClient: stubZotero,
  });
}

let dir: string;
let connectome: Connectome;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cortex-tools-test-'));
  connectome = new Connectome({
    sqlite: { path: ':memory:' },
    kuzu: { path: join(dir, 'kuzu') },
    embeddingAdapterOverride: new MockEmbeddingAdapter(),
    embeddingMode: 'eager',
    llm: new MockSummarizer(),
  });
  connectome.init();
  // 3 academic (source=papers) + 2 non-academic Semantic engrams.
  await connectome.storage.writeEngram(semantic('paper-a-chunk', 'spaced repetition and memory consolidation', 'papers', 'PAPER-A'));
  await connectome.storage.writeEngram(semantic('paper-b-chunk', 'hippocampal replay during sleep', 'papers', 'PAPER-B'));
  await connectome.storage.writeEngram(semantic('paper-c-chunk', 'the testing effect in long-term retention', 'papers', 'PAPER-C'));
  await connectome.storage.writeEngram(semantic('vault-X', 'a personal note about memory', 'vault'));
  await connectome.storage.writeEngram(semantic('plain-Y', 'an untagged semantic engram'));
  // a paper with deterministic-id chunks (papers-<itemKey>-<i>) for summarize
  await connectome.storage.writeEngram(semantic('papers-SUMPAPER-0', 'introduction: the encoding-specificity principle', 'papers', 'SUMPAPER'));
  await connectome.storage.writeEngram(semantic('papers-SUMPAPER-1', 'results: context-dependent recall improved markedly', 'papers', 'SUMPAPER'));
});

afterAll(async () => {
  await connectome.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('searchCore', () => {
  test('returns only papers-sourced engrams (engine-level source filter)', async () => {
    const result = await searchCore(connectome, { query: 'memory', limit: 20 });
    // every papers-source item written by beforeAll
    const academicKeys = new Set(['PAPER-A', 'PAPER-B', 'PAPER-C', 'SUMPAPER']);
    expect(result.count).toBeGreaterThanOrEqual(1); // academic content IS found
    for (const hit of result.hits) {
      expect(academicKeys.has(hit.itemKey)).toBe(true); // every hit is academic
      expect(hit.text.length).toBeGreaterThan(0);
    }
    // the non-academic engrams (vault-sourced, untagged) never surface because
    // the retrieval engine filtered them at fetch time
    expect(result.hits.some((h) => h.itemKey === 'vault-X')).toBe(false);
  });

  test('respects the limit', async () => {
    const result = await searchCore(connectome, { query: 'memory', limit: 2 });
    expect(result.hits.length).toBeLessThanOrEqual(2);
  });
});

describe('createCortexToolProvider — registration', () => {
  test('registers cortex_search + its async triplet', () => {
    const { server, tools } = spyServer();
    toolProvider()(server, connectome);
    expect(tools.has('cortex_search')).toBe(true);
    expect(tools.has('cortex_search_async_start')).toBe(true);
    expect(tools.has('cortex_search_async_status')).toBe(true);
    expect(tools.has('cortex_search_async_results')).toBe(true);
  });

  test('cortex_search (sync) returns academic results', async () => {
    const { server, tools } = spyServer();
    toolProvider()(server, connectome);
    const result = (await tools.get('cortex_search')!({ query: 'memory', limit: 10 })) as {
      content: Array<{ text: string }>;
    };
    const payload = JSON.parse(result.content[0].text);
    expect(payload.query).toBe('memory');
    expect(Array.isArray(payload.hits)).toBe(true);
  });
});

describe('cortex_search async lifecycle', () => {
  test('start → status → results, over the same searchCore', async () => {
    const { server, tools } = spyServer();
    toolProvider()(server, connectome);

    const started = (await tools.get('cortex_search_async_start')!({ query: 'memory', limit: 5 })) as {
      content: Array<{ text: string }>;
    };
    const { taskId } = JSON.parse(started.content[0].text);
    expect(typeof taskId).toBe('string');

    // poll status until the background search completes
    let status = '';
    for (let i = 0; i < 50; i++) {
      const s = (await tools.get('cortex_search_async_status')!({ taskId })) as {
        content: Array<{ text: string }>;
      };
      status = JSON.parse(s.content[0].text).status;
      if (status === 'completed' || status === 'failed') break;
      await Bun.sleep(20);
    }
    expect(status).toBe('completed');

    const res = (await tools.get('cortex_search_async_results')!({ taskId })) as {
      content: Array<{ text: string }>;
    };
    const payload = JSON.parse(res.content[0].text);
    expect(payload.query).toBe('memory');
    expect(Array.isArray(payload.hits)).toBe(true);
  });
});

describe('summarizeCore', () => {
  test('summarizes a paper from its deterministic-id chunks', async () => {
    const result = await summarizeCore(connectome, { itemKey: 'SUMPAPER' });
    expect(result.itemKey).toBe('SUMPAPER');
    expect(result.chunkCount).toBe(2); // SUMPAPER-0 + SUMPAPER-1
    expect(typeof result.summary).toBe('string');
    expect(result.summary.length).toBeGreaterThan(0);
  });

  test('returns an empty summary for an unknown item key', async () => {
    const result = await summarizeCore(connectome, { itemKey: 'NO-SUCH-PAPER' });
    expect(result.chunkCount).toBe(0);
    expect(result.summary).toMatch(/no academic content/);
  });
});

describe('createCortexToolProvider — summarize', () => {
  test('registers cortex_summarize + its async triplet', () => {
    const { server, tools } = spyServer();
    toolProvider()(server, connectome);
    expect(tools.has('cortex_summarize')).toBe(true);
    expect(tools.has('cortex_summarize_async_start')).toBe(true);
    expect(tools.has('cortex_summarize_async_status')).toBe(true);
    expect(tools.has('cortex_summarize_async_results')).toBe(true);
  });

  test('cortex_summarize (sync) returns a summary payload', async () => {
    const { server, tools } = spyServer();
    toolProvider()(server, connectome);
    const result = (await tools.get('cortex_summarize')!({ itemKey: 'SUMPAPER' })) as {
      content: Array<{ text: string }>;
    };
    const payload = JSON.parse(result.content[0].text);
    expect(payload.itemKey).toBe('SUMPAPER');
    expect(payload.chunkCount).toBe(2);
  });
});

describe('exploreGraphCore', () => {
  test('returns academic engrams reached over the Connectome graph', () => {
    // seed a RELATED edge: SUMPAPER's seed chunk → PAPER-A's chunk
    connectome.storage.kuzu.strengthenEdge('papers-SUMPAPER-0', 'paper-a-chunk', 0.8);
    const result = exploreGraphCore(connectome, { itemKey: 'SUMPAPER', hops: 2 });
    expect(result.seedFound).toBe(true);
    expect(result.count).toBeGreaterThanOrEqual(1);
    expect(result.neighbors.some((n) => n.itemKey === 'PAPER-A')).toBe(true);
  });

  test('reports seedFound=false for a paper with no ingested chunks', () => {
    const result = exploreGraphCore(connectome, { itemKey: 'NO-SUCH-PAPER' });
    expect(result.seedFound).toBe(false);
    expect(result.count).toBe(0);
  });
});

describe('createCortexToolProvider — explore_graph', () => {
  test('registers cortex_explore_graph + its async triplet', () => {
    const { server, tools } = spyServer();
    toolProvider()(server, connectome);
    expect(tools.has('cortex_explore_graph')).toBe(true);
    expect(tools.has('cortex_explore_graph_async_start')).toBe(true);
    expect(tools.has('cortex_explore_graph_async_status')).toBe(true);
    expect(tools.has('cortex_explore_graph_async_results')).toBe(true);
  });
});

describe('exportCore', () => {
  test('exports a paper as Markdown (reconstructed text)', () => {
    const result = exportCore(connectome, { itemKey: 'SUMPAPER', format: 'markdown' });
    expect(result.format).toBe('markdown');
    expect(result.content).toContain('# '); // markdown heading
    expect(result.content).toContain('encoding-specificity'); // chunk-0 text
  });

  test('exports a paper as BibTeX', () => {
    const result = exportCore(connectome, { itemKey: 'SUMPAPER', format: 'bibtex' });
    expect(result.format).toBe('bibtex');
    expect(result.content).toContain('@article{SUMPAPER');
  });

  test('handles an unknown item key', () => {
    const result = exportCore(connectome, { itemKey: 'NO-SUCH', format: 'markdown' });
    expect(result.content).toMatch(/no academic content/);
  });
});

describe('manageDatabaseCore', () => {
  test('reports Connectome substrate status', () => {
    const status = manageDatabaseCore(connectome, { op: 'status' });
    expect(status.op).toBe('status');
    expect(status.totalEngrams).toBeGreaterThan(0); // beforeAll wrote engrams
    expect(typeof status.vectorIndexReady).toBe('boolean');
  });
});

describe('createCortexToolProvider — export + manage_database + manage_*', () => {
  test('registers cortex_export and cortex_manage_database (sync-only)', () => {
    const { server, tools } = spyServer();
    toolProvider()(server, connectome);
    expect(tools.has('cortex_export')).toBe(true);
    expect(tools.has('cortex_manage_database')).toBe(true);
  });

  test('registers the 3 cortex_manage_* Zotero-write tools', () => {
    const { server, tools } = spyServer();
    toolProvider()(server, connectome);
    expect(tools.has('cortex_manage_collections')).toBe(true);
    expect(tools.has('cortex_manage_tags')).toBe(true);
    expect(tools.has('cortex_manage_notes')).toBe(true);
  });

  test('all 17 tools registered (8 unified + 9 async)', () => {
    const { server, tools } = spyServer();
    toolProvider()(server, connectome);
    expect(tools.size).toBe(17);
  });
});

/** A mock reranker — scores each (query, doc) pair via `scorer`. */
function mockReranker(scorer: (query: string, doc: string) => number, available = true): Reranker {
  return {
    isAvailable: () => available,
    rerank: async (query, docs) => docs.map((d) => scorer(query, d)),
  };
}

describe('searchCore — reranking', () => {
  test('a reranker re-orders the hits by cross-encoder score', async () => {
    // score: any doc mentioning "hippocampal" wins
    const rr = mockReranker((_q, doc) => (doc.includes('hippocampal') ? 100 : 1));
    const result = await searchCore(connectome, { query: 'memory', limit: 20 }, rr);
    expect(result.hits.length).toBeGreaterThan(1);
    expect(result.hits[0].itemKey).toBe('PAPER-B'); // the hippocampal paper, reranked to the top
    expect(result.hits[0].rerankScore).toBe(100);
  });

  test('an unavailable reranker is skipped — composite ordering kept', async () => {
    const rr = mockReranker(() => 999, false);
    const result = await searchCore(connectome, { query: 'memory', limit: 20 }, rr);
    for (const h of result.hits) expect(h.rerankScore).toBeUndefined();
  });

  test('a failing reranker falls back to the composite ordering', async () => {
    const rr: Reranker = {
      isAvailable: () => true,
      rerank: async () => {
        throw new Error('sidecar down');
      },
    };
    const result = await searchCore(connectome, { query: 'memory', limit: 20 }, rr);
    expect(result.count).toBeGreaterThanOrEqual(1); // still returns results
    for (const h of result.hits) expect(h.rerankScore).toBeUndefined();
  });
});

describe('RerankerBridge', () => {
  test('isAvailable() is false when the python interpreter is missing', () => {
    expect(new RerankerBridge({ pythonPath: '/no/such/python3' }).isAvailable()).toBe(false);
  });
});

// ─── Collection-scoped search ────────────────────────────────────────────────
//
// The test corpus from beforeAll:
//   PAPER-A  source=papers  itemKey=PAPER-A   (spaced repetition)
//   PAPER-B  source=papers  itemKey=PAPER-B   (hippocampal replay)
//   PAPER-C  source=papers  itemKey=PAPER-C   (testing effect)
//   SUMPAPER source=papers  itemKey=SUMPAPER  (encoding-specificity)
//   vault-X  source=vault                     (excluded by source filter)
//   plain-Y  source=undefined                 (excluded by source filter)
//
// We test with a mock CollectionMembershipSource so no Zotero credentials
// are needed and the test is fully deterministic.


function makeMockSource(members: Record<string, string[]>): CollectionMembershipSource {
  return {
    async listCollectionItemKeys(key: string) {
      return members[key] ?? [];
    },
  };
}

describe('searchCore — collection-scoped search', () => {
  test('restricts results to members of the specified collection', async () => {
    // Collection COL-AB contains PAPER-A and PAPER-B only.
    const resolver = new CollectionResolver(makeMockSource({ 'COL-AB': ['PAPER-A', 'PAPER-B'] }));
    const result = await searchCore(connectome, { query: 'memory', limit: 10, collection: 'COL-AB' }, undefined, resolver);
    // Every hit must be from COL-AB's members.
    const allowedKeys = new Set(['PAPER-A', 'PAPER-B']);
    for (const hit of result.hits) {
      expect(allowedKeys.has(hit.itemKey)).toBe(true);
    }
    // PAPER-C and SUMPAPER must NOT appear.
    expect(result.hits.some((h) => h.itemKey === 'PAPER-C')).toBe(false);
    expect(result.hits.some((h) => h.itemKey === 'SUMPAPER')).toBe(false);
  });

  test('returns empty hits when collection has no ingested items', async () => {
    // Collection EMPTY-COL has items that aren't in the Connectome corpus.
    const resolver = new CollectionResolver(makeMockSource({ 'EMPTY-COL': ['NONEXISTENT-1', 'NONEXISTENT-2'] }));
    const result = await searchCore(connectome, { query: 'memory', limit: 10, collection: 'EMPTY-COL' }, undefined, resolver);
    expect(result.hits.length).toBe(0);
    expect(result.count).toBe(0);
  });

  test('absent collection param skips the membership lookup', async () => {
    // No collection → the resolver is passed but never consulted.
    const fetchLog: string[] = [];
    const loggingSource: CollectionMembershipSource = {
      async listCollectionItemKeys(key) {
        fetchLog.push(key);
        return [];
      },
    };
    const resolver = new CollectionResolver(loggingSource);
    const unscoped = await searchCore(connectome, { query: 'memory', limit: 20 });
    const noCollection = await searchCore(connectome, { query: 'memory', limit: 20, collection: undefined }, undefined, resolver);
    // Resolver was never called (collection is absent/undefined).
    expect(fetchLog.length).toBe(0);
    // Result sets are identical (same count).
    expect(noCollection.count).toBe(unscoped.count);
  });

  test('CollectionResolver caches results within TTL', async () => {
    let callCount = 0;
    const countingSource: CollectionMembershipSource = {
      async listCollectionItemKeys() {
        callCount++;
        return ['PAPER-A'];
      },
    };
    // TTL of 60 seconds — both calls happen well within that.
    const resolver = new CollectionResolver(countingSource, 60_000);
    await resolver.resolve('COL-X');
    await resolver.resolve('COL-X');
    // Source should only be hit once — second call served from cache.
    expect(callCount).toBe(1);
  });

  test('CollectionResolver re-fetches after TTL expires', async () => {
    let callCount = 0;
    const countingSource: CollectionMembershipSource = {
      async listCollectionItemKeys() {
        callCount++;
        return ['PAPER-A'];
      },
    };
    // TTL of 0 ms — every call is stale immediately.
    const resolver = new CollectionResolver(countingSource, 0);
    await resolver.resolve('COL-Y');
    await resolver.resolve('COL-Y');
    expect(callCount).toBe(2);
  });

  test('CollectionResolver.invalidate() forces a re-fetch on next resolve', async () => {
    let callCount = 0;
    const source: CollectionMembershipSource = {
      async listCollectionItemKeys() {
        callCount++;
        return ['PAPER-A'];
      },
    };
    const resolver = new CollectionResolver(source, 60_000);
    await resolver.resolve('COL-Z');
    resolver.invalidate('COL-Z');
    await resolver.resolve('COL-Z');
    expect(callCount).toBe(2);
  });

  test('cortex_search tool passes collection param through async triplet', async () => {
    const { server, tools } = spyServer();
    // Inject a collectionResolver that restricts to PAPER-A only.
    const restrictedResolver = new CollectionResolver(makeMockSource({ 'MY-COL': ['PAPER-A'] }));
    createCortexToolProvider({
      reranker: { isAvailable: () => false, rerank: async () => [] },
      zoteroClient: stubZotero,
      collectionResolver: restrictedResolver,
    })(server, connectome);

    // Sync tool.
    const syncResult = (await tools.get('cortex_search')!({ query: 'memory', limit: 10, collection: 'MY-COL' })) as {
      content: Array<{ text: string }>;
    };
    const syncPayload = JSON.parse(syncResult.content[0].text);
    for (const hit of syncPayload.hits) {
      expect(hit.itemKey).toBe('PAPER-A');
    }

    // Async start → status → results.
    const started = (await tools.get('cortex_search_async_start')!({ query: 'memory', limit: 10, collection: 'MY-COL' })) as {
      content: Array<{ text: string }>;
    };
    const { taskId } = JSON.parse(started.content[0].text);
    let status = '';
    for (let i = 0; i < 50; i++) {
      const s = (await tools.get('cortex_search_async_status')!({ taskId })) as { content: Array<{ text: string }> };
      status = JSON.parse(s.content[0].text).status;
      if (status === 'completed' || status === 'failed') break;
      await Bun.sleep(20);
    }
    expect(status).toBe('completed');
    const asyncResult = (await tools.get('cortex_search_async_results')!({ taskId })) as { content: Array<{ text: string }> };
    const asyncPayload = JSON.parse(asyncResult.content[0].text);
    for (const hit of asyncPayload.hits) {
      expect(hit.itemKey).toBe('PAPER-A');
    }
  });
});
