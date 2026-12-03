/**
 * Prospective → Episodic on completion.
 *
 * Einstein & McDaniel canonical lifecycle: a Prospective intention,
 * once executed, becomes a memory of having executed. We mark the
 * Prospective `completion_status='completed'` AND emit an Episodic
 * record describing the action + outcome. The two engrams are linked
 * via the new Episodic's `parent_id` (the audit-trail field doubles as
 * the conversion provenance pointer).
 */

import type { Storage } from '../storage';
import {
  createBaseEngram,
  type ProspectiveEngram,
  type EpisodicEngram,
  type EpisodicContent,
  isProspective,
} from '../types';

export interface CompleteProspectiveInput {
  prospectiveId: string;
  outcomeDescription: string;
  /** When the action was completed. Defaults to now. */
  completedAt?: number;
  /** Optional: link the resulting Episodic into a Conway parent group. */
  parent_group_id?: string;
}

export interface CompleteProspectiveResult {
  episodicId: string;
  prospectiveStatus: 'completed';
}

export class ProspectiveCompleter {
  constructor(private storage: Storage) {}

  async complete(input: CompleteProspectiveInput): Promise<CompleteProspectiveResult> {
    const prior = this.storage.sqlite.get(input.prospectiveId);
    if (!prior || !isProspective(prior)) {
      throw new Error(`completeProspective: ${input.prospectiveId} is not a Prospective engram`);
    }
    const completedAt = input.completedAt ?? Date.now();

    // 1. Mark the Prospective completed.
    const updatedProspective: ProspectiveEngram = {
      ...prior,
      updated_at: completedAt,
      content: { ...prior.content, completion_status: 'completed' },
    };
    await this.storage.writeEngram(updatedProspective, { skipEmbedding: true });

    // 2. Emit an Episodic record describing the completed action.
    const description = `Completed prospective: ${prior.content.intended_action}. Outcome: ${input.outcomeDescription}`;
    const epContent: EpisodicContent = {
      event_time: completedAt,
      description,
      source: `prospective-completion:${prior.id}`,
      recollection_mode: 'remember',
      parent_group_id: input.parent_group_id,
    };
    const episodic: EpisodicEngram = {
      ...createBaseEngram(
        'episodic',
        {
          kind: 'consolidation',
          ref: 'prospective-completion',
          time: completedAt,
          method: 'prospective-to-episodic',
        },
        { parent_id: prior.id },  // audit linkage to the source Prospective
      ),
      type: 'episodic',
      content: epContent,
    };
    await this.storage.writeEngram(episodic);

    return {
      episodicId: episodic.id,
      prospectiveStatus: 'completed',
    };
  }
}
