/**
 * Pure mapping from a markdown chunk to a Semantic engram.
 *
 * Deterministic: the engram id derives from the file path and chunk index, so
 * re-ingesting a folder upserts in place rather than duplicating. Embeddings
 * are not set here; Storage.writeEngram embeds in eager mode and defers in lazy
 * mode. The chunk's heading path becomes the predicate, for traceable recall.
 */

import { createBaseEngram, type SourceProvenance, type SemanticEngram, type SemanticContent } from '../types';
import type { MarkdownChunk } from './types';

const DEFAULT_CHUNK_ID_PREFIX = 'doc-chunk-';

/**
 * The prefix every chunk id starts with. A store that was filled by an earlier
 * importer can set CONNECTOME_CHUNK_ID_PREFIX to that importer's prefix, so
 * re-ingesting the same folder updates the existing engrams instead of adding
 * a second copy of every chunk.
 */
export function chunkIdPrefix(env: Record<string, string | undefined> = process.env): string {
  const configured = env.CONNECTOME_CHUNK_ID_PREFIX?.trim();
  return configured ? configured : DEFAULT_CHUNK_ID_PREFIX;
}

export function markdownChunkId(chunk: MarkdownChunk): string {
  return `${chunkIdPrefix()}${chunk.source_file.replace(/[^A-Za-z0-9]/g, '_')}-${chunk.chunk_index}`;
}

export function mapMarkdownChunkToSemantic(chunk: MarkdownChunk): SemanticEngram {
  const now = Date.now();
  const provenance: SourceProvenance = {
    kind: 'document',
    ref: `file:${chunk.source_file}`,
    time: now,
    method: 'folder-ingest',
  };
  const heading = chunk.heading_path.join(' › ') || '(root)';
  const content: SemanticContent = {
    subtype: 'general',
    subject: chunk.source_file,
    predicate: heading,
    object: chunk.content.slice(0, 240),
    valid_from: now,
    assertion_confidence: 0.85,
    sources: [`file:${chunk.source_file}#chunk-${chunk.chunk_index}`],
  };
  return {
    ...createBaseEngram('semantic', provenance, {
      id: markdownChunkId(chunk),
      created_at: now,
      updated_at: now,
      last_accessed: now,
      metadata: {
        ingest_source: 'markdown_folder',
        source_file: chunk.source_file,
        chunk_index: chunk.chunk_index,
        heading_path: chunk.heading_path,
        chunk_content: chunk.content,           // full chunk preserved here
        ...(chunk.metadata ?? {}),
      },
    }),
    type: 'semantic',
    content,
  };
}
