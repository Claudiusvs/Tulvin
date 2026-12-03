/**
 * Composite scoring.
 *
 * Mixes per-type candidate relevances with the full menu of factors:
 *
 *   score = relevance
 *         × per-type-weight
 *         × recency-boost                           // exp decay on age
 *         × (1 + α × activation_strength)            // Hebbian
 *         × (1 + β × centrality_score)               // cell-assembly hub
 *         × emotional-congruence                     // Bower 1981 mood-match
 *         × (1 - γ × uncertainty)                    // Friston-pragmatic
 *         × diversity-penalty                        // suppress near-dupes
 *         × (1 + w_sp × spatial_proximity)           // cognitive-map locus
 *
 * Centrality lives in the Kuzu graph (set by a daily PageRank pass).
 * We read it via storage.kuzu but treat absence as 0.
 *
 * Spatial proximity: when both the query-seed locus and the candidate
 * locus are available, cognitively nearby engrams get a minor boost.
 * When either is absent the factor is 1.0 (neutral; absence never penalises).
 */

import type { Engram, EmotionalValence } from '../types';
import { isSemantic } from '../types';
import type { Candidate } from './per-type';
import type { ScoringWeights, RetrieveResult } from './types';
import { DEFAULT_SCORING_WEIGHTS } from './types';
import { spatialProximityScore, type Locus } from '../cognitive_map';

export interface ComposeOptions {
  weights?: Partial<ScoringWeights>;
  mood?: EmotionalValence;
  /** Synthetic clock for tests. Defaults to Date.now(). */
  now?: number;
  /** Per-engram pre-activation boost from RetrievalSession. */
  preActivation?: Map<string, number>;
  /** Per-engram centrality scores (when not on the engram itself). */
  centrality?: Map<string, number>;
  /**
   * The query-seed engram's locus (cognitive map). When set along with
   * per-candidate loci in `loci`, spatial proximity boosts nearby engrams.
   * Absent = spatial factor is neutral (1.0) for all candidates.
   */
  queryLocus?: Locus;
  /**
   * Per-candidate loci map (cognitive map). Keyed by engram id.
   * When an engram's locus is present and queryLocus is set, the
   * spatial proximity factor is applied. Otherwise neutral.
   */
  loci?: Map<string, Locus>;
  /**
   * Soft-forgetting penalty map. Keyed by engram id; each
   * value is a multiplier in (0,1] applied to the composite score to
   * *down-rank* a faded engram instead of dropping it. Only set by the engine
   * when CONNECTOME_SOFT_FORGETTING is enabled; absent ⇒ factor is 1.0 (no-op,
   * byte-identical to the hard-gate path). Engrams not present in the map are
   * treated as multiplier 1.0.
   */
  forgettingPenalty?: Map<string, number>;
}

/**
 * Compose a single candidate into a RetrieveResult with all factor breakdowns.
 */
export function composeOne(candidate: Candidate, options: ComposeOptions = {}): RetrieveResult {
  const w = { ...DEFAULT_SCORING_WEIGHTS, ...(options.weights ?? {}) };
  const e = candidate.engram;
  const now = options.now ?? Date.now();

  const typeWeight = w.typeWeights[e.type] ?? 1.0;

  const dt = Math.max(0, now - e.last_accessed);
  const recencyFactor = Math.exp(-Math.LN2 * dt / w.recencyHalfLifeMs);

  const preBoost = options.preActivation?.get(e.id) ?? 0;
  const effectiveActivation = Math.min(1.0, e.activation_strength + preBoost);
  const activationFactor = 1 + w.activationAlpha * effectiveActivation;

  const centrality = options.centrality?.get(e.id) ?? 0;
  const centralityFactor = 1 + w.centralityBeta * centrality;

  const emotionFactor = computeEmotionFactor(e.emotional_valence, options.mood, w.emotionBoost);

  const uncertaintyFactor = 1 - w.uncertaintyGamma * e.uncertainty;

  // Spatial proximity factor (cognitive map locus).
  // When both queryLocus and the candidate's locus are available,
  // the factor is `1 + weight × proximity_score` — a minor boost for
  // cognitively nearby engrams. When absent: 1.0 (neutral; never penalises).
  let spatialFactor = 1.0;
  const candidateLocus = options.loci?.get(e.id);
  if (options.queryLocus && candidateLocus) {
    const proximity = spatialProximityScore(options.queryLocus, candidateLocus);
    spatialFactor = 1 + w.spatialProximityWeight * proximity;
  }

  // Diversity penalty is applied AFTER the per-engram pass (in composeAll);
  // for the per-engram view, default to 1.0.
  const diversityFactor = 1.0;

  // Soft-forgetting down-rank. When the engine runs in soft
  // mode, faded engrams arrive WITH a sub-1.0 multiplier instead of being
  // filtered out; multiply it in so they rank below fresher peers but remain
  // retrievable. Absent ⇒ 1.0 (no-op; hard-gate path is unchanged).
  const forgettingPenalty = options.forgettingPenalty?.get(e.id);
  const forgettingFactor =
    forgettingPenalty !== undefined ? Math.max(0, Math.min(1, forgettingPenalty)) : 1.0;

  const score =
    candidate.relevance *
    typeWeight *
    recencyFactor *
    activationFactor *
    centralityFactor *
    emotionFactor *
    Math.max(0, uncertaintyFactor) *
    spatialFactor *
    forgettingFactor *
    diversityFactor;

  return {
    engram: e,
    score,
    relevance: candidate.relevance,
    recencyFactor,
    activationFactor,
    centralityFactor,
    emotionFactor,
    uncertaintyFactor,
    diversityFactor,
    // In soft mode a penalised engram "failed" the probabilistic gate but was
    // kept and down-ranked rather than dropped; reflect that in the diagnostic
    // flag. In the default hard-gate path no penalty map is present, so this
    // stays true for every candidate that reached compose (byte-identical).
    passedForgettingGate: forgettingPenalty === undefined,
    spreadingPreActivated: candidate.spreadingPreActivated ?? false,
  };
}

function computeEmotionFactor(
  engramValence: EmotionalValence | undefined,
  queryMood: EmotionalValence | undefined,
  boost: number,
): number {
  if (!engramValence || !queryMood) return 1.0;
  // Cosine of (polarity, intensity) treated as 2-vectors. Positive → boost,
  // negative → mild dampening (engrams of opposite valence are mildly demoted).
  const dot = engramValence.polarity * queryMood.polarity + engramValence.intensity * queryMood.intensity;
  const magA = Math.hypot(engramValence.polarity, engramValence.intensity);
  const magB = Math.hypot(queryMood.polarity, queryMood.intensity);
  if (magA === 0 || magB === 0) return 1.0;
  const congruence = dot / (magA * magB);    // [-1, 1]
  return 1 + boost * congruence;
}

/**
 * Compose all candidates + apply diversity penalty + sort + truncate.
 *
 * Two diversity buckets are computed per result, and the larger penalty
 * wins:
 *
 *   1. **parent_id family** — walks the candidate's parent_id chain to
 *      its root within the candidate set. Catches audit-trail versions
 *      and pattern-separation chains where each link points at the
 *      previous one (so all chunks of one chain share a common head
 *      iff every link is in the result set).
 *   2. **source-file bucket** — when the candidate's `metadata.source_file`
 *      matches another candidate's, treat them as siblings. Catches the
 *      common case where one large source file (a long daily log,
 *      a long markdown chapter) is chunked into many highly-self-similar
 *      embeddings that all rank near the top of the KNN. The parent_id
 *      walk misses this when each chunk's nearest write-time neighbour
 *      happens to be a *different* earlier chunk, so the chains never
 *      converge in the candidate set.
 *
 * The penalty per repeat is `diversityPenalty × repeatIndex` where
 * repeatIndex is the count of prior siblings seen during the sorted
 * walk. A 5th sibling pays 4 × penalty (clamped at zero).
 */
export function composeAll(
  candidates: Candidate[],
  limit: number,
  options: ComposeOptions = {},
): RetrieveResult[] {
  const w = { ...DEFAULT_SCORING_WEIGHTS, ...(options.weights ?? {}) };
  const composed = candidates.map((c) => composeOne(c, options));

  // Sort by raw composed score so the highest-ranked of each bucket is favored
  composed.sort((a, b) => b.score - a.score);

  const seenFamily = new Map<string, number>();
  const seenSourceFile = new Map<string, number>();
  for (const r of composed) {
    const head = familyHead(r.engram, candidates);
    const sourceFile = sourceFileBucket(r.engram);

    const familyRepeats = seenFamily.get(head) ?? 0;
    const fileRepeats = sourceFile ? (seenSourceFile.get(sourceFile) ?? 0) : 0;
    const repeats = Math.max(familyRepeats, fileRepeats);

    if (repeats > 0) {
      const factor = Math.max(0, 1 - w.diversityPenalty * repeats);
      r.diversityFactor = factor;
      r.score *= factor;
    }

    seenFamily.set(head, familyRepeats + 1);
    if (sourceFile) seenSourceFile.set(sourceFile, fileRepeats + 1);
  }
  composed.sort((a, b) => b.score - a.score);

  // Hard cap: at most `maxResultsPerSourceFile` results from any one source
  // file in the truncated top-K. Walks the score-sorted list, skipping any
  // candidate from a file already at the cap.
  const cap = w.maxResultsPerSourceFile;
  const perFileSeen = new Map<string, number>();
  const truncated: RetrieveResult[] = [];
  for (const r of composed) {
    if (truncated.length >= limit) break;
    const sourceFile = sourceFileBucket(r.engram);
    if (sourceFile) {
      const seen = perFileSeen.get(sourceFile) ?? 0;
      if (seen >= cap) continue;
      perFileSeen.set(sourceFile, seen + 1);
    }
    truncated.push(r);
  }
  return truncated;
}

/**
 * Resolve the engram's source-file bucket key. For ingested file chunks the
 * source file lives in `metadata.source_file`. For other engrams, return null so the
 * source-file bucket doesn't apply.
 */
function sourceFileBucket(engram: Engram): string | null {
  const md = engram.metadata;
  if (!md) return null;
  const src = md.source_file;
  return typeof src === 'string' ? src : null;
}

/**
 * Walk an engram's parent_id chain in the candidate set to its root.
 * Returns the engram's own id if no ancestor is in the set.
 */
function familyHead(engram: Engram, candidates: Candidate[]): string {
  const ids = new Set(candidates.map((c) => c.engram.id));
  // Cycle guard: `parent_id` is set by pattern separation (the inline
  // write-time guard + the offline pass), which can link mutual
  // near-duplicates A→B and B→A — a cycle. Without the `seen` set this
  // walk loops forever and hangs every retrieval. Same guard
  // `getVersionHistory` (reconsolidation.ts) already uses.
  const seen = new Set<string>();
  let current = engram;
  while (current.parent_id && ids.has(current.parent_id) && !seen.has(current.id)) {
    seen.add(current.id);
    const parent = candidates.find((c) => c.engram.id === current.parent_id)?.engram;
    if (!parent) break;
    current = parent;
  }
  return current.id;
}

/**
 * Snapshot centrality scores for the candidate Semantic engrams from
 * Kuzu. Cheap helper used by the engine before composing.
 */
export function readCentralityForCandidates(
  storage: import('../storage').Storage,
  candidates: Candidate[],
): Map<string, number> {
  const out = new Map<string, number>();
  const semIds = candidates.filter((c) => isSemantic(c.engram)).map((c) => c.engram.id);
  if (semIds.length === 0) return out;
  // Single Cypher MATCH for the lot (cheap). Falls back silently if Kuzu is closed.
  try {
    for (const id of semIds) {
      const r = storage.kuzu.conn.querySync(
        `MATCH (n:SemanticEngram {id: '${id.replace(/'/g, "\\'")}'}) RETURN n.centrality_score AS c`,
      );
      const result = Array.isArray(r) ? r[0] : r;
      const rows = result.getAllSync() as Array<{ c: number | null }>;
      if (rows.length > 0 && typeof rows[0].c === 'number') {
        out.set(id, rows[0].c);
      }
    }
  } catch {
    // Centrality is opportunistic — return what we have.
  }
  return out;
}
