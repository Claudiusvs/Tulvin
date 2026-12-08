/**
 * `buildCortexDaemon`: wiring the ingest daemon from configuration.
 *
 * Run with: bun test packages/cortex/__tests__/cortex-daemon.test.ts
 *
 * The daemon is built but never started, so nothing touches the network or
 * spawns the Python sidecar. The local-database case uses a fake
 * `zotero.sqlite` (fixtures/fake-zotero.ts).
 */

import { describe, expect, test, afterAll, mock } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCortexDaemon } from '../cortex-daemon';
import { ZoteroApiReader } from '../daemon/zotero-api-reader';
import { readCortexConfig, type CortexEnvConfig } from '../config';
import type { ZoteroWebClient } from '../clients/zotero-web-client';
import type { Engram, EngramWriter, WriteResult } from '@connectome';
import { createFakeZotero } from './fixtures/fake-zotero';

/** A no-op EngramWriter standing in for the substrate's shared Storage. */
class MockWriter implements EngramWriter {
  async writeEngram(engram: Engram): Promise<WriteResult> {
    return { id: engram.id, patternSeparated: false, kuzuSynced: true };
  }
}

function makeMockClient(): ZoteroWebClient {
  return {
    listItems: mock(async () => []),
    listChildren: mock(async () => []),
    libraryVersion: mock(async () => 42),
  } as unknown as ZoteroWebClient;
}

const tmpDirs: string[] = [];
function config(overrides: Partial<CortexEnvConfig>): CortexEnvConfig {
  const cacheDir = mkdtempSync(join(tmpdir(), 'cortex-daemon-test-'));
  tmpDirs.push(cacheDir);
  return { ...readCortexConfig({}), enabled: true, ingest: true, cacheDir, ...overrides };
}
afterAll(() => {
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
});

describe('buildCortexDaemon', () => {
  test('an injected reader gives a polling-mode daemon', () => {
    const daemon = buildCortexDaemon({
      writer: new MockWriter(),
      config: config({}),
      reader: new ZoteroApiReader({ webClient: makeMockClient() }),
    });
    expect(daemon.mode).toBe('polling');
    const status = daemon.getStatus();
    expect(status.watcher).toBeNull();
    expect(status.poller).not.toBeNull();
    expect(status.running).toBe(false); // built, not started
  });

  test('Web API credentials give a polling-mode daemon', () => {
    const daemon = buildCortexDaemon({
      writer: new MockWriter(),
      config: config({ zoteroApiKey: 'test-key', zoteroLibraryId: '12345', zoteroLibraryType: 'groups' }),
    });
    expect(daemon.mode).toBe('polling');
    expect(daemon.getStatus().watcher).toBeNull();
  });

  test('a local zotero.sqlite gives a hybrid daemon (watcher + poller)', () => {
    const fake = createFakeZotero();
    tmpDirs.push(fake.dir);
    const daemon = buildCortexDaemon({ writer: new MockWriter(), config: config({ zoteroDbPath: fake.dbPath }) });
    expect(daemon.mode).toBe('hybrid');
    const status = daemon.getStatus();
    expect(status.watcher?.watching).toBe(fake.dbPath);
    expect(status.poller).not.toBeNull();
  });

  test('throws a clear error when no Zotero library is configured', () => {
    expect(() => buildCortexDaemon({ writer: new MockWriter(), config: config({}) })).toThrow(
      /CORTEX_ZOTERO_DB_PATH/,
    );
  });
});

describe('readCortexConfig', () => {
  test('everything is off by default', () => {
    const cfg = readCortexConfig({});
    expect(cfg.enabled).toBe(false);
    expect(cfg.ingest).toBe(false);
    expect(cfg.zoteroLibraryType).toBe('users');
  });

  test('ingest requires CORTEX_ENABLED as well', () => {
    expect(readCortexConfig({ CORTEX_INGEST: 'on' }).ingest).toBe(false);
    expect(readCortexConfig({ CORTEX_ENABLED: 'on', CORTEX_INGEST: 'on' }).ingest).toBe(true);
  });

  test('rejects an unknown library type', () => {
    expect(() => readCortexConfig({ CORTEX_ZOTERO_LIBRARY_TYPE: 'team' })).toThrow(/users.*groups/);
  });
});
