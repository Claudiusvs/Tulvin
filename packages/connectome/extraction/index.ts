/**
 * Connectome extraction module.
 *
 * Generic entity/relation extraction pipeline: raw text → typed nodes +
 * edges into the graph.  Opt-in, flag-gated, reuses the qwen3/Ollama
 * LlmSummarizer path from `transitions/llm.ts`.
 */

export {
  EntityRelationExtractor,
  buildExtractionPrompt,
  parseExtractionResponse,
  canonicalizeNodeId,
} from './extractor';

export type {
  ExtractionOptions,
  ExtractionResult,
  ExtractionError,
} from './extractor';

export { registerResearchSchema, RESEARCH_SCHEMA_DDL } from './research-schema';
export { resolveEntityTables, type TableRemap } from './table-resolution';

export {
  runProvenanceMigration,
  type ProvenanceMigrationResult,
} from './provenance-migration';
