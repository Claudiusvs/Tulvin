/**
 * Plasticity mechanisms.
 *
 * Five canonical plasticity rules from cognitive neuroscience, applied
 * at AI-pragmatic granularity:
 *
 *   - Hebbian retrieval-strengthening (Hebb 1949 + Linton 1975 retrieval-
 *     strengthens-trace): activation_strength += δ on every read.
 *   - LTP (Bliss & Lømo 1973): co-retrieved engram pairs gain edge weight
 *     in the Kuzu graph.
 *   - LTD (Ito 1989): engrams retrieved but downstream-failed lose
 *     activation; contributing edges weaken.
 *   - Anti-Hebbian (decorrelation): engrams retrieved in mutually-
 *     exclusive contexts within a session weaken their edge.
 *   - STDP (Markram et al. 1997) at session-scale: timing within the
 *     retrieval session matters — co-retrieval inside a tight time
 *     window strengthens; cross-context across sessions decorrelates.
 *
 * STDP/LTP/anti-Hebbian operate over a `RetrievalSession` (see session.ts)
 * which tracks in-process retrievals; the per-call `Hebbian` lives here.
 */

import type { Storage } from '../storage';
import type { Engram, EngramType } from '../types';
import { isSemantic } from '../types';
import { DEFAULT_HEBBIAN_DELTAS } from './types';
import type { RetrievalSession } from './session';

const ACTIVATION_CEILING = 1.0;

// ─── Hebbian retrieval-strengthening ──────────────────────────────────────

export interface HebbianResult {
  oldActivation: number;
  newActivation: number;
  delta: number;
}

/**
 * Increment an engram's activation_strength by the per-type Hebbian δ
 * (capped at ACTIVATION_CEILING). Persists via SQLite UPDATE.
 *
 * Returns the old + new activation; useful for diagnostics.
 */
export function hebbianStrengthen(
  storage: Storage,
  engram: Engram,
  deltas: Partial<Record<EngramType, number>> = {},
): HebbianResult {
  const delta = deltas[engram.type] ?? DEFAULT_HEBBIAN_DELTAS[engram.type];
  const oldActivation = engram.activation_strength;
  const newActivation = Math.min(ACTIVATION_CEILING, oldActivation + delta);
  if (Math.abs(newActivation - oldActivation) < 1e-9) {
    return { oldActivation, newActivation, delta };
  }
  storage.sqlite.db
    .prepare('UPDATE engrams SET activation_strength = $a WHERE id = $id')
    .run({ $a: newActivation, $id: engram.id });
  return { oldActivation, newActivation, delta };
}

/**
 * Apply Hebbian strengthening to every engram in a result list.
 * Returns the per-engram strengthening events.
 */
export function hebbianStrengthenAll(
  storage: Storage,
  engrams: Engram[],
  deltas: Partial<Record<EngramType, number>> = {},
): Map<string, HebbianResult> {
  const out = new Map<string, HebbianResult>();
  for (const e of engrams) {
    out.set(e.id, hebbianStrengthen(storage, e, deltas));
  }
  return out;
}

// ─── LTP (co-retrieval edge strengthening) ─────────────────────────────────

export interface LtpOptions {
  /** Edge-weight increment per co-retrieval. Default 0.1. */
  delta?: number;
  /** Skip pairs with both engrams of priority='low'. Default true. */
  skipLowPriority?: boolean;
}

/**
 * For every PAIR of co-retrieved Semantic engrams in the result, increment
 * the Kuzu edge weight (LTP). Non-semantic engrams skipped (the graph
 * layer indexes Semantic + EpisodicGroup primarily; Semantic-Semantic
 * is the canonical LTP relationship).
 */
export function ltpCoActivate(
  storage: Storage,
  engrams: Engram[],
  options: LtpOptions = {},
): { pairsStrengthened: number } {
  const delta = options.delta ?? 0.1;
  const skipLow = options.skipLowPriority ?? true;
  const semantics = engrams.filter(isSemantic);
  let pairs = 0;
  for (let i = 0; i < semantics.length; i++) {
    for (let j = i + 1; j < semantics.length; j++) {
      const a = semantics[i];
      const b = semantics[j];
      if (skipLow && a.priority === 'low' && b.priority === 'low') continue;
      // Bidirectional edges: strengthen both directions for co-retrieval
      storage.kuzu.strengthenEdge(a.id, b.id, delta, 'ltp');
      storage.kuzu.strengthenEdge(b.id, a.id, delta, 'ltp');
      pairs += 1;
    }
  }
  return { pairsStrengthened: pairs };
}

// ─── LTD (failed retrieval / negative feedback) ────────────────────────────

export interface LtdOptions {
  /** Activation decrement per failed engram. Default 0.05. */
  activationDelta?: number;
  /** Edge-weight decrement when failure spans a pair of engrams. Default 0.05. */
  edgeDelta?: number;
}

/**
 * Process a "downstream-failed" feedback signal for one or more engrams.
 * Decrements activation_strength on the failed engrams (floored at
 * decay_floor); when ≥2 failed engrams are Semantic, weakens the
 * connecting edges as a co-failure signal.
 *
 * Wired to the public `connectome.feedback(outcome, engram_refs)` API;
 * exposed here so per-type retrievers + tests can apply it.
 */
export function ltdFailureFeedback(
  storage: Storage,
  failedEngrams: Engram[],
  options: LtdOptions = {},
): { engramsWeakened: number; edgesWeakened: number } {
  const aDelta = options.activationDelta ?? 0.05;
  const eDelta = options.edgeDelta ?? 0.05;
  let engramsWeakened = 0;
  let edgesWeakened = 0;

  const updateStmt = storage.sqlite.db.prepare(
    'UPDATE engrams SET activation_strength = $a WHERE id = $id',
  );

  for (const e of failedEngrams) {
    if (e.priority === 'critical') continue;
    const floor = e.decay_floor ?? 0;
    const next = Math.max(floor, e.activation_strength - aDelta);
    if (Math.abs(next - e.activation_strength) < 1e-9) continue;
    updateStmt.run({ $a: next, $id: e.id });
    engramsWeakened += 1;
  }

  const semantics = failedEngrams.filter(isSemantic);
  for (let i = 0; i < semantics.length; i++) {
    for (let j = i + 1; j < semantics.length; j++) {
      storage.kuzu.weakenEdge(semantics[i].id, semantics[j].id, eDelta);
      storage.kuzu.weakenEdge(semantics[j].id, semantics[i].id, eDelta);
      edgesWeakened += 1;
    }
  }

  return { engramsWeakened, edgesWeakened };
}

// ─── Anti-Hebbian (cross-context decorrelation) ────────────────────────────

export interface AntiHebbOptions {
  delta?: number;          // edge weakening per anti-Hebbian update; default 0.05
}

/**
 * Decorrelate engrams that appear together but in mutually-exclusive
 * contexts. Caller supplies the mutually-exclusive groups (each group
 * is a set of engram ids retrieved in a context that is "opposing"
 * to other groups). This function weakens the edges *between* groups.
 */
export function antiHebbDecorrelate(
  storage: Storage,
  groups: Engram[][],
  options: AntiHebbOptions = {},
): { edgesWeakened: number } {
  const delta = options.delta ?? 0.05;
  let edgesWeakened = 0;
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) {
      const groupI = groups[i].filter(isSemantic);
      const groupJ = groups[j].filter(isSemantic);
      for (const a of groupI) {
        for (const b of groupJ) {
          storage.kuzu.weakenEdge(a.id, b.id, delta);
          storage.kuzu.weakenEdge(b.id, a.id, delta);
          edgesWeakened += 1;
        }
      }
    }
  }
  return { edgesWeakened };
}

// ─── STDP at session-scale ─────────────────────────────────────────────────

export interface StdpOptions {
  /**
   * Within-window time delta in milliseconds. Pairs co-retrieved within
   * this window get LTP; pairs across the window get LTD. Default 60s.
   */
  windowMs?: number;
  /** LTP delta. Default 0.1. */
  ltpDelta?: number;
  /** LTD delta. Default 0.05. */
  ltdDelta?: number;
}

/**
 * Walk the session's retrieval log + apply STDP-by-timing rules to
 * Semantic-Semantic pairs:
 *   |Δt| < windowMs  → strengthen edges between the two engrams
 *   |Δt| >= windowMs → weaken edges (decorrelate sequential-context pairs)
 *
 * Bidirectional. Skips low-priority pairs.
 */
export function stdpSessionPass(
  storage: Storage,
  session: RetrievalSession,
  options: StdpOptions = {},
): { pairsStrengthened: number; pairsWeakened: number } {
  const windowMs = options.windowMs ?? 60_000;
  const ltpDelta = options.ltpDelta ?? 0.1;
  const ltdDelta = options.ltdDelta ?? 0.05;
  const events = session.allEvents();

  let strengthened = 0;
  let weakened = 0;

  const semantics = events.filter((ev) => ev.engramType === 'semantic');
  for (let i = 0; i < semantics.length; i++) {
    for (let j = i + 1; j < semantics.length; j++) {
      const a = semantics[i];
      const b = semantics[j];
      const dt = Math.abs(a.timestamp - b.timestamp);
      if (dt < windowMs) {
        storage.kuzu.strengthenEdge(a.engramId, b.engramId, ltpDelta, 'ltp');
        storage.kuzu.strengthenEdge(b.engramId, a.engramId, ltpDelta, 'ltp');
        strengthened += 1;
      } else {
        storage.kuzu.weakenEdge(a.engramId, b.engramId, ltdDelta);
        storage.kuzu.weakenEdge(b.engramId, a.engramId, ltdDelta);
        weakened += 1;
      }
    }
  }
  return { pairsStrengthened: strengthened, pairsWeakened: weakened };
}
