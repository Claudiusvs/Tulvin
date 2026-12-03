/**
 * Shadow mode — observation log, zero-expiry.
 *
 * When CONNECTOME_AUTO_INVALIDATE=shadow:
 *   - The contradiction detector runs with the EXISTING logic (unchanged).
 *   - Each would-expire engram is written to p3_shadow_log.
 *   - The prior engram stays ACTIVE (valid_to/expired_at remain NULL).
 *
 * Verified here:
 *   (a) shadow mode writes would-expire rows to p3_shadow_log AND the prior
 *       engram stays active (valid_to/expired_at still NULL)
 *   (b) 'true' mode still expires AND does NOT write to the shadow log
 *   (c) 'false' mode skips both (no expiry, no shadow row)
 *   (d) getP3ShadowLog / countP3ShadowLog read back the rows correctly
 *
 * Run with:
 *   bun test packages/connectome/__tests__/shadow_mode.test.ts
 */

import { describe, expect, test, beforeAll, afterAll, beforeEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome } from '../engram';
import type { EmbeddingAdapter } from '../storage/embedding';
import type { SourceProvenance } from '../types';

const SOURCE: SourceProvenance = {
  kind: 'agent',
  ref: 'p3-shadow-test',
  time: 1_700_000_000_000,
  method: 'bun-test',
};

class MockEmbeddingAdapter implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock';
  async embed(text: string): Promise<Float32Array> {
    return MockEmbeddingAdapter.deriveVector(text);
  }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return texts.map(MockEmbeddingAdapter.deriveVector);
  }
  static deriveVector(text: string): Float32Array {
    const seed = text.slice(0, 32);
    const v = new Float32Array(1024);
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
    for (let i = 0; i < 1024; i++) {
      h = (h * 1664525 + 1013904223) >>> 0;
      v[i] = ((h % 2000) - 1000) / 1000;
    }
    return v;
  }
}

let dir: string;
let connectome: Connectome;

/** Wipe the shadow log between tests for a clean slate. */
function clearShadowLog(): void {
  connectome.storage.sqlite.db.exec('DELETE FROM p3_shadow_log');
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'connectome-p3-shadow-'));
  connectome = new Connectome({
    sqlite: { path: ':memory:' },
    kuzu: { path: join(dir, 'kuzu') },
    embeddingAdapterOverride: new MockEmbeddingAdapter(),
    embeddingMode: 'lazy',
  });
  connectome.init();
});

afterAll(async () => {
  await connectome.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Shadow mode — log-only, zero expiry', () => {
  test('(a) shadow mode writes to p3_shadow_log AND prior engram stays active', async () => {
    clearShadowLog();
    const origEnv = process.env.CONNECTOME_AUTO_INVALIDATE;
    try {
      process.env.CONNECTOME_AUTO_INVALIDATE = 'shadow';

      // Write the prior fact.
      const prior = await connectome.semantic.add({
        subject: 'Alice',
        predicate: 'shadow_mode_home_is',
        object: 'Cambridge',
        subtype: 'autobiographical_fact',
        source_provenance: SOURCE,
      });

      // Write a contradicting fact — should trigger shadow logging, not expiry.
      await connectome.semantic.add({
        subject: 'Alice',
        predicate: 'shadow_mode_home_is',
        object: 'Lisbon',
        subtype: 'autobiographical_fact',
        source_provenance: SOURCE,
      });

      // Prior must still be ACTIVE.
      const priorAfter = await connectome.storage.getEngram(prior.id) as any;
      expect(priorAfter).not.toBeNull();
      expect(priorAfter.content.valid_to).toBeUndefined();
      expect(priorAfter.content.expired_at).toBeUndefined();

      // Shadow log must have exactly one row.
      const count = connectome.storage.sqlite.countP3ShadowLog();
      expect(count).toBe(1);

      // The row fields must be populated correctly.
      const rows = connectome.storage.sqlite.getP3ShadowLog();
      expect(rows.length).toBe(1);
      const row = rows[0];
      expect(row.subject).toBe('Alice');
      expect(row.predicate).toBe('shadow_mode_home_is');
      expect(row.prior_object).toBe('Cambridge');
      expect(row.new_object).toBe('Lisbon');
      expect(row.prior_engram_id).toBe(prior.id);
      expect(row.namespace).toBeNull();
      expect(typeof row.detected_at).toBe('number');
      expect(row.detected_at).toBeGreaterThan(0);
    } finally {
      if (origEnv === undefined) {
        delete process.env.CONNECTOME_AUTO_INVALIDATE;
      } else {
        process.env.CONNECTOME_AUTO_INVALIDATE = origEnv;
      }
    }
  });

  test('(a-multi) shadow mode logs ALL matched priors when multiple priors exist', async () => {
    clearShadowLog();
    const origEnv = process.env.CONNECTOME_AUTO_INVALIDATE;
    try {
      // Write two parallel priors with autoInvalidate:false to avoid cascade.
      await connectome.semantic.add({
        subject: 'Multi',
        predicate: 'shadow_multi_color_is',
        object: 'red',
        subtype: 'general',
        source_provenance: SOURCE,
        autoInvalidate: false,
      });
      await connectome.semantic.add({
        subject: 'Multi',
        predicate: 'shadow_multi_color_is',
        object: 'green',
        subtype: 'general',
        source_provenance: SOURCE,
        autoInvalidate: false,
      });

      // Now trigger shadow detection.
      process.env.CONNECTOME_AUTO_INVALIDATE = 'shadow';
      await connectome.semantic.add({
        subject: 'Multi',
        predicate: 'shadow_multi_color_is',
        object: 'blue',
        subtype: 'general',
        source_provenance: SOURCE,
      });

      // Both priors should be logged; neither expired.
      expect(connectome.storage.sqlite.countP3ShadowLog()).toBe(2);
      const rows = connectome.storage.sqlite.getP3ShadowLog();
      const objects = rows.map((r) => r.prior_object).sort();
      expect(objects).toEqual(['green', 'red']);
    } finally {
      if (origEnv === undefined) {
        delete process.env.CONNECTOME_AUTO_INVALIDATE;
      } else {
        process.env.CONNECTOME_AUTO_INVALIDATE = origEnv;
      }
    }
  });

  test('(b) true mode expires the prior AND does NOT write to shadow log', async () => {
    clearShadowLog();
    const origEnv = process.env.CONNECTOME_AUTO_INVALIDATE;
    try {
      process.env.CONNECTOME_AUTO_INVALIDATE = 'true';

      const prior = await connectome.semantic.add({
        subject: 'Grace',
        predicate: 'shadow_true_role_is',
        object: 'butler',
        subtype: 'autobiographical_fact',
        source_provenance: SOURCE,
      });

      await connectome.semantic.add({
        subject: 'Grace',
        predicate: 'shadow_true_role_is',
        object: 'head_of_staff',
        subtype: 'autobiographical_fact',
        source_provenance: SOURCE,
      });

      // Prior must be EXPIRED.
      const priorAfter = await connectome.storage.getEngram(prior.id) as any;
      expect(priorAfter.content.valid_to).toBeDefined();
      expect(priorAfter.content.expired_at).toBeDefined();

      // Shadow log must be EMPTY (true mode never writes there).
      expect(connectome.storage.sqlite.countP3ShadowLog()).toBe(0);
    } finally {
      if (origEnv === undefined) {
        delete process.env.CONNECTOME_AUTO_INVALIDATE;
      } else {
        process.env.CONNECTOME_AUTO_INVALIDATE = origEnv;
      }
    }
  });

  test('(c) false mode skips both expiry and shadow log', async () => {
    clearShadowLog();
    const origEnv = process.env.CONNECTOME_AUTO_INVALIDATE;
    try {
      process.env.CONNECTOME_AUTO_INVALIDATE = 'false';

      const prior = await connectome.semantic.add({
        subject: 'Edsger',
        predicate: 'shadow_false_rank_is',
        object: 'commissioner',
        subtype: 'autobiographical_fact',
        source_provenance: SOURCE,
      });

      await connectome.semantic.add({
        subject: 'Edsger',
        predicate: 'shadow_false_rank_is',
        object: 'detective',
        subtype: 'autobiographical_fact',
        source_provenance: SOURCE,
      });

      // Prior must still be ACTIVE.
      const priorAfter = await connectome.storage.getEngram(prior.id) as any;
      expect(priorAfter.content.valid_to).toBeUndefined();
      expect(priorAfter.content.expired_at).toBeUndefined();

      // Shadow log must be EMPTY.
      expect(connectome.storage.sqlite.countP3ShadowLog()).toBe(0);
    } finally {
      if (origEnv === undefined) {
        delete process.env.CONNECTOME_AUTO_INVALIDATE;
      } else {
        process.env.CONNECTOME_AUTO_INVALIDATE = origEnv;
      }
    }
  });

  test('(d) getP3ShadowLog and countP3ShadowLog read back rows correctly', async () => {
    clearShadowLog();
    const origEnv = process.env.CONNECTOME_AUTO_INVALIDATE;
    try {
      process.env.CONNECTOME_AUTO_INVALIDATE = 'shadow';

      // Seed three shadow rows by writing three contradicting pairs.
      for (let i = 0; i < 3; i++) {
        const prior = await connectome.semantic.add({
          subject: `ReadbackSubject_${i}`,
          predicate: 'readback_test_is',
          object: `prior_${i}`,
          subtype: 'general',
          source_provenance: SOURCE,
        });
        await connectome.semantic.add({
          subject: `ReadbackSubject_${i}`,
          predicate: 'readback_test_is',
          object: `new_${i}`,
          subtype: 'general',
          source_provenance: SOURCE,
        });
        // Confirm the prior is still active (paranoia check).
        const check = await connectome.storage.getEngram(prior.id) as any;
        expect(check.content.valid_to).toBeUndefined();
      }

      // countP3ShadowLog must return 3.
      expect(connectome.storage.sqlite.countP3ShadowLog()).toBe(3);

      // getP3ShadowLog with default limit must return all 3.
      const all = connectome.storage.sqlite.getP3ShadowLog();
      expect(all.length).toBe(3);

      // getP3ShadowLog with limit=1 must return exactly 1 (most recent).
      const one = connectome.storage.sqlite.getP3ShadowLog(1);
      expect(one.length).toBe(1);
      // Most-recent first — rowid is largest for the last insert.
      expect(one[0].rowid).toBeGreaterThan(0);

      // Each row has the required fields.
      for (const row of all) {
        expect(typeof row.rowid).toBe('number');
        expect(typeof row.detected_at).toBe('number');
        expect(typeof row.subject).toBe('string');
        expect(typeof row.predicate).toBe('string');
        expect(typeof row.prior_object).toBe('string');
        expect(typeof row.new_object).toBe('string');
        expect(typeof row.prior_engram_id).toBe('string');
        // namespace should be null for these (no namespace set).
        expect(row.namespace).toBeNull();
      }
    } finally {
      if (origEnv === undefined) {
        delete process.env.CONNECTOME_AUTO_INVALIDATE;
      } else {
        process.env.CONNECTOME_AUTO_INVALIDATE = origEnv;
      }
    }
  });

  test('(d-namespace) shadow log captures namespace correctly', async () => {
    clearShadowLog();
    const origEnv = process.env.CONNECTOME_AUTO_INVALIDATE;
    try {
      process.env.CONNECTOME_AUTO_INVALIDATE = 'shadow';

      const prior = await connectome.semantic.add({
        subject: 'Alice',
        predicate: 'ns_shadow_test_is',
        object: 'ns_prior_value',
        subtype: 'general',
        namespace: 'ns-grace',
        source_provenance: SOURCE,
      });

      await connectome.semantic.add({
        subject: 'Alice',
        predicate: 'ns_shadow_test_is',
        object: 'ns_new_value',
        subtype: 'general',
        namespace: 'ns-grace',
        source_provenance: SOURCE,
      });

      const rows = connectome.storage.sqlite.getP3ShadowLog();
      expect(rows.length).toBe(1);
      expect(rows[0].namespace).toBe('ns-grace');
      expect(rows[0].prior_engram_id).toBe(prior.id);

      // Prior still active.
      const priorAfter = await connectome.storage.getEngram(prior.id) as any;
      expect(priorAfter.content.valid_to).toBeUndefined();
    } finally {
      if (origEnv === undefined) {
        delete process.env.CONNECTOME_AUTO_INVALIDATE;
      } else {
        process.env.CONNECTOME_AUTO_INVALIDATE = origEnv;
      }
    }
  });
});
