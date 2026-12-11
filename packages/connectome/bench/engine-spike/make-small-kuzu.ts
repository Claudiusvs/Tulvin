#!/usr/bin/env bun
/**
 * make-small-kuzu.ts <dbPath> — write a small Kùzu 0.11.3 database with the
 * canonical Connectome schema, populated through the same MERGE statements
 * storage/kuzu.ts issues (upsertSemantic, strengthenEdge, Conway edges), then
 * CHECKPOINT. Used by format-compat.ts as the "file Kùzu 0.11.3 created".
 */
import { readFileSync, existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEngine } from './engines';

const dbPath = process.argv[2];
if (!dbPath) throw new Error('usage: make-small-kuzu.ts <dbPath>');
for (const p of [dbPath, `${dbPath}.wal`]) if (existsSync(p)) rmSync(p, { force: true });

const kuzu = loadEngine('kuzu');
const db = new kuzu.Database(dbPath, 256 * 1024 * 1024);
const conn = new kuzu.Connection(db);
conn.initSync();

const schema = readFileSync(resolve(import.meta.dir, '..', '..', 'schema', 'kuzu.cypher'), 'utf8');
const stmts = schema
  .split('\n')
  .map((l) => (l.indexOf('//') >= 0 ? l.slice(0, l.indexOf('//')) : l))
  .join('\n')
  .split(';')
  .map((s) => s.trim())
  .filter(Boolean);
for (const s of stmts) conn.querySync(s);

const N = 500;
const id = (i: number) => `sem-${String(i).padStart(6, '0')}`;
for (let i = 0; i < N; i++) {
  conn.querySync(`MERGE (n:SemanticEngram {id: '${id(i)}'})
    SET n.subtype = 'general', n.subject = 'subject ${i}', n.predicate = 'p', n.object = 'o',
        n.valid_from = ${1_700_000_000_000 + i}, n.assertion_confidence = 0.9,
        n.group_id = 'g', n.activation_strength = 1.0, n.centrality_score = ${(i % 97) / 97}`);
}
let edges = 0;
for (let i = 0; i < N; i++) {
  for (let k = 1; k <= 8; k++) {
    const j = (i * 31 + k * 17) % N;
    if (j === i) continue;
    conn.querySync(`MATCH (a:SemanticEngram {id: '${id(i)}'}), (b:SemanticEngram {id: '${id(j)}'})
      MERGE (a)-[r:RELATED]->(b)
      ON CREATE SET r.weight = ${0.6 + ((i + k) % 40) / 100}, r.edge_type = 'similarity', r.last_updated = 1, r.retrieval_count = 0
      ON MATCH SET r.weight = r.weight + 0.1, r.retrieval_count = r.retrieval_count + 1`);
    edges++;
  }
}
// Conway hierarchy: 1 life_story <- 2 themes <- 6 general_events <- 30 episodics
conn.querySync(`MERGE (g:EpisodicGroupEngram {id: 'grp-root'}) SET g.kind = 'life_story', g.title = 'root'`);
for (let t = 0; t < 2; t++) {
  conn.querySync(`MERGE (g:EpisodicGroupEngram {id: 'grp-t${t}'}) SET g.kind = 'theme', g.title = 't${t}'`);
  conn.querySync(`MATCH (c:EpisodicGroupEngram {id: 'grp-t${t}'}), (p:EpisodicGroupEngram {id: 'grp-root'}) MERGE (c)-[r:GROUP_AGGREGATES_INTO]->(p) ON CREATE SET r.membership_strength = 1.0, r.added_at = 1`);
  for (let e = 0; e < 3; e++) {
    const gid = `grp-t${t}-e${e}`;
    conn.querySync(`MERGE (g:EpisodicGroupEngram {id: '${gid}'}) SET g.kind = 'general_event', g.title = '${gid}'`);
    conn.querySync(`MATCH (c:EpisodicGroupEngram {id: '${gid}'}), (p:EpisodicGroupEngram {id: 'grp-t${t}'}) MERGE (c)-[r:GROUP_AGGREGATES_INTO]->(p) ON CREATE SET r.membership_strength = 1.0, r.added_at = 1`);
    for (let x = 0; x < 5; x++) {
      const eid = `epi-${t}-${e}-${x}`;
      conn.querySync(`MERGE (n:EpisodicEngram {id: '${eid}'}) SET n.event_time = 1, n.description = 'd', n.group_id = 'g', n.activation_strength = 1.0`);
      conn.querySync(`MATCH (e:EpisodicEngram {id: '${eid}'}), (g:EpisodicGroupEngram {id: '${gid}'}) MERGE (e)-[r:AGGREGATES_INTO]->(g) ON CREATE SET r.membership_strength = 1.0, r.added_at = 1`);
    }
  }
}
conn.querySync('CHECKPOINT;');
console.log(JSON.stringify({ dbPath, nodes: N, relatedEdges: edges }));
process.exit(0);
