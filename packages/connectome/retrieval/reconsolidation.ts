/**
 * Reconsolidation window.
 *
 * Nader, Schafe, LeDoux 2000 established that retrieved memory traces
 * enter a labile state for a window of time during which they're open
 * to revision. Connectome uses an additive policy:
 * in-window updates create a NEW versioned engram with audit-trail
 * linkage via `parent_id`, never an in-place mutation. Out-of-window
 * updates create a fresh engram with no linkage requirement.
 *
 * Caveat (Edelson et al. 2011; Hardt et al. 2010): retrieval doesn't ALWAYS trigger reconsolidation in vivo.
 * Connectome's labile-window is intentionally conservative — every
 * retrieved engram is "labile" for the window; updates are always
 * additive, so a corrupted update can be reverted by reading the
 * audit-trail chain.
 */

import type { Storage, WriteEngramOptions } from '../storage';
import type { Engram } from '../types';
import { isEpisodic, isSemantic, isImplicit, isWorking, isProspective, isEpisodicGroup } from '../types';

const DEFAULT_LABILE_WINDOW_MS = 10 * 60 * 1000;  // 10 minutes (per spec)

export interface ReconsolidationTracker {
  /** Mark an engram as labile (entered after retrieval). */
  markLabile(engramId: string, now?: number): void;
  /** Is the engram still in the labile window? */
  isLabile(engramId: string, now?: number): boolean;
  /** Window duration in ms. */
  readonly windowMs: number;
  /** Force-clear an engram's labile state (e.g., after explicit reconsolidation). */
  clear(engramId: string): void;
  /** How many engrams are currently labile. */
  size(): number;
}

/**
 * In-memory tracker for the labile window. The reconsolidation update
 * itself happens via Storage.writeEngram; this tracker just answers
 * the "is this engram still in its labile window" question.
 */
export class InMemoryReconsolidationTracker implements ReconsolidationTracker {
  readonly windowMs: number;
  private labileSince = new Map<string, number>();

  constructor(windowMs = DEFAULT_LABILE_WINDOW_MS) {
    this.windowMs = windowMs;
  }

  markLabile(engramId: string, now = Date.now()): void {
    this.labileSince.set(engramId, now);
  }

  isLabile(engramId: string, now = Date.now()): boolean {
    const since = this.labileSince.get(engramId);
    if (since === undefined) return false;
    if (now - since > this.windowMs) {
      this.labileSince.delete(engramId);
      return false;
    }
    return true;
  }

  clear(engramId: string): void {
    this.labileSince.delete(engramId);
  }

  size(): number {
    return this.labileSince.size;
  }
}

export interface UpdateOptions extends WriteEngramOptions {
  /**
   * When `priorId` is in its labile window, the new engram links via
   * parent_id (audit trail). When out of window OR not previously
   * retrieved, the new engram is treated as a fresh write with no
   * linkage. Override here to force linkage regardless.
   */
  forceAuditLinkage?: boolean;
}

export interface UpdateResult {
  /** New engram id (different from priorId; new engram is the version). */
  newId: string;
  /** Whether the audit-trail link was applied. */
  auditLinked: boolean;
  /** Whether the prior was in its labile window at update time. */
  wasLabile: boolean;
}

/**
 * Apply a reconsolidation update — write a new engram derived from the
 * prior, with content overrides + (when in labile window or forced)
 * audit linkage via parent_id.
 *
 * The prior engram is NOT deleted or mutated. Callers can walk the
 * parent_id chain to reconstruct the version history.
 *
 * Type discipline: contentOverrides must match the prior engram's type.
 * The function preserves all base metadata except activation_strength
 * (reset to current of prior), updated_at (now), and parent_id (set
 * when linked).
 */
export async function reconsolidate<T extends Engram>(
  storage: Storage,
  tracker: ReconsolidationTracker,
  priorId: string,
  contentOverrides: Partial<T['content']>,
  options: UpdateOptions = {},
  now = Date.now(),
): Promise<UpdateResult> {
  const prior = storage.sqlite.get(priorId);
  if (!prior) {
    throw new Error(`reconsolidate: prior engram ${priorId} not found`);
  }
  const wasLabile = tracker.isLabile(priorId, now);
  const auditLinked = wasLabile || (options.forceAuditLinkage ?? false);

  const newEngram: Engram = buildVersion(prior, contentOverrides, auditLinked, now);
  await storage.writeEngram(newEngram, options);
  // After successful update, clear the prior's labile state — a single
  // reconsolidation per labile window is the canonical pattern.
  if (wasLabile) tracker.clear(priorId);
  return { newId: newEngram.id, auditLinked, wasLabile };
}

function buildVersion(prior: Engram, contentOverrides: any, auditLinked: boolean, now: number): Engram {
  // Discriminated-union-safe content merge
  let content: any;
  if (isEpisodic(prior)) content = { ...prior.content, ...contentOverrides };
  else if (isEpisodicGroup(prior)) content = { ...prior.content, ...contentOverrides };
  else if (isSemantic(prior)) content = { ...prior.content, ...contentOverrides };
  else if (isImplicit(prior)) content = { ...prior.content, ...contentOverrides };
  else if (isWorking(prior)) content = { ...prior.content, ...contentOverrides };
  else if (isProspective(prior)) content = { ...prior.content, ...contentOverrides };
  else throw new Error('reconsolidate: unknown engram type');

  return {
    ...prior,
    id: crypto.randomUUID(),
    created_at: now,
    updated_at: now,
    last_accessed: now,
    parent_id: auditLinked ? prior.id : undefined,
    content,
  } as Engram;
}

/** Walk the audit-trail chain from a leaf engram back to its root version. */
export function getVersionHistory(storage: Storage, engramId: string): Engram[] {
  const chain: Engram[] = [];
  const seen = new Set<string>();
  let current: Engram | null = storage.sqlite.get(engramId);
  while (current && !seen.has(current.id)) {
    chain.push(current);
    seen.add(current.id);
    current = current.parent_id ? storage.sqlite.get(current.parent_id) : null;
  }
  return chain;
}
