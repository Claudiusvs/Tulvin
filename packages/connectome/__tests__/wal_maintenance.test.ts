/**
 * WAL maintenance (#112) — journal_size_limit, checkpoint helpers, the
 * periodic WalMaintainer, and its wiring into Storage + connectome_status.
 *
 * Runs against real temp-file SQLite DBs (WAL needs a file). No Ollama.
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SqliteAdapter, DEFAULT_WAL_SIZE_LIMIT_BYTES, parseByteLimit } from '../storage/sqlite';
import {
  WalMaintainer,
  walMaintenanceOptionsFromEnv,
  DEFAULT_WAL_TRUNCATE_BYTES,
  type WalLogFn,
} from '../storage/wal-maintenance';
import { Storage } from '../storage';
import type { EmbeddingAdapter } from '../storage/embedding';

let dir: string;
const opened: Array<{ close(): void }> = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'connectome-wal-'));
});
afterEach(() => {
  for (const o of opened.splice(0)) {
    try { o.close(); } catch { /* already closed */ }
  }
  rmSync(dir, { recursive: true, force: true });
});

function adapter(walSizeLimitBytes?: number): SqliteAdapter {
  const a = new SqliteAdapter({ path: join(dir, 'c.sqlite'), walSizeLimitBytes });
  opened.push(a);
  a.db.exec('CREATE TABLE IF NOT EXISTS blob_t (x TEXT)');
  return a;
}

/** Write ~`pages` 4 KiB pages in a single transaction. */
function bigWrite(a: SqliteAdapter, pages: number): void {
  const ins = a.db.prepare('INSERT INTO blob_t VALUES (?)');
  a.transaction(() => {
    for (let i = 0; i < pages; i++) ins.run('x'.repeat(3500));
  });
}

function recorder(): { log: WalLogFn; lines: Array<{ level: string; msg: string; fields: Record<string, unknown> }> } {
  const lines: Array<{ level: string; msg: string; fields: Record<string, unknown> }> = [];
  return { lines, log: (level, msg, fields) => lines.push({ level, msg, fields }) };
}

describe('SqliteAdapter WAL helpers', () => {
  test('journal_size_limit defaults to 256 MiB and honours config', () => {
    const a = adapter();
    const row = a.db.prepare('PRAGMA journal_size_limit').get() as { journal_size_limit: number };
    expect(row.journal_size_limit).toBe(DEFAULT_WAL_SIZE_LIMIT_BYTES);
    expect(a.walSizeLimitBytes).toBe(DEFAULT_WAL_SIZE_LIMIT_BYTES);

    const b = new SqliteAdapter({ path: join(dir, 'd.sqlite'), walSizeLimitBytes: 65536 });
    opened.push(b);
    const r2 = b.db.prepare('PRAGMA journal_size_limit').get() as { journal_size_limit: number };
    expect(r2.journal_size_limit).toBe(65536);
  });

  test('parseByteLimit rejects garbage instead of disabling the limit', () => {
    expect(parseByteLimit(undefined, 7)).toBe(7);
    expect(parseByteLimit('', 7)).toBe(7);
    expect(parseByteLimit('abc', 7)).toBe(7);
    expect(parseByteLimit('-5', 7)).toBe(7);
    expect(parseByteLimit('1.5', 7)).toBe(7);
    expect(parseByteLimit('-1', 7)).toBe(-1);
    expect(parseByteLimit('1048576', 7)).toBe(1048576);
  });

  test('journal_size_limit shrinks a bloated WAL when the log restarts', () => {
    const a = adapter(65536);
    a.db.exec('PRAGMA wal_autocheckpoint = 0'); // isolate: no auto checkpoint
    bigWrite(a, 600);
    expect(a.walFileBytes()).toBeGreaterThan(1_000_000);
    const cp = a.walCheckpoint('PASSIVE');
    expect(cp?.checkpointedFrames).toBe(cp?.logFrames);
    a.db.prepare('INSERT INTO blob_t VALUES (1)').run(); // next writer restarts the log
    expect(a.walFileBytes()).toBeLessThanOrEqual(65536);
  });

  test('walFileBytes / dbFileBytes are 0 for an in-memory DB', () => {
    const m = new SqliteAdapter({ path: ':memory:' });
    opened.push(m);
    expect(m.isFileBacked()).toBe(false);
    expect(m.walFileBytes()).toBe(0);
    expect(m.dbFileBytes()).toBe(0);
  });

  test('walCheckpoint restores busy_timeout after a bounded TRUNCATE', () => {
    const a = adapter();
    bigWrite(a, 10);
    const r = a.walCheckpoint('TRUNCATE', { busyTimeoutMs: 25 });
    expect(r?.mode).toBe('TRUNCATE');
    expect(r?.busy).toBe(0);
    expect(a.walFileBytes()).toBe(0);
    const bt = a.db.prepare('PRAGMA busy_timeout').get() as { timeout: number };
    expect(bt.timeout).toBe(5000);
  });

  test('walCheckpointTruncate keeps its legacy shape', () => {
    const a = adapter();
    bigWrite(a, 5);
    const r = a.walCheckpointTruncate();
    expect(r).not.toBeNull();
    expect(Object.keys(r!).sort()).toEqual(['busy', 'checkpointedFrames', 'logFrames']);
  });

  test('activityMarker changes on writes from this and other connections only', () => {
    const a = adapter();
    const m1 = a.activityMarker();
    expect(a.activityMarker()).toBe(m1);
    a.db.prepare('INSERT INTO blob_t VALUES (1)').run();
    const m2 = a.activityMarker();
    expect(m2).not.toBe(m1);
    const other = new Database(a.path);
    opened.push(other);
    other.prepare('INSERT INTO blob_t VALUES (2)').run();
    expect(a.activityMarker()).not.toBe(m2);
  });
});

describe('WalMaintainer', () => {
  test('truncates an oversized WAL only at a quiet moment', () => {
    const a = adapter(-1); // no journal_size_limit: the maintainer must do it
    bigWrite(a, 600);
    const before = a.walFileBytes();
    expect(before).toBeGreaterThan(1_000_000);
    const { log, lines } = recorder();
    const m = new WalMaintainer(a, { intervalMs: 0, truncateThresholdBytes: 65536, log });

    // First tick has no earlier marker → not provably quiet → deferred.
    const t1 = m.tick();
    expect(t1.passive).not.toBeNull();
    expect(t1.starved).toBe(false);
    expect(t1.truncate).toBeNull();
    expect(t1.truncateDeferred).toBe('not_quiet');

    // A write between ticks → still not quiet.
    a.db.prepare('INSERT INTO blob_t VALUES (1)').run();
    expect(m.tick().truncateDeferred).toBe('not_quiet');

    // No writes since the last tick → quiet → TRUNCATE.
    const t3 = m.tick();
    expect(t3.quiet).toBe(true);
    expect(t3.truncate?.busy).toBe(0);
    expect(t3.walBytesAfter).toBe(0);
    expect(lines.some((l) => l.msg === 'connectome.wal.truncate' && l.level === 'info')).toBe(true);
    // Data intact after the truncate.
    const n = (a.db.prepare('SELECT COUNT(*) AS n FROM blob_t').get() as { n: number }).n;
    expect(n).toBe(601);
  });

  test('leaves a small WAL alone', () => {
    const a = adapter(-1);
    bigWrite(a, 3);
    const m = new WalMaintainer(a, { intervalMs: 0, truncateThresholdBytes: 64 * 1024 * 1024, log: () => {} });
    m.tick();
    const t = m.tick();
    expect(t.truncate).toBeNull();
    expect(t.truncateDeferred).toBeUndefined();
  });

  test('detects a starved checkpoint and never blocks long on it', () => {
    const a = adapter(-1);
    a.db.exec('PRAGMA wal_autocheckpoint = 0');
    bigWrite(a, 50);
    // A second connection with a half-consumed iterator holds a snapshot.
    const reader = new Database(a.path);
    opened.push(reader);
    const held = reader.prepare('SELECT x FROM blob_t');
    const it = held.iterate();
    it.next();
    bigWrite(a, 50); // frames the reader's snapshot pins in the WAL

    const { log, lines } = recorder();
    const m = new WalMaintainer(a, {
      intervalMs: 0,
      truncateThresholdBytes: 1024,
      truncateBusyTimeoutMs: 20,
      maxDeferrals: 1,
      log,
    });
    const t1 = m.tick();
    expect(t1.starved).toBe(true);
    expect(t1.passive!.checkpointedFrames).toBeLessThan(t1.passive!.logFrames);
    expect(t1.truncateDeferred).toBe('starved');
    expect(lines.some((l) => l.msg === 'connectome.wal.checkpoint_starved' && l.level === 'warn')).toBe(true);

    // Overdue: TRUNCATE is attempted but gives up within its busy timeout.
    const started = performance.now();
    const t2 = m.tick();
    expect(performance.now() - started).toBeLessThan(1000);
    expect(t2.truncate?.busy).toBe(1);
    expect(m.status().starved_ticks).toBe(2);

    // Finalizing the statement releases the snapshot (closing the
    // connection alone does not while a statement is still live).
    held.finalize();
    const t3 = m.tick();
    expect(t3.starved).toBe(false);
  });

  test('skips while an explicit transaction is open', () => {
    const a = adapter();
    const m = new WalMaintainer(a, { intervalMs: 0, log: () => {} });
    a.begin();
    expect(m.tick().skipped).toBe('in_transaction');
    a.rollback();
    expect(m.tick().skipped).toBeUndefined();
  });

  test('start/stop manage an unref timer; interval 0 never starts', () => {
    const a = adapter();
    const off = new WalMaintainer(a, { intervalMs: 0, log: () => {} });
    off.start();
    expect(off.running).toBe(false);
    const on = new WalMaintainer(a, { intervalMs: 60_000, log: () => {} });
    on.start();
    expect(on.running).toBe(true);
    on.stop();
    expect(on.running).toBe(false);
  });

  test('env options: defaults, disable switch, bad values fall back', () => {
    const d = walMaintenanceOptionsFromEnv({});
    expect(d.enabled).toBe(true);
    expect(d.intervalMs).toBe(300_000);
    expect(d.truncateThresholdBytes).toBe(DEFAULT_WAL_TRUNCATE_BYTES);
    expect(walMaintenanceOptionsFromEnv({ CONNECTOME_WAL_MAINTENANCE: 'off' }).enabled).toBe(false);
    expect(walMaintenanceOptionsFromEnv({ CONNECTOME_WAL_CHECKPOINT_INTERVAL_MS: '0' }).enabled).toBe(false);
    const bad = walMaintenanceOptionsFromEnv({
      CONNECTOME_WAL_TRUNCATE_BYTES: 'lots',
      CONNECTOME_WAL_CHECKPOINT_INTERVAL_MS: '-3',
      CONNECTOME_WAL_TRUNCATE_BUSY_MS: 'x',
    });
    expect(bad.truncateThresholdBytes).toBe(DEFAULT_WAL_TRUNCATE_BYTES);
    expect(bad.intervalMs).toBe(300_000);
    expect(bad.truncateBusyTimeoutMs).toBe(50);
  });
});

describe('Storage wiring', () => {
  const fakeEmbedding = {
    model: 'fake',
    embed: async () => new Float32Array(1024),
    embedBatch: async (xs: string[]) => xs.map(() => new Float32Array(1024)),
  } as unknown as EmbeddingAdapter;

  test('file-backed Storage runs a maintainer and reports WAL status', async () => {
    const s = new Storage({
      sqlite: { path: join(dir, 's.sqlite') },
      kuzu: { path: ':memory:' },
      embeddingAdapterOverride: fakeEmbedding,
      walMaintenance: { intervalMs: 60_000, log: () => {} },
    });
    expect(s.walMaintainer?.running).toBe(true);
    const st = s.walStatus();
    expect(typeof st.wal_bytes).toBe('number');
    expect(st.db_bytes as number).toBeGreaterThan(0);
    expect(st.wal_size_limit_bytes).toBe(DEFAULT_WAL_SIZE_LIMIT_BYTES);
    expect((st.maintenance as { running: boolean }).running).toBe(true);
    await s.close();
    expect(s.walMaintainer?.running).toBe(false);
  });

  test('in-memory Storage and walMaintenance:false run no maintainer', async () => {
    const mem = new Storage({ kuzu: { path: ':memory:' }, embeddingAdapterOverride: fakeEmbedding });
    expect(mem.walMaintainer).toBeNull();
    expect(mem.walStatus().maintenance).toBeNull();
    await mem.close();
    const off = new Storage({
      sqlite: { path: join(dir, 'o.sqlite') },
      kuzu: { path: ':memory:' },
      embeddingAdapterOverride: fakeEmbedding,
      walMaintenance: false,
    });
    expect(off.walMaintainer).toBeNull();
    await off.close();
  });
});

describe('snapshot hygiene guard', () => {
  // A partially-consumed `.iterate()` keeps its read snapshot open — even
  // after `break` under bun:sqlite — and pins every later WAL frame, so a
  // checkpoint can never finish. Materialise with .all()/.get() or page with
  // LIMIT/OFFSET instead. (.get/.all/.values release the snapshot at once.)
  test('no .iterate() over SQLite in Connectome sources', () => {
    const root = resolve(import.meta.dir, '..');
    const offenders: string[] = [];
    const walk = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === '__tests__') continue;
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.ts') && /\.iterate\(/.test(readFileSync(p, 'utf8'))) offenders.push(p);
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
    expect(statSync(root).isDirectory()).toBe(true);
  });
});
