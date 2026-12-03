/**
 * Predictive coding (AI-pragmatic).
 *
 * Rao & Ballard 1999 / Friston 2010 — operationalised as a context →
 * retrieval-pattern tracker + a `prefetch` API. NOT full hierarchical
 * variational inference; just the *principle* that the system
 * generates predictions about what to retrieve next given the current
 * context, and uses prediction-error ("surprise") as a learning signal.
 *
 * Algorithm:
 *   - For each retrieval, hash the query context to a small token-bag
 *     fingerprint. Store (fingerprint → list of (engramId, count)) in
 *     a sliding-window in-memory table (default 5000 events).
 *   - prefetch(context) returns the top-N engrams predicted by the
 *     fingerprint-matching entries in the table.
 *   - When `recordSurprise(retrieved)` is called after a real retrieval,
 *     compare retrieved engrams to the prefetched prediction; for each
 *     "surprise" (retrieved but not in prefetch), bump the engram's
 *     `salience_score` by `surpriseBoost` (default 0.05) AND add to the
 *     prediction table for future calls.
 */

import type { Storage } from '../storage';
import type { Engram } from '../types';

const TOKEN_RE = /[A-Za-z0-9]+/g;

function fingerprint(context: string, k = 8): string {
  const tokens = Array.from(context.toLowerCase().matchAll(TOKEN_RE), (m) => m[0])
    .filter((t) => t.length >= 3);
  // Top-k most frequent tokens (deterministic)
  const counts = new Map<string, number>();
  for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, k)
    .map(([t]) => t)
    .join('|');
}

interface PredictionEntry {
  engramId: string;
  count: number;
  lastSeen: number;
}

export interface PredictiveOptions {
  /** Max retained context-fingerprint entries. Default 1000. */
  maxFingerprints?: number;
  /** Per-retrieval surprise activation boost. Default 0.05. */
  surpriseBoost?: number;
  /** How many tokens make up a fingerprint. Default 8. */
  fingerprintSize?: number;
}

export interface PrefetchHit {
  engram: Engram;
  predictedScore: number;     // count-based [0,1]
}

export interface SurpriseResult {
  surprised: { engramId: string; salienceOld: number; salienceNew: number }[];
  matched: number;            // engrams that WERE in the prediction
}

export class PredictiveModel {
  private table = new Map<string, Map<string, PredictionEntry>>();
  private surpriseBoost: number;
  private maxFingerprints: number;
  private fingerprintSize: number;

  constructor(private storage: Storage, options: PredictiveOptions = {}) {
    this.surpriseBoost = options.surpriseBoost ?? 0.05;
    this.maxFingerprints = options.maxFingerprints ?? 1000;
    this.fingerprintSize = options.fingerprintSize ?? 8;
  }

  /**
   * Pre-activate engrams predicted to be relevant for `context`.
   * Returns at most `topN` hits ranked by predicted-score.
   */
  prefetch(context: string, topN = 10): PrefetchHit[] {
    const fp = fingerprint(context, this.fingerprintSize);
    const entries = this.table.get(fp);
    if (!entries) return [];
    // Score = count / maxCount  (normalised so top hit ≈ 1.0)
    let maxCount = 0;
    for (const e of entries.values()) maxCount = Math.max(maxCount, e.count);
    if (maxCount === 0) return [];
    const ranked = Array.from(entries.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, topN);
    return ranked
      .map((entry) => {
        const engram = this.storage.sqlite.get(entry.engramId);
        if (!engram) return null;
        return { engram, predictedScore: entry.count / maxCount };
      })
      .filter((x): x is PrefetchHit => x !== null);
  }

  /**
   * Record a real retrieval. Compares the retrieved engrams against the
   * model's prediction for `context`, then:
   *   - For each retrieved engram NOT in the prediction → surprise.
   *     Boost its salience_score + add it to the prediction table.
   *   - For each retrieved engram already in the prediction → matched.
   *     Increment its count + lastSeen.
   *
   * Returns the surprise + match counts (used by diagnostics).
   */
  async recordSurprise(context: string, retrieved: Engram[], now = Date.now()): Promise<SurpriseResult> {
    const fp = fingerprint(context, this.fingerprintSize);
    let entries = this.table.get(fp);
    if (!entries) {
      // Eviction: drop oldest fingerprint when over capacity
      if (this.table.size >= this.maxFingerprints) {
        const oldest = this.table.keys().next().value;
        if (oldest !== undefined) this.table.delete(oldest);
      }
      entries = new Map();
      this.table.set(fp, entries);
    }

    const predictedIds = new Set(entries.keys());
    const surprised: SurpriseResult['surprised'] = [];
    let matched = 0;

    const updateStmt = this.storage.sqlite.db.prepare(
      'UPDATE engrams SET salience_score = $s WHERE id = $id',
    );

    for (const engram of retrieved) {
      const prior = entries.get(engram.id);
      if (prior) {
        prior.count += 1;
        prior.lastSeen = now;
        matched += 1;
      } else {
        entries.set(engram.id, { engramId: engram.id, count: 1, lastSeen: now });
        // Surprise → boost salience
        if (engram.priority !== 'critical') {
          const newSalience = Math.min(1, engram.salience_score + this.surpriseBoost);
          if (Math.abs(newSalience - engram.salience_score) > 1e-9) {
            updateStmt.run({ $s: newSalience, $id: engram.id });
            surprised.push({
              engramId: engram.id,
              salienceOld: engram.salience_score,
              salienceNew: newSalience,
            });
          }
        }
      }
      predictedIds.delete(engram.id);
    }

    return { surprised, matched };
  }

  /** How many fingerprint contexts are in the table. */
  size(): number {
    return this.table.size;
  }

  /** Clear the prediction table. */
  clear(): void {
    this.table.clear();
  }
}
