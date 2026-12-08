/**
 * Small Kuzu helpers shared by the ingester and the MCP tools.
 *
 * Only the synchronous Kuzu API is used in this package: the async path of
 * the kuzu native binding crashes under Bun.
 */

import type { QueryResult } from 'kuzu';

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

/** Something with a synchronous Cypher entry point (a Kuzu `Connection`, or a test double). */
export interface SyncQueryable {
  querySync(cypher: string): QueryResult | QueryResult[];
}

/**
 * Rows of a `querySync` result. `querySync` returns an array when the text
 * holds several statements; every caller here sends one, so take the first.
 */
export function rowsOf(r: QueryResult | QueryResult[]): Record<string, unknown>[] {
  const result = Array.isArray(r) ? r[0] : r;
  return result ? (result.getAllSync() as Record<string, unknown>[]) : [];
}

/** Run one Cypher statement and return its rows. */
export function queryRows(conn: SyncQueryable, cypher: string): Record<string, unknown>[] {
  return rowsOf(conn.querySync(cypher));
}
