/**
 * RetrievalSession.
 *
 * In-process tracker for retrievals within a single session. Backbone
 * for in-session plasticity passes:
 *   - LTP: pairs of engrams retrieved in the same session strengthen
 *   - STDP: timing within the session affects edge updates
 *   - Anti-Hebbian: groups of engrams retrieved in opposing contexts
 *     decorrelate
 *   - Spreading-activation pre-activation: prior retrievals seed the
 *     activation map for downstream queries
 *
 * Sessions are scoped by `session_id` (mirrors WorkingEngram session
 * scoping). The retrieval engine creates one per `connectome.retrieve()`
 * call when `query.session_id` is supplied; sessions live in-memory
 * for the duration of the process.
 */

import type { EngramType } from '../types';

export interface RetrievalEvent {
  engramId: string;
  engramType: EngramType;
  timestamp: number;
  /** Free-form context tag — used for anti-Hebbian opposing-context detection. */
  contextTag?: string;
  /** Score this engram earned in the retrieval that surfaced it. */
  score?: number;
}

/**
 * In-memory retrieval session. Bounded by `maxEvents` (default 200) to
 * prevent unbounded growth on long-running sessions. Eviction is FIFO.
 */
export class RetrievalSession {
  readonly sessionId: string;
  private events: RetrievalEvent[] = [];
  private readonly maxEvents: number;
  /** Pre-activation map: engramId → cumulative pre-activation boost. */
  preActivation = new Map<string, number>();

  constructor(sessionId: string, maxEvents = 200) {
    this.sessionId = sessionId;
    this.maxEvents = maxEvents;
  }

  /** Record a single retrieval event. */
  record(event: RetrievalEvent): void {
    this.events.push(event);
    if (this.events.length > this.maxEvents) {
      this.events.splice(0, this.events.length - this.maxEvents);
    }
  }

  /** All events recorded, in insertion order. */
  allEvents(): readonly RetrievalEvent[] {
    return this.events;
  }

  /** Events in the most recent N milliseconds. */
  recentEvents(windowMs: number, now = Date.now()): RetrievalEvent[] {
    const cutoff = now - windowMs;
    return this.events.filter((e) => e.timestamp >= cutoff);
  }

  /** Group events by contextTag for anti-Hebbian opposing-context analysis. */
  byContext(): Map<string | undefined, RetrievalEvent[]> {
    const groups = new Map<string | undefined, RetrievalEvent[]>();
    for (const e of this.events) {
      const key = e.contextTag;
      const arr = groups.get(key) ?? [];
      arr.push(e);
      groups.set(key, arr);
    }
    return groups;
  }

  /** Add to pre-activation map (used by spreading activation). */
  preActivate(engramId: string, boost: number): void {
    this.preActivation.set(engramId, (this.preActivation.get(engramId) ?? 0) + boost);
  }

  /** Get the cumulative pre-activation boost for an engram. */
  getPreActivation(engramId: string): number {
    return this.preActivation.get(engramId) ?? 0;
  }

  /** Number of events recorded so far. */
  size(): number {
    return this.events.length;
  }

  /** Wipe the session. */
  clear(): void {
    this.events.length = 0;
    this.preActivation.clear();
  }
}

/**
 * Process-wide registry of in-flight RetrievalSessions. Sessions are
 * retained until explicitly closed; long-running daemons should call
 * `closeSession()` to release memory.
 */
export class SessionRegistry {
  private sessions = new Map<string, RetrievalSession>();

  get(sessionId: string): RetrievalSession {
    let s = this.sessions.get(sessionId);
    if (!s) {
      s = new RetrievalSession(sessionId);
      this.sessions.set(sessionId, s);
    }
    return s;
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  close(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  size(): number {
    return this.sessions.size;
  }

  clear(): void {
    this.sessions.clear();
  }
}
