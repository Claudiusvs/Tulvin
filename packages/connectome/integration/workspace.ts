/**
 * Episodic Buffer workspace.
 *
 * Baddeley 2000 multimodal binding zone. The workspace lets a higher-
 * level reasoning loop bind together Working engrams + retrieved LTM
 * engrams (Episodic / EpisodicGroup / Semantic / Implicit) into a
 * unified composition for active reasoning. The workspace
 * is per-session and cleared on close.
 *
 * Persistence: when the workspace creates a new Working engram for the
 * binding (the canonical Baddeley pattern), the Working engram's
 * `binding_refs` field captures the IDs of bound LTM engrams — so
 * the binding survives the in-memory workspace's lifetime and can be
 * recovered after a session restart.
 */

import type { Storage } from '../storage';
import {
  createBaseEngram,
  type Engram,
  type WorkingEngram,
  type WorkingContent,
  type SourceProvenance,
  isWorking,
} from '../types';

export interface OpenWorkspaceInput {
  session_id: string;
  source_provenance: SourceProvenance;
  /** Optional initial bound engrams. */
  initialRefs?: string[];
  /** Working content text describing the binding intent. */
  description?: string;
  /** When the binding should auto-expire. Default 1 hour. */
  expires_at?: number;
}

export interface BindingSnapshot {
  workingEngramId: string;
  session_id: string;
  refs: string[];
  resolved: Engram[];
  created_at: number;
  updated_at: number;
}

/**
 * In-memory handle to an Episodic Buffer workspace. Wraps a single
 * Working engram (the binding container) + provides convenience methods
 * to add/remove refs + materialize the bound engrams for a reasoning step.
 */
export class Workspace {
  constructor(
    private storage: Storage,
    public readonly workingEngramId: string,
    public readonly session_id: string,
  ) {}

  /** Append refs to the Working engram's binding_refs. Returns the merged set. */
  async bind(refs: string[]): Promise<string[]> {
    const w = await this.requireWorking();
    const merged = Array.from(new Set([...(w.content.binding_refs ?? []), ...refs]));
    await this.storage.writeEngram(
      {
        ...w,
        updated_at: Date.now(),
        content: { ...w.content, binding_refs: merged },
      },
      { skipEmbedding: true },
    );
    return merged;
  }

  /** Remove specific refs from the binding. */
  async unbind(refs: string[]): Promise<string[]> {
    const w = await this.requireWorking();
    const drop = new Set(refs);
    const remaining = (w.content.binding_refs ?? []).filter((r) => !drop.has(r));
    await this.storage.writeEngram(
      {
        ...w,
        updated_at: Date.now(),
        content: { ...w.content, binding_refs: remaining },
      },
      { skipEmbedding: true },
    );
    return remaining;
  }

  /** Snapshot the workspace: resolve bound refs to live Engrams. */
  async snapshot(): Promise<BindingSnapshot> {
    const w = await this.requireWorking();
    const refs = w.content.binding_refs ?? [];
    const resolved = refs
      .map((r) => this.storage.sqlite.get(r))
      .filter((e): e is Engram => e !== null);
    return {
      workingEngramId: w.id,
      session_id: this.session_id,
      refs,
      resolved,
      created_at: w.created_at,
      updated_at: w.updated_at,
    };
  }

  /**
   * Close the workspace by deleting the Working engram (the workspace
   * is cleared per session). Bound LTM engrams are NOT
   * deleted — only the binding container.
   */
  async close(): Promise<boolean> {
    return this.storage.sqlite.delete(this.workingEngramId);
  }

  private async requireWorking(): Promise<WorkingEngram> {
    const w = this.storage.sqlite.get(this.workingEngramId);
    if (!w || !isWorking(w)) {
      throw new Error(
        `Workspace: working engram ${this.workingEngramId} no longer exists or is not a Working engram`,
      );
    }
    return w;
  }
}

/**
 * Workspace factory + registry. Open a workspace by session_id; close
 * removes the binding container.
 */
export class WorkspaceManager {
  private active = new Map<string, Workspace>();

  constructor(private storage: Storage) {}

  /**
   * Open a fresh workspace by creating a Working engram that holds the
   * binding. Each session can have multiple workspaces (binding multiple
   * concurrent reasoning threads); we key them by `workingEngramId`.
   */
  async open(input: OpenWorkspaceInput): Promise<Workspace> {
    const now = Date.now();
    const content: WorkingContent = {
      session_id: input.session_id,
      content: input.description ?? '[episodic-buffer-workspace]',
      consolidation_score: 0,
      expires_at: input.expires_at ?? now + 60 * 60 * 1000,
      binding_refs: input.initialRefs ?? [],
    };
    const wm: WorkingEngram = {
      ...createBaseEngram('working', input.source_provenance),
      type: 'working',
      content,
    };
    await this.storage.writeEngram(wm, { skipEmbedding: true });
    const ws = new Workspace(this.storage, wm.id, input.session_id);
    this.active.set(wm.id, ws);
    return ws;
  }

  /** Lookup an active workspace by working-engram id. */
  get(workingEngramId: string): Workspace | undefined {
    return this.active.get(workingEngramId);
  }

  /** Close (delete) an active workspace by working-engram id. */
  async close(workingEngramId: string): Promise<boolean> {
    const ws = this.active.get(workingEngramId);
    if (!ws) return false;
    await ws.close();
    this.active.delete(workingEngramId);
    return true;
  }

  /** All active workspace ids. */
  active_ids(): string[] {
    return Array.from(this.active.keys());
  }
}
