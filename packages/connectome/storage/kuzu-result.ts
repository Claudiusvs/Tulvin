/**
 * Kuzu query-result lifetime helpers (#112).
 *
 * Every `QueryResult` that `querySync` hands back pins pages of the Kuzu
 * buffer pool until `close()` is called on it. Garbage collection does NOT
 * release them: with a 256 MiB pool, unclosed 1-hop reads exhausted the pool
 * ("buffer pool is full") after about 900 queries, and calling `close()` after
 * reading made the same loop run 300,000+ queries flat (see
 * `bench/engine-spike/RESULTS.md`). The same holds for the LadybugDB and
 * RyuGraph forks.
 *
 * Rule: no `querySync` result outlives its call site. Use these helpers rather
 * than calling `querySync` directly:
 *   - `queryRows(conn, cypher)` — rows of the (first) statement, result closed
 *   - `runQuery(conn, cypher)`  — execute for effect, result closed
 *   - `rowsOf(result)` / `closeResult(result)` — when the result is already in hand
 *
 * `querySync` returns an ARRAY when the text holds several statements; every
 * helper closes every element. Closing happens in `finally`, so a throwing
 * `getAllSync` still releases the pool. `close()` is idempotent in the binding.
 */

import type { QueryResult } from 'kuzu';

/** What `Connection.querySync` returns: one result, or one per statement. */
export type KuzuQueryOutput = QueryResult | QueryResult[];

export type KuzuRow = Record<string, unknown>;

/** Something with a synchronous Cypher entry point (a Kuzu `Connection`, or a test double). */
export interface SyncQueryable {
  querySync(cypher: string): KuzuQueryOutput;
}

/**
 * Close every result in `r`. Never throws: it runs in `finally` blocks and must
 * not mask the caller's own error. Test doubles without `close` are skipped.
 */
export function closeResult(r: KuzuQueryOutput | null | undefined): void {
  if (!r) return;
  const list = Array.isArray(r) ? r : [r];
  for (const q of list) {
    if (q && typeof (q as { close?: unknown }).close === 'function') {
      try {
        q.close();
      } catch {
        // Best-effort release; the rows (or the original error) matter more.
      }
    }
  }
}

/**
 * Rows of the first statement's result, then close every result. Callers send
 * one statement; for a multi-statement text the later results are closed unread,
 * exactly as they were ignored before.
 */
export function rowsOf(r: KuzuQueryOutput): KuzuRow[] {
  try {
    const first = Array.isArray(r) ? r[0] : r;
    return first ? (first.getAllSync() as KuzuRow[]) : [];
  } finally {
    closeResult(r);
  }
}

/** Rows of EVERY statement's result, concatenated, then close them all. */
export function allRowsOf(r: KuzuQueryOutput): KuzuRow[] {
  try {
    const list = Array.isArray(r) ? r : [r];
    return list.flatMap((q) => q.getAllSync() as KuzuRow[]);
  } finally {
    closeResult(r);
  }
}

/** Run one Cypher statement and return its rows (result closed). */
export function queryRows(conn: SyncQueryable, cypher: string): KuzuRow[] {
  return rowsOf(conn.querySync(cypher));
}

/** Run Cypher for its effect (write / DDL / CHECKPOINT) and close the result. */
export function runQuery(conn: SyncQueryable, cypher: string): void {
  closeResult(conn.querySync(cypher));
}
