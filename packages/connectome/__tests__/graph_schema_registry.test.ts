/**
 * GraphSchemaRegistry tests.
 *
 * Verifies the typed entity/edge registry that extends the engram graph
 * beyond the fixed `SemanticSubtype` enum.  Run with:
 *
 *   bun test packages/connectome/__tests__/graph_schema_registry.test.ts
 *
 * Tests cover:
 *   - entity round-trip (register → getEntity → validateNode → DDL)
 *   - edge round-trip (register → getEdge → validateEdge → DDL)
 *   - defensive copies (mutations through getEntity / getEdge don't pollute the registry)
 *   - duplicate registration throws
 *   - unknown kind validation rejects correctly
 *   - required property enforcement (validateNode / validateEdge)
 *   - multi-partition support (engram / papers / code / custom)
 *   - toDDL() produces valid DDL for all registered kinds
 *   - listEntities / listEdges
 *   - full round-trip: register entity + edge → validateNode + edge → toDDL contains both
 */

import { describe, expect, test } from 'bun:test';
import {
  GraphSchemaRegistry,
  type EntityKindDescriptor,
  type EdgeKindDescriptor,
  type TypedNode,
  type TypedEdge,
} from '../plugin';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const PERSON_KIND: EntityKindDescriptor = {
  kind: 'Person',
  partition: 'engram',
  properties: [
    { name: 'name',       type: 'string'  },
    { name: 'birth_year', type: 'int64',  optional: true },
    { name: 'active',     type: 'boolean', optional: true },
  ],
  description: 'A named person referenced in memory',
};

const CONCEPT_KIND: EntityKindDescriptor = {
  kind: 'Concept',
  partition: 'engram',
  properties: [
    { name: 'label',  type: 'string' },
    { name: 'domain', type: 'string', optional: true },
  ],
};

const PAPER_KIND: EntityKindDescriptor = {
  kind: 'AcademicPaper',
  partition: 'papers',
  properties: [
    { name: 'doi',   type: 'string' },
    { name: 'title', type: 'string' },
    { name: 'year',  type: 'int64', optional: true },
  ],
};

const KNOWS_EDGE: EdgeKindDescriptor = {
  kind: 'KNOWS',
  fromKinds: ['EpisodicEngram'],
  toKinds: ['Person'],
  partition: 'engram',
  properties: [
    { name: 'since',    type: 'int64',  optional: true },
    { name: 'salience', type: 'double', optional: true },
  ],
  description: 'An episodic engram references knowledge of a person',
};

const CITES_EDGE: EdgeKindDescriptor = {
  kind: 'CITES',
  fromKinds: ['SemanticEngram', 'EpisodicEngram'],
  toKinds: ['AcademicPaper'],
  partition: 'papers',
  properties: [
    { name: 'page', type: 'int64', optional: true },
  ],
};

const REQUIRED_EDGE: EdgeKindDescriptor = {
  kind: 'REQUIRED_PROPS_EDGE',
  fromKinds: ['SemanticEngram'],
  toKinds: ['Concept'],
  partition: 'engram',
  properties: [
    { name: 'weight', type: 'double' },  // NOT optional
  ],
};

// ─── Entity registration ───────────────────────────────────────────────────────

describe('GraphSchemaRegistry — entity kinds', () => {
  test('registers and retrieves an entity kind', () => {
    const r = new GraphSchemaRegistry();
    r.registerEntity(PERSON_KIND);
    expect(r.hasEntity('Person')).toBe(true);
    expect(r.hasEntity('Unknown')).toBe(false);
    const d = r.getEntity('Person');
    expect(d).toBeDefined();
    expect(d!.kind).toBe('Person');
    expect(d!.partition).toBe('engram');
    expect(d!.properties).toHaveLength(3);
  });

  test('getEntity returns a defensive copy — external mutation does not pollute registry', () => {
    const r = new GraphSchemaRegistry();
    r.registerEntity(PERSON_KIND);
    const copy = r.getEntity('Person')!;
    copy.properties.push({ name: 'injected', type: 'string' });
    expect(r.getEntity('Person')!.properties).toHaveLength(3);
  });

  test('duplicate entity registration throws', () => {
    const r = new GraphSchemaRegistry();
    r.registerEntity(PERSON_KIND);
    expect(() => r.registerEntity(PERSON_KIND)).toThrow(/already registered/);
  });

  test('listEntities returns all registered kinds', () => {
    const r = new GraphSchemaRegistry();
    r.registerEntity(PERSON_KIND);
    r.registerEntity(CONCEPT_KIND);
    r.registerEntity(PAPER_KIND);
    const kinds = r.listEntities().map((d) => d.kind).sort();
    expect(kinds).toEqual(['AcademicPaper', 'Concept', 'Person']);
  });

  test('listEntities returns defensive copies', () => {
    const r = new GraphSchemaRegistry();
    r.registerEntity(PERSON_KIND);
    const listed = r.listEntities();
    listed[0].properties.push({ name: 'injected', type: 'string' });
    expect(r.getEntity('Person')!.properties).toHaveLength(3);
  });

  test('entities from different partitions are independent', () => {
    const r = new GraphSchemaRegistry();
    r.registerEntity(PERSON_KIND);    // engram
    r.registerEntity(PAPER_KIND);     // papers
    expect(r.getEntity('Person')!.partition).toBe('engram');
    expect(r.getEntity('AcademicPaper')!.partition).toBe('papers');
  });

  test('getEntity returns undefined for unknown kind', () => {
    const r = new GraphSchemaRegistry();
    expect(r.getEntity('Nonexistent')).toBeUndefined();
  });
});

// ─── Edge registration ─────────────────────────────────────────────────────────

describe('GraphSchemaRegistry — edge kinds', () => {
  test('registers and retrieves an edge kind', () => {
    const r = new GraphSchemaRegistry();
    r.registerEdge(KNOWS_EDGE);
    expect(r.hasEdge('KNOWS')).toBe(true);
    expect(r.hasEdge('UNKNOWN')).toBe(false);
    const d = r.getEdge('KNOWS');
    expect(d).toBeDefined();
    expect(d!.fromKinds).toEqual(['EpisodicEngram']);
    expect(d!.toKinds).toEqual(['Person']);
    expect(d!.partition).toBe('engram');
  });

  test('getEdge returns a defensive copy', () => {
    const r = new GraphSchemaRegistry();
    r.registerEdge(KNOWS_EDGE);
    const copy = r.getEdge('KNOWS')!;
    copy.fromKinds.push('Injected');
    expect(r.getEdge('KNOWS')!.fromKinds).toEqual(['EpisodicEngram']);
  });

  test('duplicate edge registration throws', () => {
    const r = new GraphSchemaRegistry();
    r.registerEdge(KNOWS_EDGE);
    expect(() => r.registerEdge(KNOWS_EDGE)).toThrow(/already registered/);
  });

  test('listEdges returns all registered edge kinds', () => {
    const r = new GraphSchemaRegistry();
    r.registerEdge(KNOWS_EDGE);
    r.registerEdge(CITES_EDGE);
    const kinds = r.listEdges().map((d) => d.kind).sort();
    expect(kinds).toEqual(['CITES', 'KNOWS']);
  });

  test('edge with no properties is valid', () => {
    const r = new GraphSchemaRegistry();
    const noPropsEdge: EdgeKindDescriptor = {
      kind: 'SIMPLE_EDGE',
      fromKinds: ['SemanticEngram'],
      toKinds: ['SemanticEngram'],
      partition: 'engram',
    };
    r.registerEdge(noPropsEdge);
    expect(r.hasEdge('SIMPLE_EDGE')).toBe(true);
    expect(r.getEdge('SIMPLE_EDGE')!.properties).toBeUndefined();
  });

  test('getEdge returns undefined for unknown kind', () => {
    const r = new GraphSchemaRegistry();
    expect(r.getEdge('NOTHING')).toBeUndefined();
  });
});

// ─── Node validation ──────────────────────────────────────────────────────────

describe('GraphSchemaRegistry — validateNode', () => {
  test('valid node with all required props passes', () => {
    const r = new GraphSchemaRegistry();
    r.registerEntity(PERSON_KIND);
    const node: TypedNode = {
      kind: 'Person',
      id: 'p-1',
      properties: { name: 'Alice Hart' },
    };
    const result = r.validateNode(node);
    expect(result.valid).toBe(true);
    expect(result.issues).toHaveLength(0);
  });

  test('valid node with optional props filled also passes', () => {
    const r = new GraphSchemaRegistry();
    r.registerEntity(PERSON_KIND);
    const node: TypedNode = {
      kind: 'Person',
      id: 'p-2',
      properties: { name: 'Grace Hopper', birth_year: 1943, active: true },
    };
    expect(r.validateNode(node).valid).toBe(true);
  });

  test('missing required property fails validation', () => {
    const r = new GraphSchemaRegistry();
    r.registerEntity(PERSON_KIND);
    const node: TypedNode = {
      kind: 'Person',
      id: 'p-3',
      properties: {},   // 'name' is missing
    };
    const result = r.validateNode(node);
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.includes('"name"'))).toBe(true);
  });

  test('missing id fails validation', () => {
    const r = new GraphSchemaRegistry();
    r.registerEntity(PERSON_KIND);
    const node: TypedNode = { kind: 'Person', id: '', properties: { name: 'Test' } };
    const result = r.validateNode(node);
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.includes('id'))).toBe(true);
  });

  test('unknown kind fails immediately', () => {
    const r = new GraphSchemaRegistry();
    const node: TypedNode = { kind: 'Bogus', id: 'x', properties: {} };
    const result = r.validateNode(node);
    expect(result.valid).toBe(false);
    expect(result.issues[0]).toMatch(/unknown entity kind "Bogus"/);
  });

  test('null property value treated as missing', () => {
    const r = new GraphSchemaRegistry();
    r.registerEntity(PERSON_KIND);
    const node: TypedNode = { kind: 'Person', id: 'p-4', properties: { name: null } };
    const result = r.validateNode(node);
    expect(result.valid).toBe(false);
  });
});

// ─── Edge validation ──────────────────────────────────────────────────────────

describe('GraphSchemaRegistry — validateEdge', () => {
  test('valid edge with no required props passes', () => {
    const r = new GraphSchemaRegistry();
    r.registerEdge(KNOWS_EDGE);
    const edge: TypedEdge = { kind: 'KNOWS', fromId: 'ep-1', toId: 'p-1' };
    const result = r.validateEdge(edge);
    expect(result.valid).toBe(true);
  });

  test('valid edge with required props passes', () => {
    const r = new GraphSchemaRegistry();
    r.registerEdge(REQUIRED_EDGE);
    const edge: TypedEdge = {
      kind: 'REQUIRED_PROPS_EDGE',
      fromId: 'sem-1',
      toId: 'c-1',
      properties: { weight: 0.8 },
    };
    expect(r.validateEdge(edge).valid).toBe(true);
  });

  test('missing required edge property fails', () => {
    const r = new GraphSchemaRegistry();
    r.registerEdge(REQUIRED_EDGE);
    const edge: TypedEdge = { kind: 'REQUIRED_PROPS_EDGE', fromId: 'sem-1', toId: 'c-1' };
    const result = r.validateEdge(edge);
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.includes('"weight"'))).toBe(true);
  });

  test('missing fromId fails validation', () => {
    const r = new GraphSchemaRegistry();
    r.registerEdge(KNOWS_EDGE);
    const edge: TypedEdge = { kind: 'KNOWS', fromId: '', toId: 'p-1' };
    const result = r.validateEdge(edge);
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.includes('fromId'))).toBe(true);
  });

  test('missing toId fails validation', () => {
    const r = new GraphSchemaRegistry();
    r.registerEdge(KNOWS_EDGE);
    const edge: TypedEdge = { kind: 'KNOWS', fromId: 'ep-1', toId: '' };
    const result = r.validateEdge(edge);
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.includes('toId'))).toBe(true);
  });

  test('unknown edge kind fails immediately', () => {
    const r = new GraphSchemaRegistry();
    const edge: TypedEdge = { kind: 'PHANTOM', fromId: 'a', toId: 'b' };
    const result = r.validateEdge(edge);
    expect(result.valid).toBe(false);
    expect(result.issues[0]).toMatch(/unknown edge kind "PHANTOM"/);
  });
});

// ─── DDL generation ───────────────────────────────────────────────────────────

describe('GraphSchemaRegistry — DDL generation', () => {
  test('entityToDDL produces a CREATE NODE TABLE statement', () => {
    const r = new GraphSchemaRegistry();
    r.registerEntity(PERSON_KIND);
    const ddl = r.entityToDDL('Person');
    expect(ddl).toBeDefined();
    expect(ddl).toContain('CREATE NODE TABLE Person');
    expect(ddl).toContain('id STRING');
    expect(ddl).toContain('name STRING');
    expect(ddl).toContain('birth_year INT64');
    expect(ddl).toContain('active BOOLEAN');
    expect(ddl).toContain('PRIMARY KEY (id)');
  });

  test('entityToDDL returns undefined for unknown kind', () => {
    const r = new GraphSchemaRegistry();
    expect(r.entityToDDL('Ghost')).toBeUndefined();
  });

  test('edgeToDDL produces a CREATE REL TABLE statement', () => {
    const r = new GraphSchemaRegistry();
    r.registerEdge(KNOWS_EDGE);
    const ddl = r.edgeToDDL('KNOWS');
    expect(ddl).toBeDefined();
    expect(ddl).toContain('CREATE REL TABLE KNOWS');
    expect(ddl).toContain('FROM EpisodicEngram TO Person');
    expect(ddl).toContain('since INT64');
    expect(ddl).toContain('salience DOUBLE');
  });

  test('edgeToDDL with multiple from/to combinations lists every pair in one table', () => {
    const r = new GraphSchemaRegistry();
    r.registerEdge(CITES_EDGE);
    const ddl = r.edgeToDDL('CITES')!;
    // Kuzu allows one rel table per name, so both pairs go in ONE CREATE, and
    // an ALTER per pair repairs a table that an older start made with fewer.
    expect(ddl.split('CREATE REL TABLE').length - 1).toBe(1);
    expect(ddl).toContain('FROM SemanticEngram TO AcademicPaper');
    expect(ddl).toContain('FROM EpisodicEngram TO AcademicPaper');
    expect(ddl).toContain('ALTER TABLE CITES ADD IF NOT EXISTS FROM SemanticEngram TO AcademicPaper;');
    expect(ddl).toContain('ALTER TABLE CITES ADD IF NOT EXISTS FROM EpisodicEngram TO AcademicPaper;');
  });

  test('a remapped entity table is used in node DDL and in edge endpoints', () => {
    const r = new GraphSchemaRegistry();
    r.registerEntity({ kind: 'Paper', partition: 'engram', properties: [{ name: 'title', type: 'string' }] });
    r.registerEdge({ kind: 'CITES', fromKinds: ['Paper'], toKinds: ['Paper', 'SemanticEngram'], partition: 'engram' });
    expect(r.tableFor('Paper')).toBe('Paper');
    r.setTable('Paper', 'ExtractedPaper');
    expect(r.tableFor('Paper')).toBe('ExtractedPaper');
    expect(r.tableFor('SemanticEngram')).toBe('SemanticEngram');
    expect(r.entityToDDL('Paper')).toContain('CREATE NODE TABLE ExtractedPaper');
    const edge = r.edgeToDDL('CITES')!;
    expect(edge).toContain('FROM ExtractedPaper TO ExtractedPaper');
    expect(edge).toContain('FROM ExtractedPaper TO SemanticEngram');
    expect(edge).not.toMatch(/FROM Paper /);
    expect(() => r.setTable('Nope', 'X')).toThrow(/unknown entity kind/);
  });

  test('edgeToDDL for edge with no user properties still includes extraction provenance columns', () => {
    const r = new GraphSchemaRegistry();
    const noPropsEdge: EdgeKindDescriptor = {
      kind: 'BARE_EDGE',
      fromKinds: ['SemanticEngram'],
      toKinds: ['SemanticEngram'],
      partition: 'engram',
    };
    r.registerEdge(noPropsEdge);
    const ddl = r.edgeToDDL('BARE_EDGE')!;
    expect(ddl).toContain('CREATE REL TABLE BARE_EDGE');
    // Even a no-property edge carries the three standard provenance columns
    // (_extraction_run_id, _confidence, _source_engram_ids) so the extraction
    // write-back can SET them without a Binder exception.
    expect(ddl).toContain('_extraction_run_id STRING');
    expect(ddl).toContain('_confidence');
    expect(ddl).toContain('_source_engram_ids STRING');
  });

  test('toDDL includes all entity and edge DDL', () => {
    const r = new GraphSchemaRegistry();
    r.registerEntity(PERSON_KIND);
    r.registerEntity(CONCEPT_KIND);
    r.registerEdge(KNOWS_EDGE);
    const ddl = r.toDDL();
    expect(ddl).toContain('CREATE NODE TABLE Person');
    expect(ddl).toContain('CREATE NODE TABLE Concept');
    expect(ddl).toContain('CREATE REL TABLE KNOWS');
  });

  test('toDDL on empty registry returns empty string', () => {
    const r = new GraphSchemaRegistry();
    expect(r.toDDL()).toBe('');
  });

  test('edgeToDDL returns undefined for unknown edge kind', () => {
    const r = new GraphSchemaRegistry();
    expect(r.edgeToDDL('NOTHING')).toBeUndefined();
  });
});

// ─── Full round-trip ──────────────────────────────────────────────────────────

describe('GraphSchemaRegistry — full round-trip', () => {
  test('register entity + edge, validate instances, generate DDL', () => {
    const r = new GraphSchemaRegistry();
    r.registerEntity(PERSON_KIND);
    r.registerEdge(KNOWS_EDGE);

    // Validate a good node
    const node: TypedNode = { kind: 'Person', id: 'p-42', properties: { name: 'Margaret Hamilton' } };
    expect(r.validateNode(node).valid).toBe(true);

    // Validate a good edge (all props optional)
    const edge: TypedEdge = { kind: 'KNOWS', fromId: 'ep-99', toId: 'p-42', properties: { salience: 0.9 } };
    expect(r.validateEdge(edge).valid).toBe(true);

    // DDL contains both
    const ddl = r.toDDL();
    expect(ddl).toContain('Person');
    expect(ddl).toContain('KNOWS');
  });

  test('entity and edge name spaces are independent (same string can be entity and edge kind)', () => {
    // Pathological but the registry must not confuse the two namespaces
    const r = new GraphSchemaRegistry();
    const entityKind: EntityKindDescriptor = {
      kind: 'OVERLAP',
      partition: 'custom',
      properties: [{ name: 'value', type: 'string' }],
    };
    const edgeKind: EdgeKindDescriptor = {
      kind: 'OVERLAP',
      fromKinds: ['SemanticEngram'],
      toKinds: ['SemanticEngram'],
      partition: 'custom',
    };
    r.registerEntity(entityKind);
    r.registerEdge(edgeKind);
    expect(r.hasEntity('OVERLAP')).toBe(true);
    expect(r.hasEdge('OVERLAP')).toBe(true);
    // Registering the same entity twice still throws
    expect(() => r.registerEntity(entityKind)).toThrow(/already registered/);
    // Registering the same edge twice still throws
    expect(() => r.registerEdge(edgeKind)).toThrow(/already registered/);
  });
});
