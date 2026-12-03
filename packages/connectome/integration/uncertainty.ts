/**
 * Uncertainty surfacing.
 *
 * Friston 2010 free-energy principle (AI-pragmatic): the system tracks
 * per-engram `uncertainty` and prioritises actions that reduce it. The
 * composite-scoring step in retrieval/compose.ts already penalises high-
 * uncertainty engrams in action-driving queries; this module provides
 * the complementary "review surface" — an explicit list of high-
 * uncertainty engrams the user (or the spaced-rep pipe) should look at.
 */

import type { Storage } from '../storage';
import type { Engram, EngramType } from '../types';

export interface UncertaintySurfaceOptions {
  /** Minimum uncertainty value to include (0..1). Default 0.5. */
  threshold?: number;
  /** Cap the number of engrams returned. Default 50. */
  limit?: number;
  /** Restrict to specific engram types. Default: all. */
  types?: readonly EngramType[];
  /** Restrict by group_id (deployment scope). */
  group_id?: string;
}

export class UncertaintySurfacer {
  constructor(private storage: Storage) {}

  /**
   * Return engrams whose uncertainty exceeds the threshold, sorted
   * highest-uncertainty first.
   */
  surface(options: UncertaintySurfaceOptions = {}): Engram[] {
    const threshold = options.threshold ?? 0.5;
    const limit = options.limit ?? 50;
    const params: Record<string, string | number | null> = { $u: threshold, $limit: limit };
    let sql = `SELECT id FROM engrams WHERE uncertainty >= $u`;
    if (options.types && options.types.length > 0) {
      const placeholders = options.types.map((_, i) => `$t${i}`).join(',');
      sql += ` AND type IN (${placeholders})`;
      options.types.forEach((t, i) => {
        params[`$t${i}`] = t;
      });
    }
    if (options.group_id) {
      sql += ` AND group_id = $g`;
      params.$g = options.group_id;
    }
    sql += ` ORDER BY uncertainty DESC, last_accessed ASC LIMIT $limit`;
    const rows = this.storage.sqlite.db.prepare(sql).all(params) as Array<{ id: string }>;
    return rows
      .map((r) => this.storage.sqlite.get(r.id))
      .filter((e): e is Engram => e !== null);
  }

  /**
   * Set an engram's uncertainty (0..1). Used by predictive-coding's
   * surprise feedback + by callers who detect contradictions.
   */
  setUncertainty(engramId: string, uncertainty: number): void {
    const u = Math.max(0, Math.min(1, uncertainty));
    this.storage.sqlite.db
      .prepare('UPDATE engrams SET uncertainty = $u, updated_at = $t WHERE id = $id')
      .run({ $u: u, $t: Date.now(), $id: engramId });
  }

  /**
   * Aggregate uncertainty stats over the store. Useful for diagnostics
   * + the system-health uncertainty-distribution check.
   */
  stats(): { total: number; mean: number; max: number; aboveThreshold: number } {
    const rows = this.storage.sqlite.db
      .prepare('SELECT uncertainty FROM engrams')
      .all() as Array<{ uncertainty: number }>;
    if (rows.length === 0) return { total: 0, mean: 0, max: 0, aboveThreshold: 0 };
    const total = rows.length;
    let sum = 0;
    let max = 0;
    let aboveThreshold = 0;
    for (const r of rows) {
      sum += r.uncertainty;
      if (r.uncertainty > max) max = r.uncertainty;
      if (r.uncertainty >= 0.5) aboveThreshold += 1;
    }
    return { total, mean: sum / total, max, aboveThreshold };
  }
}
