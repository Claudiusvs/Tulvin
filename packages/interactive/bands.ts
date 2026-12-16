/**
 * bands.ts — model-band selection with hysteresis.
 *
 * Triage can recommend a band per message. Switching models mid-conversation
 * invalidates the prompt cache, so upgrades switch at once and downgrades or
 * sideways moves need the same recommendation twice in a row.
 */

import type { BandName } from './config.js';

export const BAND_RANK: Record<BandName, number> = { fast: 1, standard: 2, deep: 3 };

export interface BandState {
  current: BandName;
  /** A non-upgrade seen once, waiting for confirmation. */
  pending: BandName | null;
}

export interface BandDecision {
  state: BandState;
  /** True when the caller should switch to state.current now. */
  switched: boolean;
}

/** Pure: next band state given a recommendation. */
export function nextBand(state: BandState, recommended: BandName | undefined): BandDecision {
  if (!recommended || recommended === state.current) {
    return { state: { current: state.current, pending: null }, switched: false };
  }
  const upgrade = BAND_RANK[recommended] > BAND_RANK[state.current];
  if (upgrade || state.pending === recommended) {
    return { state: { current: recommended, pending: null }, switched: true };
  }
  return { state: { current: state.current, pending: recommended }, switched: false };
}
