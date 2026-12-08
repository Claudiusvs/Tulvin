/**
 * Cortex ingest daemon: manager.
 *
 * Run with: bun test packages/cortex/__tests__/daemon-manager.test.ts
 *
 * Integration test: the DaemonManager wired to a real IngestOrchestrator
 * (with mock I/O) — mode validation, lifecycle, and a manually-enqueued job
 * flowing all the way through the processor loop to engram writes.
 */

import { describe, expect, test, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DaemonManager } from '../daemon/manager';
import { IngestOrchestrator, type ItemResolver, type PdfParser, type ResolvedItem } from '../daemon/orchestrator';
import type { ZoteroClient, ZoteroItemsResult } from '../daemon/poller';
import { ParseCache } from '../parse-cache';
import type { DoclingParseResult } from '../docling-bridge';
import type { Engram, EngramWriter, WriteResult } from '@connectome';

class MockResolver implements ItemResolver {
  async resolve(itemKey: string): Promise<ResolvedItem | null> {
    return { itemKey, pdfPath: `/fake/${itemKey}.pdf`, pdfMd5: `md5-${itemKey}`, title: `T-${itemKey}`, authors: [] };
  }
}
class MockParser implements PdfParser {
  async parse(): Promise<DoclingParseResult> {
    return {
      text: 'full',
      chunks: [
        { chunk_id: 0, text: 'chunk zero', meta: {} },
        { chunk_id: 1, text: 'chunk one', meta: {} },
      ],
      tables: [],
      figures: [],
      metadata: { backend_used: 'v2', num_chunks: 2 },
    };
  }
}
class MockWriter implements EngramWriter {
  written: Engram[] = [];
  async writeEngram(engram: Engram): Promise<WriteResult> {
    this.written.push(engram);
    return { id: engram.id, patternSeparated: false, kuzuSynced: true };
  }
}
class MockZoteroClient implements ZoteroClient {
  async items(): Promise<ZoteroItemsResult> {
    return { items: [], libraryVersion: 0 };
  }
}

function buildOrchestrator() {
  const writer = new MockWriter();
  const orchestrator = new IngestOrchestrator({
    resolver: new MockResolver(),
    parser: new MockParser(),
    parseCache: new ParseCache(),
    writer,
  });
  return { orchestrator, writer };
}

const dirs: string[] = [];
function fakeZoteroDb(): string {
  const d = mkdtempSync(join(tmpdir(), 'cortex-manager-'));
  dirs.push(d);
  const p = join(d, 'zotero.sqlite');
  writeFileSync(p, 'fake');
  return p;
}
afterEach(() => {
  for (const d of dirs.splice(0)) {
    try { rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

describe('DaemonManager — construction + mode validation', () => {
  test('polling mode requires a poller config', () => {
    expect(() => new DaemonManager({ mode: 'polling', orchestrator: buildOrchestrator().orchestrator }))
      .toThrow(/requires a poller/);
  });

  test('watcher mode requires a watcher config', () => {
    expect(() => new DaemonManager({ mode: 'watcher', orchestrator: buildOrchestrator().orchestrator }))
      .toThrow(/requires a watcher/);
  });

  test('polling mode builds a poller and no watcher', () => {
    const m = new DaemonManager({
      mode: 'polling',
      orchestrator: buildOrchestrator().orchestrator,
      poller: { client: new MockZoteroClient() },
    });
    const s = m.getStatus();
    expect(s.poller).not.toBeNull();
    expect(s.watcher).toBeNull();
  });

  test('watcher mode builds a watcher and no poller', () => {
    const m = new DaemonManager({
      mode: 'watcher',
      orchestrator: buildOrchestrator().orchestrator,
      watcher: { dbPath: fakeZoteroDb() },
    });
    const s = m.getStatus();
    expect(s.watcher).not.toBeNull();
    expect(s.poller).toBeNull();
  });

  test('hybrid mode (default) builds both a watcher and a poller', () => {
    const m = new DaemonManager({
      orchestrator: buildOrchestrator().orchestrator,
      watcher: { dbPath: fakeZoteroDb() },
      poller: { client: new MockZoteroClient() },
    });
    expect(m.mode).toBe('hybrid');
    const s = m.getStatus();
    expect(s.watcher).not.toBeNull();
    expect(s.poller).not.toBeNull();
  });
});

describe('DaemonManager — lifecycle + processing', () => {
  test('start / stop toggles the running state', async () => {
    const m = new DaemonManager({
      mode: 'polling',
      orchestrator: buildOrchestrator().orchestrator,
      poller: { client: new MockZoteroClient(), pollIntervalSeconds: 60 },
    });
    expect(m.getStatus().running).toBe(false);
    await m.start();
    expect(m.getStatus().running).toBe(true);
    await m.stop();
    expect(m.getStatus().running).toBe(false);
  });

  test('a manually-enqueued job flows through the loop to engram writes', async () => {
    const { orchestrator, writer } = buildOrchestrator();
    const m = new DaemonManager({
      mode: 'polling',
      orchestrator,
      poller: { client: new MockZoteroClient(), pollIntervalSeconds: 60 },
    });
    await m.start();
    m.enqueue(['ITEM1']);
    for (let i = 0; i < 60 && writer.written.length === 0; i++) await Bun.sleep(20);
    await m.stop();
    expect(writer.written).toHaveLength(2); // 2 chunks → 2 engrams
    const s = m.getStatus();
    expect(s.totalJobsProcessed).toBe(1);
    expect(s.totalItemsProcessed).toBe(1);
  });

  test('getStatus reports queue + orchestrator + trigger status', async () => {
    const m = new DaemonManager({
      mode: 'polling',
      orchestrator: buildOrchestrator().orchestrator,
      poller: { client: new MockZoteroClient(), pollIntervalSeconds: 60 },
    });
    const s = m.getStatus();
    expect(s.mode).toBe('polling');
    expect(s.queue).toBeDefined();
    expect(s.orchestrator).toBeDefined();
    expect(typeof s.totalJobsProcessed).toBe('number');
  });
});
