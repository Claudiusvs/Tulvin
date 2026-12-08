/**
 * Two extension points a host application relies on to adopt Connectome
 * without forking it: a configurable chunk-id prefix (so an existing store
 * keeps its ids on re-ingest) and a registry for extra LLM providers.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { chunkIdPrefix, markdownChunkId } from '../ingest/mapper';
import {
  createLlmSummarizer,
  MockSummarizer,
  OllamaSummarizer,
  registerLlmProvider,
  unregisterLlmProvider,
} from '../transitions';

const chunk = { source_file: 'notes/reading list.md', chunk_index: 2, heading_path: [], text: 'x' } as never;

describe('chunk id prefix', () => {
  const saved = process.env.CONNECTOME_CHUNK_ID_PREFIX;
  afterEach(() => {
    if (saved === undefined) delete process.env.CONNECTOME_CHUNK_ID_PREFIX;
    else process.env.CONNECTOME_CHUNK_ID_PREFIX = saved;
  });

  test('defaults to doc-chunk-', () => {
    expect(chunkIdPrefix({})).toBe('doc-chunk-');
    expect(chunkIdPrefix({ CONNECTOME_CHUNK_ID_PREFIX: '  ' })).toBe('doc-chunk-');
  });

  test('CONNECTOME_CHUNK_ID_PREFIX keeps ids from an earlier importer', () => {
    process.env.CONNECTOME_CHUNK_ID_PREFIX = 'legacy-chunk-';
    expect(markdownChunkId(chunk)).toBe('legacy-chunk-notes_reading_list_md-2');
  });

  test('ids stay deterministic', () => {
    delete process.env.CONNECTOME_CHUNK_ID_PREFIX;
    expect(markdownChunkId(chunk)).toBe(markdownChunkId(chunk));
    expect(markdownChunkId(chunk)).toBe('doc-chunk-notes_reading_list_md-2');
  });
});

describe('LLM provider registry', () => {
  const saved = process.env.CONNECTOME_LLM_PROVIDER;
  afterEach(() => {
    unregisterLlmProvider('house-model');
    if (saved === undefined) delete process.env.CONNECTOME_LLM_PROVIDER;
    else process.env.CONNECTOME_LLM_PROVIDER = saved;
  });

  test('a registered provider is selected by name, case-insensitively', () => {
    const seen: Array<boolean | undefined> = [];
    registerLlmProvider('House-Model', (opts) => {
      seen.push(opts.useExtractModel);
      return new MockSummarizer();
    });
    process.env.CONNECTOME_LLM_PROVIDER = 'house-model';
    expect(createLlmSummarizer()).toBeInstanceOf(MockSummarizer);
    expect(createLlmSummarizer({ useExtractModel: true })).toBeInstanceOf(MockSummarizer);
    expect(seen).toEqual([undefined, true]);
  });

  test('unknown names fall back to Ollama', () => {
    process.env.CONNECTOME_LLM_PROVIDER = 'house-model';
    expect(createLlmSummarizer()).toBeInstanceOf(OllamaSummarizer);
  });
});
