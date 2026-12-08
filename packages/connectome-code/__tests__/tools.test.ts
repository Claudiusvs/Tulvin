/**
 * Configuration, the write tools (code_ingest_changed, the cross-link
 * backfill) and their helpers, run against a real in-memory Connectome with
 * a mock embedding adapter and a mock MCP server. No network, no Ollama.
 *
 * Run: bun test packages/connectome-code/__tests__/tools.test.ts
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome, createBaseEngram } from '@connectome';
import type { Engram, SourceProvenance } from '@connectome';
import type { EmbeddingAdapter } from '@connectome/storage/embedding';
import { CODE_GRAPH_SCHEMA, createCodeToolProvider } from '../index';
import { codeGraphConfigFromEnv, isInside, parseCodeRepos, resolveRepo, type CodeGraphConfig } from '../config';
import { isIngestable } from '../tools/code-ingest-tool';
import {
  chunkArray,
  progressPct,
  readThrottleMs,
  runCrosslinkBackfill,
  timing,
  type CrosslinkTaskState,
} from '../tools/code-crosslink-backfill';
import { queryRows } from '../kuzu-rows';

// ─── Pure helpers ────────────────────────────────────────────────────────────

describe('parseCodeRepos', () => {
  test('bare paths take the folder name as id; id=path sets it', () => {
    expect(parseCodeRepos('/srv/app, lib=/srv/shared/lib')).toEqual([
      { id: 'app', root: '/srv/app' },
      { id: 'lib', root: '/srv/shared/lib' },
    ]);
  });

  test('empty or missing spec → no repos', () => {
    expect(parseCodeRepos(undefined)).toEqual([]);
    expect(parseCodeRepos(' , ')).toEqual([]);
  });

  test('a duplicate id is a configuration error', () => {
    expect(() => parseCodeRepos('/a/app,/b/app')).toThrow('listed twice');
  });
});

describe('codeGraphConfigFromEnv', () => {
  test('defaults: no repos, all supported languages, cross-link off', () => {
    const c = codeGraphConfigFromEnv({});
    expect(c.repos).toEqual([]);
    expect(c.langs).toEqual(['ts', 'tsx', 'js', 'py', 'r', 'qmd', 'rmd']);
    expect(c.crossLink).toBe(false);
  });

  test('reads repos, normalises languages, and needs exactly "on" for cross-link', () => {
    const c = codeGraphConfigFromEnv({
      CONNECTOME_CODE_REPOS: 'web=/srv/web',
      CONNECTOME_CODE_LANGS: '.TS, py',
      CONNECTOME_CODE_CROSS_LINK: 'on',
    });
    expect(c.repos).toEqual([{ id: 'web', root: '/srv/web' }]);
    expect(c.langs).toEqual(['ts', 'py']);
    expect(c.crossLink).toBe(true);
    expect(codeGraphConfigFromEnv({ CONNECTOME_CODE_CROSS_LINK: 'true' }).crossLink).toBe(false);
  });
});

describe('resolveRepo', () => {
  const repos = [{ id: 'a', root: '/srv/a' }, { id: 'b', root: '/srv/b' }];

  test('by id or by root', () => {
    expect(resolveRepo(repos, { repo_id: 'b' })).toEqual(repos[1]);
    expect(resolveRepo(repos, { repo_root: '/srv/a/' })).toEqual(repos[0]);
  });

  test('a single configured repo is the default', () => {
    expect(resolveRepo([repos[0]], {})).toEqual(repos[0]);
  });

  test('unknown, ambiguous, mismatched or unconfigured → error', () => {
    expect(resolveRepo(repos, { repo_id: 'zzz' })).toHaveProperty('error');
    expect(resolveRepo(repos, {})).toHaveProperty('error');
    expect(resolveRepo(repos, { repo_root: '/etc' })).toHaveProperty('error');
    expect(resolveRepo(repos, { repo_id: 'a', repo_root: '/srv/b' })).toHaveProperty('error');
    expect(resolveRepo([], { repo_id: 'a' })).toHaveProperty('error');
  });
});

describe('isInside', () => {
  test('relative and absolute paths inside the root pass; escapes do not', () => {
    expect(isInside('/srv/a', 'src/x.ts')).toBe(true);
    expect(isInside('/srv/a', '/srv/a/src/x.ts')).toBe(true);
    expect(isInside('/srv/a', '../b/x.ts')).toBe(false);
    expect(isInside('/srv/a', '/srv/ab/x.ts')).toBe(false);
    expect(isInside('/srv/a', '/etc/passwd')).toBe(false);
  });
});

describe('isIngestable', () => {
  test('code extensions pass, case-insensitively', () => {
    for (const f of ['src/a.ts', 'b.tsx', 'c.js', 'd.py', 'e.R', 'f.r', 'g.qmd', 'h.Rmd', '/x/.hidden.ts']) {
      expect(isIngestable(f)).toBe(true);
    }
  });

  test('non-code files and extension-less files do not', () => {
    for (const f of ['README.md', 'package.json', 'data.csv', '.env', 'Makefile', 'my.ts.project/README.md']) {
      expect(isIngestable(f)).toBe(false);
    }
  });

  test('respects a narrowed language list', () => {
    expect(isIngestable('a.py', ['ts'])).toBe(false);
    expect(isIngestable('a.ts', ['ts'])).toBe(true);
  });
});

describe('cross-link backfill helpers', () => {
  let saved: Record<string, string | undefined>;
  beforeEach(() => {
    saved = {
      c: process.env.CONNECTOME_CROSSLINK_THROTTLE_MS,
      e: process.env.CONNECTOME_ENRICH_THROTTLE_MS,
    };
    delete process.env.CONNECTOME_CROSSLINK_THROTTLE_MS;
    delete process.env.CONNECTOME_ENRICH_THROTTLE_MS;
  });
  afterEach(() => {
    for (const [k, name] of [['c', 'CONNECTOME_CROSSLINK_THROTTLE_MS'], ['e', 'CONNECTOME_ENRICH_THROTTLE_MS']] as const) {
      if (saved[k] === undefined) delete process.env[name];
      else process.env[name] = saved[k];
    }
  });

  test('readThrottleMs: crosslink var, then enrich var, then 200', () => {
    expect(readThrottleMs()).toBe(200);
    process.env.CONNECTOME_ENRICH_THROTTLE_MS = '50';
    expect(readThrottleMs()).toBe(50);
    process.env.CONNECTOME_CROSSLINK_THROTTLE_MS = '0';
    expect(readThrottleMs()).toBe(0);
    process.env.CONNECTOME_CROSSLINK_THROTTLE_MS = 'fast';
    expect(readThrottleMs()).toBe(50);
  });

  test('chunkArray keeps every element and rejects size 0', () => {
    expect(chunkArray([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([[1, 2, 3], [4, 5, 6], [7]]);
    expect(chunkArray([], 25)).toEqual([]);
    expect(() => chunkArray([1], 0)).toThrow(RangeError);
  });

  test('progressPct rounds and guards against 0/0', () => {
    expect(progressPct(1, 3)).toBe(33);
    expect(progressPct(2, 3)).toBe(67);
    expect(progressPct(0, 0)).toBe(0);
  });

  test('timing: elapsed runs to now while running, freezes when done, never negative', () => {
    const start = '2020-01-01T00:00:00.000Z';
    const t0 = Date.parse(start);
    expect(timing(start, null, t0 + 1500).elapsed_ms).toBe(1500);
    expect(timing(start, '2020-01-01T00:00:02.000Z', t0 + 9999).elapsed_ms).toBe(2000);
    expect(timing(start, null, t0 - 10).elapsed_ms).toBe(0);
    expect(timing(start, null, t0).now).toBe(start);
  });
});

// ─── Tools against a real Connectome ─────────────────────────────────────────

const PROV: SourceProvenance = { kind: 'document', ref: 'test', time: Date.now(), method: 'test' };

class MockEmbedding implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock';
  async embed(): Promise<Float32Array> { return new Float32Array(1024).fill(0.01); }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return texts.map(() => new Float32Array(1024).fill(0.01));
  }
}

/** Captures registered tool handlers so tests can call them directly. */
class MockMcpServer {
  handlers = new Map<string, (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>>();
  registerTool(name: string, _spec: unknown, handler: (args: Record<string, unknown>) => Promise<any>): void {
    this.handlers.set(name, handler);
  }
  async call(name: string, args: Record<string, unknown> = {}): Promise<any> {
    const handler = this.handlers.get(name);
    if (!handler) throw new Error(`tool not registered: ${name}`);
    return JSON.parse((await handler(args)).content[0].text);
  }
}

function fact(id: string, subject: string): Engram {
  return {
    ...createBaseEngram('semantic', PROV, { id, metadata: { source: 'vault' } }),
    type: 'semantic',
    content: {
      subtype: 'general',
      subject,
      predicate: 'is explained by',
      object: 'a design note',
      valid_from: 0,
      assertion_confidence: 0.9,
      sources: [id],
    },
  };
}

let dir: string;
let repoRoot: string;
let connectome: Connectome;
let server: MockMcpServer;
let config: CodeGraphConfig;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cc-tools-test-'));
  repoRoot = join(dir, 'demo');
  mkdirSync(join(repoRoot, 'src'), { recursive: true });
  writeFileSync(join(repoRoot, 'src', 'math.ts'), 'export function addNumbers(a: number, b: number): number {\n  return a + b;\n}\n');
  writeFileSync(join(repoRoot, 'src', 'main.ts'), "import { addNumbers } from './math';\nexport function runDemo(): number {\n  return addNumbers(1, 2);\n}\n");
  writeFileSync(join(repoRoot, 'README.md'), '# demo\n');

  connectome = new Connectome({
    sqlite: { path: ':memory:' },
    kuzu: { path: join(dir, 'kuzu') },
    embeddingAdapterOverride: new MockEmbedding(),
    embeddingMode: 'lazy',
  });
  connectome.init();
  connectome.storage.kuzu.applySchema(CODE_GRAPH_SCHEMA);
  await connectome.storage.writeEngram(fact('fact-add', 'addNumbers'));

  config = { repos: [{ id: 'demo', root: repoRoot }], langs: ['ts'], crossLink: false };
  server = new MockMcpServer();
  const provider = createCodeToolProvider(config);
  provider(server as unknown as Parameters<typeof provider>[0], connectome);
});

afterAll(async () => {
  await connectome.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('code tool provider', () => {
  test('registers the read and write tools', () => {
    for (const name of [
      'code_search', 'code_neighbors', 'code_path', 'code_explain', 'code_ingest_changed',
      'code_crosslink_backfill_async_start', 'code_crosslink_backfill_async_status',
      'code_crosslink_backfill_async_results',
    ]) {
      expect(server.handlers.has(name)).toBe(true);
    }
  });

  test('code_ingest_changed ingests code files and skips the rest', async () => {
    const out = await server.call('code_ingest_changed', {
      changed_files: ['src/math.ts', join(repoRoot, 'src', 'main.ts'), 'README.md'],
    });
    expect(out.ok).toBe(true);
    expect(out.repo_id).toBe('demo');
    expect(out.filtered_file_count).toBe(2);
    expect(out.ingest.files).toBe(2);
    expect(out.ingest.symbols).toBeGreaterThanOrEqual(2);
    expect(out.cross_link).toBeNull();

    const found = await server.call('code_search', { query: 'addNumbers', repo_id: 'demo' });
    expect(found.results.map((r: { name: string }) => r.name)).toContain('addNumbers');
  });

  test('code_ingest_changed refuses an unconfigured repo', async () => {
    const out = await server.call('code_ingest_changed', { changed_files: ['x.ts'], repo_root: '/etc' });
    expect(out.ok).toBe(false);
    expect(out.error).toContain('CONNECTOME_CODE_REPOS');
  });

  test('code_ingest_changed never reads files outside the repo', async () => {
    const outsider = join(dir, 'outside.ts');
    writeFileSync(outsider, 'export function secretThing() {}\n');
    const out = await server.call('code_ingest_changed', { changed_files: [outsider, '../outside.ts'] });
    expect(out.filtered_file_count).toBe(0);
    expect(out.rejected_outside_repo).toEqual([outsider, '../outside.ts']);
    const found = await server.call('code_search', { query: 'secretThing' });
    expect(found.total).toBe(0);
  });

  test('code_search escapes quotes and backslashes in the query', async () => {
    const out = await server.call('code_search', { query: "x\\' OR 1=1 //" });
    expect(out.error).toBeUndefined();
    expect(out.total).toBe(0);
  });

  test('backfill start needs a configured repo id', async () => {
    const out = await server.call('code_crosslink_backfill_async_start', { repo_id: 'nope' });
    expect(out.error).toContain('not in CONNECTOME_CODE_REPOS');
  });

  test('status / results of an unknown task are clean errors', async () => {
    expect((await server.call('code_crosslink_backfill_async_status', { task_id: 'x' })).error).toBe('task not found');
    expect((await server.call('code_crosslink_backfill_async_results', { task_id: 'x' })).error).toBe('task not found');
  });
});

describe('runCrosslinkBackfill', () => {
  function freshTask(): CrosslinkTaskState {
    return {
      taskId: 't', status: 'running', repoId: 'demo', symbolsTotal: 0, symbolsProcessed: 0,
      edgesWritten: 0, mergesSkipped: 0, chunkSize: 1, throttleMs: 0, errors: [],
      startedAt: new Date().toISOString(), completedAt: null, errorMessage: null,
    };
  }

  test('writes an edge for an engram in the graph and counts a missing one as skipped', async () => {
    const task = freshTask();
    // Every symbol "recalls" one real engram and one that has no graph node.
    const retriever = {
      retrieve: async () => [
        { engram: { id: 'fact-add' }, score: 0.9 },
        { engram: { id: 'not-in-graph' }, score: 0.5 },
      ],
    };
    await runCrosslinkBackfill(connectome.storage.kuzu.conn, task, retriever, 2, 'semantically-related');

    expect(task.status).toBe('completed');
    expect(task.symbolsTotal).toBeGreaterThanOrEqual(2);
    expect(task.symbolsProcessed).toBe(task.symbolsTotal);
    expect(task.edgesWritten).toBe(task.symbolsTotal);
    expect(task.mergesSkipped).toBe(task.symbolsTotal);

    const explained = await server.call('code_explain', {
      symbol_id: queryRows(connectome.storage.kuzu.conn, "MATCH (s:CodeSymbol {name: 'addNumbers'}) RETURN s.id AS id")[0].id,
    });
    expect(explained.engrams.map((e: { id: string }) => e.id)).toContain('fact-add');
  });

  test('is idempotent: a second run adds no duplicate edges', async () => {
    const before = queryRows(connectome.storage.kuzu.conn, 'MATCH ()-[r:SYMBOL_RELATES_TO]->() RETURN count(r) AS n')[0].n;
    const retriever = { retrieve: async () => [{ engram: { id: 'fact-add' }, score: 0.9 }] };
    await runCrosslinkBackfill(connectome.storage.kuzu.conn, freshTask(), retriever, 1, 'semantically-related');
    const after = queryRows(connectome.storage.kuzu.conn, 'MATCH ()-[r:SYMBOL_RELATES_TO]->() RETURN count(r) AS n')[0].n;
    expect(after).toBe(before);
  });

  test('a failing recall skips the symbol and records the error', async () => {
    const task = freshTask();
    const retriever = { retrieve: async () => { throw new Error('embedding service down'); } };
    await runCrosslinkBackfill(connectome.storage.kuzu.conn, task, retriever, 1, 'semantically-related');
    expect(task.status).toBe('completed');
    expect(task.errors.length).toBe(task.symbolsTotal);
    expect(task.errors[0].error).toContain('embedding service down');
  });
});
