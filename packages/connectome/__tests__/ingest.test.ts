/**
 * Markdown-folder ingest tests: the pure chunk mapper, the markdown chunker,
 * and VaultEmbedIngester against a fixture folder (including idempotent and
 * incremental re-ingest).
 *
 * Run with: bun test packages/connectome/__tests__/ingest.test.ts
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../storage/_sqlite-bootstrap';
import {
  Connectome,
  VaultEmbedIngester,
  chunkMarkdown,
  mapMarkdownChunkToSemantic,
  type MarkdownChunk,
} from '..';
import type { EmbeddingAdapter } from '../storage/embedding';

class MockEmbeddingAdapter implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock';
  async embed(): Promise<Float32Array> {
    return new Float32Array(1024).fill(0.01);
  }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return texts.map(() => new Float32Array(1024).fill(0.01));
  }
}

let dir: string;
let connectome: Connectome;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'connectome-ingest-test-'));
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

// ─── Pure mapper ──────────────────────────────────────────────────────────

describe('mapMarkdownChunkToSemantic', () => {
  test('deterministic id + heading_path becomes predicate', () => {
    const chunk: MarkdownChunk = {
      source_file: 'inbox/note.md',
      chunk_index: 2,
      heading_path: ['# Top', '## Subhead'],
      content: 'A chunk of content.',
    };
    const eng = mapMarkdownChunkToSemantic(chunk);
    expect(eng.id).toBe('doc-chunk-inbox_note_md-2');
    expect(eng.content.subject).toBe('inbox/note.md');
    expect(eng.content.predicate).toContain('Subhead');
    expect(eng.metadata?.heading_path).toEqual(['# Top', '## Subhead']);
    // Re-mapping the same chunk yields the same id (idempotence)
    const eng2 = mapMarkdownChunkToSemantic(chunk);
    expect(eng2.id).toBe(eng.id);
  });
});
// ─── Markdown chunker ─────────────────────────────────────────────────────

describe('chunkMarkdown', () => {
  test('splits at headings + tracks heading_path stack', () => {
    const md = `Top of file paragraph.

# H1
Body of H1.

## H2 nested
Body of H2.

# H1-second
Second top-level.`;
    const chunks = chunkMarkdown(md, 'test.md');
    expect(chunks.length).toBe(4);
    expect(chunks[0].heading_path).toEqual([]);
    expect(chunks[0].content).toContain('Top of file');
    expect(chunks[1].heading_path).toEqual(['# H1']);
    expect(chunks[2].heading_path).toEqual(['# H1', '## H2 nested']);
    expect(chunks[3].heading_path).toEqual(['# H1-second']);
  });

  test('paragraph fallback when section exceeds maxChunkChars', () => {
    const longSection = '# H1\n\n' + Array.from({ length: 6 }, (_, i) => `Paragraph ${i} `.repeat(50)).join('\n\n');
    const chunks = chunkMarkdown(longSection, 'big.md', /* maxChunkChars */ 500);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.heading_path).toEqual(['# H1']);
      expect(c.content.length).toBeLessThanOrEqual(500 + 200); // some slack for the join
    }
  });

  test('drops empty sections', () => {
    const md = '# Empty heading 1\n\n# Real content\nactual body';
    const chunks = chunkMarkdown(md, 't.md');
    expect(chunks.length).toBe(1);
    expect(chunks[0].heading_path).toEqual(['# Real content']);
  });
});

// ─── Folder ingester ──────────────────────────────────────────────────────

describe('VaultEmbedIngester', () => {
  let vaultDir: string;

  beforeAll(() => {
    vaultDir = join(dir, 'vault');
    mkdirSync(vaultDir, { recursive: true });
    mkdirSync(join(vaultDir, 'subdir'));
    mkdirSync(join(vaultDir, '.obsidian'));
    writeFileSync(
      join(vaultDir, 'note1.md'),
      '# Top\n\nFirst paragraph.\n\n## Sub\nSecond paragraph.',
    );
    writeFileSync(
      join(vaultDir, 'subdir', 'note2.md'),
      '# Sub note\n\nNested file.',
    );
    writeFileSync(join(vaultDir, '.obsidian', 'config.json'), '{}');  // should be excluded
  });

  test('walk skips .obsidian/', () => {
    const ing = new VaultEmbedIngester({ vaultPath: vaultDir });
    const files = ing.walk();
    expect(files).toContain('note1.md');
    expect(files).toContain('subdir/note2.md');
    expect(files.find((f) => f.includes('.obsidian'))).toBeUndefined();
  });

  test('chunkFile yields one chunk per heading section', () => {
    const ing = new VaultEmbedIngester({ vaultPath: vaultDir });
    const chunks = ing.chunkFile('note1.md');
    expect(chunks.length).toBe(2);
    expect(chunks[0].heading_path).toEqual(['# Top']);
    expect(chunks[1].heading_path).toEqual(['# Top', '## Sub']);
  });

  test('importAll writes chunks as Semantic engrams; an unchanged re-ingest skips them', async () => {
    const ing = new VaultEmbedIngester({ vaultPath: vaultDir });
    const r1 = await ing.importAll(connectome);
    expect(r1.filesScanned).toBe(2);
    expect(r1.chunksWritten).toBe(3);
    const before = connectome.storage.sqlite.count();
    const r2 = await ing.importAll(connectome);
    expect(connectome.storage.sqlite.count()).toBe(before);
    expect(r2.chunksWritten).toBe(0); // unchanged vault → nothing re-embedded
    expect(r2.chunksSkipped).toBe(3);
    expect(connectome.storage.sqlite.get('doc-chunk-note1_md-0')).not.toBeNull();
  });

  test('incremental re-ingest re-embeds only changed chunks', async () => {
    const isoDir = mkdtempSync(join(tmpdir(), 'connectome-incr-test-'));
    const iso = new Connectome({
      sqlite: { path: ':memory:' },
      kuzu: { path: join(isoDir, 'kuzu') },
      embeddingAdapterOverride: new MockEmbeddingAdapter(),
      embeddingMode: 'lazy',
    });
    iso.init();
    try {
      const vDir = join(isoDir, 'vault');
      mkdirSync(vDir, { recursive: true });
      const md = join(vDir, 'paper.md');
      writeFileSync(md, '# A\n\nAlpha section.\n\n# B\n\nBeta section.');
      const ing = new VaultEmbedIngester({ vaultPath: vDir });

      const r1 = await ing.importAll(iso); // first ingest — both chunks new
      expect(r1.chunksWritten).toBe(2);
      expect(r1.chunksSkipped).toBe(0);

      const r2 = await ing.importAll(iso); // vault unchanged → all skipped
      expect(r2.chunksWritten).toBe(0);
      expect(r2.chunksSkipped).toBe(2);

      writeFileSync(md, '# A\n\nAlpha section EDITED.\n\n# B\n\nBeta section.');
      const r3 = await ing.importAll(iso); // one section changed → only it re-written
      expect(r3.chunksWritten).toBe(1);
      expect(r3.chunksSkipped).toBe(1);
    } finally {
      await iso.close();
      rmSync(isoDir, { recursive: true, force: true });
    }
  });
});
