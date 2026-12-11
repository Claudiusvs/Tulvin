#!/usr/bin/env bun
/**
 * format-compat.ts <workDir> [existingKuzuDb]
 *
 * Question (b) of #112 D3: can LadybugDB / RyuGraph OPEN a database file that
 * Kùzu 0.11.3 wrote, or is a dump -> reload required?
 *
 * 1. Unless an existing DB is given, create a small Kùzu 0.11.3 DB with the
 *    canonical Connectome schema (schema/kuzu.cypher) and a few hundred
 *    nodes/edges, written through the same MERGE statements the adapter uses,
 *    then CHECKPOINT so the main file holds everything.
 * 2. For each engine x {ro, rw}: copy the DB to a fresh file, open it in a
 *    disposable child (open-probe.ts), record opened/counts/error/signal.
 * 3. After a fork opened rw, reopen that copy with Kùzu to see whether the
 *    fork rewrote the file.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const HERE = import.meta.dir;
const [workDirArg, existing] = process.argv.slice(2);
if (!workDirArg) {
  console.error('usage: format-compat.ts <workDir> [existingKuzuDb]');
  process.exit(2);
}
const workDir = resolve(workDirArg);
mkdirSync(workDir, { recursive: true });

function probe(engine: string, path: string, mode: 'ro' | 'rw') {
  const r = spawnSync(process.execPath, [join(HERE, 'open-probe.ts'), engine, path, mode], {
    encoding: 'utf8',
    timeout: 30 * 60_000,
    env: process.env,
  });
  const line = (r.stdout || '').trim().split('\n').pop() || '';
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(line);
  } catch {
    parsed = { engine, mode, opened: false, raw: (r.stdout || '').slice(-300) };
  }
  if (r.signal) parsed.signal = r.signal;
  if (r.status && r.status !== 0) parsed.exit = r.status;
  if (r.stderr?.trim()) parsed.stderr = r.stderr.trim().slice(-300);
  return parsed;
}

function copyDb(src: string, dst: string) {
  for (const p of [dst, `${dst}.wal`, `${dst}.shadow`]) if (existsSync(p)) rmSync(p, { force: true });
  copyFileSync(src, dst);
  if (existsSync(`${src}.wal`)) copyFileSync(`${src}.wal`, `${dst}.wal`);
}

const source = existing ? resolve(existing) : join(workDir, 'kuzu-0.11.3.db');
if (!existing) {
  // Build in a child so the Kùzu writer process exits (and releases its lock)
  // before anything else opens the file.
  const r = spawnSync(process.execPath, [join(HERE, 'make-small-kuzu.ts'), source], {
    encoding: 'utf8',
  });
  if (r.status !== 0) {
    console.error(r.stdout, r.stderr);
    process.exit(1);
  }
}

const results: Record<string, unknown>[] = [];
results.push({ step: 'kuzu reads its own file', ...probe('kuzu', source, 'ro') });
for (const engine of ['ladybug', 'ryugraph']) {
  for (const mode of ['ro', 'rw'] as const) {
    const copy = join(workDir, `copy-${engine}-${mode}.db`);
    copyDb(source, copy);
    const res = probe(engine, copy, mode);
    results.push({ step: `${engine} opens kuzu-0.11.3 file (${mode})`, ...res });
    if (mode === 'rw') {
      results.push({ step: `kuzu reopens the copy after ${engine} rw`, ...probe('kuzu', copy, 'ro') });
    }
    for (const p of [copy, `${copy}.wal`]) if (existsSync(p)) rmSync(p, { force: true });
  }
}
console.log(JSON.stringify({ source, results }, null, 2));
