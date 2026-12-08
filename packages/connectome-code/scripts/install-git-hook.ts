#!/usr/bin/env bun
/**
 * connectome-code — git hook installer (MILESTONE-4, Item 4)
 *
 * Installs a post-merge (and optionally post-commit) git hook that runs
 * incremental ingest on changed files when CONNECTOME_CODE_AUTO_INGEST=true.
 *
 * Usage:
 *   bun packages/connectome-code/scripts/install-git-hook.ts [--git-dir <path>] [--hook post-commit|post-merge]
 *
 * The hook is opt-in: it only runs when `CONNECTOME_CODE_AUTO_INGEST=true`
 * is set in the environment. If the env flag is absent or false, the hook
 * is a no-op.
 *
 * Existing hooks are backed up as `<hook>.bak` before overwriting.
 */

import { writeFileSync, existsSync, renameSync, mkdirSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);

function getArg(flag: string, defaultVal: string): string {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : defaultVal;
}

const gitDir = getArg('--git-dir', join(process.cwd(), '.git'));
const hookType = getArg('--hook', 'post-merge') as 'post-merge' | 'post-commit';

if (!['post-merge', 'post-commit'].includes(hookType)) {
  console.error(`Unsupported hook type: ${hookType}. Use post-merge or post-commit.`);
  process.exit(1);
}

const hooksDir = join(gitDir, 'hooks');
const hookPath = join(hooksDir, hookType);
const backupPath = `${hookPath}.bak`;

// The hook script content
const hookContent = `#!/bin/sh
# connectome-code auto-re-ingest hook (installed by install-git-hook.ts)
# Only runs when CONNECTOME_CODE_AUTO_INGEST=true

if [ "$CONNECTOME_CODE_AUTO_INGEST" != "true" ]; then
  exit 0
fi

# Find the repo root (where bun lives) — walk up from .git/hooks
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)"
if [ -z "$REPO_ROOT" ]; then
  exit 0
fi

echo "[connectome-code] Running incremental ingest on changed files..."
cd "$REPO_ROOT" && bun packages/connectome-code/scripts/run-incremental-ingest.ts "$@"
`;

// Ensure hooks directory exists
if (!existsSync(hooksDir)) {
  mkdirSync(hooksDir, { recursive: true });
}

// Back up existing hook
if (existsSync(hookPath)) {
  renameSync(hookPath, backupPath);
  console.log(`  Backed up existing ${hookType} hook to ${backupPath}`);
}

// Write the new hook
writeFileSync(hookPath, hookContent, { mode: 0o755 });
chmodSync(hookPath, 0o755);

console.log(`  Installed ${hookType} hook at ${hookPath}`);
console.log(`  Set CONNECTOME_CODE_AUTO_INGEST=true to enable auto-ingestion.`);
