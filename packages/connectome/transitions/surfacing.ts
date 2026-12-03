/**
 * Surfacing: Implicit → Episodic.
 *
 * Periodic metamemory analysis surfaces high-firing Implicit patterns
 * as conscious Episodic reflections — "I notice I always X when Y".
 * The reflection becomes a normal Episodic that downstream consolidation
 * can re-promote, closing the implicit ⇄ explicit loop.
 *
 * Heuristic (LLM optional; deterministic by default):
 *   - Find Implicits with retrieval_count ≥ `firingThreshold` (default 5)
 *     that haven't been surfaced in the last `cooldownDays` (default 30).
 *   - For each, write an Episodic engram with:
 *       description = "I notice I always [action] when [trigger_pattern]"
 *       source = "metamemory:surfacing"
 *       parent_group_id = undefined (caller can wire to a group later)
 *   - Tag the Implicit with a `metadata.last_surfaced_at` timestamp so
 *     it isn't surfaced again until the cooldown elapses.
 */

import type { Storage } from '../storage';
import {
  createBaseEngram,
  type ImplicitEngram,
  type EpisodicEngram,
  type EpisodicContent,
  isImplicit,
} from '../types';
import type { LlmSummarizer } from './llm';

export interface SurfacingOptions {
  firingThreshold?: number;
  cooldownDays?: number;
  maxPerRun?: number;
  /** Optional LLM polish — when set, rewrites the reflection in natural language. */
  llm?: LlmSummarizer;
  now?: number;
}

export interface SurfacingResult {
  implicitsScanned: number;
  candidatesAboveThreshold: number;
  episodicsSurfaced: { id: string; sourceImplicitId: string }[];
  cooldownSkipped: number;
}

const DAY = 24 * 60 * 60 * 1000;

export class Surfacer {
  constructor(private storage: Storage) {}

  async run(options: SurfacingOptions = {}): Promise<SurfacingResult> {
    const firingThreshold = options.firingThreshold ?? 5;
    const cooldownDays = options.cooldownDays ?? 30;
    const maxPerRun = options.maxPerRun ?? 20;
    const now = options.now ?? Date.now();

    const rows = this.storage.sqlite.db
      .prepare(
        `SELECT * FROM engrams
         WHERE type = 'implicit' AND retrieval_count >= $threshold
         ORDER BY retrieval_count DESC LIMIT $limit`,
      )
      .all({ $threshold: firingThreshold, $limit: maxPerRun * 2 });

    const candidates = rows
      .map((row: any) => this.storage.sqlite.get(row.id))
      .filter((e: any): e is ImplicitEngram => e !== null && isImplicit(e));

    const surfaced: SurfacingResult['episodicsSurfaced'] = [];
    let cooldownSkipped = 0;
    const cooldownMs = cooldownDays * DAY;

    for (const implicit of candidates) {
      if (surfaced.length >= maxPerRun) break;
      const lastSurfaced = (implicit.metadata?.last_surfaced_at as number | undefined) ?? 0;
      if (now - lastSurfaced < cooldownMs) {
        cooldownSkipped += 1;
        continue;
      }
      const ep = await this.surfaceOne(implicit, options, now);
      surfaced.push({ id: ep.id, sourceImplicitId: implicit.id });
      // Update implicit's metadata.last_surfaced_at
      await this.storage.writeEngram(
        {
          ...implicit,
          updated_at: now,
          metadata: { ...(implicit.metadata ?? {}), last_surfaced_at: now },
        },
        { skipEmbedding: true },
      );
    }

    return {
      implicitsScanned: candidates.length,
      candidatesAboveThreshold: candidates.length,
      episodicsSurfaced: surfaced,
      cooldownSkipped,
    };
  }

  private async surfaceOne(
    implicit: ImplicitEngram,
    options: SurfacingOptions,
    now: number,
  ): Promise<EpisodicEngram> {
    const baseDescription = `I notice I always [${implicit.content.action}] when [${implicit.content.trigger_pattern}]`;
    let description = baseDescription;
    if (options.llm) {
      try {
        description = await options.llm.summarize(
          `Rewrite the following metamemory observation in one short, clear, first-person sentence:\n\n${baseDescription}`,
          { maxTokens: 80 },
        );
      } catch {
        // fall back to deterministic
      }
    }
    const content: EpisodicContent = {
      event_time: now,
      description,
      source: 'metamemory:surfacing',
      recollection_mode: 'know',
    };
    const engram: EpisodicEngram = {
      ...createBaseEngram('episodic', {
        kind: 'consolidation',
        ref: 'metamemory-surfacing',
        time: now,
        method: 'implicit-to-episodic-surface',
      }),
      type: 'episodic',
      content,
    };
    await this.storage.writeEngram(engram);
    return engram;
  }
}
