/**
 * Cortex configuration, read from the environment in one place so the rest
 * of the package can take plain values (and tests can pass their own).
 *
 * Every variable is optional. Cortex stays off unless CORTEX_ENABLED=on, and
 * the ingest daemon stays off unless CORTEX_INGEST=on as well, because the
 * daemon needs a Zotero library and the optional Python Docling sidecar.
 */

import { join } from 'node:path';
import { PAPERS_SOURCE_ID } from './engram-ids';

export type ZoteroLibraryType = 'users' | 'groups';

export interface CortexEnvConfig {
  /** Register the `papers` source and the `cortex_*` MCP tools. */
  enabled: boolean;
  /** Run the ingest daemon inside the Connectome process. */
  ingest: boolean;
  /** Where Cortex keeps its parse cache, downloaded PDFs and async-task store. */
  cacheDir: string;
  /** Path to a local `zotero.sqlite`. When set, ingest reads it directly. */
  zoteroDbPath?: string;
  /** Zotero attachment storage directory. Default: `<dir of zoteroDbPath>/storage`. */
  zoteroStorageDir?: string;
  /** Zotero Web API key. */
  zoteroApiKey?: string;
  /** Zotero library id (the numeric user or group id). */
  zoteroLibraryId?: string;
  /** `users` for a personal library, `groups` for a group library. */
  zoteroLibraryType: ZoteroLibraryType;
  /**
   * The `source` name written on every paper engram and registered in the
   * Connectome source registry. Defaults to `"papers"`. Override with
   * `CORTEX_SOURCE_NAME` to stay compatible with an existing store that used a
   * different name (e.g. `"cortex"`).
   */
  sourceName: string;
  /**
   * The id-prefix prepended to every paper chunk engram: `<prefix>-<itemKey>-<n>`.
   * Defaults to `"papers"`. Override with `CORTEX_ID_PREFIX` to stay compatible
   * with an existing store that used a different prefix (e.g. `"cortex"`).
   */
  idPrefix: string;
}

const isOn = (v: string | undefined): boolean => v === 'on';

/** Read the Cortex settings from `env` (defaults to `process.env`). */
export function readCortexConfig(env: Record<string, string | undefined> = process.env): CortexEnvConfig {
  const type = env.CORTEX_ZOTERO_LIBRARY_TYPE;
  if (type !== undefined && type !== '' && type !== 'users' && type !== 'groups') {
    throw new Error(`CORTEX_ZOTERO_LIBRARY_TYPE must be "users" or "groups", got "${type}"`);
  }
  return {
    enabled: isOn(env.CORTEX_ENABLED),
    ingest: isOn(env.CORTEX_ENABLED) && isOn(env.CORTEX_INGEST),
    cacheDir: env.CORTEX_CACHE_DIR || join('.', 'data', 'cortex'),
    zoteroDbPath: env.CORTEX_ZOTERO_DB_PATH || undefined,
    zoteroStorageDir: env.CORTEX_ZOTERO_STORAGE_DIR || undefined,
    zoteroApiKey: env.CORTEX_ZOTERO_API_KEY || undefined,
    zoteroLibraryId: env.CORTEX_ZOTERO_LIBRARY_ID || undefined,
    zoteroLibraryType: (type || 'users') as ZoteroLibraryType,
    sourceName: env.CORTEX_SOURCE_NAME || PAPERS_SOURCE_ID,
    idPrefix: env.CORTEX_ID_PREFIX || PAPERS_SOURCE_ID,
  };
}
