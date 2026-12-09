/**
 * Myelin nightly — the optional AnkiWeb sync step. The MCP endpoint points at
 * a closed port, so suggest/sync fail fast and are logged; the run must still
 * reach both AnkiWeb steps and never throw.
 */

import { describe, expect, test } from 'bun:test';

process.env.CONNECTOME_MCP_URL = 'http://127.0.0.1:9/';
const { ankiWebSyncEnabled, runMyelinNightly } = await import('../nightly');

describe('ankiWebSyncEnabled', () => {
  test('is off unless set to on or true', () => {
    expect(ankiWebSyncEnabled({})).toBe(false);
    expect(ankiWebSyncEnabled({ MYELIN_ANKIWEB_SYNC: 'off' })).toBe(false);
    expect(ankiWebSyncEnabled({ MYELIN_ANKIWEB_SYNC: 'on' })).toBe(true);
    expect(ankiWebSyncEnabled({ MYELIN_ANKIWEB_SYNC: ' TRUE ' })).toBe(true);
  });
});

describe('runMyelinNightly AnkiWeb step', () => {
  test('syncs before and after when enabled, even if the MCP calls fail', async () => {
    let calls = 0;
    await runMyelinNightly({ ankiWebSync: true, settleMs: 0, anki: { syncAnkiWeb: async () => { calls++; return null; } } });
    expect(calls).toBe(2);
  });

  test('waits the settle time after the first sync', async () => {
    const t0 = Date.now();
    await runMyelinNightly({ ankiWebSync: true, settleMs: 50, anki: { syncAnkiWeb: async () => null } });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(50);
  });

  test('skips the sync when disabled', async () => {
    let calls = 0;
    await runMyelinNightly({ ankiWebSync: false, anki: { syncAnkiWeb: async () => { calls++; return null; } } });
    expect(calls).toBe(0);
  });

  test('a failed sync is logged, not thrown', async () => {
    await expect(
      runMyelinNightly({ ankiWebSync: true, settleMs: 0, anki: { syncAnkiWeb: async () => { throw new Error('auth required'); } } }),
    ).resolves.toBeUndefined();
  });
});
