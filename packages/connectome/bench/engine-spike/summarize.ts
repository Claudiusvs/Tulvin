#!/usr/bin/env bun
/**
 * summarize.ts <runs.jsonl> — render run.ts JSON lines as a markdown table
 * (p50 / p95 in ms per pattern, one column per engine) for RESULTS.md.
 */
import { readFileSync } from 'node:fs';

const runs = readFileSync(process.argv[2], 'utf8')
  .split('\n')
  .filter((l) => l.trim().startsWith('{'))
  .map((l) => JSON.parse(l));
const keys: string[] = [];
for (const r of runs) for (const k of Object.keys(r.results)) if (!keys.includes(k)) keys.push(k);
const fmt = (x: number) => (x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x >= 1 ? x.toFixed(2) : x.toFixed(3));
console.log(`| pattern (p50 / p95 ms) | ${runs.map((r) => r.engine).join(' | ')} |`);
console.log(`|---|${runs.map(() => '---:').join('|')}|`);
for (const k of keys) {
  const cells = runs.map((r) => {
    const v = r.results[k];
    return v ? `${fmt(v.p50)} / ${fmt(v.p95)}` : '—';
  });
  console.log(`| ${k} | ${cells.join(' | ')} |`);
}
console.log(`| _open (ms)_ | ${runs.map((r) => r.openMs).join(' | ')} |`);
console.log(`| _checksum (h=2, 20 seeds)_ | ${runs.map((r) => `${r.checksum} (${r.checksumN})`).join(' | ')} |`);
