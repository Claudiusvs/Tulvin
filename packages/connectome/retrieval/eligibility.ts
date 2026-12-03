/**
 * Eligibility traces + feedback API.
 *
 * Sutton & Barto (1998) temporal-difference learning. Every retrieved
 * engram receives an `eligibility_trace = 1.0` at the moment of recall;
 * the trace decays exponentially over a configurable window. When a
 * downstream outcome arrives (PASS / FAIL canary verdict, tool-success
 * signal, etc.), the system adjusts each engram's `activation_strength`
 * proportional to its current trace × outcome polarity:
 *
 *     activation += outcome × δ × eligibility_trace
 *
 * This closes the autonomy ↔ memory loop: engrams that contributed to
 * a successful action gain salience; those that contributed to a failure
 * lose it. Edges between contributing Semantic engrams strengthen on
 * PASS / weaken on FAIL via plasticity.ts:ltdFailureFeedback.
 */

import type { Storage } from '../storage';
import type { Engram } from '../types';
import { isSemantic } from '../types';

export interface EligibilityOptions {
  /** Trace half-life in milliseconds. Default 5 minutes. */
  traceHalfLifeMs?: number;
  /** Max activation_strength after a feedback bump (cap). Default 1.0. */
  activationCeiling?: number;
}

export interface FeedbackOptions extends EligibilityOptions {
  /** PASS adds δ × trace; FAIL subtracts. Default δ = 0.1. */
  delta?: number;
  /** Edge weight delta applied to Semantic-Semantic pairs. Default 0.05. */
  edgeDelta?: number;
  /** When set, only engrams with eligibility_trace ≥ this threshold are adjusted. Default 0.05. */
  minTrace?: number;
  /** Synthetic clock for tests. Defaults to Date.now(). */
  now?: number;
}

export type FeedbackOutcome = 'pass' | 'fail';

export interface FeedbackResult {
  /** Engrams whose activation_strength was adjusted. */
  adjusted: { id: string; oldActivation: number; newActivation: number; trace: number; delta: number }[];
  /** Edge updates between contributing Semantic pairs. */
  edgesAdjusted: { from: string; to: string; direction: 'strengthened' | 'weakened' }[];
}

const DEFAULT_HALF_LIFE_MS = 5 * 60 * 1000;
const DEFAULT_DELTA = 0.1;
const DEFAULT_EDGE_DELTA = 0.05;

/**
 * Bump an engram's eligibility_trace to 1.0 (called on retrieval).
 */
export function setEligibility(storage: Storage, engramId: string): void {
  storage.sqlite.db
    .prepare('UPDATE engrams SET eligibility_trace = 1.0 WHERE id = $id')
    .run({ $id: engramId });
}

/**
 * Bump traces for a list of engrams (post-retrieval batch).
 */
export function setEligibilityAll(storage: Storage, engramIds: readonly string[]): void {
  const stmt = storage.sqlite.db.prepare('UPDATE engrams SET eligibility_trace = 1.0 WHERE id = $id');
  for (const id of engramIds) stmt.run({ $id: id });
}

/**
 * Compute the current effective trace for an engram given its
 * `last_accessed` timestamp + the half-life.
 *
 * trace(t) = stored_trace × 0.5 ^ ((now - last_accessed) / halfLife)
 */
export function effectiveTrace(engram: Engram, options: EligibilityOptions = {}, now = Date.now()): number {
  const halfLife = options.traceHalfLifeMs ?? DEFAULT_HALF_LIFE_MS;
  const dt = Math.max(0, now - engram.last_accessed);
  return engram.eligibility_trace * Math.pow(0.5, dt / halfLife);
}

/**
 * Apply a feedback signal.
 *
 * If `engramRefs` is supplied, those engrams are adjusted directly using
 * their (decayed) trace. If omitted, every engram with an effective
 * trace ≥ minTrace is selected automatically.
 *
 * Adjustment:
 *   activation_strength += outcomeSign × delta × trace   (clamped to [floor, ceiling])
 *
 * For PASS, contributing Semantic-Semantic pairs strengthen via
 * Storage.kuzu.strengthenEdge. For FAIL, they weaken via
 * Storage.kuzu.weakenEdge. Critical-priority engrams are exempt from
 * activation adjustment (their state is constraint-pinned).
 */
export function applyFeedback(
  storage: Storage,
  outcome: FeedbackOutcome,
  engramRefs: readonly string[] | undefined,
  options: FeedbackOptions = {},
): FeedbackResult {
  const delta = options.delta ?? DEFAULT_DELTA;
  const edgeDelta = options.edgeDelta ?? DEFAULT_EDGE_DELTA;
  const ceiling = options.activationCeiling ?? 1.0;
  const minTrace = options.minTrace ?? 0.05;
  const now = options.now ?? Date.now();
  const sign = outcome === 'pass' ? 1 : -1;

  // Resolve target engrams
  let targets: Engram[];
  if (engramRefs && engramRefs.length > 0) {
    targets = engramRefs
      .map((id) => storage.sqlite.get(id))
      .filter((e): e is Engram => e !== null);
  } else {
    const rows = storage.sqlite.db
      .prepare('SELECT id FROM engrams WHERE eligibility_trace > 0')
      .all() as Array<{ id: string }>;
    targets = rows
      .map((r) => storage.sqlite.get(r.id))
      .filter((e): e is Engram => e !== null);
  }

  const adjusted: FeedbackResult['adjusted'] = [];
  const updateStmt = storage.sqlite.db.prepare(
    'UPDATE engrams SET activation_strength = $a WHERE id = $id',
  );

  // Select engrams whose effective trace passes the threshold + adjust them
  const contributing: Engram[] = [];
  for (const engram of targets) {
    if (engram.priority === 'critical') continue;
    const trace = effectiveTrace(engram, options, now);
    if (trace < minTrace) continue;
    contributing.push(engram);
    const stepped = sign * delta * trace;
    const floor = engram.decay_floor ?? 0;
    const next = Math.max(floor, Math.min(ceiling, engram.activation_strength + stepped));
    if (Math.abs(next - engram.activation_strength) < 1e-9) continue;
    updateStmt.run({ $a: next, $id: engram.id });
    adjusted.push({
      id: engram.id,
      oldActivation: engram.activation_strength,
      newActivation: next,
      trace,
      delta: stepped,
    });
  }

  // Edge adjustments between contributing Semantic pairs
  const edgesAdjusted: FeedbackResult['edgesAdjusted'] = [];
  const semantics = contributing.filter(isSemantic);
  for (let i = 0; i < semantics.length; i++) {
    for (let j = i + 1; j < semantics.length; j++) {
      try {
        if (outcome === 'pass') {
          storage.kuzu.strengthenEdge(semantics[i].id, semantics[j].id, edgeDelta, 'feedback');
          storage.kuzu.strengthenEdge(semantics[j].id, semantics[i].id, edgeDelta, 'feedback');
          edgesAdjusted.push({ from: semantics[i].id, to: semantics[j].id, direction: 'strengthened' });
        } else {
          storage.kuzu.weakenEdge(semantics[i].id, semantics[j].id, edgeDelta);
          storage.kuzu.weakenEdge(semantics[j].id, semantics[i].id, edgeDelta);
          edgesAdjusted.push({ from: semantics[i].id, to: semantics[j].id, direction: 'weakened' });
        }
      } catch {
        // graph mirror best-effort
      }
    }
  }

  return { adjusted, edgesAdjusted };
}

/**
 * Decay all eligibility traces by the half-life rule. Persists the new
 * trace value. Intended to run periodically (e.g., once per minute) so
 * the database value tracks the effective trace; callers that don't run
 * the batch can still rely on `effectiveTrace()` returning the right
 * decayed value at read time.
 */
export function decayEligibilityTraces(
  storage: Storage,
  options: EligibilityOptions = {},
  now = Date.now(),
): { scanned: number; decayed: number } {
  const halfLife = options.traceHalfLifeMs ?? DEFAULT_HALF_LIFE_MS;
  const rows = storage.sqlite.db
    .prepare('SELECT id, last_accessed, eligibility_trace FROM engrams WHERE eligibility_trace > 0')
    .all() as Array<{ id: string; last_accessed: number; eligibility_trace: number }>;
  const updateStmt = storage.sqlite.db.prepare(
    'UPDATE engrams SET eligibility_trace = $t WHERE id = $id',
  );
  let decayed = 0;
  for (const row of rows) {
    const dt = Math.max(0, now - row.last_accessed);
    const next = row.eligibility_trace * Math.pow(0.5, dt / halfLife);
    if (Math.abs(next - row.eligibility_trace) < 1e-9) continue;
    updateStmt.run({ $t: next < 1e-6 ? 0 : next, $id: row.id });
    decayed += 1;
  }
  return { scanned: rows.length, decayed };
}
