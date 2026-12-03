/**
 * Spaced-repetition algorithms.
 *
 * Pure functions over `ReviewState`. Three algorithms:
 *   - SM-2 (Wozniak SuperMemo)
 *   - FSRS (Free Spaced Repetition Scheduler — modern, replaces SM-2 in
 *           open-source Anki forks)
 *   - Leitner (5-box discrete intervals)
 *
 * Connectome stores the per-engram `review_state`; a learning UI can be built
 * on top of `connectome.review.due` etc.
 *
 * Cognitive-science basis: Ebbinghaus 1885 forgetting curve; Bjork
 * 1994 desirable-difficulty + spacing-effect; Xue et al. 2010
 * study-phase-retrieval explanation of the spacing effect.
 */

import type { ReviewState, ReviewAlgorithm, ReviewDifficulty } from '../types';

const DAY = 24 * 60 * 60 * 1000;

// ─── SM-2 (Wozniak) ────────────────────────────────────────────────────────

/**
 * SM-2 transition: returns the new ReviewState after a review with the
 * given difficulty. Quality scoring follows the canonical mapping:
 *   again → q=1; hard → q=3; good → q=4; easy → q=5
 * (treating 'again' as a lapse → repetition-count reset).
 */
export function sm2Update(state: ReviewState, difficulty: ReviewDifficulty, now = Date.now()): ReviewState {
  const q = qualityFromDifficulty(difficulty);
  const lapsed = q < 3;
  let { ease_factor, interval_days, review_count, lapse_count } = state;

  // SM-2 ease-factor update
  ease_factor = Math.max(1.3, ease_factor + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)));

  if (lapsed) {
    interval_days = 1;
    lapse_count += 1;
  } else if (review_count === 0) {
    interval_days = 1;
  } else if (review_count === 1) {
    interval_days = 6;
  } else {
    interval_days = Math.round(interval_days * ease_factor);
  }

  return {
    ...state,
    algorithm: 'sm2',
    ease_factor,
    interval_days,
    next_due: now + interval_days * DAY,
    last_reviewed: now,
    review_count: review_count + 1,
    lapse_count,
    last_difficulty: difficulty,
  };
}

function qualityFromDifficulty(d: ReviewDifficulty): number {
  switch (d) {
    case 'again': return 1;
    case 'hard':  return 3;
    case 'good':  return 4;
    case 'easy':  return 5;
  }
}

// ─── FSRS (Free Spaced Repetition Scheduler) ──────────────────────────────

/**
 * FSRS-lite — implements the core stability + difficulty update from
 * the FSRS-4 paper (a numerical model of the forgetting curve fitted
 * to large-scale Anki review logs). This implementation uses the
 * default FSRS-4 weights; full per-user weight optimization is a
 * v0.2 extension.
 *
 * State extension: we store FSRS's `stability` + `difficulty` in
 * review_state.metadata if needed; for the common path we project
 * onto interval_days + ease_factor for compatibility with .
 */
export function fsrsUpdate(state: ReviewState, difficulty: ReviewDifficulty, now = Date.now()): ReviewState {
  const rating = ratingFromDifficulty(difficulty);
  const lapsed = rating === 1;

  // Days elapsed since last review
  const elapsedDays = Math.max(1, (now - state.last_reviewed) / DAY);

  // FSRS-4 default weights (subset; compact form sufficient for Connectome)
  const W = {
    initialStability: [0.4, 0.6, 2.4, 5.8],   // [again, hard, good, easy]
    difficultyDelta: [-0.7, -0.3, 0.0, 0.4],
    desiredRetention: 0.9,
  };

  const isFirst = state.review_count === 0;

  let newStability: number;
  let newDifficulty: number;
  if (isFirst) {
    newStability = W.initialStability[rating - 1];
    newDifficulty = 5.5 - W.difficultyDelta[rating - 1];
  } else {
    const prevStability = state.interval_days || 1;
    const prevDifficulty = clamp(11 - state.ease_factor * 2, 1, 10);
    if (lapsed) {
      newStability = Math.max(0.1, prevStability * 0.2);
    } else {
      const stabilityFactor =
        Math.exp(-W.difficultyDelta[rating - 1]) * (1 + Math.log(elapsedDays + 1) * 0.1);
      newStability = prevStability * stabilityFactor;
    }
    newDifficulty = clamp(prevDifficulty - W.difficultyDelta[rating - 1], 1, 10);
  }

  const newInterval = Math.max(
    1,
    Math.round(newStability * Math.log(W.desiredRetention) / Math.log(0.9)),
  );

  return {
    ...state,
    algorithm: 'fsrs',
    ease_factor: clamp(11 - newDifficulty * 0.5, 1.3, 5.0),
    interval_days: newInterval,
    next_due: now + newInterval * DAY,
    last_reviewed: now,
    review_count: state.review_count + 1,
    lapse_count: state.lapse_count + (lapsed ? 1 : 0),
    last_difficulty: difficulty,
  };
}

function ratingFromDifficulty(d: ReviewDifficulty): 1 | 2 | 3 | 4 {
  switch (d) {
    case 'again': return 1;
    case 'hard':  return 2;
    case 'good':  return 3;
    case 'easy':  return 4;
  }
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

// ─── Leitner (5-box discrete) ──────────────────────────────────────────────

/**
 * Leitner box system: 5 boxes with intervals [1, 3, 7, 14, 30] days.
 * Promotion on success, demotion-to-box-1 on failure. Encoded into
 * `review_state.interval_days` (the box's interval) + `ease_factor`
 * (re-purposed to hold the box number 1..5).
 */
const LEITNER_BOXES = [1, 3, 7, 14, 30] as const;

export function leitnerUpdate(state: ReviewState, difficulty: ReviewDifficulty, now = Date.now()): ReviewState {
  let box = state.ease_factor >= 1 && state.ease_factor <= 5 ? Math.round(state.ease_factor) : 1;
  let lapsed = false;
  if (difficulty === 'again') {
    box = 1;
    lapsed = true;
  } else {
    box = Math.min(5, box + 1);
  }
  const interval = LEITNER_BOXES[box - 1];
  return {
    ...state,
    algorithm: 'leitner',
    ease_factor: box,
    interval_days: interval,
    next_due: now + interval * DAY,
    last_reviewed: now,
    review_count: state.review_count + 1,
    lapse_count: state.lapse_count + (lapsed ? 1 : 0),
    last_difficulty: difficulty,
  };
}

// ─── Dispatcher ────────────────────────────────────────────────────────────

/** Apply a review to the engram's review state via the configured algorithm. */
export function applyReview(state: ReviewState, difficulty: ReviewDifficulty, now = Date.now()): ReviewState {
  switch (state.algorithm) {
    case 'sm2': return sm2Update(state, difficulty, now);
    case 'fsrs': return fsrsUpdate(state, difficulty, now);
    case 'leitner': return leitnerUpdate(state, difficulty, now);
  }
}

/** Initial state for an engram entering the spaced-rep schedule. */
export function initialReviewState(algorithm: ReviewAlgorithm = 'sm2', now = Date.now()): ReviewState {
  return {
    enabled: true,
    algorithm,
    ease_factor: algorithm === 'leitner' ? 1 : 2.5,
    interval_days: 1,
    next_due: now + DAY,
    last_reviewed: now,
    review_count: 0,
    lapse_count: 0,
    last_difficulty: null,
  };
}
