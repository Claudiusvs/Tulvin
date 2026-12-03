/**
 * Connectome integration layer.
 *
 * Cell-assembly hub detection + reverberatory persistence, the
 * Episodic Buffer workspace, schema-meta-engram validation, predictive
 * coding (prefetch + surprise), and uncertainty surfacing.
 */

export { CellAssembly } from './cell_assembly';
export type { CellAssemblyOptions, CellAssemblyResult } from './cell_assembly';
export { Workspace, WorkspaceManager } from './workspace';
export type { OpenWorkspaceInput, BindingSnapshot } from './workspace';
export { SchemaMeta } from './schema_meta';
export type { SchemaMetaValidationResult } from './schema_meta';
export { PredictiveModel } from './predictive';
export type { PredictiveOptions, PrefetchHit, SurpriseResult } from './predictive';
export { UncertaintySurfacer } from './uncertainty';
export type { UncertaintySurfaceOptions } from './uncertainty';
export { CommunityDetection } from './community_detection';
export type { CommunityDetectionOptions, CommunityDetectionResult } from './community_detection';
export { CognitiveMapScheduler } from './cognitive_map_scheduler';
export type {
  CognitiveMapSchedulerOptions,
  CognitiveMapSchedulerResult,
} from './cognitive_map_scheduler';
