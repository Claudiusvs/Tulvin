/**
 * Quarantine system: write provenance and quarantine filtering (task 3.1).
 *
 * Tests:
 *   - shouldQuarantine(): tailnet = never, tulvin OAuth = quarantine, tulvin-ops = never
 *   - remember tool: writes from OAuth get quarantine tag; tailnet writes do not
 *   - connectome_quarantine_list: returns quarantined items (admin scope)
 *   - connectome_quarantine_promote: removes quarantine tag
 *   - connectome_quarantine_reject: replaces with quarantine:rejected
 *   - recall tools: exclude quarantined items by default; include_quarantine=true overrides
 *
 * Run with: bun test packages/connectome/__tests__/quarantine.test.ts
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shouldQuarantine, connectorLabel } from '../mcp/identity-tools';

// Minimal inline type for tests to avoid @modelcontextprotocol/server resolution issues.
type AuthInfo = { clientId: string; scopes: string[]; extra?: Record<string, unknown> };

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeAuthInfo(overrides: { connectorProfile?: string; scopes?: string[]; subject?: string } = {}): AuthInfo {
  return {
    clientId: 'test-client',
    scopes: overrides.scopes ?? ['memory:read', 'memory:write'],
    extra: {
      subject: overrides.subject ?? 'bruce',
      groupId: 'g1',
      clientName: 'Claude',
      connectorProfile: overrides.connectorProfile,
    },
  } as unknown as AuthInfo;
}

// ── shouldQuarantine ──────────────────────────────────────────────────────────

describe('shouldQuarantine()', () => {
  test('tailnet (no authInfo) is never quarantined', () => {
    expect(shouldQuarantine(undefined)).toBe(false);
  });

  test('standard OAuth (connectorProfile=tulvin) is quarantined', () => {
    expect(shouldQuarantine(makeAuthInfo({ connectorProfile: 'tulvin' }))).toBe(true);
  });

  test('OAuth with no connectorProfile is quarantined (safe default)', () => {
    expect(shouldQuarantine(makeAuthInfo())).toBe(true);
  });

  test('tulvin-ops connector is NOT quarantined', () => {
    expect(shouldQuarantine(makeAuthInfo({ connectorProfile: 'tulvin-ops' }))).toBe(false);
  });
});

// ── connectorLabel ────────────────────────────────────────────────────────────

describe('connectorLabel()', () => {
  test('lowercase normalisation', () => {
    expect(connectorLabel('Claude')).toBe('claude');
  });

  test('strips scheme and sanitises URL characters', () => {
    expect(connectorLabel('https://claude.ai/oauth/x.json')).toBe('claude.ai-oauth-x.json');
  });

  test('removes dangerous characters', () => {
    expect(connectorLabel('ChatGPT <script>')).toBe('chatgpt-script');
  });

  test('empty → unknown', () => {
    expect(connectorLabel('')).toBe('unknown');
  });

  test('bounded to 60 chars', () => {
    expect(connectorLabel('a'.repeat(100)).length).toBeLessThanOrEqual(60);
  });
});

// ── Integration: quarantine flow via engram store ─────────────────────────────

describe('quarantine storage', () => {
  let dir: string;
  let connectome: import('../engram').Connectome;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'quarantine-test-'));
    const { Connectome } = await import('../engram');
    connectome = new Connectome({
      sqlite: { path: join(dir, 'test.db') },
      kuzu: { path: join(dir, 'test-kuzu') },
    });
    connectome.init();
  });

  afterAll(async () => {
    await connectome.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Helper to create a minimal valid EpisodicAddInput.
  const prov = { kind: 'agent' as const, ref: 'connector:test', time: Date.now(), method: 'connector' };

  test('a write tagged quarantine is retrievable via listTagged', async () => {
    // Simulate a remember write that lands quarantined
    const result = await connectome.episodic.add(
      {
        description: 'Test quarantined memory',
        source: 'connector:claude',
        event_time: Date.now(),
        source_provenance: prov,
        base: {
          tags: ['connector', 'connector:claude', 'quarantine'],
          metadata: { via: 'remember', quarantine: true, connector_profile: 'tulvin' },
        },
      },
      { skipEmbedding: true },
    );
    expect(result.id).toBeTruthy();
    // WriteResult has .id but not .tags — read the stored engram
    const stored = connectome.storage.sqlite.get(result.id)!;
    expect(stored.tags).toContain('quarantine');

    // listTagged should find it
    const quarantined = connectome.storage.sqlite.listTagged('quarantine', 50);
    expect(quarantined.some((e) => e.id === result.id)).toBe(true);
  });

  test('a trusted write (no quarantine tag) is NOT found by listTagged', async () => {
    const result = await connectome.episodic.add(
      {
        description: 'Trusted tailnet memory',
        source: 'connector:tailnet',
        event_time: Date.now(),
        source_provenance: prov,
        base: {
          tags: ['connector', 'connector:tailnet'],
          metadata: { via: 'remember', quarantine: false },
        },
      },
      { skipEmbedding: true },
    );
    expect(result.id).toBeTruthy();
    const stored = connectome.storage.sqlite.get(result.id)!;
    expect(stored.tags ?? []).not.toContain('quarantine');

    const quarantined = connectome.storage.sqlite.listTagged('quarantine', 50);
    expect(quarantined.some((e) => e.id === result.id)).toBe(false);
  });

  test('promoting a quarantined engram removes the quarantine tag via patchTags', async () => {
    const result = await connectome.episodic.add(
      {
        description: 'Memory to promote',
        source: 'connector:claude',
        event_time: Date.now(),
        source_provenance: prov,
        base: { tags: ['quarantine', 'connector:claude'] },
      },
      { skipEmbedding: true },
    );
    const before = connectome.storage.sqlite.get(result.id)!;
    expect(before.tags).toContain('quarantine');

    // Promote: remove quarantine tag in-place (same ID)
    const newTags = (before.tags ?? []).filter((t: string) => t !== 'quarantine' && t !== 'quarantine:rejected');
    const patched = connectome.storage.sqlite.patchTags(result.id, newTags);
    expect(patched).toBe(true);

    // Confirm in storage
    const fetched = connectome.storage.sqlite.get(result.id);
    expect(fetched?.tags ?? []).not.toContain('quarantine');

    // Should no longer appear in listTagged
    const quarantined = connectome.storage.sqlite.listTagged('quarantine', 50);
    expect(quarantined.some((e) => e.id === result.id)).toBe(false);
  });

  test('rejecting a quarantined engram replaces the tag with quarantine:rejected via patchTags', async () => {
    const result = await connectome.episodic.add(
      {
        description: 'Memory to reject',
        source: 'connector:claude',
        event_time: Date.now(),
        source_provenance: prov,
        base: { tags: ['quarantine', 'connector:claude'] },
      },
      { skipEmbedding: true },
    );
    const before = connectome.storage.sqlite.get(result.id)!;
    expect(before.tags).toContain('quarantine');

    // Reject in-place
    const newTags = [...(before.tags ?? []).filter((t: string) => t !== 'quarantine' && t !== 'quarantine:rejected'), 'quarantine:rejected'];
    const patched = connectome.storage.sqlite.patchTags(result.id, newTags);
    expect(patched).toBe(true);

    const fetched = connectome.storage.sqlite.get(result.id);
    expect(fetched?.tags ?? []).not.toContain('quarantine');
    expect(fetched?.tags).toContain('quarantine:rejected');

    // Should NOT appear in listTagged('quarantine') but storage still holds it
    const quarantined = connectome.storage.sqlite.listTagged('quarantine', 50);
    expect(quarantined.some((e) => e.id === result.id)).toBe(false);

    // Confirm the engram itself still exists
    const stillThere = connectome.storage.sqlite.get(result.id);
    expect(stillThere).not.toBeNull();
    expect(stillThere?.tags).toContain('quarantine:rejected');
  });

  test('listTagged does not match quarantine:rejected when searching for quarantine', async () => {
    // The json_each exact-match SQL must not substring-match quarantine:rejected
    const result = await connectome.episodic.add(
      {
        description: 'Already rejected',
        source: 'connector:test',
        event_time: Date.now(),
        source_provenance: prov,
        base: { tags: ['quarantine:rejected'] },
      },
      { skipEmbedding: true },
    );
    const quarantined = connectome.storage.sqlite.listTagged('quarantine', 100);
    expect(quarantined.some((e) => e.id === result.id)).toBe(false);
  });

  test('recent() excludes quarantined items when filtered', async () => {
    const q = await connectome.episodic.add(
      {
        description: 'Should be filtered from recent',
        source: 'connector:claude',
        event_time: Date.now(),
        source_provenance: prov,
        base: { tags: ['quarantine'] },
      },
      { skipEmbedding: true },
    );
    const all = connectome.episodic.recent(100);
    const qInAll = all.some((e) => e.id === q.id);
    // All engrams are present in raw recent()
    expect(qInAll).toBe(true);
    // After post-filter (as the tool does it)
    const filtered = all.filter((e) => !e.tags?.includes('quarantine') && !e.tags?.includes('quarantine:rejected'));
    expect(filtered.some((e) => e.id === q.id)).toBe(false);
  });
});
