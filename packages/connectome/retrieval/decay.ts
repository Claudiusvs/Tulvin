/**
 * Use-dependent decay.
 *
 * Per-type exponential decay applied to `activation_strength`, bounded
 * below by `decay_floor` (Bahrick 1984 permastore: well-learned material
 * asymptotes rather than decays to zero).
 *
 *   activation(t) = max(decay_floor,
 *                       activation_at_last_access × exp(-λ × Δt))
 *
 * Where Δt = now - last_accessed, λ is the per-type decay rate. This
 * function applies the decay in batch for either a whole store or a
 * type-filtered subset.
 *
 * Intended use:
 *   - A scheduled nightly job calls `decayAll(connectome)`
 *     once per day.
 *   - Tests can fast-forward by passing a synthetic `now`.
 */

import type { Storage } from '../storage';
import type { EngramType, Engram } from '../types';
import { DEFAULT_DECAY_LAMBDAS } from './types';

export interface DecayResult {
  scanned: number;
  decayed: number;          // engrams whose activation actually changed
  flooredAtBahrick: number; // engrams that hit their decay_floor
  perType: Record<string, { scanned: number; decayed: number }>;
}

export interface DecayOptions {
  /** Override default per-type λ values. */
  lambdas?: Partial<Record<EngramType, number>>;
  /** When set, only decay engrams of these types. */
  types?: readonly EngramType[];
  /** Synthetic clock for tests. Defaults to Date.now(). */
  now?: number;
  /** Skip writing back to SQLite; useful for dry-run analysis. */
  dryRun?: boolean;
  /** Engrams with priority='critical' are exempt from decay. Default true. */
  exemptCritical?: boolean;
}

/**
 * Decay a single engram in memory. Returns the new activation_strength
 * and whether the floor was hit. Does not persist.
 */
export function computeDecayedActivation(
  engram: Engram,
  options: DecayOptions = {},
): { newActivation: number; flooredAtBahrick: boolean } {
  const lambdas = { ...DEFAULT_DECAY_LAMBDAS, ...(options.lambdas ?? {}) };
  const lambda = lambdas[engram.type];
  if (!lambda) {
    return { newActivation: engram.activation_strength, flooredAtBahrick: false };
  }
  const now = options.now ?? Date.now();
  const dt = Math.max(0, now - engram.last_accessed);
  const floor = engram.decay_floor ?? 0;
  const decayed = engram.activation_strength * Math.exp(-lambda * dt);
  const next = Math.max(floor, decayed);
  return { newActivation: next, flooredAtBahrick: decayed < floor };
}

/**
 * Apply use-dependent decay to all engrams in storage.
 *
 * Persists the new activation_strength via SQLite UPDATE — does not
 * touch other fields, embeddings, or the Kuzu mirror (Kuzu's
 * activation_strength is a derived index that gets refreshed when the
 * engram is next mirrored or by an explicit Phase-4b sync pass).
 */
export function decayAll(storage: Storage, options: DecayOptions = {}): DecayResult {
  const types = options.types ?? (Object.keys(DEFAULT_DECAY_LAMBDAS) as EngramType[]);
  const exemptCritical = options.exemptCritical ?? true;

  let scanned = 0;
  let decayed = 0;
  let flooredAtBahrick = 0;
  const perType: DecayResult['perType'] = {};
  for (const t of types) perType[t] = { scanned: 0, decayed: 0 };

  const updateStmt = storage.sqlite.db.prepare(
    'UPDATE engrams SET activation_strength = $a WHERE id = $id',
  );

  for (const t of types) {
    const engrams = storage.sqlite.listByType(t, 1_000_000);
    for (const engram of engrams) {
      scanned += 1;
      perType[t].scanned += 1;

      if (exemptCritical && engram.priority === 'critical') continue;

      const { newActivation, flooredAtBahrick: floored } = computeDecayedActivation(engram, options);
      const changed = Math.abs(newActivation - engram.activation_strength) > 1e-9;
      if (!changed) continue;

      decayed += 1;
      perType[t].decayed += 1;
      if (floored) flooredAtBahrick += 1;

      if (!options.dryRun) {
        updateStmt.run({ $a: newActivation, $id: engram.id });
      }
    }
  }

  return { scanned, decayed, flooredAtBahrick, perType };
}
