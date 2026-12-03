/**
 * Extraction persistence write-back tests — Step 5 precursor.
 *
 * Tests the logic that persists EntityRelationExtractor output to Kuzu:
 *   1. upsert-no-dupes  — MERGE semantics; second write with same id is an update, not a dupe
 *   2. only-registered-kinds  — nodes/edges whose kind is NOT in the registry are skipped
 *   3. run-id stamped on persisted rows  — _extraction_run_id property is on every row
 *   4. purge-by-run-id  — deleteExtractedByRunId returns the correct count + clears the rows
 *   5. fail-soft  — a bad node write (throws) logs a warning + continues; batch is not aborted
 *
 * All tests stay in the no-native-binary layer: Kuzu writes are intercepted
 * by a StubKuzuStore that records calls in memory (no real kuzu DB opened).
 *
 * Run with:
 *   bun test packages/connectome/__tests__/extraction_persistence.test.ts
 */

import { describe, expect, test } from 'bun:test';
import { GraphSchemaRegistry } from '../plugin';
import type { TypedNode, TypedEdge } from '../plugin';

// ─── StubKuzuStore ─────────────────────────────────────────────────────────────
//
// In-memory record of typed-node and typed-edge upserts + deletes.
// Models the contract of KuzuAdapter.upsertTypedNode / upsertTypedEdge /
// deleteExtractedByRunId without requiring a real kuzu DB.

interface PersistedNode {
  kind: string;
  id: string;
  properties: Record<string, unknown>;
}

interface PersistedEdge {
  kind: string;
  fromId: string;
  toId: string;
  fromKind: string;
  toKind: string;
  properties: Record<string, unknown>;
}

class StubKuzuStore {
  readonly nodes = new Map<string, PersistedNode>();  // key = `${kind}:${id}`
  readonly edges = new Map<string, PersistedEdge>();  // key = `${fromId}:${toId}:${kind}`
  throwOnNextNodeUpsert = false;

  upsertTypedNode(node: TypedNode): void {
    if (this.throwOnNextNodeUpsert) {
      this.throwOnNextNodeUpsert = false;
      throw new Error('stub: simulated write failure');
    }
    // MERGE semantics: overwrite any existing entry with the same key
    this.nodes.set(`${node.kind}:${node.id}`, {
      kind: node.kind,
      id: node.id,
      properties: { ...node.properties },
    });
  }

  upsertTypedEdge(edge: TypedEdge, fromKind: string, toKind: string): void {
    this.edges.set(`${edge.fromId}:${edge.toId}:${edge.kind}`, {
      kind: edge.kind,
      fromId: edge.fromId,
      toId: edge.toId,
      fromKind,
      toKind,
      properties: { ...(edge.properties ?? {}) },
    });
  }

  deleteExtractedByRunId(
    runId: string,
    entityKinds: string[],
    edgeKinds: string[],
  ): number {
    let purged = 0;
    for (const [key, node] of this.nodes.entries()) {
      if (
        entityKinds.includes(node.kind) &&
        node.properties['_extraction_run_id'] === runId
      ) {
        this.nodes.delete(key);
        purged++;
      }
    }
    for (const [key, edge] of this.edges.entries()) {
      if (
        edgeKinds.includes(edge.kind) &&
        edge.properties['_extraction_run_id'] === runId
      ) {
        this.edges.delete(key);
        purged++;
      }
    }
    return purged;
  }
}

// ─── ExtractionPersistenceWriter ──────────────────────────────────────────────
//
// Mirrors the write-back logic from Connectome.extractRecent() so we can test
// it without instantiating the full Connectome (which needs native kuzu + SQLite).
//
// The real code path is:
//   for node in result.nodes:
//     if schemaRegistry.hasEntity(node.kind): kuzu.upsertTypedNode(node)
//   for edge in result.edges:
//     if schemaRegistry.hasEdge(edge.kind):
//       (fromKind, toKind) = schemaRegistry.getEdge(edge.kind).fromKinds[0], toKinds[0]
//       kuzu.upsertTypedEdge(edge, fromKind, toKind)

interface PersistResult {
  persistedNodes: number;
  persistedEdges: number;
  errors: number;
  warnings: string[];
}

function persistExtractionResult(
  nodes: TypedNode[],
  edges: TypedEdge[],
  registry: GraphSchemaRegistry,
  store: StubKuzuStore,
): PersistResult {
  let persistedNodes = 0;
  let persistedEdges = 0;
  let errors = 0;
  const warnings: string[] = [];

  for (const node of nodes) {
    if (!registry.hasEntity(node.kind)) {
      continue;
    }
    try {
      store.upsertTypedNode(node);
      persistedNodes++;
    } catch (err) {
      errors++;
      warnings.push(`upsertTypedNode failed for kind=${node.kind} id=${node.id}: ${(err as Error).message}`);
    }
  }

  for (const edge of edges) {
    if (!registry.hasEdge(edge.kind)) {
      continue;
    }
    const descriptor = registry.getEdge(edge.kind);
    if (!descriptor) continue;
    const fromKind = descriptor.fromKinds[0];
    const toKind   = descriptor.toKinds[0];
    if (!fromKind || !toKind) continue;
    try {
      store.upsertTypedEdge(edge, fromKind, toKind);
      persistedEdges++;
    } catch (err) {
      errors++;
      warnings.push(`upsertTypedEdge failed for kind=${edge.kind}: ${(err as Error).message}`);
    }
  }

  return { persistedNodes, persistedEdges, errors, warnings };
}

// ─── Fixtures ────────────────────────────────────────────────────────────────

function makeRegistry(): GraphSchemaRegistry {
  const reg = new GraphSchemaRegistry();
  reg.registerEntity({
    kind: 'Person',
    partition: 'engram',
    properties: [{ name: 'name', type: 'string' }],
    description: 'A person entity',
  });
  reg.registerEntity({
    kind: 'Construct',
    partition: 'engram',
    properties: [{ name: 'name', type: 'string' }],
    description: 'A psychological construct',
  });
  reg.registerEdge({
    kind: 'KNOWS',
    fromKinds: ['Person'],
    toKinds: ['Person'],
    partition: 'engram',
    properties: [],
  });
  return reg;
}

function makeNode(
  kind: string,
  id: string,
  extraProps: Record<string, unknown> = {},
): TypedNode {
  return {
    kind,
    id,
    properties: {
      name: id,
      _extraction_run_id: 'run_test_001',
      _confidence: 0.75,
      ...extraProps,
    },
  };
}

function makeEdge(
  kind: string,
  fromId: string,
  toId: string,
  extraProps: Record<string, unknown> = {},
): TypedEdge {
  return {
    kind,
    fromId,
    toId,
    properties: {
      _extraction_run_id: 'run_test_001',
      _confidence: 0.8,
      ...extraProps,
    },
  };
}

// ─── Test 1: upsert-no-dupes ─────────────────────────────────────────────────

describe('upsert-no-dupes: second write with same (kind, id) updates, does not duplicate', () => {
  test('persisting the same node twice yields exactly one entry', () => {
    const registry = makeRegistry();
    const store = new StubKuzuStore();
    const node = makeNode('Person', 'person_grace');

    persistExtractionResult([node], [], registry, store);
    persistExtractionResult([node], [], registry, store);  // second write

    // StubKuzuStore.upsertTypedNode uses MERGE semantics (overwrites by key)
    expect(store.nodes.size).toBe(1);
    const persisted = store.nodes.get('Person:person_grace');
    expect(persisted).toBeDefined();
    expect(persisted!.kind).toBe('Person');
    expect(persisted!.id).toBe('person_grace');
  });

  test('second write with updated properties replaces the previous version', () => {
    const registry = makeRegistry();
    const store = new StubKuzuStore();
    const nodeV1 = makeNode('Person', 'person_alice', { name: 'Alice' });
    const nodeV2 = makeNode('Person', 'person_alice', { name: 'Alice Hart', role: 'engineer' });

    persistExtractionResult([nodeV1], [], registry, store);
    persistExtractionResult([nodeV2], [], registry, store);

    expect(store.nodes.size).toBe(1);
    const p = store.nodes.get('Person:person_alice')!;
    expect(p.properties['name']).toBe('Alice Hart');
    expect(p.properties['role']).toBe('engineer');
  });

  test('two distinct nodes are stored as two separate entries', () => {
    const registry = makeRegistry();
    const store = new StubKuzuStore();
    const nodeA = makeNode('Person', 'person_grace');
    const nodeB = makeNode('Person', 'person_margaret');

    persistExtractionResult([nodeA, nodeB], [], registry, store);

    expect(store.nodes.size).toBe(2);
    expect(store.nodes.has('Person:person_grace')).toBe(true);
    expect(store.nodes.has('Person:person_margaret')).toBe(true);
  });

  test('edge dedup: same (fromId, toId, kind) written twice yields one edge', () => {
    const registry = makeRegistry();
    const store = new StubKuzuStore();
    const nodes = [makeNode('Person', 'p_a'), makeNode('Person', 'p_b')];
    const edge  = makeEdge('KNOWS', 'p_a', 'p_b');

    persistExtractionResult(nodes, [edge], registry, store);
    persistExtractionResult(nodes, [edge], registry, store);

    expect(store.edges.size).toBe(1);
    expect(store.edges.has('p_a:p_b:KNOWS')).toBe(true);
  });
});

// ─── Test 2: only-registered-kinds ───────────────────────────────────────────

describe('only-registered-kinds: unregistered kinds are skipped', () => {
  test('node with unregistered kind is not persisted', () => {
    const registry = makeRegistry();
    const store = new StubKuzuStore();
    const registered   = makeNode('Person', 'person_known');
    const unregistered = makeNode('UnknownEntity', 'unk_001');

    const result = persistExtractionResult([registered, unregistered], [], registry, store);

    expect(result.persistedNodes).toBe(1);
    expect(store.nodes.size).toBe(1);
    expect(store.nodes.has('Person:person_known')).toBe(true);
    expect(store.nodes.has('UnknownEntity:unk_001')).toBe(false);
  });

  test('edge with unregistered kind is not persisted', () => {
    const registry = makeRegistry();
    const store = new StubKuzuStore();
    const nodes = [makeNode('Person', 'p_a'), makeNode('Person', 'p_b')];
    const registeredEdge   = makeEdge('KNOWS', 'p_a', 'p_b');
    const unregisteredEdge = makeEdge('PHANTOM_REL', 'p_a', 'p_b');

    const result = persistExtractionResult(nodes, [registeredEdge, unregisteredEdge], registry, store);

    expect(result.persistedEdges).toBe(1);
    expect(store.edges.size).toBe(1);
    expect(store.edges.has('p_a:p_b:KNOWS')).toBe(true);
    expect(store.edges.has('p_a:p_b:PHANTOM_REL')).toBe(false);
  });

  test('empty registry: nothing is persisted', () => {
    const emptyRegistry = new GraphSchemaRegistry();
    const store = new StubKuzuStore();
    const nodes = [makeNode('Person', 'p')];
    const edges = [makeEdge('KNOWS', 'p', 'q')];

    const result = persistExtractionResult(nodes, edges, emptyRegistry, store);

    expect(result.persistedNodes).toBe(0);
    expect(result.persistedEdges).toBe(0);
    expect(store.nodes.size).toBe(0);
    expect(store.edges.size).toBe(0);
  });
});

// ─── Test 3: run-id stamped on persisted rows ─────────────────────────────────

describe('run-id stamped on persisted rows', () => {
  test('node persisted with _extraction_run_id present', () => {
    const registry = makeRegistry();
    const store = new StubKuzuStore();
    const runId = 'run_abc_123';
    const node: TypedNode = {
      kind: 'Person',
      id: 'person_stamped',
      properties: {
        name: 'Stamped Person',
        _extraction_run_id: runId,
        _confidence: 0.9,
      },
    };

    persistExtractionResult([node], [], registry, store);

    const p = store.nodes.get('Person:person_stamped')!;
    expect(p).toBeDefined();
    expect(p.properties['_extraction_run_id']).toBe(runId);
  });

  test('edge persisted with _extraction_run_id present', () => {
    const registry = makeRegistry();
    const store = new StubKuzuStore();
    const runId = 'run_xyz_789';
    const nodes = [makeNode('Person', 'p1'), makeNode('Person', 'p2')];
    const edge: TypedEdge = {
      kind: 'KNOWS',
      fromId: 'p1',
      toId: 'p2',
      properties: {
        _extraction_run_id: runId,
        _confidence: 0.85,
      },
    };

    persistExtractionResult(nodes, [edge], registry, store);

    const e = store.edges.get('p1:p2:KNOWS')!;
    expect(e).toBeDefined();
    expect(e.properties['_extraction_run_id']).toBe(runId);
  });

  test('multiple nodes from the same run all share the run-id', () => {
    const registry = makeRegistry();
    const store = new StubKuzuStore();
    const runId = 'run_batch_multi';
    const nodes = [
      { kind: 'Person',    id: 'p1', properties: { name: 'P1', _extraction_run_id: runId } },
      { kind: 'Person',    id: 'p2', properties: { name: 'P2', _extraction_run_id: runId } },
      { kind: 'Construct', id: 'c1', properties: { name: 'C1', _extraction_run_id: runId } },
    ];

    persistExtractionResult(nodes, [], registry, store);

    expect(store.nodes.size).toBe(3);
    for (const [, node] of store.nodes) {
      expect(node.properties['_extraction_run_id']).toBe(runId);
    }
  });
});

// ─── Test 4: purge-by-run-id ─────────────────────────────────────────────────

describe('purge-by-run-id: deleteExtractedByRunId deletes the right rows + returns count', () => {
  test('purge returns count = number of persisted rows for that run', () => {
    const registry = makeRegistry();
    const store = new StubKuzuStore();
    const runId = 'run_to_purge';

    const nodes = [
      makeNode('Person', 'pp1', { _extraction_run_id: runId }),
      makeNode('Person', 'pp2', { _extraction_run_id: runId }),
    ];
    const edges = [makeEdge('KNOWS', 'pp1', 'pp2', { _extraction_run_id: runId })];
    persistExtractionResult(nodes, edges, registry, store);

    expect(store.nodes.size).toBe(2);
    expect(store.edges.size).toBe(1);

    const entityKinds = registry.listEntities().map((d) => d.kind);
    const edgeKinds   = registry.listEdges().map((d) => d.kind);
    const purged = store.deleteExtractedByRunId(runId, entityKinds, edgeKinds);

    expect(purged).toBe(3);  // 2 nodes + 1 edge
    expect(store.nodes.size).toBe(0);
    expect(store.edges.size).toBe(0);
  });

  test('purge only removes rows for the targeted run-id, leaving other runs intact', () => {
    const registry = makeRegistry();
    const store = new StubKuzuStore();
    const runA = 'run_A';
    const runB = 'run_B';

    // Persist run A
    const nodesA = [makeNode('Person', 'a1', { _extraction_run_id: runA })];
    persistExtractionResult(nodesA, [], registry, store);

    // Persist run B
    const nodesB = [makeNode('Person', 'b1', { _extraction_run_id: runB })];
    persistExtractionResult(nodesB, [], registry, store);

    expect(store.nodes.size).toBe(2);

    // Purge only run A
    const entityKinds = registry.listEntities().map((d) => d.kind);
    const edgeKinds   = registry.listEdges().map((d) => d.kind);
    const purged = store.deleteExtractedByRunId(runA, entityKinds, edgeKinds);

    expect(purged).toBe(1);
    expect(store.nodes.size).toBe(1);
    expect(store.nodes.has('Person:b1')).toBe(true);
    expect(store.nodes.has('Person:a1')).toBe(false);
  });

  test('purge of an empty store returns 0', () => {
    const registry = makeRegistry();
    const store = new StubKuzuStore();
    const entityKinds = registry.listEntities().map((d) => d.kind);
    const edgeKinds   = registry.listEdges().map((d) => d.kind);

    const purged = store.deleteExtractedByRunId('nonexistent_run', entityKinds, edgeKinds);
    expect(purged).toBe(0);
  });

  test('purge with empty entityKinds/edgeKinds touches nothing', () => {
    const registry = makeRegistry();
    const store = new StubKuzuStore();
    const runId = 'run_untouched';

    const nodes = [makeNode('Person', 'u1', { _extraction_run_id: runId })];
    persistExtractionResult(nodes, [], registry, store);
    expect(store.nodes.size).toBe(1);

    // Purge with empty kind lists — nothing should be touched
    const purged = store.deleteExtractedByRunId(runId, [], []);
    expect(purged).toBe(0);
    expect(store.nodes.size).toBe(1);  // still there
  });
});

// ─── Test 5: fail-soft — bad node write does not abort the batch ──────────────

describe('fail-soft: a bad node write logs warning + continues', () => {
  test('when one node write throws, remaining nodes are still persisted', () => {
    const registry = makeRegistry();
    const store = new StubKuzuStore();

    // First upsert will throw; second should succeed
    store.throwOnNextNodeUpsert = true;

    const nodes: TypedNode[] = [
      { kind: 'Person', id: 'fail_node', properties: { name: 'Fail', _extraction_run_id: 'r1' } },
      { kind: 'Person', id: 'ok_node',   properties: { name: 'OK',   _extraction_run_id: 'r1' } },
    ];

    const result = persistExtractionResult(nodes, [], registry, store);

    // One succeeded, one failed
    expect(result.persistedNodes).toBe(1);
    expect(result.errors).toBe(1);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('upsertTypedNode failed');

    // The second node is still in the store
    expect(store.nodes.has('Person:ok_node')).toBe(true);
    expect(store.nodes.has('Person:fail_node')).toBe(false);
  });

  test('a batch with all good nodes accumulates no errors', () => {
    const registry = makeRegistry();
    const store = new StubKuzuStore();
    const nodes = [
      makeNode('Person', 'p1'),
      makeNode('Person', 'p2'),
      makeNode('Construct', 'c1'),
    ];

    const result = persistExtractionResult(nodes, [], registry, store);

    expect(result.persistedNodes).toBe(3);
    expect(result.errors).toBe(0);
    expect(result.warnings).toHaveLength(0);
  });

  test('errors from unregistered kinds are silent skips, not warnings', () => {
    const registry = makeRegistry();
    const store = new StubKuzuStore();
    const nodes = [
      makeNode('Person', 'p1'),
      makeNode('GhostKind', 'g1'),  // unregistered — should be silently skipped
    ];

    const result = persistExtractionResult(nodes, [], registry, store);

    // Skipped kinds do NOT increment errors (they are expected filter-outs)
    expect(result.persistedNodes).toBe(1);
    expect(result.errors).toBe(0);
    expect(result.warnings).toHaveLength(0);
  });
});
