/**
 * Implicit Engram API.
 *
 * Wraps the Storage layer for Squire's (1986) nondeclarative-memory
 * taxonomy: procedural / priming / conditioning / habituation.
 *
 * Trigger-pattern matching is intentionally simple in v0.1 — substring
 * + token-overlap. A future Phase-4 enhancement will use embeddings +
 * spreading activation for richer context match.
 *
 * Methods:
 *   add()              — full-write
 *   addBasic()         — cheap-write fast path (zero LLM)
 *   findByTrigger()    — substring match against trigger_pattern
 *   applyToContext()   — return ranked ImplicitEngrams whose triggers fire
 *                        for the given context, weighted by activation × weight
 *   bySubtype()        — Squire subtype filter
 */

import type { Storage, WriteResult, WriteEngramOptions } from '../storage';
import {
  createBaseEngram,
  type ImplicitEngram,
  type ImplicitContent,
  type ImplicitSubtype,
  type EngramBase,
  type SourceProvenance,
  isImplicit,
} from '../types';

export interface ImplicitAddInput {
  subtype: ImplicitSubtype;
  trigger_pattern: string;
  action: string;
  learning_source: string;
  weight?: number;                     // defaults to 0.5
  source_provenance: SourceProvenance;
  base?: Partial<EngramBase>;
}

export interface ContextMatchHit {
  engram: ImplicitEngram;
  score: number;     // composite: activation × weight × match-strength
  matchedTokens: string[];
}

const TOKEN_RE = /[A-Za-z0-9]+/g;
function tokenize(text: string): string[] {
  return Array.from(text.toLowerCase().matchAll(TOKEN_RE), (m) => m[0]);
}

export class ImplicitApi {
  constructor(private storage: Storage) {}

  async add(input: ImplicitAddInput, options: WriteEngramOptions = {}): Promise<WriteResult> {
    return this.storage.writeEngram(this.build(input), options);
  }

  async addBasic(
    subtype: ImplicitSubtype,
    trigger_pattern: string,
    action: string,
    learning_source: string,
    source_provenance: SourceProvenance,
  ): Promise<WriteResult> {
    return this.storage.writeEngram(
      this.build({ subtype, trigger_pattern, action, learning_source, source_provenance }),
      { skipEmbedding: true },
    );
  }

  private build(input: ImplicitAddInput): ImplicitEngram {
    const content: ImplicitContent = {
      subtype: input.subtype,
      trigger_pattern: input.trigger_pattern,
      action: input.action,
      learning_source: input.learning_source,
      weight: input.weight ?? 0.5,
    };
    return {
      ...createBaseEngram('implicit', input.source_provenance, input.base),
      type: 'implicit',
      content,
    };
  }

  /**
   * Substring match on trigger_pattern. Case-insensitive. Useful when the
   * caller has a known pattern string and wants to find existing engrams
   * to update or de-duplicate.
   */
  findByTrigger(triggerSubstring: string, limit = 100): ImplicitEngram[] {
    const needle = `%${triggerSubstring.toLowerCase()}%`;
    const rows = this.storage.sqlite.db
      .prepare(
        `SELECT * FROM engrams
         WHERE type = 'implicit'
           AND lower(json_extract(content, '$.trigger_pattern')) LIKE $needle
         ORDER BY activation_strength DESC LIMIT $limit`,
      )
      .all({ $needle: needle, $limit: limit });
    return rows
      .map((row: any) => this.storage.sqlite.get(row.id))
      .filter((e: any): e is ImplicitEngram => e !== null && isImplicit(e));
  }

  /**
   * Trigger-context matching for the implicit-firing pipeline.
   * Returns implicit engrams whose trigger_pattern shares ≥1 non-trivial
   * token with `context`, ranked by composite score:
   *   score = activation_strength × weight × (matched / triggerTokens)
   * Caller can then filter by score threshold + take top-N to surface
   * candidate actions.
   */
  applyToContext(context: string, minScore = 0.05): ContextMatchHit[] {
    const ctxTokens = new Set(tokenize(context).filter((t) => t.length >= 3));
    if (ctxTokens.size === 0) return [];
    const all = this.storage.sqlite.listByType('implicit', 10_000).filter(isImplicit);
    const hits: ContextMatchHit[] = [];
    for (const engram of all) {
      const triggerTokens = tokenize(engram.content.trigger_pattern).filter((t) => t.length >= 3);
      if (triggerTokens.length === 0) continue;
      const matched = triggerTokens.filter((t) => ctxTokens.has(t));
      if (matched.length === 0) continue;
      const matchStrength = matched.length / triggerTokens.length;
      const score = engram.activation_strength * engram.content.weight * matchStrength;
      if (score >= minScore) {
        hits.push({ engram, score, matchedTokens: Array.from(new Set(matched)) });
      }
    }
    return hits.sort((a, b) => b.score - a.score);
  }

  /** Filter by Squire subtype. */
  bySubtype(subtype: ImplicitSubtype, limit = 100): ImplicitEngram[] {
    return this.storage.sqlite
      .listByType('implicit', limit * 2)
      .filter((e): e is ImplicitEngram => isImplicit(e) && e.content.subtype === subtype)
      .slice(0, limit);
  }
}
