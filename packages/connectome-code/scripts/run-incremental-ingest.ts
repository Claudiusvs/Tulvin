#!/usr/bin/env bun
/**
 * connectome-code — incremental ingest runner (called by the git hook)
 *
 * Reads the list of files changed in the last commit/merge via `git diff`
 * and runs `ingestChangedFiles()` on them.
 *
 * Environment variables:
 *   CONNECTOME_CODE_AUTO_INGEST=true   (must be set; hook checks this)
 *   CONNECTOME_CODE_REPO_ID            (default: basename of cwd)
 *   CONNECTOME_CODE_REPO_ROOT          (default: git show-toplevel)
 *   CONNECTOME_CODE_LANGS              (comma-separated; default: ts,tsx,r,py,qmd)
 *   CONNECTOME_CODE_KUZU_PATH          (default: <repo-root>/.connectome-code.db)
 *
 * Run: CONNECTOME_CODE_AUTO_INGEST=true bun run-incremental-ingest.ts
 */

import { existsSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Database, Connection } from 'kuzu';
import { KuzuAdapter } from '@connectome/storage/kuzu';
import { ingestChangedFiles } from '../ingester/index';
import { codePlugin } from '../index';

const AUTO_INGEST = process.env.CONNECTOME_CODE_AUTO_INGEST === 'true';
if (!AUTO_INGEST) {
  console.log('[connectome-code] CONNECTOME_CODE_AUTO_INGEST not set — skipping.');
  process.exit(0);
}

// Resolve repo root
let repoRoot: string;
try {
  repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
} catch {
  repoRoot = resolve(process.cwd());
}

const repoId = process.env.CONNECTOME_CODE_REPO_ID ?? basename(repoRoot);
const langs = (process.env.CONNECTOME_CODE_LANGS ?? 'ts,tsx,r,py,qmd').split(',').map((l) => l.trim());
const kuzuPath = process.env.CONNECTOME_CODE_KUZU_PATH ?? join(repoRoot, '.connectome-code.db');

if (!existsSync(kuzuPath)) {
  console.log(`[connectome-code] No Kuzu DB found at ${kuzuPath} — skipping incremental ingest.`);
  console.log('  Run a full ingest first: CODE_GRAPH_ENABLED=true bun ingest-repo.ts');
  process.exit(0);
}

const adapter = new KuzuAdapter({ path: kuzuPath });
adapter.init();
// Apply schema idempotently (in case it's a fresh DB)
adapter.applySchema(codePlugin.graphSchema!);

const config = {
  kuzu: { conn: adapter.conn },
  repoRoot,
  repoId,
  langs,
  rebuild: false,
  tsConfigPath: null as null,
};

console.log(`[connectome-code] Incremental ingest for ${repoId} (${repoRoot})`);

const result = await ingestChangedFiles(config, 'HEAD~1', repoRoot);

console.log(`[connectome-code] Done: ${result.files} files, ${result.symbols} symbols, ${result.imports} imports, ${result.calls} calls`);
if (result.errors.length > 0) {
  console.warn(`[connectome-code] Errors (${result.errors.length}):`);
  for (const e of result.errors.slice(0, 5)) {
    console.warn(`  ${e.file}: ${e.error}`);
  }
}
