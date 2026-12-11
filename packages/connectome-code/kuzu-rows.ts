/**
 * Small Kuzu helpers shared by the ingester and the MCP tools.
 *
 * Only the synchronous Kuzu API is used in this package: the async path of
 * the kuzu native binding crashes under Bun.
 */

/**
 * Result-lifetime helpers live in the core package so every Kuzu caller closes
 * its results the same way (#112): an unclosed QueryResult pins buffer-pool
 * pages until the pool is full. `rowsOf` / `queryRows` close what they read;
 * `runQuery` runs a write and closes its result.
 */
export {
  closeResult,
  queryRows,
  rowsOf,
  runQuery,
  type SyncQueryable,
} from '@connectome/storage/kuzu-result';

/**
 * Render a value as a Cypher literal. The Kuzu JS binding has no complete
 * parameter-binding API for every statement shape, so strings are escaped
 * by hand, the same way the core graph adapter does it.
 */
export function cy(value: string | number | bigint | null | undefined): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  const escaped = String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return `'${escaped}'`;
}
