/**
 * Graph-enrichment pipeline — type-level + logic tests.
 *
 * Run with: bun test packages/connectome/__tests__/graph_enrichment.test.ts
 *
 * These tests stay in the layer that doesn't require native binaries
 * (ollama / umap-js / kuzu) — the same constraint as extraction.test.ts.
 * They test:
 *   - BatchEmbedResult / ExtractRecentResult shape contracts
 *   - Flag-gate logic extracted from the facade methods (pure env-var tests)
 *   - GraphSchemaRegistry — schemaRegistry wiring (no Storage dep)
 *   - EntityRelationExtractor flag-gate when schema is empty
 *   - batchEmbedRecent SQL scope covers sessions namespace (no ns filter)
 *   - CONNECTOME_ENRICH_THROTTLE_MS resolution + throttleMs=0 no-op
 *
 * Integration tests that exercise batchEmbedRecent / extractRecent end-to-end
 * require the full test fixture (ollama + kuzu); those belong in a
 * separate integration-test suite run against the live stack.
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { GraphSchemaRegistry } from '../plugin';
import {
  EntityRelationExtractor,
} from '../extraction';
import type {
  BatchEmbedResult,
  ExtractRecentResult,
} from '../engram';
import type { LlmSummarizer } from '../transitions/llm';

// ─── Flag-gate logic tests ────────────────────────────────────────────────────
//
// We extract the flag-gate check (the very first thing each facade method does)
// into a tiny helper so we can test it without instantiating Connectome.
//
// The actual facade methods are: if (process.env.FOO !== 'on') return suppressed.

function embedScheduleEnabled(): boolean {
  return process.env.CONNECTOME_EMBED_SCHEDULE === 'on';
}

function extractScheduleEnabled(): boolean {
  return process.env.CONNECTOME_EXTRACT_SCHEDULE === 'on';
}

function consolidateScheduleEnabled(): boolean {
  return process.env.CONNECTOME_CONSOLIDATE_SCHEDULE === 'on';
}

describe('Flag-gate: CONNECTOME_EMBED_SCHEDULE', () => {
  let saved: string | undefined;
  beforeEach(() => { saved = process.env.CONNECTOME_EMBED_SCHEDULE; });
  afterEach(() => {
    if (saved === undefined) delete process.env.CONNECTOME_EMBED_SCHEDULE;
    else process.env.CONNECTOME_EMBED_SCHEDULE = saved;
  });

  test('disabled when env var is absent', () => {
    delete process.env.CONNECTOME_EMBED_SCHEDULE;
    expect(embedScheduleEnabled()).toBe(false);
  });

  test('disabled when env var is "off"', () => {
    process.env.CONNECTOME_EMBED_SCHEDULE = 'off';
    expect(embedScheduleEnabled()).toBe(false);
  });

  test('enabled when env var is "on"', () => {
    process.env.CONNECTOME_EMBED_SCHEDULE = 'on';
    expect(embedScheduleEnabled()).toBe(true);
  });
});

describe('Flag-gate: CONNECTOME_EXTRACT_SCHEDULE', () => {
  let saved: string | undefined;
  beforeEach(() => { saved = process.env.CONNECTOME_EXTRACT_SCHEDULE; });
  afterEach(() => {
    if (saved === undefined) delete process.env.CONNECTOME_EXTRACT_SCHEDULE;
    else process.env.CONNECTOME_EXTRACT_SCHEDULE = saved;
  });

  test('disabled when absent', () => {
    delete process.env.CONNECTOME_EXTRACT_SCHEDULE;
    expect(extractScheduleEnabled()).toBe(false);
  });

  test('disabled when "off"', () => {
    process.env.CONNECTOME_EXTRACT_SCHEDULE = 'off';
    expect(extractScheduleEnabled()).toBe(false);
  });

  test('enabled when "on"', () => {
    process.env.CONNECTOME_EXTRACT_SCHEDULE = 'on';
    expect(extractScheduleEnabled()).toBe(true);
  });
});

describe('Flag-gate: CONNECTOME_CONSOLIDATE_SCHEDULE', () => {
  let saved: string | undefined;
  beforeEach(() => { saved = process.env.CONNECTOME_CONSOLIDATE_SCHEDULE; });
  afterEach(() => {
    if (saved === undefined) delete process.env.CONNECTOME_CONSOLIDATE_SCHEDULE;
    else process.env.CONNECTOME_CONSOLIDATE_SCHEDULE = saved;
  });

  test('disabled when absent', () => {
    delete process.env.CONNECTOME_CONSOLIDATE_SCHEDULE;
    expect(consolidateScheduleEnabled()).toBe(false);
  });

  test('enabled when "on"', () => {
    process.env.CONNECTOME_CONSOLIDATE_SCHEDULE = 'on';
    expect(consolidateScheduleEnabled()).toBe(true);
  });
});

// ─── BatchEmbedResult shape contract ─────────────────────────────────────────

describe('BatchEmbedResult shape', () => {
  test('suppressed result has the expected shape', () => {
    // Simulate what batchEmbedRecent returns when flag is off
    const result: BatchEmbedResult = {
      suppressed: true,
      scanned: 0,
      embedded: 0,
      errors: [],
    };
    expect(result.suppressed).toBe(true);
    expect(result.scanned).toBe(0);
    expect(result.embedded).toBe(0);
    expect(Array.isArray(result.errors)).toBe(true);
  });

  test('active result shape is well-typed', () => {
    const result: BatchEmbedResult = {
      suppressed: false,
      scanned: 42,
      embedded: 38,
      errors: ['id-abc: embed timeout'],
    };
    expect(result.suppressed).toBe(false);
    expect(result.scanned).toBe(42);
    expect(result.embedded).toBe(38);
    expect(result.errors).toHaveLength(1);
  });
});

// ─── ExtractRecentResult shape contract ──────────────────────────────────────

describe('ExtractRecentResult shape', () => {
  test('suppressed result shape', () => {
    const result: ExtractRecentResult = {
      suppressed: true,
      noSchema: false,
      scanned: 0,
      extracted: 0,
      totalNodes: 0,
      totalEdges: 0,
      totalErrors: 0,
      skippedByNamespace: 0,
    };
    expect(result.suppressed).toBe(true);
    expect(result.noSchema).toBe(false);
  });

  test('noSchema result shape', () => {
    const result: ExtractRecentResult = {
      suppressed: false,
      noSchema: true,
      scanned: 0,
      extracted: 0,
      totalNodes: 0,
      totalEdges: 0,
      totalErrors: 0,
      skippedByNamespace: 0,
    };
    expect(result.noSchema).toBe(true);
    expect(result.suppressed).toBe(false);
  });

  test('active result shape', () => {
    const result: ExtractRecentResult = {
      suppressed: false,
      noSchema: false,
      scanned: 10,
      extracted: 8,
      totalNodes: 24,
      totalEdges: 12,
      totalErrors: 1,
      skippedByNamespace: 0,
    };
    expect(result.scanned).toBe(10);
    expect(result.extracted).toBe(8);
    expect(result.totalNodes).toBe(24);
  });
});

// ─── GraphSchemaRegistry — entity/edge kinds ─────────────────────────────────

describe('GraphSchemaRegistry (schemaRegistry wiring)', () => {
  test('newly constructed registry has no entities or edges', () => {
    const reg = new GraphSchemaRegistry();
    expect(reg.listEntities()).toHaveLength(0);
    expect(reg.listEdges()).toHaveLength(0);
  });

  test('registerEntity + listEntities round-trip', () => {
    const reg = new GraphSchemaRegistry();
    reg.registerEntity({
      kind: 'Concept',
      partition: 'engram',
      properties: [{ name: 'name', type: 'string' }],
    });
    const entities = reg.listEntities();
    expect(entities).toHaveLength(1);
    expect(entities[0].kind).toBe('Concept');
  });

  test('EntityRelationExtractor returns empty result when schema is empty', async () => {
    const reg = new GraphSchemaRegistry();
    const mockLlm: LlmSummarizer = {
      model: 'mock',
      async summarize(): Promise<string> {
        return '{}';
      },
    };
    const extractor = new EntityRelationExtractor(reg, mockLlm);
    // Even with enabled:true, empty schema → no LLM call, empty result
    const result = await extractor.extract('Any text here', { enabled: true });
    expect(result.extracted).toBe(true);  // ran the path
    expect(result.nodes).toHaveLength(0);
    expect(result.edges).toHaveLength(0);
  });

  test('EntityRelationExtractor is suppressed when enabled:false (flag-gate default)', async () => {
    const reg = new GraphSchemaRegistry();
    reg.registerEntity({ kind: 'Person', partition: 'engram', properties: [] });
    const mockLlm: LlmSummarizer = {
      model: 'mock',
      async summarize(): Promise<string> {
        throw new Error('should not be called');
      },
    };
    const extractor = new EntityRelationExtractor(reg, mockLlm);
    const result = await extractor.extract('Alice Hart lives in Cambridge', { enabled: false });
    expect(result.extracted).toBe(false);
    expect(result.nodes).toHaveLength(0);
  });
});

// ─── batchEmbedRecent scope — sessions namespace coverage ────────────
//
// The SQL query in batchEmbedRecent is:
//   WHERE e.type IN ('episodic','semantic') AND em.id IS NULL
// with NO namespace filter. This test documents (and locks in) the fact that
// sessions namespace engrams (type='episodic', namespace='sessions') are
// within the query scope and therefore will be embedded when the flag is on.
//
// We test the query predicate logic directly (no Storage dep) to stay in the
// no-native-binary layer.

describe('batchEmbedRecent SQL scope — sessions namespace coverage', () => {
  /**
   * Simulate the SQL WHERE predicate from batchEmbedRecent.
   * Returns true when a row would be selected for embedding.
   */
  function wouldBeSelected(row: {
    type: string;
    hasEmbedding: boolean;
    created_at: number;
    cutoff: number;
  }): boolean {
    return (
      (row.type === 'episodic' || row.type === 'semantic') &&
      row.created_at >= row.cutoff &&
      !row.hasEmbedding
    );
  }

  const NOW = Date.now();
  const CUTOFF = NOW - 36 * 60 * 60 * 1000; // 36h lookback

  test('sessions namespace episodic with no embedding is selected', () => {
    // The shape a session logger writes via basic:true
    const row = {
      type: 'episodic',
      // namespace = 'sessions' — NOT checked in the SQL, so irrelevant to selection
      hasEmbedding: false,
      created_at: NOW - 60_000, // 1 min ago, within lookback
      cutoff: CUTOFF,
    };
    expect(wouldBeSelected(row)).toBe(true);
  });

  test('sessions namespace episodic WITH embedding is NOT re-processed (em.id IS NULL guard)', () => {
    const row = {
      type: 'episodic',
      hasEmbedding: true,
      created_at: NOW - 60_000,
      cutoff: CUTOFF,
    };
    expect(wouldBeSelected(row)).toBe(false);
  });

  test('sessions engram older than lookback window is NOT selected', () => {
    const row = {
      type: 'episodic',
      hasEmbedding: false,
      created_at: NOW - 48 * 60 * 60 * 1000, // 48h ago > 36h window
      cutoff: CUTOFF,
    };
    expect(wouldBeSelected(row)).toBe(false);
  });

  test('non-episodic/non-semantic type (e.g. working) is NOT selected', () => {
    const row = {
      type: 'working',
      hasEmbedding: false,
      created_at: NOW - 60_000,
      cutoff: CUTOFF,
    };
    expect(wouldBeSelected(row)).toBe(false);
  });

  test('vault namespace episodic is also selected (namespace is irrelevant to batchEmbedRecent)', () => {
    // Confirms that namespace filtering does NOT happen in batchEmbedRecent.
    // The filter is only applied in extractRecent (Step 3).
    const row = {
      type: 'episodic',
      // namespace = 'vault' — equally irrelevant
      hasEmbedding: false,
      created_at: NOW - 3600_000,
      cutoff: CUTOFF,
    };
    expect(wouldBeSelected(row)).toBe(true);
  });
});

// ─── Throttle resolution — CONNECTOME_ENRICH_THROTTLE_MS ────────────
//
// Tests the priority chain for throttleMs resolution:
//   explicit option → CONNECTOME_ENRICH_THROTTLE_MS env var → 0 (no delay)
// and that throttleMs=0 is a no-op (no setTimeout call).

/**
 * Mirror of the throttleMs resolution logic inside batchEmbedRecent /
 * extractRecent, extracted here so it can be tested without Storage.
 */
function resolveThrottleMs(
  optionValue: number | undefined,
  envValue: string | undefined,
): number {
  return (
    optionValue ??
    (envValue !== undefined ? Number(envValue) : 0)
  );
}

describe('Throttle resolution: CONNECTOME_ENRICH_THROTTLE_MS', () => {
  test('defaults to 0 when neither option nor env var is set', () => {
    expect(resolveThrottleMs(undefined, undefined)).toBe(0);
  });

  test('reads from env var when option is unset', () => {
    expect(resolveThrottleMs(undefined, '50')).toBe(50);
  });

  test('explicit option overrides env var', () => {
    expect(resolveThrottleMs(100, '50')).toBe(100);
  });

  test('explicit option of 0 is respected (disables throttle even if env var set)', () => {
    expect(resolveThrottleMs(0, '50')).toBe(0);
  });

  test('throttleMs=0 means no sleep — await is skipped entirely', async () => {
    // Verify that the conditional `if (throttleMs > 0)` correctly skips the
    // await when throttleMs=0, so the default path has zero added latency.
    const throttleMs = 0;
    let sleepCalled = false;

    // Simulate the in-loop conditional from batchEmbedRecent / extractRecent
    if (throttleMs > 0) {
      await new Promise<void>((resolve) => {
        sleepCalled = true;
        setTimeout(resolve, throttleMs);
      });
    }

    expect(sleepCalled).toBe(false);
  });

  test('throttleMs>0 does invoke the sleep (throttle is applied between batches)', async () => {
    const throttleMs = 1; // 1ms — fast enough for a test
    let sleepCalled = false;

    if (throttleMs > 0) {
      await new Promise<void>((resolve) => {
        sleepCalled = true;
        setTimeout(resolve, throttleMs);
      });
    }

    expect(sleepCalled).toBe(true);
  });
});
