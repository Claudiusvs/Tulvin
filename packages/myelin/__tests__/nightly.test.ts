/**
 * Myelin nightly — the optional AnkiWeb sync step. The MCP endpoint points at
 * a closed port, so suggest/sync fail fast and are logged; the run must still
 * reach the AnkiWeb step and never throw.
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
  test('syncs once when enabled, even if the MCP calls fail', async () => {
    let calls = 0;
    await runMyelinNightly({ ankiWebSync: true, anki: { syncAnkiWeb: async () => { calls++; return null; } } });
    expect(calls).toBe(1);
  });

  test('skips the sync when disabled', async () => {
    let calls = 0;
    await runMyelinNightly({ ankiWebSync: false, anki: { syncAnkiWeb: async () => { calls++; return null; } } });
    expect(calls).toBe(0);
  });

  test('a failed sync is logged, not thrown', async () => {
    await expect(
      runMyelinNightly({ ankiWebSync: true, anki: { syncAnkiWeb: async () => { throw new Error('auth required'); } } }),
    ).resolves.toBeUndefined();
  });
});
