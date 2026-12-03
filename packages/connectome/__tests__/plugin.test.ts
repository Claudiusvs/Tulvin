/**
 * Connectome plugin API tests.
 *
 * Run with: bun test packages/connectome/__tests__/plugin.test.ts
 *
 * Verifies the three plugin seams:
 *   - SourceRegistry  — register / has / get / list / duplicate-rejects
 *   - loadPlugins     — collects sources + tool providers; failure isolation
 *   - EngramWriter    — interface conformance (mock + Storage)
 *   - Storage source validation — registered source accepted, unknown rejected,
 *     no-source writes unaffected
 */

import { describe, expect, test, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SourceRegistry,
  BUILTIN_SOURCES,
  loadPlugins,
  type ConnectomePlugin,
  type EngramWriter,
  type ToolProvider,
} from '../plugin';
import { Storage, type WriteResult, type WriteEngramOptions } from '../storage';
import { createBaseEngram, type Engram, type SemanticEngram, type SourceProvenance } from '../types';

const SOURCE: SourceProvenance = { kind: 'agent', ref: 'plugin-test', time: Date.now(), method: 'bun-test' };

function makeSemantic(subject: string, sourceTag?: string): SemanticEngram {
  const base = createBaseEngram('semantic', SOURCE);
  return {
    ...base,
    type: 'semantic',
    metadata: sourceTag ? { ...(base.metadata ?? {}), source: sourceTag } : base.metadata,
    content: {
      subtype: 'general',
      subject,
      predicate: 'is',
      object: 'a test fact',
      valid_from: Date.now(),
      assertion_confidence: 1,
      sources: ['plugin-test'],
    },
  };
}

const tmpDirs: string[] = [];
function freshKuzuDir(): string {
  // Kuzu rejects an existing directory as its DB path — it must create the
  // path itself. Return a not-yet-existing sub-path inside a temp dir.
  const base = mkdtempSync(join(tmpdir(), 'connectome-plugin-test-'));
  tmpDirs.push(base);
  return join(base, 'kuzu-db');
}
afterAll(() => {
  for (const d of tmpDirs) {
    try { rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

// ─── Seam 3: SourceRegistry ──────────────────────────────────────────────────

describe('SourceRegistry', () => {
  test('seeds the built-in sources', () => {
    const r = new SourceRegistry();
    for (const s of BUILTIN_SOURCES) {
      expect(r.has(s.id)).toBe(true);
    }
    expect(r.has('papers')).toBe(false);
  });

  test('register + has + get', () => {
    const r = new SourceRegistry();
    r.register({ id: 'papers', label: 'Papers', facets: ['primary', 'annotations'] });
    expect(r.has('papers')).toBe(true);
    expect(r.get('papers')?.facets).toEqual(['primary', 'annotations']);
  });

  test('get returns a defensive copy (facets cannot be mutated through it)', () => {
    const r = new SourceRegistry();
    r.register({ id: 'papers', facets: ['primary'] });
    r.get('papers')!.facets.push('mutated');
    expect(r.get('papers')?.facets).toEqual(['primary']);
  });

  test('list returns all sources', () => {
    const r = new SourceRegistry();
    r.register({ id: 'papers', facets: [] });
    expect(r.list().map((s) => s.id).sort()).toEqual(
      [...BUILTIN_SOURCES.map((s) => s.id), 'papers'].sort(),
    );
  });

  test('duplicate registration throws', () => {
    const r = new SourceRegistry();
    expect(() => r.register({ id: 'vault', facets: [] })).toThrow(/already registered/);
  });

  test('can be seeded empty', () => {
    const r = new SourceRegistry([]);
    expect(r.list()).toEqual([]);
  });
});

// ─── The plugin loader (lifecycle + failure isolation) ───────────────────────

describe('loadPlugins', () => {
  test('registers a plugin’s sources and collects its tool provider', () => {
    const registry = new SourceRegistry();
    let toolCalls = 0;
    const provider: ToolProvider = () => { toolCalls++; };
    const papers: ConnectomePlugin = {
      name: 'papers',
      sources: [{ id: 'papers', facets: ['primary'] }],
      toolProvider: provider,
    };
    const providers = loadPlugins([papers], registry);
    expect(registry.has('papers')).toBe(true);
    expect(providers).toHaveLength(1);
    // the collected provider is the one we supplied
    providers[0](undefined as never, undefined as never);
    expect(toolCalls).toBe(1);
  });

  test('isolates a failing plugin — others still load', () => {
    const registry = new SourceRegistry();
    const logged: string[] = [];
    const bad: ConnectomePlugin = {
      name: 'bad',
      // duplicate of a built-in source → register() throws during load
      sources: [{ id: 'vault', facets: [] }],
    };
    const good: ConnectomePlugin = {
      name: 'good',
      sources: [{ id: 'papers', facets: [] }],
      toolProvider: () => {},
    };
    const providers = loadPlugins([bad, good], registry, (m) => logged.push(m));
    // bad was skipped, good loaded
    expect(registry.has('papers')).toBe(true);
    expect(providers).toHaveLength(1);
    expect(logged.some((l) => l.includes('bad'))).toBe(true);
  });

  test('a plugin with neither sources nor a tool provider is a no-op', () => {
    const registry = new SourceRegistry();
    const providers = loadPlugins([{ name: 'empty' }], registry);
    expect(providers).toEqual([]);
  });
});

// ─── Seam 1: EngramWriter interface conformance ──────────────────────────────

describe('EngramWriter', () => {
  test('a mock writer satisfies the interface', async () => {
    const written: Engram[] = [];
    const mock: EngramWriter = {
      async writeEngram(engram: Engram, _options?: WriteEngramOptions): Promise<WriteResult> {
        written.push(engram);
        return { id: engram.id, patternSeparated: false, kuzuSynced: true };
      },
    };
    const e = makeSemantic('mock-writer-fact');
    const result = await mock.writeEngram(e);
    expect(result.id).toBe(e.id);
    expect(written).toHaveLength(1);
  });

  test('Storage is assignable to EngramWriter', () => {
    const storage = new Storage({ sqlite: { path: ':memory:' }, kuzu: { path: freshKuzuDir() } });
    const asWriter: EngramWriter = storage; // compile-time conformance
    expect(typeof asWriter.writeEngram).toBe('function');
  });
});

// ─── Storage source-registry validation ──────────────────────────────────────

describe('Storage source validation', () => {
  function makeStorage(): Storage {
    const registry = new SourceRegistry();
    registry.register({ id: 'papers', facets: ['primary', 'annotations'] });
    const storage = new Storage({
      sqlite: { path: ':memory:' },
      kuzu: { path: freshKuzuDir() },
      sourceRegistry: registry,
    });
    storage.init();
    return storage;
  }

  test('accepts an engram whose source is registered', async () => {
    const storage = makeStorage();
    const result = await storage.writeEngram(makeSemantic('registered-fact', 'papers'), {
      skipEmbedding: true,
    });
    expect(result.id).toBeTruthy();
    await storage.close();
  });

  test('rejects an engram whose source is not registered', async () => {
    const storage = makeStorage();
    await expect(
      storage.writeEngram(makeSemantic('orphan-fact', 'not-a-real-source'), { skipEmbedding: true }),
    ).rejects.toThrow(/unknown source "not-a-real-source"/);
    await storage.close();
  });

  test('engrams with no declared source are unaffected', async () => {
    const storage = makeStorage();
    const result = await storage.writeEngram(makeSemantic('sourceless-fact'), { skipEmbedding: true });
    expect(result.id).toBeTruthy();
    await storage.close();
  });

  test('with no registry configured, source validation is skipped', async () => {
    const storage = new Storage({ sqlite: { path: ':memory:' }, kuzu: { path: freshKuzuDir() } });
    storage.init();
    // an arbitrary source tag is fine when no registry is configured
    const result = await storage.writeEngram(makeSemantic('anything', 'whatever-source'), {
      skipEmbedding: true,
    });
    expect(result.id).toBeTruthy();
    await storage.close();
  });
});
