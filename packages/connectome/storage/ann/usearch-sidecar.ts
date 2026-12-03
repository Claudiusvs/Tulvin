/**
 * usearch HNSW approximate-nearest-neighbour sidecar for Connectome.
 *
 * This module is a DERIVED, flag-gated acceleration layer. vec0 remains
 * the canonical store. The sidecar is off by default and only activated
 * when `CONNECTOME_ANN=on`. All code paths degrade gracefully — any error
 * falls back to vec0.
 *
 * Uses usearch v2.x API:
 *   new Index({ dimensions, metric, connectivity, expansion_add, expansion_search })
 *   index.add(key: bigint, vec: Float32Array)
 *   index.search(vec, k: number) → Matches { keys: BigUint64Array, distances: Float32Array }
 *   index.remove(key: bigint)
 *   index.size(): number
 *   index.save(path) / index.load(path) / index.view(path)
 *
 * Note: expansion_search (efSearch) is set at index construction time in v2.x
 * and cannot be changed per-query. The CONNECTOME_ANN_EF_SEARCH env var controls
 * the value at construction time for the writable index; the read sidecar inherits
 * whatever was used when the index was built.
 *
 * Environment variables:
 *   CONNECTOME_ANN           — 'on' to enable (default: off)
 *   CONNECTOME_ANN_PATH      — path to the index file (default: $DATA_DIR/usearch.index)
 *   CONNECTOME_ANN_IDMAP     — path to the id-map JSON (default: $DATA_DIR/usearch.idmap.json)
 *   CONNECTOME_ANN_EF_SEARCH — efSearch for newly-created indexes (default: 128)
 *   DATA_DIR                 — base data directory (default: ./data)
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Index, MetricKind, type IndexConfig } from 'usearch';

// ─── Public helpers ────────────────────────────────────────────────────────────

export function isAnnEnabled(): boolean {
  return process.env.CONNECTOME_ANN === 'on';
}

function defaultDataDir(): string {
  return process.env.DATA_DIR ?? './data';
}

function defaultIndexPath(dataDir: string): string {
  return process.env.CONNECTOME_ANN_PATH ?? join(dataDir, 'usearch.index');
}

function defaultIdmapPath(dataDir: string): string {
  return process.env.CONNECTOME_ANN_IDMAP ?? join(dataDir, 'usearch.idmap.json');
}

export function defaultEfSearch(): number {
  const v = parseInt(process.env.CONNECTOME_ANN_EF_SEARCH ?? '128', 10);
  return isNaN(v) ? 128 : v;
}

// ─── ID-map types ─────────────────────────────────────────────────────────────

/**
 * Serialised id-map: UUID string → decimal-string representation of bigint key.
 * Stored as JSON since JSON cannot encode bigint natively.
 */
export type IdMapJson = Record<string, string>;

/** In-memory id-map (both directions). */
export interface IdMap {
  forward: Map<string, bigint>;   // UUID → usearch key
  reverse: Map<bigint, string>;   // usearch key → UUID
  nextId: bigint;
}

export function loadIdMap(path: string): IdMap | null {
  try {
    const raw = readFileSync(path, 'utf-8');
    const json = JSON.parse(raw) as IdMapJson;
    const forward = new Map<string, bigint>();
    const reverse = new Map<bigint, string>();
    let maxKey = -1n;
    for (const [id, keyStr] of Object.entries(json)) {
      const key = BigInt(keyStr);
      forward.set(id, key);
      reverse.set(key, id);
      if (key > maxKey) maxKey = key;
    }
    return { forward, reverse, nextId: maxKey + 1n };
  } catch {
    return null;
  }
}

// ─── UsearchSidecar ────────────────────────────────────────────────────────────

export class UsearchSidecar {
  private readonly index: Index;
  private readonly idMap: IdMap;

  private constructor(index: Index, idMap: IdMap) {
    this.index = index;
    this.idMap = idMap;
  }

  /**
   * Load the sidecar via `index.view()` (mmap, read-only).
   * Returns null if either file is missing or fails to load.
   * Never throws.
   */
  static load(indexPath: string, idmapPath: string): UsearchSidecar | null {
    try {
      if (!existsSync(indexPath)) {
        console.warn(`[connectome/ann] usearch index not found: ${indexPath}`);
        return null;
      }
      if (!existsSync(idmapPath)) {
        console.warn(`[connectome/ann] usearch id-map not found: ${idmapPath}`);
        return null;
      }
      const idMap = loadIdMap(idmapPath);
      if (!idMap) {
        console.warn(`[connectome/ann] failed to parse id-map: ${idmapPath}`);
        return null;
      }
      // Create an index and load it from disk (view = mmap read-only in supported builds)
      // usearch's IndexConfig marks every field required; the constructor defaults the omitted ones.
      const index = new Index({ metric: MetricKind.Cos, dimensions: 1024 } as IndexConfig);
      index.load(indexPath);
      return new UsearchSidecar(index, idMap);
    } catch (err) {
      console.warn('[connectome/ann] failed to load usearch sidecar:', (err as Error).message);
      return null;
    }
  }

  /**
   * Perform an ANN search and return string UUIDs + distances.
   * Returns null on any error — caller falls back to vec0.
   *
   * Note: efSearch is set at index construction time in usearch v2.x.
   * The efSearch parameter here is accepted for API compatibility but
   * not forwarded to usearch (which does not support per-query efSearch).
   */
  searchAnn(
    vec: Float32Array,
    k: number,
    _efSearch?: number,
  ): { ids: string[]; distances: number[] } | null {
    try {
      const result = this.index.search(vec, k, 0); // 0 = usearch default (auto thread count)
      const ids: string[] = [];
      const distances: number[] = [];
      // usearch v2.x Matches.keys is BigUint64Array
      const keys = result.keys as BigUint64Array;
      const dists = result.distances as Float32Array;
      for (let i = 0; i < keys.length; i++) {
        // Convert BigUint64Array element to bigint for map lookup
        const key = keys[i];
        const uuid = this.idMap.reverse.get(key);
        if (uuid !== undefined) {
          ids.push(uuid);
          distances.push(dists[i]);
        }
      }
      return { ids, distances };
    } catch (err) {
      console.warn('[connectome/ann] searchAnn error (falling back to vec0):', (err as Error).message);
      return null;
    }
  }

  /**
   * Returns true when the index size is within 1% of vec0Count.
   * Logs a warning if the index is stale beyond that threshold.
   */
  isConsistent(vec0Count: number): boolean {
    try {
      const sz = this.index.size();
      if (vec0Count === 0) return sz === 0;
      const drift = Math.abs(sz - vec0Count) / vec0Count;
      if (drift > 0.01) {
        console.warn(
          `[connectome/ann] index stale: index.size=${sz} vec0.count=${vec0Count} drift=${(drift * 100).toFixed(1)}% (>1%)`,
        );
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  get size(): number {
    try {
      return this.index.size();
    } catch {
      return 0;
    }
  }
}

// ─── Convenience loader ────────────────────────────────────────────────────────

/**
 * Convenience: load sidecar from standard $DATA_DIR paths.
 * Returns null when ANN is disabled or files are absent.
 */
export function loadAnnSidecar(dataDir?: string): UsearchSidecar | null {
  if (!isAnnEnabled()) return null;
  const dir = dataDir ?? defaultDataDir();
  return UsearchSidecar.load(defaultIndexPath(dir), defaultIdmapPath(dir));
}
