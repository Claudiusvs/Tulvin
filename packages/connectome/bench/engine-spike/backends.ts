/**
 * backends.ts — the graph access patterns Connectome issues during recall,
 * implemented once per storage engine so they can be timed side by side
 * (#112 task D, decision D3).
 *
 * Cypher backends (kuzu / ladybug / ryugraph) issue the SAME string-built
 * Cypher as packages/connectome/storage/kuzu.ts and retrieval/compose.ts,
 * through the same sync API (querySync + getAllSync, one auto-committed
 * statement per call). The SQLite backend is the proposed replacement:
 * one `engram_edges` table keyed (from_id, to_id, type), a second index on
 * (to_id, type), and the node property in a keyed table.
 */
import { Database as SqliteDb } from 'bun:sqlite';
import { loadEngine, type CypherEngine } from './engines';

export interface Neighbour {
  id: string;
  weight: number;
}

export interface GraphBackend {
  name: string;
  /** compose.ts readCentralityForCandidates: node point lookup. */
  centrality(id: string): number | null;
  /** kuzu.ts spreadingActivation inner query: out-neighbours + edge weight. */
  neighbours(id: string): Neighbour[];
  /** kuzu.ts getEdgeWeight. */
  edgeWeight(a: string, b: string): number | null;
  /** kuzu.ts strengthenEdge (LTP / feedback): MERGE increment-or-create. */
  strengthen(a: string, b: string, delta: number, edgeType: string): void;
  /** kuzu.ts weakenEdge (LTD): read, floor at 0 in JS, write. */
  weaken(a: string, b: string, delta: number): void;
  /** kuzu.ts walkUp (Conway hierarchy, single-hop loop). */
  walkUp(episodicId: string): Array<{ id: string; kind: string; title: string }>;
  /** kuzu.ts walkDown (Conway hierarchy, BFS of single hops). */
  walkDown(groupId: string): { groups: string[]; episodics: string[] };
  /** Optional: one statement for a whole multi-hop activation (SQLite CTE). */
  spreadingCte?(seedId: string, hops: number, falloff: number): Array<{ id: string; weight: number; hops: number }>;
  /** Optional: run fn inside one transaction (SQLite batched-write variant). */
  tx?<T>(fn: () => T): T;
  allSemanticIds(): string[];
  sampleEpisodicIds(): string[];
  sampleGroupIds(): string[];
}

// ─── Cypher (Kùzu 0.11.3 and its forks) ─────────────────────────────────────

/**
 * Read all rows, then CLOSE the result. Connectome's rowsOf() never closes, and
 * measured here (RESULTS.md "buffer-pool leak") every unclosed QueryResult keeps
 * ~270 KB of the buffer pool until the process exits — on Kùzu 0.11.3, LadybugDB
 * and RyuGraph alike; Bun.gc() does not reclaim it. Without close() a 256 MB pool
 * fails after ~900 queries, so the benchmark must close (a deliberate deviation).
 */
function drain(res: any): Record<string, unknown>[] {
  const results = Array.isArray(res) ? res : [res];
  const rows = results[0].getAllSync() as Record<string, unknown>[];
  for (const r of results) r.close();
  return rows;
}

function cy(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return String(value);
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

export function openCypher(
  engine: CypherEngine,
  path: string,
  opts: { bufferBytes?: number; readOnly?: boolean; prepared?: boolean } = {},
): GraphBackend & { conn: any; db: any } {
  const mod = loadEngine(engine);
  const db = new mod.Database(path, opts.bufferBytes, undefined, opts.readOnly ?? false);
  const conn = new mod.Connection(db);
  conn.initSync();
  const rows = (q: string): Record<string, unknown>[] => {
    const r = conn.querySync(q);
    return drain(r);
  };
  const exec0 = (q: string) => void drain(conn.querySync(q));
  const backend: GraphBackend & { conn: any; db: any } = {
    name: engine,
    conn,
    db,
    centrality(id) {
      const r = rows(`MATCH (n:SemanticEngram {id: '${id.replace(/'/g, "\\'")}'}) RETURN n.centrality_score AS c`);
      return r.length > 0 && typeof r[0].c === 'number' ? (r[0].c as number) : null;
    },
    neighbours(id) {
      return rows(`
          MATCH (a:SemanticEngram {id: ${cy(id)}})-[r:RELATED]->(b:SemanticEngram)
          RETURN b.id AS id, r.weight AS weight
        `).map((row) => ({ id: String(row.id), weight: Number(row.weight) }));
    },
    edgeWeight(a, b) {
      const r = rows(`
      MATCH (a:SemanticEngram {id: ${cy(a)}})-[r:RELATED]->(b:SemanticEngram {id: ${cy(b)}})
      RETURN r.weight AS weight
    `);
      return r.length > 0 ? Number(r[0].weight) : null;
    },
    strengthen(a, b, delta, edgeType) {
      exec0(`
      MATCH (a:SemanticEngram {id: ${cy(a)}}), (b:SemanticEngram {id: ${cy(b)}})
      MERGE (a)-[r:RELATED]->(b)
      ON CREATE SET r.weight = ${cy(1.0 + delta)},
                    r.edge_type = ${cy(edgeType)},
                    r.last_updated = ${cy(Date.now())},
                    r.retrieval_count = 1
      ON MATCH  SET r.weight = r.weight + ${cy(delta)},
                    r.edge_type = ${cy(edgeType)},
                    r.last_updated = ${cy(Date.now())},
                    r.retrieval_count = r.retrieval_count + 1
    `);
    },
    weaken(a, b, delta) {
      const current = this.edgeWeight(a, b);
      if (current === null) return;
      const next = Math.max(0, current - delta);
      exec0(`
      MATCH (a:SemanticEngram {id: ${cy(a)}})-[r:RELATED]->(b:SemanticEngram {id: ${cy(b)}})
      SET r.weight = ${cy(next)},
          r.edge_type = 'ltd',
          r.last_updated = ${cy(Date.now())}
    `);
    },
    walkUp(episodicId) {
      const direct = rows(`
      MATCH (e:EpisodicEngram {id: ${cy(episodicId)}})-[:AGGREGATES_INTO]->(g:EpisodicGroupEngram)
      RETURN g.id AS id, g.kind AS kind, g.title AS title
    `);
      const chain: Array<{ id: string; kind: string; title: string }> = [];
      if (direct.length === 0) return chain;
      let current = String(direct[0].id);
      chain.push({ id: current, kind: String(direct[0].kind), title: String(direct[0].title) });
      while (true) {
        const r = rows(`
        MATCH (g:EpisodicGroupEngram {id: ${cy(current)}})-[:GROUP_AGGREGATES_INTO]->(parent:EpisodicGroupEngram)
        RETURN parent.id AS id, parent.kind AS kind, parent.title AS title
      `);
        if (r.length === 0) break;
        current = String(r[0].id);
        chain.push({ id: current, kind: String(r[0].kind), title: String(r[0].title) });
      }
      return chain;
    },
    walkDown(groupId) {
      const groups: string[] = [];
      const episodics: string[] = [];
      const seen = new Set<string>([groupId]);
      let frontier = [groupId];
      while (frontier.length > 0) {
        const next: string[] = [];
        for (const gid of frontier) {
          for (const row of rows(`
          MATCH (child:EpisodicGroupEngram)-[:GROUP_AGGREGATES_INTO]->(parent:EpisodicGroupEngram {id: ${cy(gid)}})
          RETURN child.id AS id
        `)) {
            const cid = String(row.id);
            if (seen.has(cid)) continue;
            seen.add(cid);
            groups.push(cid);
            next.push(cid);
          }
          for (const row of rows(`
          MATCH (e:EpisodicEngram)-[:AGGREGATES_INTO]->(g:EpisodicGroupEngram {id: ${cy(gid)}})
          RETURN e.id AS id
        `)) episodics.push(String(row.id));
        }
        frontier = next;
      }
      return { groups, episodics };
    },
    tx<T>(fn: () => T): T {
      // Explicit transaction: NOT what Connectome does (every write auto-commits).
      // Prices the code-level fix of batching a recall's writes.
      exec0('BEGIN TRANSACTION;');
      try {
        const out = fn();
        exec0('COMMIT;');
        return out;
      } catch (e) {
        exec0('ROLLBACK;');
        throw e;
      }
    },
    allSemanticIds() {
      return rows('MATCH (n:SemanticEngram) RETURN n.id AS id').map((r) => String(r.id));
    },
    sampleEpisodicIds() {
      return rows('MATCH (e:EpisodicEngram)-[:AGGREGATES_INTO]->(:EpisodicGroupEngram) RETURN e.id AS id').map((r) => String(r.id));
    },
    sampleGroupIds() {
      return rows('MATCH (g:EpisodicGroupEngram) RETURN g.id AS id').map((r) => String(r.id));
    },
  };
  if (opts.prepared) {
    // NOT what Connectome does today (it string-builds Cypher per call). Prices
    // the cheapest code-level fix: parse/plan once, bind per call.
    backend.name = `${engine}+prepared`;
    const prep = (q: string) => conn.prepareSync(q);
    const exec = (ps: any, params: Record<string, unknown>) => {
      return drain(conn.executeSync(ps, params));
    };
    const pC = prep('MATCH (n:SemanticEngram {id: $id}) RETURN n.centrality_score AS c');
    const pN = prep('MATCH (a:SemanticEngram {id: $id})-[r:RELATED]->(b:SemanticEngram) RETURN b.id AS id, r.weight AS weight');
    const pW = prep('MATCH (a:SemanticEngram {id: $a})-[r:RELATED]->(b:SemanticEngram {id: $b}) RETURN r.weight AS weight');
    const pS = prep(`MATCH (a:SemanticEngram {id: $a}), (b:SemanticEngram {id: $b})
      MERGE (a)-[r:RELATED]->(b)
      ON CREATE SET r.weight = 1.0 + $d, r.edge_type = $t, r.last_updated = $now, r.retrieval_count = 1
      ON MATCH SET r.weight = r.weight + $d, r.edge_type = $t, r.last_updated = $now, r.retrieval_count = r.retrieval_count + 1`);
    backend.centrality = (id) => {
      const r = exec(pC, { id });
      return r.length > 0 && typeof r[0].c === 'number' ? (r[0].c as number) : null;
    };
    backend.neighbours = (id) => exec(pN, { id }).map((row) => ({ id: String(row.id), weight: Number(row.weight) }));
    backend.edgeWeight = (a, b) => {
      const r = exec(pW, { a, b });
      return r.length > 0 ? Number(r[0].weight) : null;
    };
    backend.strengthen = (a, b, d, t) => void exec(pS, { a, b, d, t, now: Date.now() });
  }
  return backend;
}

// ─── SQLite engram_edges ────────────────────────────────────────────────────

export const SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS engram_nodes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,              -- 'semantic' | 'episodic' | 'group'
  centrality_score REAL,
  group_kind TEXT,
  title TEXT
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS engram_edges (
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  type TEXT NOT NULL,              -- 'RELATED' | 'AGGREGATES_INTO' | 'GROUP_AGGREGATES_INTO' | ...
  weight REAL NOT NULL DEFAULT 1.0,
  edge_type TEXT,                  -- RELATED origin: similarity | ltp | ltd | manual | feedback
  last_updated INTEGER,
  retrieval_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (from_id, to_id, type)
) WITHOUT ROWID;
`;
export const SQLITE_TO_INDEX = 'CREATE INDEX IF NOT EXISTS engram_edges_to ON engram_edges (to_id, type);';

export function openSqlite(path: string): GraphBackend & { db: SqliteDb } {
  const db = new SqliteDb(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  db.exec(SQLITE_SCHEMA);
  const qCentrality = db.prepare('SELECT centrality_score AS c FROM engram_nodes WHERE id = ?');
  const qNeigh = db.prepare("SELECT to_id AS id, weight FROM engram_edges WHERE from_id = ? AND type = 'RELATED'");
  // NB: PK order is (from_id, to_id, type), so this is a full-key point lookup.
  const qWeight = db.prepare("SELECT weight FROM engram_edges WHERE from_id = ? AND to_id = ? AND type = 'RELATED'");
  const qNodeExists = db.prepare("SELECT 1 FROM engram_nodes WHERE id = ? AND kind = 'semantic'");
  const qUpsert = db.prepare(`
    INSERT INTO engram_edges (from_id, to_id, type, weight, edge_type, last_updated, retrieval_count)
    VALUES (?1, ?2, 'RELATED', 1.0 + ?3, ?4, ?5, 1)
    ON CONFLICT (from_id, to_id, type) DO UPDATE SET
      weight = weight + ?3, edge_type = ?4, last_updated = ?5, retrieval_count = retrieval_count + 1`);
  const qSetWeight = db.prepare(
    "UPDATE engram_edges SET weight = ?3, edge_type = 'ltd', last_updated = ?4 WHERE from_id = ?1 AND to_id = ?2 AND type = 'RELATED'",
  );
  const qUp = db.prepare(
    "SELECT n.id, n.group_kind AS kind, n.title FROM engram_edges e JOIN engram_nodes n ON n.id = e.to_id WHERE e.from_id = ? AND e.type = ?",
  );
  const qDownGroups = db.prepare("SELECT from_id AS id FROM engram_edges WHERE to_id = ? AND type = 'GROUP_AGGREGATES_INTO'");
  const qDownEpis = db.prepare("SELECT from_id AS id FROM engram_edges WHERE to_id = ? AND type = 'AGGREGATES_INTO'");
  // Whole spreading activation in one statement. NOTE semantics differ from the
  // TS loop: the CTE expands every path (no `seen` set), so a node reached by two
  // paths is expanded twice. Same result set for hops <= 2 on a DAG-free graph
  // only approximately; it is here to price the single-statement option.
  const qCte = db.prepare(`
    WITH RECURSIVE sa(id, w, h) AS (
      SELECT ?1, 1.0, 0
      UNION ALL
      SELECT e.to_id, sa.w * e.weight * (CASE WHEN sa.h = 0 THEN 1.0 ELSE ?3 END), sa.h + 1
      FROM sa JOIN engram_edges e ON e.from_id = sa.id AND e.type = 'RELATED'
      WHERE sa.h < ?2
    )
    SELECT id, sum(w) AS weight, min(h) AS hops FROM sa WHERE h > 0 AND id <> ?1 GROUP BY id ORDER BY weight DESC`);
  return {
    name: 'sqlite',
    db,
    centrality(id) {
      const r = qCentrality.get(id) as { c: number | null } | null;
      return r && typeof r.c === 'number' ? r.c : null;
    },
    neighbours(id) {
      return qNeigh.all(id) as Neighbour[];
    },
    edgeWeight(a, b) {
      const r = qWeight.get(a, b) as { weight: number } | null;
      return r ? r.weight : null;
    },
    strengthen(a, b, delta, edgeType) {
      // Kùzu's MATCH (a),(b) MERGE is a no-op when either endpoint is missing;
      // keep that contract (two PK probes) rather than rely on FKs.
      if (!qNodeExists.get(a) || !qNodeExists.get(b)) return;
      qUpsert.run(a, b, delta, edgeType, Date.now());
    },
    weaken(a, b, delta) {
      const current = this.edgeWeight(a, b);
      if (current === null) return;
      qSetWeight.run(a, b, Math.max(0, current - delta), Date.now());
    },
    walkUp(episodicId) {
      const chain: Array<{ id: string; kind: string; title: string }> = [];
      let r = qUp.get(episodicId, 'AGGREGATES_INTO') as { id: string; kind: string; title: string } | null;
      while (r) {
        chain.push({ id: r.id, kind: String(r.kind), title: String(r.title) });
        r = qUp.get(r.id, 'GROUP_AGGREGATES_INTO') as typeof r;
      }
      return chain;
    },
    walkDown(groupId) {
      const groups: string[] = [];
      const episodics: string[] = [];
      const seen = new Set<string>([groupId]);
      let frontier = [groupId];
      while (frontier.length > 0) {
        const next: string[] = [];
        for (const gid of frontier) {
          for (const row of qDownGroups.all(gid) as Array<{ id: string }>) {
            if (seen.has(row.id)) continue;
            seen.add(row.id);
            groups.push(row.id);
            next.push(row.id);
          }
          for (const row of qDownEpis.all(gid) as Array<{ id: string }>) episodics.push(row.id);
        }
        frontier = next;
      }
      return { groups, episodics };
    },
    spreadingCte(seedId, hops, falloff) {
      return qCte.all(seedId, hops, falloff) as Array<{ id: string; weight: number; hops: number }>;
    },
    tx<T>(fn: () => T): T {
      return db.transaction(fn)();
    },
    allSemanticIds() {
      return (db.prepare("SELECT id FROM engram_nodes WHERE kind = 'semantic'").all() as Array<{ id: string }>).map((r) => r.id);
    },
    sampleEpisodicIds() {
      return (
        db.prepare("SELECT n.id FROM engram_nodes n JOIN engram_edges e ON e.from_id = n.id AND e.type = 'AGGREGATES_INTO' WHERE n.kind = 'episodic'").all() as Array<{ id: string }>
      ).map((r) => r.id);
    },
    sampleGroupIds() {
      return (db.prepare("SELECT id FROM engram_nodes WHERE kind = 'group'").all() as Array<{ id: string }>).map((r) => r.id);
    },
  };
}

// ─── spreadingActivation: verbatim port of storage/kuzu.ts ──────────────────

export function spreadingActivation(
  g: GraphBackend,
  seedId: string,
  hops = 2,
  falloff = 0.5,
): { result: Array<{ id: string; weight: number; hops: number }>; queries: number } {
  const aggregated = new Map<string, { weight: number; hops: number }>();
  let frontier: Array<{ id: string; pathWeight: number }> = [{ id: seedId, pathWeight: 1.0 }];
  const seen = new Set<string>([seedId]);
  let queries = 0;
  for (let h = 1; h <= hops; h++) {
    const next: Array<{ id: string; pathWeight: number }> = [];
    for (const node of frontier) {
      const rows = g.neighbours(node.id);
      queries++;
      for (const row of rows) {
        const targetId = row.id;
        if (targetId === seedId) continue;
        const contribution = node.pathWeight * row.weight * Math.pow(falloff, h - 1);
        const prior = aggregated.get(targetId);
        if (prior) {
          prior.weight += contribution;
          prior.hops = Math.min(prior.hops, h);
        } else {
          aggregated.set(targetId, { weight: contribution, hops: h });
        }
        if (!seen.has(targetId)) {
          seen.add(targetId);
          next.push({ id: targetId, pathWeight: contribution });
        }
      }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }
  const result = Array.from(aggregated.entries())
    .map(([id, v]) => ({ id, weight: v.weight, hops: v.hops }))
    .sort((a, b) => b.weight - a.weight);
  return { result, queries };
}
