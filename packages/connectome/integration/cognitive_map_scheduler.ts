/**
 * Cognitive Map Scheduler.
 *
 * Scheduled batch pass that reads all engram embeddings, runs computeLoci()
 * (UMAP → 2D), and persists each locus via upsertLocus().
 *
 * Design mirrors CellAssembly (daily in-process pass over the full Kuzu/SQLite
 * graph) and CommunityDetection (same cadence, same Storage dependency).
 *
 * Cadence: daily or on-demand. Runs entirely in-process — no subprocess,
 * no external HTTP. If umap-js fails for any slice, the PCA fallback inside
 * computeLoci() guarantees every engram still gets a valid locus.
 *
 * Enable/disable: by default the scheduler is always runnable. Set
 *   CONNECTOME_COGNITIVE_MAP_SCHEDULE=off
 * to suppress the pass (e.g. in unit-test harnesses that don't want the
 * UMAP cost).
 *
 * Idempotent: re-running overwrites existing loci. The locus is a derived,
 * recomputable field — this is safe.
 */

import type { Storage } from '../storage';
import { computeLoci, type LocusInput } from '../cognitive_map';

export interface CognitiveMapSchedulerOptions {
  /**
   * Batch size for reading embeddings per SQLite fetch.
   * Default 512 — balances memory vs. UMAP quality (UMAP needs the full set
   * for a globally coherent projection, so we fetch all and pass in one shot).
   */
  batchSize?: number;
  /**
   * If true, skip the UMAP projection entirely and return immediately with
   * no locus updates. Useful for testing scaffolding without UMAP cost.
   */
  dryRun?: boolean;
}

export interface CognitiveMapSchedulerResult {
  /** Total engrams examined. */
  engrams: number;
  /** Number of loci successfully written. */
  lociWritten: number;
  /** Number of loci that failed to write (non-fatal). */
  lociSkipped: number;
  /** True if CONNECTOME_COGNITIVE_MAP_SCHEDULE=off suppressed the pass. */
  suppressed: boolean;
}

export class CognitiveMapScheduler {
  constructor(private storage: Storage) {}

  /**
   * Run the full locus recompute pass:
   *  1. Fetch all engram IDs that have a stored embedding.
   *  2. Load each embedding from engrams_vec.
   *  3. Run computeLoci() over the full set.
   *  4. Persist via upsertLocus().
   *
   * Returns a summary of what was written. Errors per-engram are non-fatal
   * (upsertLocus already handles them). Global errors are caught and surfaced
   * via `lociSkipped`.
   */
  async run(
    options: CognitiveMapSchedulerOptions = {},
  ): Promise<CognitiveMapSchedulerResult> {
    // Honor the suppression flag
    if (process.env.CONNECTOME_COGNITIVE_MAP_SCHEDULE === 'off') {
      return { engrams: 0, lociWritten: 0, lociSkipped: 0, suppressed: true };
    }

    if (options.dryRun) {
      const ids = this.storage.sqlite.getAllEmbeddingIds();
      return { engrams: ids.length, lociWritten: 0, lociSkipped: 0, suppressed: false };
    }

    let engrams = 0;
    let lociWritten = 0;
    let lociSkipped = 0;

    try {
      // Fetch all IDs that have an embedding
      const ids = this.storage.sqlite.getAllEmbeddingIds();
      engrams = ids.length;

      if (ids.length === 0) {
        return { engrams: 0, lociWritten: 0, lociSkipped: 0, suppressed: false };
      }

      // Build LocusInput[] — pull embedding for each id
      const inputs: LocusInput[] = [];
      for (const id of ids) {
        const emb = this.storage.sqlite.getEmbedding(id);
        if (emb && emb.length > 0) {
          // Convert Float32Array to plain number[]
          inputs.push({ id, embedding: Array.from(emb) });
        } else {
          lociSkipped++;
        }
      }

      if (inputs.length === 0) {
        return { engrams, lociWritten: 0, lociSkipped, suppressed: false };
      }

      // Yield before the UMAP/PCA pass — computeLoci() is a synchronous CPU
      // call that can take seconds for large graphs. Yielding here lets the
      // HTTP server handle any queued requests first (event-loop starvation fix).
      await new Promise<void>((r) => setImmediate(r));

      // Run UMAP (or PCA fallback) — single global projection for coherence
      const lociMap = computeLoci(inputs);

      // Yield after the UMAP pass before writing results back.
      await new Promise<void>((r) => setImmediate(r));

      // Persist each locus. Yield every YIELD_EVERY entries so the HTTP server
      // stays responsive for large graphs.
      const YIELD_EVERY = 100;
      let persistCount = 0;
      for (const [id, locus] of lociMap) {
        try {
          this.storage.sqlite.upsertLocus(id, locus);
          lociWritten++;
        } catch {
          lociSkipped++;
        }
        persistCount++;
        if (persistCount % YIELD_EVERY === 0) {
          await new Promise<void>((r) => setImmediate(r));
        }
      }
    } catch {
      // Broad catch — scheduler must not crash the caller
      lociSkipped += engrams - lociWritten;
    }

    return { engrams, lociWritten, lociSkipped, suppressed: false };
  }

  /**
   * Convenience: run a lighter incremental pass for a specific subset of
   * engram IDs (e.g. after a significant write burst). Projects only the
   * supplied IDs plus a random sample of existing-locus anchors for global
   * frame stability.
   *
   * @param newIds     IDs to recompute loci for.
   * @param anchorN    Number of already-computed anchors to include for
   *                   global frame stability (default 50).
   */
  async recomputeIncremental(
    newIds: string[],
    anchorN = 50,
  ): Promise<CognitiveMapSchedulerResult> {
    if (process.env.CONNECTOME_COGNITIVE_MAP_SCHEDULE === 'off') {
      return { engrams: newIds.length, lociWritten: 0, lociSkipped: 0, suppressed: true };
    }

    let lociWritten = 0;
    let lociSkipped = 0;

    try {
      // Pull anchor IDs from already-computed loci (random sample)
      const existingLoci = this.storage.sqlite.getAllLoci();
      const anchorIds = existingLoci
        .slice(0, anchorN)
        .map((e) => e.id)
        .filter((id) => !newIds.includes(id));

      const allIds = [...new Set([...newIds, ...anchorIds])];

      const inputs: LocusInput[] = [];
      for (const id of allIds) {
        const emb = this.storage.sqlite.getEmbedding(id);
        if (emb && emb.length > 0) {
          inputs.push({ id, embedding: Array.from(emb) });
        } else {
          if (newIds.includes(id)) lociSkipped++;
        }
      }

      if (inputs.length === 0) {
        return { engrams: newIds.length, lociWritten: 0, lociSkipped, suppressed: false };
      }

      const lociMap = computeLoci(inputs);

      // Only write loci for the requested newIds (don't disturb anchor loci)
      for (const id of newIds) {
        const locus = lociMap.get(id);
        if (locus) {
          try {
            this.storage.sqlite.upsertLocus(id, locus);
            lociWritten++;
          } catch {
            lociSkipped++;
          }
        } else {
          lociSkipped++;
        }
      }
    } catch {
      lociSkipped += newIds.length - lociWritten;
    }

    return { engrams: newIds.length, lociWritten, lociSkipped, suppressed: false };
  }
}
