/**
 * Consolidation: Episodic → Semantic.
 *
 * Squire 1986 + McClelland, McNaughton & O'Reilly 1995 Complementary
 * Learning Systems. Operationalises systems-consolidation: leaf
 * episodics that recur in a similar context get distilled into a
 * decontextualised Semantic engram.
 *
 * Algorithm:
 *   1. Pull episodics created in the last `windowDays` (default 7).
 *   2. Embed any without an existing embedding.
 *   3. Cluster by greedy single-linkage cosine ≥ `clusterThreshold` (0.7).
 *   4. For each cluster of size ≥ `minClusterSize` (default 3),
 *      a. Build a prompt from the member descriptions.
 *      b. Call the LLM summarizer to produce a Semantic assertion
 *         (subject / predicate / object). The prompt asks for a
 *         JSON triple; failures fall back to a free-text 'has_pattern'
 *         predicate.
 *      c. Write the Semantic engram via Storage.writeEngram.
 *      d. Emit DERIVED_FROM Kuzu edges from the new Semantic to each
 *         source Episodic.
 *   5. Source Episodics are NOT deleted.
 */

import type { Storage } from '../storage';
import { cosineSimilarity } from '../storage/embedding';
import {
  createBaseEngram,
  type EpisodicEngram,
  type SemanticEngram,
  type SemanticContent,
  isEpisodic,
  isSemantic,
} from '../types';
import type { LlmSummarizer } from './llm';

export interface ConsolidationOptions {
  /** Time window (in days) of episodics to consider. Default 7. */
  windowDays?: number;
  /** Cosine ≥ this value links engrams into a cluster. Default 0.7. */
  clusterThreshold?: number;
  /** Minimum cluster size to consolidate. Default 3. */
  minClusterSize?: number;
  /** Maximum clusters to process per run (cap LLM cost). Default 20. */
  maxClusters?: number;
  /** Synthetic clock for tests. */
  now?: number;
  /** Source provenance for the new Semantic engrams. */
  sourceRef?: string;
  /** Skip the LLM call + use a deterministic distillation. Useful for tests. */
  skipLlm?: boolean;
}

export interface ConsolidationResult {
  episodicsScanned: number;
  clustersFound: number;
  clustersConsolidated: number;
  semanticsCreated: { id: string; sourceEpisodicIds: string[] }[];
}

export class Consolidator {
  constructor(
    private storage: Storage,
    private summarizer: LlmSummarizer,
  ) {}

  async run(options: ConsolidationOptions = {}): Promise<ConsolidationResult> {
    const windowDays = options.windowDays ?? 7;
    const clusterThreshold = options.clusterThreshold ?? 0.7;
    const minClusterSize = options.minClusterSize ?? 3;
    const maxClusters = options.maxClusters ?? 20;
    const now = options.now ?? Date.now();

    // (1) Pull episodics in window
    const cutoff = now - windowDays * 24 * 60 * 60 * 1000;
    const rows = this.storage.sqlite.db
      .prepare(
        `SELECT * FROM engrams WHERE type = 'episodic' AND created_at >= $cutoff ORDER BY created_at`,
      )
      .all({ $cutoff: cutoff });
    const episodics = rows
      .map((row: any) => this.storage.sqlite.get(row.id))
      .filter((e: any): e is EpisodicEngram => e !== null && isEpisodic(e));

    if (episodics.length < minClusterSize) {
      return {
        episodicsScanned: episodics.length,
        clustersFound: 0,
        clustersConsolidated: 0,
        semanticsCreated: [],
      };
    }

    // (2) Ensure embeddings
    const vectors = new Map<string, Float32Array>();
    for (const e of episodics) {
      const v = await this.storage.ensureEmbedding(e);
      if (v) vectors.set(e.id, v);
    }

    // (3) Greedy single-linkage clustering
    const clusters = greedyCluster(episodics, vectors, clusterThreshold);
    const eligible = clusters.filter((c) => c.length >= minClusterSize).slice(0, maxClusters);

    // (4) Per-cluster summarize → Semantic
    const created: ConsolidationResult['semanticsCreated'] = [];
    for (const cluster of eligible) {
      const sem = await this.consolidateCluster(cluster, options);
      if (sem) {
        created.push({ id: sem.id, sourceEpisodicIds: cluster.map((e) => e.id) });
        // Emit DERIVED_FROM edges (Kuzu mirror happens via writeEngram for
        // the Semantic itself; the edges are explicit here)
        for (const ep of cluster) {
          try {
            this.storage.kuzu.deriveSemanticFromEpisodic(sem.id, ep.id, 1.0);
          } catch {
            // graph mirror best-effort
          }
        }
      }
    }

    return {
      episodicsScanned: episodics.length,
      clustersFound: clusters.length,
      clustersConsolidated: created.length,
      semanticsCreated: created,
    };
  }

  private async consolidateCluster(
    cluster: EpisodicEngram[],
    options: ConsolidationOptions,
  ): Promise<SemanticEngram | null> {
    const descriptions = cluster.map((e) => `- ${e.content.description}`).join('\n');
    let triple: { subject: string; predicate: string; object: string };
    if (options.skipLlm) {
      triple = {
        subject: 'pattern',
        predicate: 'derived_from',
        object: cluster.map((e) => e.id.slice(0, 8)).join(','),
      };
    } else {
      const prompt = buildConsolidationPrompt(descriptions);
      let response: string;
      try {
        response = await this.summarizer.summarize(prompt, { maxTokens: 200 });
      } catch (err) {
        console.warn(`[connectome/consolidation] summarizer failed: ${(err as Error).message}`);
        return null;
      }
      triple = parseTriple(response, cluster);
    }

    const content: SemanticContent = {
      subtype: 'general',
      subject: triple.subject,
      predicate: triple.predicate,
      object: triple.object,
      valid_from: Date.now(),
      assertion_confidence: Math.min(1, cluster.length / 5),
      sources: cluster.map((e) => e.id),
    };
    const engram: SemanticEngram = {
      ...createBaseEngram('semantic', {
        kind: 'consolidation',
        ref: options.sourceRef ?? 'scheduled-consolidation',
        time: Date.now(),
        method: 'episodic-cluster-summarize',
      }),
      type: 'semantic',
      content,
    };
    await this.storage.writeEngram(engram);
    return engram;
  }
}

// ─── Helpers ───────────────────────────────────────────────────────────────

/**
 * Greedy single-linkage clustering. For each engram, find the existing
 * cluster whose centroid (= first-member vector) has cosine ≥ threshold;
 * otherwise start a new cluster. O(n × k) where k is the number of clusters.
 * Sufficient for nightly-scale runs (< 10k recent episodics).
 */
function greedyCluster(
  engrams: EpisodicEngram[],
  vectors: Map<string, Float32Array>,
  threshold: number,
): EpisodicEngram[][] {
  const clusters: EpisodicEngram[][] = [];
  const centroids: Float32Array[] = [];
  for (const e of engrams) {
    const v = vectors.get(e.id);
    if (!v) continue;
    let bestIdx = -1;
    let bestSim = threshold;
    for (let i = 0; i < clusters.length; i++) {
      const sim = cosineSimilarity(v, centroids[i]);
      if (sim >= bestSim) {
        bestSim = sim;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      clusters[bestIdx].push(e);
    } else {
      clusters.push([e]);
      centroids.push(v);
    }
  }
  return clusters;
}

function buildConsolidationPrompt(descriptions: string): string {
  return [
    'You are a memory-consolidation engine.',
    'Given the following recurring event descriptions, distill them into a single semantic fact.',
    'Output STRICTLY a JSON object with exactly three keys: subject, predicate, object.',
    'Use snake_case for the predicate. Subject and object are short noun phrases.',
    '',
    'Event descriptions:',
    descriptions,
    '',
    'JSON:',
  ].join('\n');
}

function parseTriple(
  response: string,
  cluster: EpisodicEngram[],
): { subject: string; predicate: string; object: string } {
  // Find the first {...} block (tolerant of leading thinking-token noise)
  const start = response.indexOf('{');
  const end   = response.lastIndexOf('}');
  if (start !== -1 && end !== -1 && end > start) {
    try {
      const obj = JSON.parse(response.slice(start, end + 1));
      if (
        typeof obj.subject === 'string' && obj.subject.trim() &&
        typeof obj.predicate === 'string' && obj.predicate.trim() &&
        typeof obj.object === 'string' && obj.object.trim()
      ) {
        return {
          subject: obj.subject.trim(),
          predicate: obj.predicate.trim(),
          object: obj.object.trim(),
        };
      }
    } catch {
      // fall through to deterministic fallback
    }
  }

  // Deterministic fallback — guaranteed non-empty fields.
  // Uses the cluster descriptions / ids so the engram is still meaningful
  // even when the LLM returns empty or unparseable output.
  const subject = cluster[0].content.description.slice(0, 60).trim() || 'pattern';
  const responseSnippet = response.replace(/\s+/g, ' ').trim().slice(0, 200);
  // object must never be empty — fall back to cluster member ids when the
  // response is empty (the precise failure mode that caused the validation error)
  const object = responseSnippet || cluster.map((e) => e.id.slice(0, 8)).join(',');
  return {
    subject,
    predicate: 'has_pattern',
    object,
  };
}
