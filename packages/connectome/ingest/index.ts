/**
 * Markdown-folder ingest: a one-shot importer (VaultEmbedIngester) and a live
 * watcher (VaultWatcher) that share one chunker, one mapper and one exclusion
 * list. Works on any folder of markdown, including an Obsidian vault.
 */

export {
  VaultEmbedIngester,
  chunkMarkdown,
  BASE_EXCLUDE_SUBSTRINGS,
  DEFAULT_EXCLUDE_SUBSTRINGS,
  vaultExcludeSubstrings,
} from './vault_embed';
export type { VaultEmbedConfig, VaultEmbedImportResult } from './vault_embed';

export { VaultWatcher, vaultWatchEnabled } from './vault_watcher';
export type { VaultWatcherConfig, VaultWatcherStatus } from './vault_watcher';

export { mergeUndersizedChunks, estimateTokens, CHARS_PER_TOKEN } from './chunk_merge';
export type { MergeUndersizedOptions } from './chunk_merge';

export { mapMarkdownChunkToSemantic, markdownChunkId } from './mapper';
export type { MarkdownChunk } from './types';
