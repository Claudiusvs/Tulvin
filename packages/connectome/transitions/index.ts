/**
 * Connectome cross-type transitions.
 */

export { Consolidator } from './consolidation';
export type { ConsolidationOptions, ConsolidationResult } from './consolidation';
export { Automatizer } from './automatization';
export type { AutomatizationOptions, AutomatizationResult } from './automatization';
export { Surfacer } from './surfacing';
export type { SurfacingOptions, SurfacingResult } from './surfacing';
export { ConwayAggregator } from './conway';
export type { ConwayAggregationOptions, ConwayAggregationResult } from './conway';
export { ProspectiveCompleter } from './prospective';
export type { CompleteProspectiveInput, CompleteProspectiveResult } from './prospective';
export {
  OllamaSummarizer,
  MockSummarizer,
  ClaudeSummarizer,
  createLlmSummarizer,
  registerLlmProvider,
  unregisterLlmProvider,
} from './llm';
export type { LlmSummarizer, LlmProviderFactory, OllamaSummarizerConfig, ClaudeSummarizerConfig } from './llm';
