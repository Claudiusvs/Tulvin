/**
 * Append-only journal of the graph state a rebuild cannot derive (#112 task B).
 *
 * Almost all of the Kùzu graph is a projection of `connectome.sqlite`: nodes,
 * the structural edges and the kNN similarity edges can be rebuilt from it.
 * What cannot be rebuilt is what the daemon LEARNS at runtime: plasticity
 * changes to RELATED edge weights (LTP / LTD / feedback), edges created by hand,
 * and edges removed by hand. Those deltas are written here, one row per applied
 * change, so `rebuild-graph --warm` can replay them on top of a cold rebuild.
 *
 * This module holds only types and pure helpers (no native imports), so the
 * Kùzu adapter, the SQLite adapter and the rebuild script can all share it.
 *
 * Rules:
 *   - Append-only. The SQLite table has triggers that abort UPDATE and DELETE.
 *   - One writer: the connectome daemon (the process that owns the Kùzu writer
 *     connection). Events are appended only AFTER the Kùzu write succeeded and
 *     only when it changed an edge, so the log is the diff, not the intent.
 *   - Replay order is `seq` order. `ts` is the wall-clock time of the change and
 *     becomes the edge's `last_updated` on replay.
 */

export const ENGRAM_EVENT_KINDS = ['edge_weight_delta', 'edge_manual_add', 'edge_remove'] as const;
export type EngramEventKind = (typeof ENGRAM_EVENT_KINDS)[number];

/** A plasticity change to a RELATED edge (KuzuAdapter.strengthenEdge / weakenEdge). */
export interface EdgeWeightDeltaPayload {
  from: string;
  to: string;
  /** strengthen = MERGE (create at 1+delta, else +delta); weaken = -delta floored at 0 on an existing edge. */
  op: 'strengthen' | 'weaken';
  delta: number;
  /** edge_type written by the change ('ltp', 'feedback', ... ; 'ltd' for weaken). */
  edge_type: string;
}

/** A RELATED edge created (or overwritten) by hand. */
export interface EdgeManualAddPayload {
  from: string;
  to: string;
  weight: number;
}

/** A RELATED edge deleted by hand. */
export interface EdgeRemovePayload {
  from: string;
  to: string;
}

export type EngramEventPayload =
  | EdgeWeightDeltaPayload
  | EdgeManualAddPayload
  | EdgeRemovePayload;

export type EngramEventInput =
  | { kind: 'edge_weight_delta'; ts: number; payload: EdgeWeightDeltaPayload }
  | { kind: 'edge_manual_add'; ts: number; payload: EdgeManualAddPayload }
  | { kind: 'edge_remove'; ts: number; payload: EdgeRemovePayload };

/** A stored event: the input plus its position in the log. */
export type EngramEvent = EngramEventInput & { seq: number };

/** Callback the Kùzu adapter calls after each applied, journal-worthy change. */
export type EngramEventSink = (event: EngramEventInput) => void;

export function isEngramEventKind(k: string): k is EngramEventKind {
  return (ENGRAM_EVENT_KINDS as readonly string[]).includes(k);
}

/**
 * DDL for the log. Kept here (and mirrored in schema/sqlite.sql) so an adapter
 * opened with a custom schema, or an older database, still gets the table.
 * Every statement is idempotent.
 */
export const ENGRAM_EVENTS_DDL = `
CREATE TABLE IF NOT EXISTS engram_events (
  seq     INTEGER PRIMARY KEY,
  ts      INTEGER NOT NULL,
  kind    TEXT NOT NULL CHECK (kind IN ('edge_weight_delta', 'edge_manual_add', 'edge_remove')),
  payload TEXT NOT NULL CHECK (json_valid(payload))
);
CREATE TRIGGER IF NOT EXISTS engram_events_no_update
  BEFORE UPDATE ON engram_events
  BEGIN SELECT RAISE(ABORT, 'engram_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS engram_events_no_delete
  BEFORE DELETE ON engram_events
  BEGIN SELECT RAISE(ABORT, 'engram_events is append-only'); END;
`;
