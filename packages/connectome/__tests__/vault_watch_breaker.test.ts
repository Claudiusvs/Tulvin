/**
 * VaultWatcher circuit breaker.
 *
 * WHY THIS EXISTS
 * ───────────────
 * A watcher that re-ingests a continuously rewritten file fires an embed on
 * every rewrite. On a slow, CPU-only host each embed can time out after
 * minutes, and if every failure logs identically, a self-sustaining load runs
 * without anything flagging it. A retry loop
 * with no failure budget is an unbounded work generator, not resilience.
 *
 * These tests pin the budget: consecutive failures trip the file out of the
 * live path, success resets the count, and the cooldown re-arms it.
 */

import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VaultWatcher } from '../ingest/vault_watcher';

/** Minimal Connectome stand-in: `writeEngram` succeeds or throws on command. */
function fakeConnectome(mode: { fail: boolean }) {
  return {
    storage: {
      sqlite: { get: () => null },
      writeEngram: async () => {
        if (mode.fail) throw new Error('The operation timed out.');
      },
    },
  } as unknown as ConstructorParameters<typeof VaultWatcher>[0]['connectome'];
}

function makeVault(relPath: string, body: string): string {
  const root = mkdtempSync(join(tmpdir(), 'vaultwatch-'));
  const full = join(root, relPath);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, body, 'utf8');
  return root;
}

const REL = 'notes/flaky.md';
const BODY = '# Heading\n\nSome body text that chunks into at least one chunk.\n';

/** Drive the private ingest directly — the debounce is not what is under test. */
async function ingest(w: VaultWatcher, relPath: string): Promise<void> {
  await (w as unknown as { ingestFile(p: string): Promise<void> }).ingestFile(relPath);
}

describe('VaultWatcher circuit breaker', () => {
  test('trips after failLimit consecutive failures and reports it', async () => {
    const mode = { fail: true };
    const w = new VaultWatcher({
      vaultPath: makeVault(REL, BODY),
      connectome: fakeConnectome(mode),
      failLimit: 3,
      failCooldownMs: 60_000,
    });

    expect(w.getStatus().trippedFiles).toHaveLength(0);
    await ingest(w, REL);
    await ingest(w, REL);
    expect(w.getStatus().trippedFiles).toHaveLength(0); // 2 strikes — still armed
    await ingest(w, REL);

    const tripped = w.getStatus().trippedFiles;
    expect(tripped).toHaveLength(1);
    expect(tripped[0].relPath).toBe(REL);
    expect(tripped[0].untilMs).toBeGreaterThan(Date.now());
  });

  test('a success resets the consecutive-failure count', async () => {
    const mode = { fail: true };
    const w = new VaultWatcher({
      vaultPath: makeVault(REL, BODY),
      connectome: fakeConnectome(mode),
      failLimit: 3,
      failCooldownMs: 60_000,
    });

    await ingest(w, REL);
    await ingest(w, REL);
    mode.fail = false;
    await ingest(w, REL); // succeeds — counter must clear
    mode.fail = true;
    await ingest(w, REL);
    await ingest(w, REL);

    // Only 2 failures since the success, so still armed.
    expect(w.getStatus().trippedFiles).toHaveLength(0);
  });

  test('a tripped file is skipped by handleChange until the cooldown expires', async () => {
    const mode = { fail: true };
    const w = new VaultWatcher({
      vaultPath: makeVault(REL, BODY),
      connectome: fakeConnectome(mode),
      failLimit: 1,
      failCooldownMs: 60_000,
      debounceMs: 1,
    });

    await ingest(w, REL);
    expect(w.getStatus().trippedFiles).toHaveLength(1);

    // handleChange must not even arm a debounce timer for a tripped file.
    (w as unknown as { handleChange(f: string): void }).handleChange(REL);
    expect(w.getStatus().pendingFiles).toBe(0);
  });

  test('an expired cooldown re-arms the file', async () => {
    const mode = { fail: true };
    const w = new VaultWatcher({
      vaultPath: makeVault(REL, BODY),
      connectome: fakeConnectome(mode),
      failLimit: 1,
      failCooldownMs: -1, // already expired
      debounceMs: 1,
    });

    await ingest(w, REL);
    expect(w.getStatus().trippedFiles).toHaveLength(1);

    (w as unknown as { handleChange(f: string): void }).handleChange(REL);
    // Cooldown was already in the past → breaker resets and the file re-arms.
    expect(w.getStatus().trippedFiles).toHaveLength(0);
    expect(w.getStatus().pendingFiles).toBe(1);
  });
});
