/**
 * Vault ingest exclusion list — shared by the soak and the live watcher.
 *
 * WHY THIS EXISTS
 * ───────────────
 * The full ingest (`vault_embed.ts`) and the live watcher (`vault_watcher.ts`) once
 * carried separate, hand-maintained exclusion lists that could drift. When they
 * drift, a file that another process rewrites on every cycle can be ingested
 * every time, and each ingest fires an embed: on a CPU-only host, a
 * self-sustaining load loop. Both paths now read one list; these tests pin that.
 */

import { describe, expect, test } from 'bun:test';
import { EXCLUDE_SUBSTRINGS } from '../ingest/vault_watcher';
import {
  BASE_EXCLUDE_SUBSTRINGS,
  DEFAULT_EXCLUDE_SUBSTRINGS,
  vaultExcludeSubstrings,
} from '../ingest/vault_embed';

/** Mirrors VaultWatcher.shouldExclude(). */
function excluded(relPath: string, list: readonly string[]): boolean {
  const withSlashes = `/${relPath}/`;
  return list.some((s) => withSlashes.includes(s));
}

describe('vault ingest exclusion list', () => {
  test('the live-watch and soak paths use the same list', () => {
    expect([...EXCLUDE_SUBSTRINGS].sort()).toEqual([...DEFAULT_EXCLUDE_SUBSTRINGS].sort());
  });

  test('editor and tooling folders are excluded by default', () => {
    for (const drop of [
      '.obsidian/workspace.json',
      '.git/HEAD',
      'node_modules/pkg/index.md',
      '.trash/old-note.md',
      'notes/.DS_Store',
    ]) {
      expect(excluded(drop, BASE_EXCLUDE_SUBSTRINGS)).toBe(true);
    }
  });

  test('ordinary notes are ingested', () => {
    for (const keep of [
      'projects/billing/status.md',
      'decisions/2026-01-15-database-choice.md',
      'notes/reading-list.md',
    ]) {
      expect(excluded(keep, BASE_EXCLUDE_SUBSTRINGS)).toBe(false);
    }
  });

  test('CONNECTOME_VAULT_EXCLUDE adds user patterns', () => {
    const list = vaultExcludeSubstrings({ CONNECTOME_VAULT_EXCLUDE: ' /archive/ , /status/heartbeat.md ,' });
    expect(list).toEqual([...BASE_EXCLUDE_SUBSTRINGS, '/archive/', '/status/heartbeat.md']);
    expect(excluded('archive/2025/old.md', list)).toBe(true);
    expect(excluded('status/heartbeat.md', list)).toBe(true);
    expect(excluded('status/README.md', list)).toBe(false);
  });

  test('no CONNECTOME_VAULT_EXCLUDE means the base list only', () => {
    expect(vaultExcludeSubstrings({})).toEqual([...BASE_EXCLUDE_SUBSTRINGS]);
  });
});
