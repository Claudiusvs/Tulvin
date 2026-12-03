/**
 * Shapes used by the markdown-folder ingester.
 */

/**
 * One heading-delimited chunk of a markdown file, stored as a Semantic engram
 * keyed by source_file + chunk_index.
 */
export interface MarkdownChunk {
  source_file: string;                // path relative to the ingested folder
  chunk_index: number;                // 0-based
  heading_path: string[];             // ['# H1', '## H2', ...]
  content: string;                    // raw markdown
  /** Frontmatter / inline-fields, when present. */
  metadata?: Record<string, unknown>;
}
