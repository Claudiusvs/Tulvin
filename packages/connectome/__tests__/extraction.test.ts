/**
 * EntityRelationExtractor tests.
 *
 * Run with: bun test packages/connectome/__tests__/extraction.test.ts
 *
 * All tests use a deterministic mock LLM — no external Ollama dependency.
 * Tests cover:
 *   - flag-gate: disabled extraction returns empty result immediately
 *   - empty schema: enabled but no kinds returns empty result, no LLM call
 *   - happy path: text → valid nodes + edges round-trip
 *   - validation: invalid nodes/edges land in errors, not in the output
 *   - parse tolerance: response with leading junk (thinking tokens) is parsed
 *   - LLM failure: error is captured in errors array, not thrown
 *   - entityKinds / edgeKinds filter: only listed kinds are presented to LLM
 *   - parseExtractionResponse unit tests (boundary cases)
 *   - buildExtractionPrompt unit tests (schema description present)
 *   - multi-node / multi-edge extraction
 */

import { describe, expect, test } from 'bun:test';
import {
  EntityRelationExtractor,
  buildExtractionPrompt,
  parseExtractionResponse,
  type ExtractionOptions,
} from '../extraction';
import {
  GraphSchemaRegistry,
  type EntityKindDescriptor,
  type EdgeKindDescriptor,
} from '../plugin';
import type { LlmSummarizer } from '../transitions/llm';

// ─── Mock LLM helpers ─────────────────────────────────────────────────────────

/** Returns a fixed JSON string on every call. */
function fixedLlm(responseJson: string): LlmSummarizer {
  return {
    model: 'mock-fixed',
    async summarize(): Promise<string> {
      return responseJson;
    },
  };
}

/** Throws on every call (simulates LLM failure). */
function failingLlm(msg = 'LLM unavailable'): LlmSummarizer {
  return {
    model: 'mock-fail',
    async summarize(): Promise<string> {
      throw new Error(msg);
    },
  };
}

/** Records all prompts for inspection; returns the supplied response. */
function spyLlm(responseJson: string): { llm: LlmSummarizer; prompts: string[] } {
  const prompts: string[] = [];
  const llm: LlmSummarizer = {
    model: 'mock-spy',
    async summarize(prompt: string): Promise<string> {
      prompts.push(prompt);
      return responseJson;
    },
  };
  return { llm, prompts };
}

// ─── Fixture schemas ──────────────────────────────────────────────────────────

const PERSON_KIND: EntityKindDescriptor = {
  kind: 'Person',
  partition: 'engram',
  properties: [{ name: 'name', type: 'string' }],
};

const LOCATION_KIND: EntityKindDescriptor = {
  kind: 'Location',
  partition: 'engram',
  properties: [
    { name: 'name',    type: 'string' },
    { name: 'country', type: 'string', optional: true },
  ],
};

const MENTIONS_EDGE: EdgeKindDescriptor = {
  kind: 'MENTIONS',
  fromKinds: ['EpisodicEngram'],
  toKinds: ['Person'],
  partition: 'engram',
};

const LOCATED_AT_EDGE: EdgeKindDescriptor = {
  kind: 'LOCATED_AT',
  fromKinds: ['Person'],
  toKinds: ['Location'],
  partition: 'engram',
  properties: [{ name: 'since', type: 'int64', optional: true }],
};

const REQUIRED_EDGE: EdgeKindDescriptor = {
  kind: 'REQUIRED_WEIGHT',
  fromKinds: ['SemanticEngram'],
  toKinds: ['Person'],
  partition: 'engram',
  properties: [{ name: 'weight', type: 'double' }],  // required
};

function makeRegistry(opts: {
  entities?: EntityKindDescriptor[];
  edges?: EdgeKindDescriptor[];
} = {}): GraphSchemaRegistry {
  const r = new GraphSchemaRegistry();
  for (const e of opts.entities ?? []) r.registerEntity(e);
  for (const e of opts.edges   ?? []) r.registerEdge(e);
  return r;
}

// ─── Good extraction response ─────────────────────────────────────────────────

const GOOD_RESPONSE = JSON.stringify({
  nodes: [
    { kind: 'Person',   id: 'person_grace',    properties: { name: 'Grace' } },
    { kind: 'Location', id: 'location_house',   properties: { name: 'Hart House', country: 'USA' } },
  ],
  edges: [
    { kind: 'MENTIONS',    fromId: 'ep-1', toId: 'person_grace' },
    { kind: 'LOCATED_AT',  fromId: 'person_grace', toId: 'location_house', properties: { since: 1980 } },
  ],
});

// ─── Flag-gate tests ──────────────────────────────────────────────────────────

describe('EntityRelationExtractor — flag-gate', () => {
  test('returns empty result without calling LLM when enabled=false (default)', async () => {
    const { llm, prompts } = spyLlm(GOOD_RESPONSE);
    const r = makeRegistry({ entities: [PERSON_KIND], edges: [MENTIONS_EDGE] });
    const extractor = new EntityRelationExtractor(r, llm);
    const result = await extractor.extract('Alice met Grace.');
    expect(result.extracted).toBe(false);
    expect(result.nodes).toHaveLength(0);
    expect(result.edges).toHaveLength(0);
    expect(result.errors).toHaveLength(0);
    expect(result.rawResponse).toBeUndefined();
    expect(prompts).toHaveLength(0);  // LLM never called
  });

  test('returns empty result without calling LLM when enabled=false explicitly', async () => {
    const { llm, prompts } = spyLlm(GOOD_RESPONSE);
    const r = makeRegistry({ entities: [PERSON_KIND] });
    const extractor = new EntityRelationExtractor(r, llm);
    const result = await extractor.extract('text', { enabled: false });
    expect(result.extracted).toBe(false);
    expect(prompts).toHaveLength(0);
  });
});

// ─── Empty schema ─────────────────────────────────────────────────────────────

describe('EntityRelationExtractor — empty schema', () => {
  test('enabled=true with empty registry returns empty result (no LLM call)', async () => {
    const { llm, prompts } = spyLlm(GOOD_RESPONSE);
    const r = makeRegistry();  // no kinds registered
    const extractor = new EntityRelationExtractor(r, llm);
    const result = await extractor.extract('Some text.', { enabled: true });
    expect(result.extracted).toBe(true);
    expect(result.nodes).toHaveLength(0);
    expect(result.edges).toHaveLength(0);
    expect(prompts).toHaveLength(0);
  });
});

// ─── Happy path ───────────────────────────────────────────────────────────────

describe('EntityRelationExtractor — happy path', () => {
  test('extracts valid nodes and edges from text', async () => {
    const r = makeRegistry({
      entities: [PERSON_KIND, LOCATION_KIND],
      edges:    [MENTIONS_EDGE, LOCATED_AT_EDGE],
    });
    const extractor = new EntityRelationExtractor(r, fixedLlm(GOOD_RESPONSE));
    const result = await extractor.extract('Grace lives at Hart House.', { enabled: true });

    expect(result.extracted).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.nodes).toHaveLength(2);
    expect(result.edges).toHaveLength(2);

    const grace = result.nodes.find((n) => n.kind === 'Person');
    expect(grace).toBeDefined();
    expect(grace!.properties['name']).toBe('Grace');

    const house = result.nodes.find((n) => n.kind === 'Location');
    expect(house).toBeDefined();
    expect(house!.properties['name']).toBe('Hart House');

    const mentionsEdge = result.edges.find((e) => e.kind === 'MENTIONS');
    expect(mentionsEdge).toBeDefined();
    expect(mentionsEdge!.fromId).toBe('ep-1');
    expect(mentionsEdge!.toId).toBe('person_grace');
  });

  test('rawResponse is set when extraction runs', async () => {
    const r = makeRegistry({ entities: [PERSON_KIND] });
    const extractor = new EntityRelationExtractor(r, fixedLlm('{"nodes":[],"edges":[]}'));
    const result = await extractor.extract('Nothing here.', { enabled: true });
    expect(result.rawResponse).toBeDefined();
    expect(result.rawResponse).toContain('nodes');
  });
});

// ─── Validation errors ────────────────────────────────────────────────────────

describe('EntityRelationExtractor — validation errors', () => {
  test('node missing required property lands in errors, not nodes', async () => {
    const badResponse = JSON.stringify({
      nodes: [
        { kind: 'Person', id: 'p-bad', properties: {} },  // missing 'name'
      ],
      edges: [],
    });
    const r = makeRegistry({ entities: [PERSON_KIND] });
    const extractor = new EntityRelationExtractor(r, fixedLlm(badResponse));
    const result = await extractor.extract('text', { enabled: true });

    expect(result.nodes).toHaveLength(0);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].itemType).toBe('node');
    expect(result.errors[0].kind).toBe('Person');
    expect(result.errors[0].message).toMatch(/"name"/);
  });

  test('node with unknown kind lands in errors', async () => {
    const badResponse = JSON.stringify({
      nodes: [{ kind: 'Bogus', id: 'b-1', properties: {} }],
      edges: [],
    });
    const r = makeRegistry({ entities: [PERSON_KIND] });
    const extractor = new EntityRelationExtractor(r, fixedLlm(badResponse));
    const result = await extractor.extract('text', { enabled: true });

    expect(result.nodes).toHaveLength(0);
    expect(result.errors[0].message).toMatch(/unknown entity kind "Bogus"/);
  });

  test('edge missing required property lands in errors, not edges', async () => {
    // REQUIRED_WEIGHT edge requires 'weight'
    const badResponse = JSON.stringify({
      nodes: [],
      edges: [
        { kind: 'REQUIRED_WEIGHT', fromId: 'sem-1', toId: 'p-1' },  // missing weight
      ],
    });
    const r = makeRegistry({ edges: [REQUIRED_EDGE] });
    const extractor = new EntityRelationExtractor(r, fixedLlm(badResponse));
    const result = await extractor.extract('text', { enabled: true });

    expect(result.edges).toHaveLength(0);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].itemType).toBe('edge');
    expect(result.errors[0].message).toMatch(/"weight"/);
  });

  test('valid and invalid items in same response are split correctly', async () => {
    const mixed = JSON.stringify({
      nodes: [
        { kind: 'Person', id: 'p-good', properties: { name: 'Good' } },
        { kind: 'Person', id: 'p-bad',  properties: {} },               // missing name
      ],
      edges: [],
    });
    const r = makeRegistry({ entities: [PERSON_KIND] });
    const extractor = new EntityRelationExtractor(r, fixedLlm(mixed));
    const result = await extractor.extract('text', { enabled: true });

    expect(result.nodes).toHaveLength(1);
    // dedup is on by default: id is canonicalized from {name:'Good'} → 'person_good'
    expect(result.nodes[0].id).toBe('person_good');
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].kind).toBe('Person');
  });
});

// ─── LLM failure handling ─────────────────────────────────────────────────────

describe('EntityRelationExtractor — LLM failure', () => {
  test('LLM failure is captured in errors, not thrown', async () => {
    const r = makeRegistry({ entities: [PERSON_KIND] });
    const extractor = new EntityRelationExtractor(r, failingLlm('network timeout'));
    const result = await extractor.extract('text', { enabled: true });

    expect(result.extracted).toBe(true);
    expect(result.nodes).toHaveLength(0);
    expect(result.edges).toHaveLength(0);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].message).toMatch(/network timeout/);
  });
});

// ─── Kind filters ─────────────────────────────────────────────────────────────

describe('EntityRelationExtractor — entityKinds / edgeKinds filters', () => {
  test('entityKinds filter restricts kinds presented to LLM', async () => {
    const { llm, prompts } = spyLlm('{"nodes":[],"edges":[]}');
    const r = makeRegistry({ entities: [PERSON_KIND, LOCATION_KIND] });
    const extractor = new EntityRelationExtractor(r, llm);
    await extractor.extract('text', { enabled: true, entityKinds: ['Person'] });

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('Person');
    expect(prompts[0]).not.toContain('Location');
  });

  test('edgeKinds filter restricts edges presented to LLM', async () => {
    const { llm, prompts } = spyLlm('{"nodes":[],"edges":[]}');
    const r = makeRegistry({
      entities: [PERSON_KIND, LOCATION_KIND],
      edges:    [MENTIONS_EDGE, LOCATED_AT_EDGE],
    });
    const extractor = new EntityRelationExtractor(r, llm);
    await extractor.extract('text', { enabled: true, edgeKinds: ['MENTIONS'] });

    expect(prompts[0]).toContain('MENTIONS');
    expect(prompts[0]).not.toContain('LOCATED_AT');
  });

  test('unknown kind in filter is silently ignored (not registered = not present)', async () => {
    const { llm, prompts } = spyLlm('{"nodes":[],"edges":[]}');
    const r = makeRegistry({ entities: [PERSON_KIND] });
    const extractor = new EntityRelationExtractor(r, llm);
    // 'Nonexistent' is not registered; only 'Person' should appear
    await extractor.extract('text', { enabled: true, entityKinds: ['Person', 'Nonexistent'] });

    expect(prompts[0]).toContain('Person');
    expect(prompts[0]).not.toContain('Nonexistent');
  });
});

// ─── parseExtractionResponse unit tests ──────────────────────────────────────

describe('parseExtractionResponse', () => {
  test('parses valid JSON response', () => {
    const result = parseExtractionResponse(JSON.stringify({
      nodes: [{ kind: 'Person', id: 'p-1', properties: { name: 'Alice' } }],
      edges: [{ kind: 'KNOWS',  fromId: 'ep-1', toId: 'p-1' }],
    }));
    expect(result.nodes).toHaveLength(1);
    expect(result.edges).toHaveLength(1);
  });

  test('tolerates leading junk (thinking tokens before the JSON block)', () => {
    const response = '<think>Some thinking...</think>\n{"nodes":[],"edges":[]}';
    const result = parseExtractionResponse(response);
    expect(result.nodes).toHaveLength(0);
    expect(result.edges).toHaveLength(0);
  });

  test('tolerates trailing text after the JSON block', () => {
    const response = '{"nodes":[],"edges":[]}\n\nSome extra output.';
    const result = parseExtractionResponse(response);
    expect(result.nodes).toHaveLength(0);
  });

  test('returns empty arrays on completely invalid response', () => {
    const result = parseExtractionResponse('not json at all');
    expect(result.nodes).toHaveLength(0);
    expect(result.edges).toHaveLength(0);
  });

  test('returns empty arrays on empty string', () => {
    const result = parseExtractionResponse('');
    expect(result.nodes).toHaveLength(0);
    expect(result.edges).toHaveLength(0);
  });

  test('skips malformed node entries (missing kind or id)', () => {
    const response = JSON.stringify({
      nodes: [
        { kind: 'Person', id: 'p-1', properties: { name: 'ok' } },
        { id: 'p-2', properties: {} },       // missing kind
        { kind: 'Location' },                 // missing id
        'not-an-object',
        null,
      ],
      edges: [],
    });
    const { nodes } = parseExtractionResponse(response);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].id).toBe('p-1');
  });

  test('skips malformed edge entries (missing kind, fromId, or toId)', () => {
    const response = JSON.stringify({
      nodes: [],
      edges: [
        { kind: 'KNOWS', fromId: 'a', toId: 'b' },         // good
        { fromId: 'a', toId: 'b' },                         // missing kind
        { kind: 'KNOWS', toId: 'b' },                       // missing fromId
        { kind: 'KNOWS', fromId: 'a' },                     // missing toId
      ],
    });
    const { edges } = parseExtractionResponse(response);
    expect(edges).toHaveLength(1);
  });

  test('nodes with missing properties field get empty properties object', () => {
    const response = JSON.stringify({
      nodes: [{ kind: 'Person', id: 'p-1' }],  // no 'properties' key
      edges: [],
    });
    const { nodes } = parseExtractionResponse(response);
    expect(nodes[0].properties).toEqual({});
  });

  test('handles JSON with only nodes key', () => {
    const response = JSON.stringify({ nodes: [{ kind: 'X', id: 'x1', properties: {} }] });
    const { nodes, edges } = parseExtractionResponse(response);
    expect(nodes).toHaveLength(1);
    expect(edges).toHaveLength(0);
  });
});

// ─── buildExtractionPrompt unit tests ────────────────────────────────────────

describe('buildExtractionPrompt', () => {
  test('includes entity kind names in the prompt', () => {
    const prompt = buildExtractionPrompt(
      'Some text.',
      [PERSON_KIND, LOCATION_KIND],
      [],
      'episodic memory',
    );
    expect(prompt).toContain('"Person"');
    expect(prompt).toContain('"Location"');
    expect(prompt).toContain('episodic memory');
  });

  test('includes edge kind names in the prompt', () => {
    const prompt = buildExtractionPrompt('text', [], [MENTIONS_EDGE], 'general text');
    expect(prompt).toContain('"MENTIONS"');
    expect(prompt).toContain('EpisodicEngram');
    expect(prompt).toContain('Person');
  });

  test('includes property names and types', () => {
    const prompt = buildExtractionPrompt('text', [PERSON_KIND], [], 'general text');
    expect(prompt).toContain('name');
    expect(prompt).toContain('string');
    expect(prompt).toContain('required');
  });

  test('marks optional properties as optional', () => {
    const prompt = buildExtractionPrompt('text', [LOCATION_KIND], [], 'general text');
    expect(prompt).toContain('optional');
  });

  test('includes the text to extract from', () => {
    const text = 'Grace served at Hart House for fifty years.';
    const prompt = buildExtractionPrompt(text, [], [], 'episodic');
    expect(prompt).toContain(text);
  });

  test('includes JSON format instructions', () => {
    const prompt = buildExtractionPrompt('text', [], [], 'general text');
    expect(prompt).toContain('"nodes"');
    expect(prompt).toContain('"edges"');
    expect(prompt).toContain('JSON');
  });

  test('handles empty entity and edge kinds gracefully', () => {
    const prompt = buildExtractionPrompt('text', [], [], 'general text');
    expect(prompt).toContain('(none)');
  });
});

// ─── Multi-node / multi-edge extraction ──────────────────────────────────────

describe('EntityRelationExtractor — multi-node / multi-edge', () => {
  test('extracts multiple nodes of different kinds', async () => {
    const response = JSON.stringify({
      nodes: [
        { kind: 'Person',   id: 'p-alice',  properties: { name: 'Alice' } },
        { kind: 'Person',   id: 'p-grace', properties: { name: 'Grace' } },
        { kind: 'Location', id: 'l-house',  properties: { name: 'Hart House' } },
      ],
      edges: [],
    });
    const r = makeRegistry({ entities: [PERSON_KIND, LOCATION_KIND] });
    const extractor = new EntityRelationExtractor(r, fixedLlm(response));
    const result = await extractor.extract('Alice and Grace live at Hart House.', { enabled: true });

    expect(result.nodes).toHaveLength(3);
    expect(result.edges).toHaveLength(0);
    expect(result.errors).toHaveLength(0);
    expect(result.nodes.filter((n) => n.kind === 'Person')).toHaveLength(2);
  });

  test('extracts multiple edges between same nodes', async () => {
    const response = JSON.stringify({
      nodes: [
        { kind: 'Person', id: 'p-1', properties: { name: 'Alice' } },
      ],
      edges: [
        { kind: 'MENTIONS', fromId: 'ep-1', toId: 'p-1' },
        { kind: 'MENTIONS', fromId: 'ep-2', toId: 'p-1' },
      ],
    });
    const r = makeRegistry({ entities: [PERSON_KIND], edges: [MENTIONS_EDGE] });
    const extractor = new EntityRelationExtractor(r, fixedLlm(response));
    const result = await extractor.extract('text', { enabled: true });

    expect(result.edges).toHaveLength(2);
    expect(result.errors).toHaveLength(0);
  });
});
