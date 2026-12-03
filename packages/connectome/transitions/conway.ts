/**
 * Conway-hierarchy aggregation.
 *
 * Conway 2005 Self-Memory System tier construction. Leaf episodics
 * cluster into general_event groups; general_events into lifetime_periods;
 * lifetime_periods into themes; themes into the life_story apex.
 *
 * v0.1 algorithm (deterministic, no LLM):
 *   - Pull episodics in `lookbackDays` (default 30) without a parent_group_id.
 *   - Cluster by (a) overlapping time-window of `binWindowHours` (default 24)
 *     AND (b) cosine similarity ≥ `clusterThreshold` (default 0.6).
 *   - For clusters of size ≥ `minClusterSize` (default 2):
 *     - Create a `general_event` EpisodicGroup with title from the
 *       earliest member's description (truncated) + time_range covering
 *       the cluster.
 *     - Wire each member's `parent_group_id` + emit AGGREGATES_INTO edges.
 *
 * Higher-tier aggregation (general_event → lifetime_period → theme →
 * life_story) follows the same pattern with progressively larger time
 * windows + lower similarity thresholds; v0.1 ships only general_event
 * aggregation. Higher tiers are exposed via the API but the orchestration
 * (recursive/scheduled) is left to the caller (e.g. a nightly scheduled job).
 */

import type { Storage } from '../storage';
import { cosineSimilarity } from '../storage/embedding';
import {
  createBaseEngram,
  type EpisodicEngram,
  type EpisodicGroupEngram,
  type EpisodicGroupContent,
  type EpisodicGroupKind,
  isEpisodic,
  isEpisodicGroup,
} from '../types';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

export interface ConwayAggregationOptions {
  lookbackDays?: number;
  binWindowHours?: number;
  clusterThreshold?: number;
  minClusterSize?: number;
  maxClusters?: number;
  now?: number;
}

export interface ConwayAggregationResult {
  episodicsScanned: number;
  groupsCreated: { id: string; memberIds: string[] }[];
}

export class ConwayAggregator {
  constructor(private storage: Storage) {}

  /**
   * Bottom tier: aggregate orphan episodics into general_event groups.
   */
  async aggregateLeafToGeneralEvent(options: ConwayAggregationOptions = {}): Promise<ConwayAggregationResult> {
    const lookbackDays = options.lookbackDays ?? 30;
    const binWindowHours = options.binWindowHours ?? 24;
    const clusterThreshold = options.clusterThreshold ?? 0.6;
    const minClusterSize = options.minClusterSize ?? 2;
    const maxClusters = options.maxClusters ?? 20;
    const now = options.now ?? Date.now();
    const cutoff = now - lookbackDays * DAY;

    // Pull orphan episodics (no parent_group_id)
    const rows = this.storage.sqlite.db
      .prepare(
        `SELECT * FROM engrams
         WHERE type = 'episodic' AND created_at >= $cutoff AND parent_group_id IS NULL
         ORDER BY event_time ASC`,
      )
      .all({ $cutoff: cutoff });
    const episodics = rows
      .map((row: any) => this.storage.sqlite.get(row.id))
      .filter((e: any): e is EpisodicEngram => e !== null && isEpisodic(e));

    if (episodics.length < minClusterSize) {
      return { episodicsScanned: episodics.length, groupsCreated: [] };
    }

    // Embed any without a vector
    const vectors = new Map<string, Float32Array>();
    for (const e of episodics) {
      const v = await this.storage.ensureEmbedding(e);
      if (v) vectors.set(e.id, v);
    }

    // Time-bin then sub-cluster by similarity within each bin
    const binMs = binWindowHours * HOUR;
    const bins = new Map<number, EpisodicEngram[]>();
    for (const e of episodics) {
      const bin = Math.floor(e.content.event_time / binMs);
      const arr = bins.get(bin) ?? [];
      arr.push(e);
      bins.set(bin, arr);
    }

    const created: ConwayAggregationResult['groupsCreated'] = [];
    for (const [, members] of bins) {
      if (members.length < minClusterSize) continue;
      const subClusters = greedyCluster(members, vectors, clusterThreshold);
      for (const cluster of subClusters) {
        if (cluster.length < minClusterSize) continue;
        if (created.length >= maxClusters) break;
        const group = await this.materializeGeneralEvent(cluster, now);
        created.push({ id: group.id, memberIds: cluster.map((e) => e.id) });
      }
    }
    return { episodicsScanned: episodics.length, groupsCreated: created };
  }

  /**
   * Higher tiers: aggregate orphan groups of one tier into the next-up
   * tier. `fromKind` → `toKind` must be adjacent in the Conway order:
   *   general_event → lifetime_period → theme → life_story
   */
  async aggregateGroupsToTier(
    fromKind: 'general_event' | 'lifetime_period' | 'theme',
    toKind: 'lifetime_period' | 'theme' | 'life_story',
    options: ConwayAggregationOptions = {},
  ): Promise<ConwayAggregationResult> {
    const adjacencyOk =
      (fromKind === 'general_event' && toKind === 'lifetime_period') ||
      (fromKind === 'lifetime_period' && toKind === 'theme') ||
      (fromKind === 'theme' && toKind === 'life_story');
    if (!adjacencyOk) {
      throw new Error(`Conway aggregation: ${fromKind} → ${toKind} is not an adjacent tier`);
    }

    const lookbackDays = options.lookbackDays ?? 365;
    const binWindowHours = options.binWindowHours ?? 24 * 30;
    const clusterThreshold = options.clusterThreshold ?? 0.5;
    const minClusterSize = options.minClusterSize ?? 2;
    const maxClusters = options.maxClusters ?? 10;
    const now = options.now ?? Date.now();
    const cutoff = now - lookbackDays * DAY;

    const rows = this.storage.sqlite.db
      .prepare(
        `SELECT * FROM engrams
         WHERE type = 'episodic_group' AND group_kind = $kind
           AND created_at >= $cutoff AND parent_group_id IS NULL
         ORDER BY created_at ASC`,
      )
      .all({ $kind: fromKind, $cutoff: cutoff });
    const groups = rows
      .map((row: any) => this.storage.sqlite.get(row.id))
      .filter((e: any): e is EpisodicGroupEngram => e !== null && isEpisodicGroup(e));

    if (groups.length < minClusterSize) {
      return { episodicsScanned: groups.length, groupsCreated: [] };
    }

    const vectors = new Map<string, Float32Array>();
    for (const g of groups) {
      const v = await this.storage.ensureEmbedding(g);
      if (v) vectors.set(g.id, v);
    }

    const binMs = binWindowHours * HOUR;
    const bins = new Map<number, EpisodicGroupEngram[]>();
    for (const g of groups) {
      const t = g.content.time_range?.start ?? g.created_at;
      const bin = Math.floor(t / binMs);
      const arr = bins.get(bin) ?? [];
      arr.push(g);
      bins.set(bin, arr);
    }

    const created: ConwayAggregationResult['groupsCreated'] = [];
    for (const [, members] of bins) {
      if (members.length < minClusterSize) continue;
      const subClusters = greedyClusterGroups(members, vectors, clusterThreshold);
      for (const cluster of subClusters) {
        if (cluster.length < minClusterSize) continue;
        if (created.length >= maxClusters) break;
        const parent = await this.materializeHigherTier(cluster, toKind, now);
        created.push({ id: parent.id, memberIds: cluster.map((g) => g.id) });
      }
    }
    return { episodicsScanned: groups.length, groupsCreated: created };
  }

  private async materializeGeneralEvent(cluster: EpisodicEngram[], now: number): Promise<EpisodicGroupEngram> {
    const earliest = cluster.reduce((acc, e) => Math.min(acc, e.content.event_time), Infinity);
    const latest = cluster.reduce((acc, e) => Math.max(acc, e.content.event_time), 0);
    const titleSeed = cluster[0].content.description.slice(0, 60);
    const content: EpisodicGroupContent = {
      kind: 'general_event',
      title: titleSeed,
      description: `Aggregated from ${cluster.length} leaf episodics`,
      member_engram_ids: cluster.map((e) => e.id),
      time_range: { start: earliest, end: latest },
    };
    const group: EpisodicGroupEngram = {
      ...createBaseEngram('episodic_group', {
        kind: 'consolidation',
        ref: 'conway-aggregation',
        time: now,
        method: 'leaf-to-general-event',
      }),
      type: 'episodic_group',
      content,
    };
    await this.storage.writeEngram(group);
    // Wire parent_group_id back onto each leaf + emit Kuzu edges
    for (const leaf of cluster) {
      await this.storage.writeEngram(
        {
          ...leaf,
          updated_at: now,
          content: { ...leaf.content, parent_group_id: group.id },
        },
        { skipEmbedding: true },
      );
      try {
        this.storage.kuzu.aggregateEpisodicIntoGroup(leaf.id, group.id);
      } catch {
        // graph mirror best-effort
      }
    }
    return group;
  }

  private async materializeHigherTier(
    cluster: EpisodicGroupEngram[],
    parentKind: EpisodicGroupKind,
    now: number,
  ): Promise<EpisodicGroupEngram> {
    const earliest = cluster.reduce(
      (acc, g) => Math.min(acc, g.content.time_range?.start ?? g.created_at),
      Infinity,
    );
    const latest = cluster.reduce(
      (acc, g) => Math.max(acc, g.content.time_range?.end ?? g.created_at),
      0,
    );
    const titleSeed = cluster[0].content.title.slice(0, 60);
    const content: EpisodicGroupContent = {
      kind: parentKind,
      title: titleSeed,
      description: `Aggregated from ${cluster.length} ${cluster[0].content.kind}s`,
      member_engram_ids: cluster.map((g) => g.id),
      time_range:
        parentKind === 'theme' || parentKind === 'life_story'
          ? undefined
          : { start: earliest, end: latest },
    };
    const parent: EpisodicGroupEngram = {
      ...createBaseEngram('episodic_group', {
        kind: 'consolidation',
        ref: 'conway-aggregation',
        time: now,
        method: `${cluster[0].content.kind}-to-${parentKind}`,
      }),
      type: 'episodic_group',
      content,
    };
    await this.storage.writeEngram(parent);
    for (const child of cluster) {
      await this.storage.writeEngram(
        {
          ...child,
          updated_at: now,
          content: { ...child.content, parent_group_id: parent.id },
        },
        { skipEmbedding: true },
      );
      try {
        this.storage.kuzu.aggregateGroupIntoGroup(child.id, parent.id);
      } catch {
        // graph mirror best-effort
      }
    }
    return parent;
  }
}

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

function greedyClusterGroups(
  groups: EpisodicGroupEngram[],
  vectors: Map<string, Float32Array>,
  threshold: number,
): EpisodicGroupEngram[][] {
  const clusters: EpisodicGroupEngram[][] = [];
  const centroids: Float32Array[] = [];
  for (const g of groups) {
    const v = vectors.get(g.id);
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
      clusters[bestIdx].push(g);
    } else {
      clusters.push([g]);
      centroids.push(v);
    }
  }
  return clusters;
}
