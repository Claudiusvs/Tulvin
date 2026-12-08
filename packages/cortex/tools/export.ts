/**
 * `cortex_export`: export an ingested paper from Connectome as Markdown (the
 * reconstructed full text) or BibTeX (a citation entry from its metadata).
 * Sync only: export is a fast local operation.
 */

import type { Connectome } from '@connectome';
import { PAPERS_SOURCE_ID, makeChunkEngramId } from '../engram-ids';
import type { CortexNamingOpts } from './search';

export type ExportFormat = 'markdown' | 'bibtex';

export interface ExportParams {
  itemKey: string;
  format?: ExportFormat;
}

export interface CortexExport {
  itemKey: string;
  format: ExportFormat;
  content: string;
}

const MAX_CHUNKS = 50_000;

export function exportCore(
  connectome: Connectome,
  params: ExportParams,
  opts: CortexNamingOpts = {},
): CortexExport {
  const idPrefix = opts.idPrefix ?? PAPERS_SOURCE_ID;
  const format: ExportFormat = params.format ?? 'markdown';
  const chunks: string[] = [];
  let title = '';
  let authors: string[] = [];

  for (let i = 0; i < MAX_CHUNKS; i++) {
    const engram = connectome.storage.sqlite.get(makeChunkEngramId(idPrefix, params.itemKey, i));
    if (!engram) break;
    const md = engram.metadata ?? {};
    if (typeof md.chunk_content === 'string') chunks.push(md.chunk_content);
    if (!title && typeof md.title === 'string') title = md.title;
    if (authors.length === 0 && Array.isArray(md.authors)) {
      authors = md.authors.filter((a): a is string => typeof a === 'string');
    }
  }

  let content: string;
  if (chunks.length === 0) {
    content =
      format === 'bibtex'
        ? `@misc{${params.itemKey}, note = {no academic content found}}`
        : `(no academic content found for ${params.itemKey})`;
  } else if (format === 'bibtex') {
    content = `@article{${params.itemKey},\n  title  = {${title || params.itemKey}},\n  author = {${authors.join(' and ')}}\n}`;
  } else {
    content = `# ${title || params.itemKey}\n\n${chunks.join('\n\n')}`;
  }

  return { itemKey: params.itemKey, format, content };
}
