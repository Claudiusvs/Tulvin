/**
 * Automatization: Semantic → Implicit.
 *
 * Schneider & Shiffrin (1977) controlled→automatic processing; Logan
 * (1988) instance theory of automatization. When a Semantic engram has
 * been retrieved repeatedly under similar contexts, the cognitive cost
 * of reasoning over it drops; the deductive step ("if subject has
 * predicate object then ...") collapses into a procedural pattern.
 *
 * Heuristic (no LLM required):
 *   - Find Semantics with retrieval_count ≥ `accessThreshold` (default 5)
 *     that don't already have an AUTOMATIZED_FROM edge to an Implicit.
 *   - For each, derive an Implicit:
 *     - subtype = 'procedural'
 *     - trigger_pattern = `${subject} ${predicate}` (the antecedent)
 *     - action = `consult ${object}` (the consequent)
 *     - weight = retrieval_count / 10 (capped at 1.0)
 *   - Write the Implicit + emit AUTOMATIZED_FROM Kuzu edge.
 */

import type { Storage } from '../storage';
import {
  createBaseEngram,
  type SemanticEngram,
  type ImplicitEngram,
  type ImplicitContent,
  isSemantic,
} from '../types';

export interface AutomatizationOptions {
  accessThreshold?: number;
  maxPerRun?: number;
  sourceRef?: string;
}

export interface AutomatizationResult {
  semanticsScanned: number;
  candidatesAboveThreshold: number;
  implicitsCreated: { id: string; sourceSemanticId: string }[];
  alreadyAutomatized: number;
}

export class Automatizer {
  constructor(private storage: Storage) {}

  async run(options: AutomatizationOptions = {}): Promise<AutomatizationResult> {
    const accessThreshold = options.accessThreshold ?? 5;
    const maxPerRun = options.maxPerRun ?? 50;

    // Pull all semantics meeting the access threshold
    const rows = this.storage.sqlite.db
      .prepare(
        `SELECT * FROM engrams
         WHERE type = 'semantic' AND retrieval_count >= $threshold
         ORDER BY retrieval_count DESC LIMIT $limit`,
      )
      .all({ $threshold: accessThreshold, $limit: maxPerRun * 2 });

    const candidates = rows
      .map((row: any) => this.storage.sqlite.get(row.id))
      .filter((e: any): e is SemanticEngram => e !== null && isSemantic(e));

    const created: AutomatizationResult['implicitsCreated'] = [];
    let alreadyAutomatized = 0;

    for (const semantic of candidates) {
      if (created.length >= maxPerRun) break;
      // Skip if already automatized (incoming AUTOMATIZED_FROM edge exists)
      if (this.hasAutomatizedImplicit(semantic.id)) {
        alreadyAutomatized += 1;
        continue;
      }
      const impl = await this.deriveImplicit(semantic, options);
      created.push({ id: impl.id, sourceSemanticId: semantic.id });
    }

    return {
      semanticsScanned: candidates.length,
      candidatesAboveThreshold: candidates.length,
      implicitsCreated: created,
      alreadyAutomatized,
    };
  }

  private hasAutomatizedImplicit(semanticId: string): boolean {
    try {
      const r = this.storage.kuzu.conn.querySync(
        `MATCH (i:ImplicitEngram)-[:AUTOMATIZED_FROM]->(s:SemanticEngram {id: '${semanticId.replace(
          /'/g,
          "\\'",
        )}'}) RETURN i.id AS id LIMIT 1`,
      );
      const result = Array.isArray(r) ? r[0] : r;
      return result.getAllSync().length > 0;
    } catch {
      return false;
    }
  }

  private async deriveImplicit(
    semantic: SemanticEngram,
    options: AutomatizationOptions,
  ): Promise<ImplicitEngram> {
    const c = semantic.content;
    const triggerPattern = `${c.subject} ${c.predicate}`.trim();
    const action = `consult: ${c.object}`;
    const weight = Math.min(1.0, semantic.retrieval_count / 10);
    const content: ImplicitContent = {
      subtype: 'procedural',
      trigger_pattern: triggerPattern,
      action,
      learning_source: semantic.id,
      weight,
    };
    const engram: ImplicitEngram = {
      ...createBaseEngram('implicit', {
        kind: 'consolidation',
        ref: options.sourceRef ?? 'automatization',
        time: Date.now(),
        method: 'sem-to-implicit-automatize',
      }),
      type: 'implicit',
      content,
    };
    await this.storage.writeEngram(engram);
    try {
      this.storage.kuzu.automatizeImplicitFromSemantic(engram.id, semantic.id, semantic.retrieval_count);
    } catch {
      // graph mirror best-effort
    }
    return engram;
  }
}
