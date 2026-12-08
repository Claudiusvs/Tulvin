/**
 * `cortex_manage_database`: a read-only status report on the Connectome store
 * backing Cortex. (Re)ingest is the daemon's job, not a tool's, so there is
 * no rebuild operation. Sync only.
 */

import type { Connectome } from '@connectome';

export interface ManageDatabaseParams {
  /** Operation. Only `status` is supported in v1. */
  op?: 'status';
}

export interface CortexDatabaseStatus {
  op: 'status';
  /** Total engrams in the Connectome store (all sources). */
  totalEngrams: number;
  /** Whether the sqlite-vec ANN index is loaded. */
  vectorIndexReady: boolean;
}

export function manageDatabaseCore(connectome: Connectome, _params: ManageDatabaseParams = {}): CortexDatabaseStatus {
  return {
    op: 'status',
    totalEngrams: connectome.storage.sqlite.count(),
    vectorIndexReady: connectome.storage.sqlite.isVectorReady(),
  };
}
