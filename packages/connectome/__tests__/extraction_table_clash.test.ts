/**
 * Extracted Paper facts must save even when the graph already has a `Paper`
 * table of its own.
 *
 * The live graph carries the academic graph imported from Cortex's old Neo4j
 * store: a `Paper` NODE table keyed on `item_key`. Extraction used to issue
 * `CREATE NODE TABLE Paper (id …)` (refused: exists, error swallowed) and then
 * `MERGE (n:Paper {id: …})`, which failed with "Cannot find property id" for
 * every Paper fact. Edges also used only the first declared endpoint kind, so
 * PART_OF between brain regions or CITES from a paper matched no node and
 * wrote nothing while still being counted.
 *
 * This test runs the startup path (register → resolve tables → apply DDL) and
 * a real `extractRecent` over a real Kuzu graph with a canned LLM reply.
 *
 * Run: bun test packages/connectome/__tests__/extraction_table_clash.test.ts
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome, type SourceProvenance } from '..';
import { registerResearchSchema } from '../extraction/research-schema';
import { resolveEntityTables } from '../extraction/table-resolution';
import { queryRows } from '../storage/kuzu-result';
import type { EmbeddingAdapter } from '../storage/embedding';
import type { LlmSummarizer } from '../transitions/llm';

const SOURCE: SourceProvenance = {
  kind: 'agent',
  ref: 'extraction-table-clash-test',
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

const REPLY = JSON.stringify({
  nodes: [
    { kind: 'Paper', id: 'paper_anderson_2004', properties: { title: 'Neural systems underlying the suppression of unwanted memories', year: 2004 } },
    { kind: 'Paper', id: 'paper_anderson_2001', properties: { title: 'Suppressing unwanted memories by executive control', year: 2001 } },
    { kind: 'Construct', id: 'construct_suppression', properties: { name: 'memory suppression' } },
    { kind: 'BrainRegion', id: 'region_dlpfc', properties: { name: 'dorsolateral prefrontal cortex' } },
    { kind: 'BrainRegion', id: 'region_pfc', properties: { name: 'prefrontal cortex' } },
  ],
  edges: [
    { kind: 'CITES', fromId: 'paper_anderson_2004', toId: 'paper_anderson_2001' },
    { kind: 'CITES', fromId: 'paper_anderson_2004', toId: 'construct_suppression' },
    { kind: 'PREDICTS', fromId: 'paper_anderson_2004', toId: 'construct_suppression' },
    { kind: 'PART_OF', fromId: 'region_dlpfc', toId: 'region_pfc' },
    // Not a declared pair (CITES never starts at a brain region): reported, not written.
    { kind: 'CITES', fromId: 'region_dlpfc', toId: 'paper_anderson_2001' },
  ],
});

const llm: LlmSummarizer = {
  model: 'mock',
  async summarize(): Promise<string> { return REPLY; },
};

function count(c: Connectome, cypher: string): number {
  return Number(queryRows(c.storage.kuzu.conn, cypher)[0]?.n ?? 0);
}

describe('extraction with a clashing Paper table', () => {
  let dir: string;
  let connectome: Connectome;
  let savedFlag: string | undefined;

  beforeAll(() => {
    savedFlag = process.env.CONNECTOME_EXTRACT_SCHEDULE;
    process.env.CONNECTOME_EXTRACT_SCHEDULE = 'on';
    dir = mkdtempSync(join(tmpdir(), 'connectome-table-clash-'));
    connectome = new Connectome({
      sqlite: { path: ':memory:' },
      kuzu: { path: join(dir, 'kuzu') },
      embeddingAdapterOverride: new MockEmbeddingAdapter(),
      embeddingMode: 'eager',
      llm,
    });
    connectome.init();

    // The imported academic graph, as on the live server.
    const conn = connectome.storage.kuzu.conn;
    conn.querySync('CREATE NODE TABLE Paper(item_key STRING, title STRING, PRIMARY KEY(item_key))');
    conn.querySync("CREATE (:Paper {item_key: 'ABCD1234', title: 'An imported paper'})");
    // A rel table left by the old one-CREATE-per-pair DDL: only its first pair.
    conn.querySync('CREATE NODE TABLE BrainRegion(id STRING, name STRING, abbreviation STRING, _extraction_run_id STRING, _confidence DOUBLE, _source_engram_ids STRING, PRIMARY KEY(id))');
    conn.querySync('CREATE NODE TABLE Construct(id STRING, name STRING, domain STRING, definition STRING, _extraction_run_id STRING, _confidence DOUBLE, _source_engram_ids STRING, PRIMARY KEY(id))');
    conn.querySync('CREATE REL TABLE PART_OF(FROM Construct TO Construct, _extraction_run_id STRING, _confidence DOUBLE, _source_engram_ids STRING, valid_from INT64, valid_to INT64)');
    // Older tables keyed on id, so extraction uses them, but missing newer columns.
    conn.querySync('CREATE NODE TABLE Person(id STRING, name STRING, PRIMARY KEY(id))');
    conn.querySync("CREATE (:Person {id: 'person_old', name: 'Already here'})");
    conn.querySync('CREATE NODE TABLE Method(id STRING, name STRING, PRIMARY KEY(id))');

    // Startup path, as in mcp/start.ts.
    registerResearchSchema(connectome.schemaRegistry);
    const remaps = resolveEntityTables(connectome.storage.kuzu, connectome.schemaRegistry);
    expect(remaps).toEqual([
      { kind: 'Paper', from: 'Paper', to: 'ExtractedPaper', reason: 'its primary key is item_key, not id' },
    ]);
    connectome.storage.kuzu.applySchema(connectome.schemaRegistry.toDDL());
  });

  afterAll(() => {
    if (savedFlag === undefined) delete process.env.CONNECTOME_EXTRACT_SCHEDULE;
    else process.env.CONNECTOME_EXTRACT_SCHEDULE = savedFlag;
    rmSync(dir, { recursive: true, force: true });
  });

  test('Paper facts, their links and brain-region links are all saved', async () => {
    await connectome.semantic.add({
      subject: 'Anderson et al. (2004)',
      predicate: 'showed',
      object: 'that suppressing retrieval engages dorsolateral prefrontal cortex',
      subtype: 'general',
      source_provenance: SOURCE,
    });

    const result = await connectome.extractRecent({ includeNamespaces: [], excludeNamespaces: [] });
    expect(result.scanned).toBe(1);
    expect(result.totalNodes).toBe(5);
    expect(result.totalEdges).toBe(4);
    expect(result.totalErrors).toBe(1);
    expect(result.sampleErrors?.[0]).toContain('BrainRegion → Paper is not a declared pair for CITES');
    expect(result.sampleErrors?.join('\n')).not.toContain('Cannot find property id');

    // Extracted papers live in their own table, stamped with the run id.
    expect(count(connectome, 'MATCH (p:ExtractedPaper) RETURN count(p) AS n')).toBe(2);
    expect(count(connectome, `MATCH (p:ExtractedPaper) WHERE p._extraction_run_id = '${result.runId}' RETURN count(p) AS n`)).toBe(2);
    // The imported table is untouched.
    expect(count(connectome, 'MATCH (p:Paper) RETURN count(p) AS n')).toBe(1);

    expect(count(connectome, 'MATCH (:ExtractedPaper)-[r:CITES]->(:ExtractedPaper) RETURN count(r) AS n')).toBe(1);
    expect(count(connectome, 'MATCH (:ExtractedPaper)-[r:CITES]->(:Construct) RETURN count(r) AS n')).toBe(1);
    expect(count(connectome, 'MATCH (:ExtractedPaper)-[r:PREDICTS]->(:Construct) RETURN count(r) AS n')).toBe(1);
    // PART_OF gained the BrainRegion pair on start and now holds the link.
    expect(count(connectome, 'MATCH (:BrainRegion)-[r:PART_OF]->(:BrainRegion) RETURN count(r) AS n')).toBe(1);

    // Rollback by run id reaches the remapped table too.
    const { purged } = connectome.purgeExtractionRun(result.runId!);
    expect(purged).toBeGreaterThanOrEqual(5);
    expect(count(connectome, 'MATCH (p:ExtractedPaper) RETURN count(p) AS n')).toBe(0);
    expect(count(connectome, 'MATCH (p:Paper) RETURN count(p) AS n')).toBe(1);
  });

  test('an older table gains the columns it lacks, and keeps its rows', () => {
    const { kuzu } = connectome.storage;
    const provenance = { _extraction_run_id: 'run_cols', _confidence: 0.9, _source_engram_ids: ['e1'] };
    kuzu.upsertTypedNode({ kind: 'Person', id: 'person_anderson', properties: { name: 'M. Anderson', role: 'author', ...provenance } });
    kuzu.upsertTypedNode({ kind: 'Method', id: 'method_tnt', properties: { name: 'Think/No-Think', paradigm: 'retrieval suppression', ...provenance } });
    expect(count(connectome, "MATCH (p:Person) WHERE p.role = 'author' RETURN count(p) AS n")).toBe(1);
    expect(count(connectome, "MATCH (m:Method) WHERE m.paradigm = 'retrieval suppression' RETURN count(m) AS n")).toBe(1);
    expect(count(connectome, "MATCH (p:Person {id: 'person_old'}) WHERE p.name = 'Already here' RETURN count(p) AS n")).toBe(1);

    // Applying the same DDL on the next start changes nothing.
    kuzu.applySchema(connectome.schemaRegistry.toDDL());
    expect(count(connectome, 'MATCH (p:Person) RETURN count(p) AS n')).toBe(2);
  });

  test('a second start keeps the same table and needs no new move', () => {
    const again = new (connectome.schemaRegistry.constructor as new () => typeof connectome.schemaRegistry)();
    registerResearchSchema(again);
    const remaps = resolveEntityTables(connectome.storage.kuzu, again);
    expect(remaps.map((r) => r.to)).toEqual(['ExtractedPaper']);
    expect(again.tableFor('Construct')).toBe('Construct');
  });
});
