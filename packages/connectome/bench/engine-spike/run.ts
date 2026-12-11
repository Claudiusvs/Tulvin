#!/usr/bin/env bun
/**
 * run.ts <kuzu|ladybug|ryugraph|sqlite> <dbPath> [--scale 1] [--buffer-bytes N] [--seed 7] [--prepared] [--only regex]
 *
 * Times Connectome's graph access patterns on one engine (#112 D3). Every
 * pattern is the code path Connectome runs today (see backends.ts), so
 * the numbers are per real call, not per idealised query. Prints one JSON
 * object: per pattern n / mean / p50 / p95 / p99 / max in milliseconds.
 *
 * Phases run in a fixed order with a fixed PRNG seed, so every engine sees
 * the same seeds (given the same node set). Reads come before writes; the
 * `checksum` (sum of spreading-activation weights over 20 fixed seeds) must
 * match across engines on the same data — a cheap equivalence check.
 *
 * Simulated recalls (Task A inventory §4, code-derived per-call counts):
 *   recall_A  plain connectome_retrieve: 60 centrality point reads + 3 x spreadingActivation(seed, 2)
 *   recall_B  recall CLI (fresh session): recall_A + 10 x spreadingActivation(id, 1)
 *             + 180 strengthenEdge MERGEs (ltpCoActivate 45 pairs x 2 + STDP 45 pairs x 2)
 *   recall_B_tx  recall_B with the 180 writes in ONE explicit transaction (a code
 *             change for every engine; Connectome auto-commits each write today)
 * --only <regex> runs just the matching patterns.
 */
import { isCypherEngine } from './engines';
import { openCypher, openSqlite, spreadingActivation, type GraphBackend } from './backends';

const args = process.argv.slice(2);
const [engine, dbPath] = args;
if (!engine || !dbPath) throw new Error('usage: run.ts <engine> <dbPath> [--scale 1] [--buffer-bytes N]');
const opt = (k: string, d: number) => {
  const i = args.indexOf(k);
  return i >= 0 ? Number(args[i + 1]) : d;
};
const SCALE = opt('--scale', 1);
const bufferBytes = args.includes('--buffer-bytes') ? opt('--buffer-bytes', 0) : undefined;
let s = opt('--seed', 7) >>> 0;
const rand = () => {
  s = (s + 0x6d2b79f5) >>> 0;
  let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
const n = (x: number) => Math.max(1, Math.round(x * SCALE));

const tOpen = performance.now();
const prepared = args.includes('--prepared');
const g: GraphBackend = isCypherEngine(engine) ? openCypher(engine, dbPath, { bufferBytes, prepared }) : openSqlite(dbPath);
const openMs = performance.now() - tOpen;

const tIds = performance.now();
const semIds = g.allSemanticIds().sort();
const epiIds = g.sampleEpisodicIds().sort();
const lpIds = g.sampleGroupIds().filter((x) => x.startsWith('grp-lp-')).sort();
const idsMs = performance.now() - tIds;

const results: Record<string, Record<string, number>> = {};
function stats(name: string, samples: number[], extra: Record<string, number> = {}) {
  const a = [...samples].sort((x, y) => x - y);
  const q = (p: number) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  results[name] = {
    n: a.length,
    mean: r3(a.reduce((x, y) => x + y, 0) / a.length),
    p50: r3(q(0.5)),
    p95: r3(q(0.95)),
    p99: r3(q(0.99)),
    max: r3(a[a.length - 1]),
    ...extra,
  };
}
const oi = args.indexOf('--only');
const ONLY = oi >= 0 ? new RegExp(args[oi + 1]) : null;
function bench(name: string, iters: number, fn: () => number | void) {
  if (ONLY && !ONLY.test(name)) return;
  const samples: number[] = [];
  let extraSum = 0;
  for (let i = 0; i < iters; i++) {
    const t = performance.now();
    let x: number | void;
    try {
      x = fn();
    } catch (e) {
      // Record the failure and keep the samples so far (the real 22.7 GB file
      // exhausted a 3 GB buffer pool mid-run; see RESULTS.md).
      errors[name] = { afterIterations: i, message: (e as Error).message.slice(0, 160) };
      console.error(`[${name}] failed after ${i} iterations: ${(e as Error).message.slice(0, 160)}`);
      break;
    }
    samples.push(performance.now() - t);
    if (typeof x === 'number') extraSum += x;
  }
  if (samples.length) stats(name, samples, extraSum ? { avgQueries: Math.round((extraSum / samples.length) * 10) / 10 } : {});
}
const errors: Record<string, { afterIterations: number; message: string }> = {};

// ── equivalence checksum (before any write) ──
let checksum = 0;
let checksumN = 0;
for (let i = 0; i < 20; i++) {
  const r = spreadingActivation(g, semIds[Math.floor((i * semIds.length) / 20)], 2).result;
  checksumN += r.length;
  for (const x of r) checksum += x.weight;
}

// ── reads ──
bench('centrality_point', n(2000), () => void g.centrality(pick(semIds)));
bench('neighbours_1hop', n(2000), () => void g.neighbours(pick(semIds)));
bench('spreading_h1', n(1000), () => spreadingActivation(g, pick(semIds), 1).queries);
bench('spreading_h2', n(500), () => spreadingActivation(g, pick(semIds), 2).queries);
bench('spreading_h3', n(100), () => spreadingActivation(g, pick(semIds), 3).queries);
if (g.spreadingCte) {
  bench('spreading_h2_cte', n(500), () => void g.spreadingCte!(pick(semIds), 2, 0.5));
  bench('spreading_h3_cte', n(100), () => void g.spreadingCte!(pick(semIds), 3, 0.5));
}
// existing-edge pairs, drawn from a separate seed sample
const hitPairs: Array<[string, string]> = [];
while (hitPairs.length < n(2000)) {
  const a = pick(semIds);
  const nb = g.neighbours(a);
  if (nb.length) hitPairs.push([a, pick(nb).id]);
}
bench('edge_weight_hit', hitPairs.length, (() => {
  let i = 0;
  return () => void g.edgeWeight(...hitPairs[i++]);
})());
bench('edge_weight_miss', n(2000), () => void g.edgeWeight(pick(semIds), pick(semIds)));
if (epiIds.length) bench('conway_walkUp', n(1000), () => void g.walkUp(pick(epiIds)));
if (lpIds.length) bench('conway_walkDown_lifetime_period', n(200), () => void g.walkDown(pick(lpIds)));

const recallReads = () => {
  let q = 0;
  for (let i = 0; i < 60; i++) {
    g.centrality(pick(semIds));
    q++;
  }
  for (let i = 0; i < 3; i++) q += spreadingActivation(g, pick(semIds), 2).queries;
  return q;
};
bench('recall_A_read_only', n(100), recallReads);

// ── writes ──
bench('strengthen_existing', n(1000), (() => {
  let i = 0;
  return () => void g.strengthen(...hitPairs[i++ % hitPairs.length], 0.1, 'ltp');
})());
bench('strengthen_new', n(1000), () => void g.strengthen(pick(semIds), pick(semIds), 0.1, 'ltp'));
bench('weaken_existing', n(1000), (() => {
  let i = 500;
  return () => void g.weaken(...hitPairs[i++ % hitPairs.length], 0.05);
})());

const recallB = (wrapWrites: boolean) => () => {
  let q = recallReads();
  const results10: string[] = [];
  for (let i = 0; i < 10; i++) {
    const id = pick(semIds);
    results10.push(id);
    q += spreadingActivation(g, id, 1).queries; // preActivateNeighbours
  }
  const writes = () => {
    for (let pass = 0; pass < 2; pass++) {
      // ltpCoActivate, then stdpSessionPass
      for (let a = 0; a < 10; a++)
        for (let b = a + 1; b < 10; b++) {
          g.strengthen(results10[a], results10[b], 0.1, pass === 0 ? 'ltp' : 'spreading');
          g.strengthen(results10[b], results10[a], 0.1, pass === 0 ? 'ltp' : 'spreading');
          q += 2;
        }
    }
  };
  if (wrapWrites && g.tx) g.tx(writes);
  else writes();
  return q;
};
bench('recall_B_reads_plus_180_writes', n(100), recallB(false));
if (g.tx) bench('recall_B_tx', n(100), recallB(true));

console.log(
  JSON.stringify({
    engine: g.name,
    dbPath,
    scale: SCALE,
    bufferBytes: bufferBytes ?? null,
    openMs: Math.round(openMs),
    loadIdsMs: Math.round(idsMs),
    semanticNodes: semIds.length,
    episodics: epiIds.length,
    lifetimePeriods: lpIds.length,
    checksum: Math.round(checksum * 1e6) / 1e6,
    checksumN,
    results,
    errors,
  }),
);
process.exit(0);
