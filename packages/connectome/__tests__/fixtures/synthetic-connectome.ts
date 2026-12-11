/**
 * A small, fully deterministic connectome.sqlite for graph-rebuild tests
 * (#112). Same arguments -> byte-for-byte the same engrams, embeddings and
 * events. Covers every projection the rebuild does: the four node types,
 * mirrored metadata, Conway hierarchy, consolidation sources (one dangling),
 * automatization, a semantic whose object is another engram's id, text that
 * needs CSV quoting, embeddings on non-semantic engrams, and one event of each
 * kind.
 *
 * Also runnable to make a larger file for timing:
 *   bun packages/connectome/__tests__/fixtures/synthetic-connectome.ts <out.sqlite> <semantic count>
 */

import { SqliteAdapter } from '../../storage/sqlite';
import type { Engram, SourceProvenance } from '../../types';

const T0 = 1_760_000_000_000;
const SRC: SourceProvenance = { kind: 'document', ref: 'synthetic', time: T0, method: 'fixture' };

export interface SyntheticSpec {
  /** Number of plain semantic engrams (chunks). Default 120. */
  semantics?: number;
  /** Number of embedding clusters they fall into. Default semantics / 6, so a cluster (plus the odd episodic) fits in k = 8 and every in-cluster pair is an edge. */
  clusters?: number;
}

export interface SyntheticIds {
  semantics: string[];
  episodics: string[];
  groups: string[];
  consolidated: string;
  implicit: string;
  referrer: string;
  /** Pairs used by the journaled events, in event order. */
  events: Array<{ kind: string; from: string; to: string }>;
}

/** Deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function unit(v: Float32Array): Float32Array {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}

const pad = (i: number) => String(i).padStart(6, '0');

function base(id: string, type: Engram['type'], i: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    type,
    created_at: T0 + i,
    updated_at: T0 + i,
    last_accessed: T0 + i,
    group_id: 'g',
    activation_strength: 1,
    retrieval_count: 0,
    content_confidence: 1,
    source_confidence: 1,
    uncertainty: 0,
    source_provenance: SRC,
    priority: 'normal' as const,
    salience_score: 0.5,
    eligibility_trace: 0,
    ...extra,
  };
}

export function buildSyntheticSqlite(path: string, spec: SyntheticSpec = {}): SyntheticIds {
  const nSem = spec.semantics ?? 120;
  const nClusters = Math.max(1, spec.clusters ?? Math.ceil(nSem / 6));
  const s = new SqliteAdapter({ path });
  if (!s.isVectorReady()) throw new Error('sqlite-vec did not load; the fixture needs embeddings');
  const rand = rng(42);
  const centers = Array.from({ length: nClusters }, () => unit(Float32Array.from({ length: 1024 }, () => rand() - 0.5)));
  const near = (c: number, noise: number) =>
    unit(Float32Array.from(centers[c], (x) => x + (rand() - 0.5) * noise));

  const ids: SyntheticIds = { semantics: [], episodics: [], groups: [], consolidated: '', implicit: '', referrer: '', events: [] };
  const put = (e: Engram, emb?: Float32Array) => {
    s.upsert(e);
    if (emb) s.upsertEmbedding(e.id, emb);
  };

  s.transaction(() => {
    // Conway groups: theme <- general_event.
    const theme = 'grp-theme';
    const event = 'grp-event';
    put({
      ...base(theme, 'episodic_group', 0),
      type: 'episodic_group',
      content: { kind: 'theme', title: 'Theme', description: 'top', member_engram_ids: [event] },
    } as Engram);
    put({
      ...base(event, 'episodic_group', 1),
      type: 'episodic_group',
      content: { kind: 'general_event', title: 'Event', description: 'mid', member_engram_ids: [], parent_group_id: theme, time_range: { start: T0, end: T0 + 1000 } },
    } as Engram);
    ids.groups.push(theme, event);

    // Episodics: half under the general event; all embedded (non-semantic seeds).
    for (let i = 0; i < 6; i++) {
      const id = `epi-${pad(i)}`;
      put(
        {
          ...base(id, 'episodic', 10 + i),
          type: 'episodic',
          content: { event_time: T0 + i, description: `episode ${i}`, source: 'fixture', ...(i < 3 ? { parent_group_id: event } : {}) },
        } as Engram,
        near(i % nClusters, 0.05),
      );
      ids.episodics.push(id);
    }

    // Plain semantics in clusters. Some carry mirrored metadata.
    for (let i = 0; i < nSem; i++) {
      const id = `sem-${pad(i)}`;
      const metadata: Record<string, unknown> = {};
      if (i % 3 === 0) metadata.centrality_score = (i % 7) / 10 + 0.05;
      if (i % 4 === 0) metadata.community_id = String(i % 5);
      put(
        {
          ...base(id, 'semantic', 100 + i, { metadata }),
          type: 'semantic',
          content: {
            subtype: 'general',
            subject: i === 1 ? 'a "quoted", comma\nnewline \\ subject' : `doc-${Math.floor(i / 4)}.md`,
            predicate: i === 2 ? '' : 'section',
            object: `chunk ${i} text`,
            valid_from: T0 + i,
            assertion_confidence: 0.9,
            sources: [`doc-${Math.floor(i / 4)}.md`],
          },
        } as Engram,
        near(i % nClusters, 0.05),
      );
      if (i % 5 === 0) s.upsertLocus(id, [i, -i]);
      ids.semantics.push(id);
    }

    // A consolidation semantic: sources are episodic ids (+ one that no longer exists).
    ids.consolidated = 'sem-consolidated';
    put(
      {
        ...base(ids.consolidated, 'semantic', 5000, { source_provenance: { kind: 'consolidation', ref: 'scheduled-consolidation', time: T0 + 5000, method: 'episodic-cluster-summarize' } }),
        type: 'semantic',
        content: { subtype: 'general', subject: 'pattern', predicate: 'derived_from', object: 'x', valid_from: T0, assertion_confidence: 0.6, sources: [ids.episodics[2], ids.episodics[0], 'epi-deleted', ids.episodics[0]] },
      } as Engram,
      near(0, 0.05),
    );

    // A semantic whose object names another semantic engram (REFERENCES).
    ids.referrer = 'sem-referrer';
    put(
      {
        ...base(ids.referrer, 'semantic', 5001),
        type: 'semantic',
        content: { subtype: 'general', subject: 'x', predicate: 'is_kind_of', object: ids.semantics[0], valid_from: T0, assertion_confidence: 1, sources: [] },
      } as Engram,
    );

    // An implicit automatized from a semantic.
    ids.implicit = 'imp-000000';
    put({
      ...base(ids.implicit, 'implicit', 5002, { source_provenance: { kind: 'consolidation', ref: 'automatization', time: T0, method: 'sem-to-implicit-automatize' } }),
      type: 'implicit',
      content: { subtype: 'procedural', trigger_pattern: 'x', action: 'consult: y', learning_source: ids.semantics[3], weight: 0.4 },
    } as Engram);

    // A working + prospective engram: never projected.
    put({ ...base('wm-000000', 'working', 5003), type: 'working', content: { session_id: 's', content: 'wm', binding_refs: [], expires_at: T0 + 10 ** 9, consolidation_score: 0 } } as Engram);
  });

  // One event of each kind (LTP on a cluster pair, LTP creating a new edge,
  // LTD, a manual edge, a removal of a similarity edge).
  const [a, b, c, d] = [ids.semantics[0], ids.semantics[nClusters % nSem], ids.semantics[1], ids.semantics[2]];
  const evs = [
    { kind: 'edge_weight_delta', ts: T0 + 10_001, payload: { from: a, to: b, op: 'strengthen', delta: 0.1, edge_type: 'ltp' } },
    { kind: 'edge_weight_delta', ts: T0 + 10_002, payload: { from: a, to: b, op: 'strengthen', delta: 0.1, edge_type: 'ltp' } },
    { kind: 'edge_weight_delta', ts: T0 + 10_003, payload: { from: c, to: d, op: 'strengthen', delta: 0.2, edge_type: 'feedback' } },
    { kind: 'edge_weight_delta', ts: T0 + 10_004, payload: { from: c, to: d, op: 'weaken', delta: 0.05, edge_type: 'ltd' } },
    { kind: 'edge_manual_add', ts: T0 + 10_005, payload: { from: d, to: a, weight: 2.5 } },
    { kind: 'edge_remove', ts: T0 + 10_006, payload: { from: b, to: a } },
  ] as const;
  for (const e of evs) {
    s.appendEngramEvent(e as never);
    ids.events.push({ kind: e.kind, from: e.payload.from, to: e.payload.to });
  }
  s.walCheckpointTruncate();
  s.close();
  return ids;
}

if (import.meta.main) {
  const [out, n] = process.argv.slice(2);
  if (!out) {
    console.error('usage: synthetic-connectome.ts <out.sqlite> [semantic count]');
    process.exit(2);
  }
  const t = performance.now();
  buildSyntheticSqlite(out, { semantics: n ? Number(n) : undefined });
  console.log(`wrote ${out} in ${Math.round(performance.now() - t)} ms`);
}
