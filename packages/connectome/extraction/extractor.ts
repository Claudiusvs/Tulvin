/**
 * Entity/Relation Extraction Pipeline.
 *
 * Turns raw text → typed nodes + edges into the Connectome graph.
 * This is Connectome's generic, opt-in extraction capability.
 *
 * Design decisions:
 * - **Opt-in** — must be instantiated explicitly; nothing in the core
 *   ingestion path calls it automatically.
 * - **Flag-gated** — callers pass `enabled: true`; when false the
 *   `extract()` method returns an empty result without calling the LLM.
 * - **Generic** — operates on any partition (engram / papers / code /
 *   custom); the caller supplies a `GraphSchemaRegistry` that declares
 *   the expected entity/edge kinds.
 * - **Reuses the existing qwen3/Ollama path** — delegates to
 *   `LlmSummarizer` from `transitions/llm.ts`; tests use `MockExtractorLlm`
 *   for determinism.
 * - **Validated output** — every node and edge is run through
 *   `GraphSchemaRegistry.validateNode` / `.validateEdge`; invalid items
 *   are collected in `ExtractionResult.errors` rather than silently dropped.
 *
 * LLM prompt contract:
 *   The extractor builds a prompt that describes the registered entity/edge
 *   kinds and asks the LLM to return a JSON object:
 *   ```json
 *   {
 *     "nodes": [{ "kind": "Person", "id": "...", "properties": {...} }],
 *     "edges": [{ "kind": "KNOWS", "fromId": "...", "toId": "...", "properties": {...} }]
 *   }
 *   ```
 *   The `parseExtractionResponse` helper is exposed for testing.
 */

import type { LlmSummarizer } from '../transitions/llm';
import type {
  GraphSchemaRegistry,
  TypedNode,
  TypedEdge,
  EntityKindDescriptor,
  EdgeKindDescriptor,
} from '../plugin';

// ─── Public types ─────────────────────────────────────────────────────────────

/** Options for a single `EntityRelationExtractor.extract()` call. */
export interface ExtractionOptions {
  /**
   * When false (default), `extract()` immediately returns an empty result
   * without calling the LLM. Set to `true` to enable extraction.
   */
  enabled?: boolean;

  /**
   * Restrict extraction to these entity kinds (by name).
   * When omitted, all entity kinds registered in the schema are presented
   * to the LLM.
   */
  entityKinds?: string[];

  /**
   * Restrict extraction to these edge kinds (by name).
   * When omitted, all edge kinds registered in the schema are presented.
   */
  edgeKinds?: string[];

  /**
   * Maximum token budget passed to the LLM summarizer. Default 1024.
   */
  maxTokens?: number;

  /**
   * Context label injected into the prompt (e.g. `"episodic memory"`,
   * `"academic paper abstract"`). Helps the LLM tune its output.
   * Default `"general text"`.
   */
  context?: string;

  /**
   * Bi-temporal validity window for extracted edges.
   * When set, all extracted edges receive valid_from / valid_to in their properties.
   * When omitted, defaults to { valid_from: Date.now(), valid_to: undefined }.
   */
  temporalValidity?: {
    valid_from?: number;   // epoch ms; defaults to now
    valid_to?: number;     // epoch ms; undefined = currently valid
  };

  /**
   * When true (default), canonicalize entity ids before validation:
   * normalize the id to `<kind_lower>_<name_snake>` derived from the
   * entity's primary name property (if present), then check for
   * duplicates within the same extraction run — keep the first, discard
   * subsequent ones with the same canonical id.
   * Set to false to use raw LLM-assigned ids without deduplication.
   */
  dedup?: boolean;   // default true

  /**
   * Provenance: the source engram id(s) this text was derived from.
   * Stamped onto every extracted node and edge as `_source_engram_ids`.
   */
  sourceEngramIds?: string[];

  /**
   * Default extraction confidence score (0–1).
   * Applied to all extracted nodes and edges as `_confidence`.
   * Individual items may override via the LLM response (if the LLM emits a `confidence` property).
   * Default: 0.75.
   */
  defaultConfidence?: number;

  /**
   * Stable run identifier. When set, stamped onto every extracted node and edge
   * as `_extraction_run_id`. Enables targeted rollback via purgeExtractionRun().
   */
  runId?: string;
}

/** Result of a single `extract()` call. */
export interface ExtractionResult {
  /** Validated node instances (passed schema validation). */
  nodes: TypedNode[];
  /** Validated edge instances (passed schema validation). */
  edges: TypedEdge[];
  /** Validation errors keyed by item identifier. */
  errors: ExtractionError[];
  /**
   * Raw LLM response string (useful for debugging / logging).
   * Undefined when `enabled` was false or when the LLM call was not made.
   */
  rawResponse?: string;
  /** Whether extraction was actually executed (i.e. `enabled` was true). */
  extracted: boolean;
  /** The temporal window applied to all edges in this run. */
  appliedTemporalValidity: { valid_from: number; valid_to?: number };
  /** Number of duplicate entity nodes collapsed during this run. */
  dedupCollapsed: number;
  /** Source engram ids stamped on all outputs (from options.sourceEngramIds). */
  sourceEngramIds: string[];
  /** The run-id applied to this extraction (from options.runId, or undefined). */
  runId?: string;
}

/** A single validation or parse error from the extraction pipeline. */
export interface ExtractionError {
  /** 'node' or 'edge'. */
  itemType: 'node' | 'edge';
  /** The kind string (if determinable). */
  kind?: string;
  /** Human-readable error message. */
  message: string;
}

// ─── Core class ───────────────────────────────────────────────────────────────

/**
 * Generic entity/relation extractor.
 *
 * Uses the registered `GraphSchemaRegistry` to describe available kinds to
 * the LLM, then parses and validates the response.
 *
 * @example
 * ```ts
 * const registry = new GraphSchemaRegistry();
 * registry.registerEntity({ kind: 'Person', partition: 'engram',
 *   properties: [{ name: 'name', type: 'string' }] });
 * registry.registerEdge({ kind: 'MENTIONS', fromKinds: ['EpisodicEngram'],
 *   toKinds: ['Person'], partition: 'engram' });
 *
 * const extractor = new EntityRelationExtractor(registry, summarizer);
 * const result = await extractor.extract(
 *   'the user met the assistant in a chat session.',
 *   { enabled: true, context: 'episodic memory' },
 * );
 * // result.nodes: [{ kind: 'Person', id: '...', properties: { name: 'the assistant' } }]
 * // result.edges: [{ kind: 'MENTIONS', fromId: '...', toId: '...' }]
 * ```
 */
export class EntityRelationExtractor {
  constructor(
    private readonly schemaRegistry: GraphSchemaRegistry,
    private readonly llm: LlmSummarizer,
  ) {}

  /**
   * Extract typed nodes and edges from `text`.
   *
   * When `options.enabled` is false (the default), returns an empty result
   * immediately (the flag-gate).
   */
  async extract(text: string, options: ExtractionOptions = {}): Promise<ExtractionResult> {
    // Resolve temporal validity window — used even on early-return paths
    const resolvedTemporal = resolveTemporalValidity(options.temporalValidity);

    const enabled = options.enabled ?? false;
    if (!enabled) {
      return {
        nodes: [],
        edges: [],
        errors: [],
        extracted: false,
        appliedTemporalValidity: resolvedTemporal,
        dedupCollapsed: 0,
        sourceEngramIds: options.sourceEngramIds ?? [],
        runId: options.runId,
      };
    }

    // Resolve which kinds to include
    const entityKinds = resolveEntityKinds(this.schemaRegistry, options.entityKinds);
    const edgeKinds   = resolveEdgeKinds(this.schemaRegistry, options.edgeKinds);

    if (entityKinds.length === 0 && edgeKinds.length === 0) {
      return {
        nodes: [],
        edges: [],
        errors: [],
        extracted: true,
        appliedTemporalValidity: resolvedTemporal,
        dedupCollapsed: 0,
        sourceEngramIds: options.sourceEngramIds ?? [],
        runId: options.runId,
      };
    }

    const prompt = buildExtractionPrompt(text, entityKinds, edgeKinds, options.context ?? 'general text');

    let rawResponse: string;
    try {
      rawResponse = await this.llm.summarize(prompt, {
        maxTokens: options.maxTokens ?? 1024,
      });
    } catch (err) {
      return {
        nodes: [],
        edges: [],
        errors: [{ itemType: 'node', message: `LLM call failed: ${(err as Error).message}` }],
        extracted: true,
        rawResponse: undefined,
        appliedTemporalValidity: resolvedTemporal,
        dedupCollapsed: 0,
        sourceEngramIds: options.sourceEngramIds ?? [],
        runId: options.runId,
      };
    }

    const parsed = parseExtractionResponse(rawResponse);
    const validatedNodes: TypedNode[]    = [];
    const edges: TypedEdge[]             = [];
    const errors: ExtractionError[]      = [];

    // Validate nodes
    for (const candidate of parsed.nodes) {
      const result = this.schemaRegistry.validateNode(candidate);
      if (result.valid) {
        validatedNodes.push(candidate);
      } else {
        errors.push({
          itemType: 'node',
          kind: candidate.kind,
          message: result.issues.join('; '),
        });
      }
    }

    // Validate edges
    for (const candidate of parsed.edges) {
      const result = this.schemaRegistry.validateEdge(candidate);
      if (result.valid) {
        edges.push(candidate);
      } else {
        errors.push({
          itemType: 'edge',
          kind: candidate.kind,
          message: result.issues.join('; '),
        });
      }
    }

    // ── Item 4: Dedup / canonicalization ────────────────────────────────────
    const shouldDedup = options.dedup !== false;  // default true
    let dedupCollapsed = 0;
    const nodes: TypedNode[] = [];

    if (shouldDedup) {
      const seen = new Map<string, true>();
      // The model names edge endpoints by the ids it gave its nodes, so every
      // edge must follow its endpoints to their canonical ids. Without this
      // the edges pointed at ids no stored node has, and no edge was written.
      const canonById = new Map<string, string>();
      for (const node of validatedNodes) {
        const canonId = canonicalizeNodeId(node);
        canonById.set(node.id, canonId);
        if (seen.has(canonId)) {
          dedupCollapsed++;
        } else {
          seen.set(canonId, true);
          nodes.push({ ...node, id: canonId });
        }
      }
      for (let i = 0; i < edges.length; i++) {
        const e = edges[i]!;
        edges[i] = {
          ...e,
          fromId: canonById.get(e.fromId) ?? e.fromId,
          toId: canonById.get(e.toId) ?? e.toId,
        };
      }
    } else {
      nodes.push(...validatedNodes);
    }

    // ── Item 5: Provenance + confidence stamping on nodes ───────────────────
    const defaultConf = options.defaultConfidence ?? 0.75;
    const sourceIds   = options.sourceEngramIds;
    for (const node of nodes) {
      if (sourceIds && sourceIds.length > 0) {
        node.properties['_source_engram_ids'] = sourceIds;
      }
      node.properties['_confidence'] =
        (node.properties['confidence'] as number | undefined) ?? defaultConf;
    }

    // ── Item 5: Provenance + confidence stamping on edges ───────────────────
    for (const edge of edges) {
      if (!edge.properties) {
        (edge as { properties?: Record<string, unknown> }).properties = {};
      }
      const props = edge.properties!;
      if (sourceIds && sourceIds.length > 0) {
        props['_source_engram_ids'] = sourceIds;
      }
      props['_confidence'] =
        (props['confidence'] as number | undefined) ?? defaultConf;

      // ── Item 3: Temporal validity stamping on edges ─────────────────────
      props['valid_from'] = resolvedTemporal.valid_from;
      if (resolvedTemporal.valid_to !== undefined) {
        props['valid_to'] = resolvedTemporal.valid_to;
      }
    }

    // ── Item 6A: Run-ID stamping ─────────────────────────────────────────────
    if (options.runId) {
      const rid = options.runId;
      for (const node of nodes) {
        node.properties['_extraction_run_id'] = rid;
      }
      for (const edge of edges) {
        edge.properties!['_extraction_run_id'] = rid;
      }
    }

    return {
      nodes,
      edges,
      errors,
      rawResponse,
      extracted: true,
      appliedTemporalValidity: resolvedTemporal,
      dedupCollapsed,
      sourceEngramIds: options.sourceEngramIds ?? [],
      runId: options.runId,
    };
  }
}

// ─── Prompt builder ───────────────────────────────────────────────────────────

/**
 * Build the LLM extraction prompt.
 *
 * The prompt describes each entity/edge kind and its required properties,
 * then asks the model to extract instances from the supplied text and return
 * them as a JSON object.
 *
 * Exposed for testing.
 */
export function buildExtractionPrompt(
  text: string,
  entityKinds: EntityKindDescriptor[],
  edgeKinds: EdgeKindDescriptor[],
  context: string,
): string {
  const entitySchemas = entityKinds
    .map((e) => {
      const props = e.properties
        .map((p) => `    - ${p.name} (${p.type}${p.optional ? ', optional' : ', required'})${p.description ? ': ' + p.description : ''}`)
        .join('\n');
      return `  Entity kind "${e.kind}"${e.description ? ' — ' + e.description : ''}:\n${props || '    (no properties)'}`;
    })
    .join('\n');

  const edgeSchemas = edgeKinds
    .map((e) => {
      const fromTo = `${e.fromKinds.join(' | ')} → ${e.toKinds.join(' | ')}`;
      const props = (e.properties ?? [])
        .map((p) => `    - ${p.name} (${p.type}${p.optional ? ', optional' : ', required'})`)
        .join('\n');
      return `  Edge kind "${e.kind}" (${fromTo})${e.description ? ' — ' + e.description : ''}:${props ? '\n' + props : ''}`;
    })
    .join('\n');

  return [
    `You are an entity and relation extraction engine operating on ${context}.`,
    'Extract named entities and relations from the text below.',
    '',
    'ENTITY KINDS to extract:',
    entitySchemas || '  (none)',
    '',
    'EDGE KINDS to extract:',
    edgeSchemas || '  (none)',
    '',
    'OUTPUT FORMAT: Respond with ONLY a valid JSON object in this exact shape:',
    '{',
    '  "nodes": [',
    '    { "kind": "<EntityKind>", "id": "<stable-id>", "properties": { ... } }',
    '  ],',
    '  "edges": [',
    '    { "kind": "<EdgeKind>", "fromId": "<node-id>", "toId": "<node-id>", "properties": { ... } }',
    '  ]',
    '}',
    'Use snake_case ids derived from the entity value (e.g. "person_grace_hopper").',
    'Omit optional properties when not present in the text.',
    'Output ONLY the JSON object, no other text.',
    '',
    'TEXT:',
    text,
    '',
    'JSON:',
  ].join('\n');
}

// ─── Response parser ──────────────────────────────────────────────────────────

/**
 * Parse the LLM's response into raw node/edge candidate arrays.
 *
 * Tolerant: extracts the first `{...}` block from the response (the model
 * sometimes prepends thinking tokens). Returns empty arrays on parse failure.
 *
 * Exposed for testing.
 */
export function parseExtractionResponse(response: string): {
  nodes: TypedNode[];
  edges: TypedEdge[];
} {
  // Find the outermost {...} block
  const start = response.indexOf('{');
  const end   = response.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    return { nodes: [], edges: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(response.slice(start, end + 1));
  } catch {
    return { nodes: [], edges: [] };
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return { nodes: [], edges: [] };
  }

  const obj = parsed as Record<string, unknown>;
  const nodes = normalizeNodes(obj['nodes']);
  const edges = normalizeEdges(obj['edges']);
  return { nodes, edges };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function resolveEntityKinds(
  registry: GraphSchemaRegistry,
  filter?: string[],
): EntityKindDescriptor[] {
  const all = registry.listEntities();
  if (!filter || filter.length === 0) return all;
  return all.filter((d) => filter.includes(d.kind));
}

function resolveEdgeKinds(
  registry: GraphSchemaRegistry,
  filter?: string[],
): EdgeKindDescriptor[] {
  const all = registry.listEdges();
  if (!filter || filter.length === 0) return all;
  return all.filter((d) => filter.includes(d.kind));
}

/**
 * Resolve the temporal validity window from options.
 * Returns a normalized object: `valid_from` always set; `valid_to` optional.
 */
function resolveTemporalValidity(
  opt?: ExtractionOptions['temporalValidity'],
): { valid_from: number; valid_to?: number } {
  const valid_from = opt?.valid_from ?? Date.now();
  const valid_to   = opt?.valid_to;
  return valid_to !== undefined ? { valid_from, valid_to } : { valid_from };
}

/**
 * Canonicalize a node id from its primary name property.
 *
 * Algorithm:
 *   1. Find the first string-valued property on the node (primary name).
 *   2. Normalize: lowercase, replace non-alphanumeric chars with '_',
 *      collapse repeated '_', trim leading/trailing '_'.
 *   3. Prefix with `<kind_lower>_`.
 *
 * Falls back to the node's raw id if no string property is found.
 *
 * Examples:
 *   kind='Person', properties={name:'the user Tulvin'} → 'person_alice_hart'
 *   kind='Construct', properties={name:'Working Memory'} → 'construct_working_memory'
 *
 * Exposed for testing.
 */
export function canonicalizeNodeId(node: TypedNode): string {
  const kindPart = node.kind.toLowerCase();

  // Find the first string property value as the primary name
  let primaryName: string | undefined;
  for (const val of Object.values(node.properties)) {
    if (typeof val === 'string') {
      primaryName = val;
      break;
    }
  }

  if (!primaryName) {
    // Fallback: normalize the raw id
    const normalized = node.id
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '');
    return `${kindPart}_${normalized}`;
  }

  const normalized = primaryName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');

  return `${kindPart}_${normalized}`;
}

function normalizeNodes(raw: unknown): TypedNode[] {
  if (!Array.isArray(raw)) return [];
  const nodes: TypedNode[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj['kind'] !== 'string' || typeof obj['id'] !== 'string') continue;
    const properties = (typeof obj['properties'] === 'object' && obj['properties'] !== null)
      ? (obj['properties'] as Record<string, unknown>)
      : {};
    nodes.push({ kind: obj['kind'] as string, id: obj['id'] as string, properties });
  }
  return nodes;
}

function normalizeEdges(raw: unknown): TypedEdge[] {
  if (!Array.isArray(raw)) return [];
  const edges: TypedEdge[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const obj = item as Record<string, unknown>;
    if (
      typeof obj['kind']   !== 'string' ||
      typeof obj['fromId'] !== 'string' ||
      typeof obj['toId']   !== 'string'
    ) continue;
    const properties = (typeof obj['properties'] === 'object' && obj['properties'] !== null)
      ? (obj['properties'] as Record<string, unknown>)
      : undefined;
    edges.push({
      kind:       obj['kind']   as string,
      fromId:     obj['fromId'] as string,
      toId:       obj['toId']   as string,
      properties,
    });
  }
  return edges;
}
