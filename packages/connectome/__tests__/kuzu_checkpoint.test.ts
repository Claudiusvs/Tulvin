/**
 * #112 A4 — KuzuAdapter.checkpoint() folds the WAL into the main file.
 * Kùzu auto-checkpoints only past CHECKPOINT_THRESHOLD (16 MB) and close() does
 * not close the DB, so without an explicit CHECKPOINT the WAL lingers.
 */
import { describe, expect, test, afterAll } from 'bun:test';
import { existsSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KuzuAdapter } from '../storage/kuzu';
import { createBaseEngram, type SemanticEngram, type SourceProvenance } from '../types';

const SOURCE: SourceProvenance = {
  kind: 'agent',
  ref: 'storage-test',
  time: Date.now(),
  method: 'bun-test',
};


function makeSemantic(subject: string, object: string, id?: string): SemanticEngram {
  return {
    ...createBaseEngram('semantic', SOURCE, id ? { id } : {}),
    type: 'semantic',
    content: {
      subtype: 'general',
      subject,
      predicate: 'is_related_to',
      object,
      valid_from: Date.now(),
      assertion_confidence: 1,
      sources: ['test'],
    },
  };
}


const walSize = (p: string) => (existsSync(p + '.wal') ? statSync(p + '.wal').size : 0);

describe('KuzuAdapter.checkpoint', () => {
  const path = join(tmpdir(), 'connectome-kuzu-ckpt-' + Date.now());
  const k = new KuzuAdapter({ path });
  k.init();
  afterAll(() => { rmSync(path, { force: true, recursive: true }); rmSync(path + '.wal', { force: true }); });

  test('writes go to the WAL, CHECKPOINT empties it', () => {
    for (let i = 0; i < 50; i++) k.upsertSemantic(makeSemantic('S' + i, 'O' + i));
    const before = walSize(path);
    expect(before).toBeGreaterThan(0);
    const r = k.checkpoint();
    expect(r.ok).toBe(true);
    expect(walSize(path)).toBeLessThan(before);
    expect(k.countNodes('SemanticEngram')).toBe(50);
  });

  test('refuses after close()', async () => {
    await k.close();
    expect(() => k.checkpoint()).toThrow('closed');
  });
});
