#!/usr/bin/env bun
/**
 * gen-synthetic.ts <outDir> [--nodes 362392] [--edges 2876905] [--seed 1] [--hierarchy-only]
 *
 * Writes a CSV dataset shaped like the live Connectome graph (Task A counts,
 * 2026-12-11 snapshot):
 *   - 362,392 SemanticEngram nodes, 2.0% (7,290) without out-edges
 *   - 2,876,905 RELATED edges: kNN bootstrap k = 8 per node, plus a heavy tail
 *     of extra out-edges (max out-degree 51) -> mean out-degree 8.10
 *   - in-degree skew ("hubness" of kNN graphs): 25% of targets drawn from a
 *     Zipf-weighted pool of 5,000 hubs, the rest uniform
 *   - weights U(0.6, 1.0) edge_type 'similarity'; 197 edges 'ltp' with w ~ 1.2
 * plus a synthetic Conway hierarchy (the live graph has none yet):
 *   1 life_story <- 10 theme <- 50 lifetime_period <- 1,000 general_event <- 10,000 episodic
 *
 * Files (header row, Kùzu COPY column order): sem_nodes.csv, related.csv,
 * epi_nodes.csv, grp_nodes.csv, agg.csv, gagg.csv.
 * --hierarchy-only writes just the last four (for the real-snapshot run).
 */
import { mkdirSync, writeFileSync, createWriteStream } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const outDir = args[0];
if (!outDir) throw new Error('usage: gen-synthetic.ts <outDir> [--nodes N] [--edges M] [--seed S] [--hierarchy-only]');
const opt = (k: string, d: number) => {
  const i = args.indexOf(k);
  return i >= 0 ? Number(args[i + 1]) : d;
};
const N = opt('--nodes', 362_392);
const M = opt('--edges', 2_876_905);
const SEED = opt('--seed', 1);
const hierarchyOnly = args.includes('--hierarchy-only');
mkdirSync(outDir, { recursive: true });

// mulberry32
let s = SEED >>> 0;
const rand = () => {
  s = (s + 0x6d2b79f5) >>> 0;
  let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const hex = (n: number) => {
  let o = '';
  for (let i = 0; i < n; i++) o += Math.floor(rand() * 16).toString(16);
  return o;
};
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[Math.floor(rand() * 4)]}${hex(3)}-${hex(12)}`;

async function writeLines(path: string, header: string, gen: (push: (l: string) => void) => void) {
  const ws = createWriteStream(path);
  let buf: string[] = [header];
  const flush = () => {
    ws.write(buf.join('\n') + '\n');
    buf = [];
  };
  gen((l) => {
    buf.push(l);
    if (buf.length >= 50_000) flush();
  });
  flush();
  await new Promise<void>((res) => ws.end(res));
}

const t0 = Date.now();
const NOW = 1_765_400_000_000;

if (!hierarchyOnly) {
  const ids: string[] = new Array(N);
  for (let i = 0; i < N; i++) ids[i] = uuid();
  await writeLines(
    join(outDir, 'sem_nodes.csv'),
    'id,subtype,subject,predicate,object,valid_from,valid_to,expired_at,assertion_confidence,group_id,namespace,activation_strength,centrality_score',
    (push) => {
      for (let i = 0; i < N; i++) {
        const c = rand() < 0.905 ? (rand() * 0.01).toFixed(8) : '0';
        push(`${ids[i]},general,doc-${i % 9000}.md,section ${i % 37},chunk,${NOW - i * 1000},,,0.9,default,,1.0,${c}`);
      }
    },
  );

  // Out-degree plan: 2.0% zero, rest 8, then a tail until M edges, cap 51.
  const outDeg = new Uint8Array(N);
  let total = 0;
  for (let i = 0; i < N; i++) {
    if (rand() >= 0.0201) {
      outDeg[i] = 8;
      total += 8;
    }
  }
  while (total < M) {
    const i = Math.floor(rand() * N);
    if (outDeg[i] === 0 || outDeg[i] >= 51) continue;
    // geometric burst so a few nodes reach the cap
    const add = Math.min(51 - outDeg[i], M - total, 1 + Math.floor(-Math.log(1 - rand()) * 3));
    outDeg[i] += add;
    total += add;
  }
  // Hub pool for in-degree skew (Zipf s = 1 over 5,000 hubs).
  const HUBS = 5000;
  const hubIdx = Array.from({ length: HUBS }, () => Math.floor(rand() * N));
  const zipfCdf = new Float64Array(HUBS);
  let acc = 0;
  for (let k = 0; k < HUBS; k++) zipfCdf[k] = acc += 1 / (k + 1);
  const pickHub = () => {
    const x = rand() * acc;
    let lo = 0;
    let hi = HUBS - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (zipfCdf[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return hubIdx[lo];
  };
  const ltpEvery = Math.floor(M / 197);
  let written = 0;
  await writeLines(join(outDir, 'related.csv'), 'from,to,weight,edge_type,last_updated,retrieval_count', (push) => {
    for (let i = 0; i < N; i++) {
      const used = new Set<number>([i]);
      for (let k = 0; k < outDeg[i]; k++) {
        let j: number;
        do j = rand() < 0.25 ? pickHub() : Math.floor(rand() * N);
        while (used.has(j));
        used.add(j);
        written++;
        if (written % ltpEvery === 0) push(`${ids[i]},${ids[j]},${(1.0 + rand() * 0.4).toFixed(6)},ltp,${NOW},${1 + Math.floor(rand() * 5)}`);
        else push(`${ids[i]},${ids[j]},${(0.6 + rand() * 0.4).toFixed(6)},similarity,${NOW},0`);
      }
    }
  });
  console.error(`semantic: ${N} nodes, ${written} RELATED edges`);
}

// Conway hierarchy
const tiers: Array<{ kind: string; n: number; prefix: string }> = [
  { kind: 'life_story', n: 1, prefix: 'ls' },
  { kind: 'theme', n: 10, prefix: 'th' },
  { kind: 'lifetime_period', n: 50, prefix: 'lp' },
  { kind: 'general_event', n: 1000, prefix: 'ge' },
];
const grpLines: string[] = [];
const gaggLines: string[] = [];
const tierIds: string[][] = [];
for (let t = 0; t < tiers.length; t++) {
  const ids: string[] = [];
  for (let i = 0; i < tiers[t].n; i++) {
    const id = `grp-${tiers[t].prefix}-${uuid()}`;
    ids.push(id);
    grpLines.push(`${id},${tiers[t].kind},${tiers[t].kind} ${i},,${NOW - 1e9},${NOW},default,,1.0`);
    if (t > 0) {
      const parent = tierIds[t - 1][i % tierIds[t - 1].length];
      gaggLines.push(`${id},${parent},1.0,${NOW}`);
    }
  }
  tierIds.push(ids);
}
const epiLines: string[] = [];
const aggLines: string[] = [];
for (let i = 0; i < 10_000; i++) {
  const id = `epi-${uuid()}`;
  epiLines.push(`${id},${NOW - i * 60_000},episode ${i},remember,default,,1.0`);
  aggLines.push(`${id},${tierIds[3][i % 1000]},1.0,${NOW}`);
}
writeFileSync(join(outDir, 'grp_nodes.csv'), ['id,kind,title,description,range_start,range_end,group_id,namespace,activation_strength', ...grpLines].join('\n') + '\n');
writeFileSync(join(outDir, 'gagg.csv'), ['from,to,membership_strength,added_at', ...gaggLines].join('\n') + '\n');
writeFileSync(join(outDir, 'epi_nodes.csv'), ['id,event_time,description,recollection_mode,group_id,namespace,activation_strength', ...epiLines].join('\n') + '\n');
writeFileSync(join(outDir, 'agg.csv'), ['from,to,membership_strength,added_at', ...aggLines].join('\n') + '\n');
console.error(`hierarchy: ${grpLines.length} groups, ${epiLines.length} episodics; ${((Date.now() - t0) / 1000).toFixed(1)} s`);
