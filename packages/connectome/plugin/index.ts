/**
 * Connectome plugin API.
 *
 * The stable, additive seam by which a separate package (the first being the
 * academic-papers plugin) contributes to the memory substrate WITHOUT editing
 * core. Seams:
 *
 *   1. `EngramWriter`       — write engrams against an interface, not the
 *                             concrete `Storage` class.
 *   2. `ToolProvider`       — register MCP tools onto the running server.
 *   3. `SourceRegistry`     — declare a `source` (the source axis of the
 *                             source/topic/facet retrieval model), replacing
 *                             the ad-hoc `metadata.migration_source` convention.
 *   4. `graphSchema`        — declare additional Kuzu node/relation tables a
 *                             plugin contributes to the shared graph, applied idempotently
 *                             after the core engram schema.
 *   5. `GraphSchemaRegistry`— typed entity/edge-kind registry that
 *                             extends the engram graph beyond the fixed
 *                             `SemanticSubtype` 4-value enum. Callers declare
 *                             typed entity and edge schemas; the registry
 *                             validates kind membership at write time and
 *                             supplies the Kuzu DDL fragment for each kind.
 *                             Fully additive — existing engrams are unaffected.
 *
 * Plugins are statically configured at startup; `loadPlugins` wires them with
 * failure isolation (a plugin that throws is logged + skipped).
 */

import type { McpServer } from '@modelcontextprotocol/server';
import type { Engram } from '../types';
import type { WriteEngramOptions, WriteResult } from '../storage';
import type { Connectome } from '../engram';

// ─── Seam 1: the engram write contract ──────────────────────────────────────

/**
 * The engram write contract. `Storage` satisfies it. Plugins depend on this
 * interface — not the concrete `Storage` class — so the substrate can evolve
 * without breaking plugins, and plugins are testable against a mock writer.
 */
export interface EngramWriter {
  writeEngram(engram: Engram, options?: WriteEngramOptions): Promise<WriteResult>;
}

// ─── Seam 2: MCP tool contribution ──────────────────────────────────────────

/**
 * A ToolProvider registers MCP tools onto a session's `McpServer`. The MCP
 * server invokes each configured provider AFTER the built-in `connectome_*` tools,
 * so a plugin contributes tools without an edit to core.
 */
export type ToolProvider = (server: McpServer, connectome: Connectome) => void;

// ─── Seam 3: the source registry ────────────────────────────────────────────

/**
 * Describes a `source` — a provenance origin for engrams (vault, papers, …).
 * The `source` axis of the source/topic/facet retrieval model.
 */
export interface SourceDescriptor {
  /** Stable source id, e.g. `"vault"`, `"papers"`. */
  id: string;
  /** Human-readable label. */
  label?: string;
  /** Sub-scoping facets natural to this source, e.g. `["primary", "annotations"]`. */
  facets: string[];
}

/** Sources registered by core (the non-plugin origins). */
export const BUILTIN_SOURCES: readonly SourceDescriptor[] = [
  { id: 'vault', label: 'Markdown folder', facets: ['noetic', 'autonoetic', 'anoetic', 'working'] },
  { id: 'connectome-native', label: 'Connectome-native', facets: [] },
];

/**
 * A typed registry of sources. Replaces the ad-hoc `metadata.migration_source`
 * string convention with an enforced contract — `Storage` consults it at write
 * time to validate an engram's declared `metadata.source`.
 */
export class SourceRegistry {
  private readonly sources = new Map<string, SourceDescriptor>();

  constructor(seed: readonly SourceDescriptor[] = BUILTIN_SOURCES) {
    for (const s of seed) this.register(s);
  }

  /** Register a source. Throws on duplicate id (a load-time misconfiguration). */
  register(descriptor: SourceDescriptor): void {
    if (this.sources.has(descriptor.id)) {
      throw new Error(`SourceRegistry: source "${descriptor.id}" already registered`);
    }
    this.sources.set(descriptor.id, { ...descriptor, facets: [...descriptor.facets] });
  }

  /** True when `id` is a registered source. */
  has(id: string): boolean {
    return this.sources.has(id);
  }

  /** Return a defensive copy of a source descriptor, or undefined. */
  get(id: string): SourceDescriptor | undefined {
    const d = this.sources.get(id);
    return d ? { ...d, facets: [...d.facets] } : undefined;
  }

  /** All registered sources (defensive copies). */
  list(): SourceDescriptor[] {
    return Array.from(this.sources.values()).map((d) => ({ ...d, facets: [...d.facets] }));
  }
}

// ─── The plugin contract + loader ───────────────────────────────────────────

/**
 * The plugin contract. A plugin is statically configured at startup; the
 * substrate loads it once, after core init, before the MCP server accepts
 * sessions.
 */
export interface ConnectomePlugin {
  /** Unique plugin name, e.g. `"papers"`. */
  readonly name: string;
  /** Sources this plugin contributes to the registry. */
  readonly sources?: readonly SourceDescriptor[];
  /** MCP tools this plugin contributes to the server. */
  readonly toolProvider?: ToolProvider;
  /**
   * Additional Kuzu graph schema (Cypher DDL) the plugin contributes to the
   * shared graph — extra node/relation tables alongside the core engram
   * tables. The substrate applies it idempotently via
   * `KuzuAdapter.applySchema()` AFTER the core schema, so plugin tables may
   * reference core node tables (e.g. a papers plugin's `HAS_CHUNK` → `SemanticEngram`).
   */
  readonly graphSchema?: string;
}

/**
 * Load plugins: register each plugin's sources into `registry` and collect its
 * tool provider. **Failure isolation** — a plugin that throws during load is
 * logged and skipped; the substrate and the remaining plugins still come up.
 * Returns the tool providers to hand to the MCP server.
 */
export function loadPlugins(
  plugins: readonly ConnectomePlugin[],
  registry: SourceRegistry,
  log: (msg: string) => void = (m) => console.warn(m),
): ToolProvider[] {
  const providers: ToolProvider[] = [];
  for (const plugin of plugins) {
    try {
      for (const src of plugin.sources ?? []) registry.register(src);
      if (plugin.toolProvider) providers.push(plugin.toolProvider);
    } catch (err) {
      log(`[connectome/plugin] plugin "${plugin.name}" failed to load — skipped: ${(err as Error).message}`);
    }
  }
  return providers;
}

// ─── Typed entity/edge schema registry ──────────────────────────────

/**
 * Partition of the engram graph a schema kind belongs to.
 * `engram`  — the core Connectome memory graph.
 * `papers`  — an academic-paper graph contributed by a plugin.
 * `code`    — the code-graph partition (tree-sitter/LSP-backed).
 * `custom`  — any caller-defined partition.
 */
export type GraphPartition = 'engram' | 'papers' | 'code' | 'custom';

/**
 * Cardinality constraint on an entity property or edge endpoint.
 * `one`  — at most one value (including 1:1 edge endpoints).
 * `many` — unbounded (1:N or M:N edge endpoint / multi-valued property).
 */
export type Cardinality = 'one' | 'many';

/**
 * Primitive property types that map cleanly to both TypeScript and Kuzu DDL.
 */
export type PropertyType = 'string' | 'int64' | 'double' | 'boolean' | 'int64[]' | 'string[]';

/** A single property on an entity or edge schema. */
export interface SchemaProperty {
  /** Property name (snake_case). */
  name: string;
  type: PropertyType;
  /** Whether the property may be omitted. Default false. */
  optional?: boolean;
  /** Human-readable description (surfaces in graph-doc generation). */
  description?: string;
}

/**
 * Descriptor for a typed entity kind in the engram graph.
 *
 * Entity kinds extend the graph beyond the fixed six `EngramType` node tables.
 * They map to additional Kuzu `NODE TABLE` entries (contributed via
 * `ConnectomePlugin.graphSchema`) and are validated by `GraphSchemaRegistry`
 * at ingestion time.
 *
 * Example — a `Person` entity kind:
 * ```ts
 * const personKind: EntityKindDescriptor = {
 *   kind: 'Person',
 *   partition: 'engram',
 *   properties: [
 *     { name: 'name',     type: 'string' },
 *     { name: 'birth_year', type: 'int64', optional: true },
 *   ],
 *   description: 'A named person referenced in memory',
 * };
 * ```
 */
export interface EntityKindDescriptor {
  /** Unique kind name (PascalCase by convention). */
  kind: string;
  /** Which graph partition this entity belongs to. */
  partition: GraphPartition;
  /** Typed property schema. */
  properties: SchemaProperty[];
  /**
   * Kuzu node table that stores this kind. Defaults to `kind`. Set it when a
   * table of that name already exists for something else (for example an
   * imported academic `Paper` table keyed on `item_key`), so extracted nodes
   * get a table of their own instead of failing on the other table's key.
   */
  table?: string;
  /** Human-readable description. */
  description?: string;
}

/**
 * Descriptor for a typed edge kind in the engram graph.
 *
 * Edge kinds declare directed relationship types between entity kinds
 * (or between core engram node tables). They map to Kuzu `REL TABLE` entries.
 *
 * Example — a `MENTIONS` edge from `EpisodicEngram` to `Person`:
 * ```ts
 * const mentionsKind: EdgeKindDescriptor = {
 *   kind: 'MENTIONS',
 *   fromKinds: ['EpisodicEngram'],
 *   toKinds: ['Person'],
 *   partition: 'engram',
 *   properties: [
 *     { name: 'salience', type: 'double', optional: true },
 *   ],
 *   description: 'An episodic engram mentions a person',
 * };
 * ```
 */
export interface EdgeKindDescriptor {
  /** Unique edge kind name (UPPER_SNAKE_CASE by convention). */
  kind: string;
  /**
   * Source node table names. May be core engram table names
   * (e.g. `'SemanticEngram'`) or registered entity kinds.
   */
  fromKinds: string[];
  /**
   * Target node table names. Same conventions as `fromKinds`.
   */
  toKinds: string[];
  /** Which graph partition this edge belongs to. */
  partition: GraphPartition;
  /** Typed property schema for edge attributes. */
  properties?: SchemaProperty[];
  /** Human-readable description. */
  description?: string;
}

/**
 * A typed node instance — a value produced by the extraction pipeline or
 * written directly by a caller.
 */
export interface TypedNode {
  /** The registered entity `kind`. */
  kind: string;
  /** Stable identifier (UUID or caller-assigned string). */
  id: string;
  /** Property values; must conform to the declared schema. */
  properties: Record<string, unknown>;
}

/**
 * A typed edge instance connecting two nodes.
 */
export interface TypedEdge {
  /** The registered edge `kind`. */
  kind: string;
  /** Source node id. */
  fromId: string;
  /** Target node id. */
  toId: string;
  /** Property values; must conform to the declared edge schema. */
  properties?: Record<string, unknown>;
}

/** Validation result from `GraphSchemaRegistry.validateNode` / `validateEdge`. */
export interface SchemaValidationResult {
  valid: boolean;
  issues: string[];
}

/**
 * Registry for typed entity and edge kinds.
 *
 * Extends the engram graph's typing beyond the fixed `SemanticSubtype`
 * 4-value enum and the hard-coded core node tables. Callers (plugins, the
 * extraction pipeline, a papers plugin, the code partition) register typed schemas
 * once; the registry validates instances and generates the Kuzu DDL fragment
 * for each kind.
 *
 * Design principles:
 * - **Additive** — registering a new kind never touches existing engrams.
 * - **Backward-compatible** — the core `SemanticSubtype` enum + the six node
 *   tables are not modified.
 * - **Generic** — operates on any partition (engram / papers / code / custom).
 * - **Deterministic DDL** — `toDDL()` returns reproducible Cypher DDL that
 *   can be applied idempotently via `KuzuAdapter.applySchema()`.
 */
export class GraphSchemaRegistry {
  private readonly entities = new Map<string, EntityKindDescriptor>();
  private readonly edges    = new Map<string, EdgeKindDescriptor>();

  // ── Entity kind management ────────────────────────────────────────────────

  /**
   * Register an entity kind descriptor.
   * Throws if the kind name is already registered (load-time misconfiguration).
   */
  registerEntity(descriptor: EntityKindDescriptor): void {
    if (this.entities.has(descriptor.kind)) {
      throw new Error(
        `GraphSchemaRegistry: entity kind "${descriptor.kind}" already registered`,
      );
    }
    this.entities.set(descriptor.kind, {
      ...descriptor,
      properties: descriptor.properties.map((p) => ({ ...p })),
    });
  }

  /** True when the entity kind is registered. */
  hasEntity(kind: string): boolean {
    return this.entities.has(kind);
  }

  /**
   * The Kuzu table that stores `kind`: the entity's `table` when set, else the
   * kind name itself. Names that are not registered entities (core tables
   * such as `SemanticEngram` used as edge endpoints) map to themselves.
   */
  tableFor(kind: string): string {
    return this.entities.get(kind)?.table ?? kind;
  }

  /**
   * Point a registered entity kind at another Kuzu table. Used at startup when
   * the default table name is taken by an incompatible table. Must run before
   * the DDL is generated and applied.
   */
  setTable(kind: string, table: string): void {
    const d = this.entities.get(kind);
    if (!d) {
      throw new Error(`GraphSchemaRegistry: cannot set table for unknown entity kind "${kind}"`);
    }
    d.table = table;
  }

  /** Return a defensive copy of an entity kind descriptor, or undefined. */
  getEntity(kind: string): EntityKindDescriptor | undefined {
    const d = this.entities.get(kind);
    if (!d) return undefined;
    return { ...d, properties: d.properties.map((p) => ({ ...p })) };
  }

  /** All registered entity kinds (defensive copies). */
  listEntities(): EntityKindDescriptor[] {
    return Array.from(this.entities.values()).map((d) => ({
      ...d,
      properties: d.properties.map((p) => ({ ...p })),
    }));
  }

  // ── Edge kind management ──────────────────────────────────────────────────

  /**
   * Register an edge kind descriptor.
   * Throws if the kind name is already registered.
   */
  registerEdge(descriptor: EdgeKindDescriptor): void {
    if (this.edges.has(descriptor.kind)) {
      throw new Error(
        `GraphSchemaRegistry: edge kind "${descriptor.kind}" already registered`,
      );
    }
    this.edges.set(descriptor.kind, {
      ...descriptor,
      fromKinds: [...descriptor.fromKinds],
      toKinds: [...descriptor.toKinds],
      properties: descriptor.properties?.map((p) => ({ ...p })),
    });
  }

  /** True when the edge kind is registered. */
  hasEdge(kind: string): boolean {
    return this.edges.has(kind);
  }

  /** Return a defensive copy of an edge kind descriptor, or undefined. */
  getEdge(kind: string): EdgeKindDescriptor | undefined {
    const d = this.edges.get(kind);
    if (!d) return undefined;
    return {
      ...d,
      fromKinds: [...d.fromKinds],
      toKinds: [...d.toKinds],
      properties: d.properties?.map((p) => ({ ...p })),
    };
  }

  /** All registered edge kinds (defensive copies). */
  listEdges(): EdgeKindDescriptor[] {
    return Array.from(this.edges.values()).map((d) => ({
      ...d,
      fromKinds: [...d.fromKinds],
      toKinds: [...d.toKinds],
      properties: d.properties?.map((p) => ({ ...p })),
    }));
  }

  // ── Validation ─────────────────────────────────────────────────────────────

  /**
   * Validate a `TypedNode` instance against its registered entity schema.
   * Returns `{ valid: true, issues: [] }` on success.
   */
  validateNode(node: TypedNode): SchemaValidationResult {
    const issues: string[] = [];
    const descriptor = this.entities.get(node.kind);
    if (!descriptor) {
      return { valid: false, issues: [`unknown entity kind "${node.kind}"`] };
    }
    if (!node.id) {
      issues.push('node.id is required');
    }
    for (const prop of descriptor.properties) {
      if (prop.optional) continue;
      if (!(prop.name in node.properties) || node.properties[prop.name] === null || node.properties[prop.name] === undefined) {
        issues.push(`required property "${prop.name}" is missing`);
      }
    }
    return { valid: issues.length === 0, issues };
  }

  /**
   * Validate a `TypedEdge` instance against its registered edge schema.
   * Also checks that `fromId` and `toId` are non-empty.
   */
  validateEdge(edge: TypedEdge): SchemaValidationResult {
    const issues: string[] = [];
    const descriptor = this.edges.get(edge.kind);
    if (!descriptor) {
      return { valid: false, issues: [`unknown edge kind "${edge.kind}"`] };
    }
    if (!edge.fromId) issues.push('edge.fromId is required');
    if (!edge.toId)   issues.push('edge.toId is required');
    for (const prop of descriptor.properties ?? []) {
      if (prop.optional) continue;
      const val = edge.properties?.[prop.name];
      if (val === null || val === undefined) {
        issues.push(`required edge property "${prop.name}" is missing`);
      }
    }
    return { valid: issues.length === 0, issues };
  }

  // ── DDL generation ─────────────────────────────────────────────────────────

  /**
   * Standard extraction provenance columns appended to every extracted
   * entity node table and edge rel table.
   *
   * These are stamped by the extraction pipeline onto every TypedNode /
   * TypedEdge it produces (via ExtractionOptions):
   *   _extraction_run_id — run identifier for targeted rollback
   *   _confidence        — float confidence score (0–1)
   *   _source_engram_ids — JSON-encoded string[] of source engram ids
   *
   * They are NOT part of the user-declared schema properties (they live
   * in `node.properties` as private/provenance fields) but must exist as
   * Kuzu columns so `SET n._extraction_run_id = '...'` in upsertTypedNode
   * does not trigger a Binder exception.
   */
  static readonly PROVENANCE_COLS: readonly string[] = [
    '_extraction_run_id STRING',
    '_confidence        DOUBLE',
    '_source_engram_ids STRING',   // JSON-encoded string array
  ];

  /**
   * Additional columns appended to every extracted edge rel table beyond the
   * standard provenance columns.
   *
   * `valid_from` and `valid_to` are stamped onto every edge by
   * `EntityRelationExtractor` (temporal validity window from
   * `ExtractionOptions.temporalValidity`).  They must be declared here so
   * `KuzuAdapter.upsertTypedEdge` can SET them without a Binder exception.
   *
   * Type: INT64 (epoch milliseconds).  NULL default for `valid_to` means
   * "currently valid" — consistent with the SemanticEngram bi-temporal model.
   */
  static readonly EDGE_TEMPORAL_COLS: readonly string[] = [
    'valid_from INT64',
    'valid_to   INT64',
  ];

  /**
   * Generate Kuzu Cypher DDL for a single entity kind.
   * The primary key is always `id STRING`.
   *
   * Includes the three standard extraction provenance columns
   * (`_extraction_run_id`, `_confidence`, `_source_engram_ids`) so that
   * `KuzuAdapter.upsertTypedNode` can SET them without a Binder exception.
   *
   * Returns a `CREATE NODE TABLE` statement (without `IF NOT EXISTS`; callers
   * apply it idempotently, just as the core schema does), then an
   * `ALTER TABLE … ADD IF NOT EXISTS <column>` per column. The CREATE is
   * refused when the table exists, so without the ALTERs a table made earlier
   * with fewer columns never gains the new ones and every write that sets one
   * fails ("Cannot find property role for n").
   */
  entityToDDL(kind: string): string | undefined {
    const d = this.entities.get(kind);
    if (!d) return undefined;
    const table = this.tableFor(d.kind);
    const cols = [
      ...d.properties.map((p) => `${p.name} ${propTypeToKuzu(p.type)}`),
      // Provenance columns — stamped by the extraction pipeline at write time
      ...GraphSchemaRegistry.PROVENANCE_COLS,
    ];
    const body = ['id STRING', ...cols, 'PRIMARY KEY (id)'].join(',\n  ');
    return [
      `CREATE NODE TABLE ${table} (\n  ${body}\n);`,
      ...cols.map((c) => `ALTER TABLE ${table} ADD IF NOT EXISTS ${c};`),
    ].join('\n');
  }

  /**
   * Generate Kuzu Cypher DDL for a single edge kind.
   *
   * Emits ONE `CREATE REL TABLE` listing every (from, to) pair, then an
   * `ALTER TABLE … ADD IF NOT EXISTS FROM … TO …` per pair. Kuzu allows only
   * one rel table per name, so a table created earlier with fewer pairs (older
   * code emitted one CREATE per pair and every one after the first failed as
   * "already exists") gains the missing pairs on the next start.
   * Endpoint names go through `tableFor`, so a remapped entity table is used.
   *
   * Includes the three standard extraction provenance columns so that
   * `KuzuAdapter.upsertTypedEdge` can SET them without a Binder exception.
   */
  edgeToDDL(kind: string): string | undefined {
    const d = this.edges.get(kind);
    if (!d) return undefined;
    const userProps = (d.properties ?? [])
      .map((p) => `${p.name} ${propTypeToKuzu(p.type)}`);
    // Provenance columns + temporal validity columns on every edge kind.
    // EDGE_TEMPORAL_COLS (valid_from, valid_to) are listed after PROVENANCE_COLS
    // to mirror the order in which the extractor stamps them onto the edge properties.
    const propCols = [
      ...userProps,
      ...GraphSchemaRegistry.PROVENANCE_COLS,
      ...GraphSchemaRegistry.EDGE_TEMPORAL_COLS,
    ];
    const pairs: Array<[string, string]> = [];
    for (const from of d.fromKinds) {
      for (const to of d.toKinds) {
        pairs.push([this.tableFor(from), this.tableFor(to)]);
      }
    }
    if (pairs.length === 0) return undefined;
    const body = [
      ...pairs.map(([from, to]) => `FROM ${from} TO ${to}`),
      ...propCols,
    ].join(',\n  ');
    const statements = [`CREATE REL TABLE ${d.kind} (\n  ${body}\n);`];
    for (const [from, to] of pairs) {
      statements.push(`ALTER TABLE ${d.kind} ADD IF NOT EXISTS FROM ${from} TO ${to};`);
    }
    return statements.join('\n');
  }

  /**
   * Generate Kuzu DDL for ALL registered kinds (entities then edges).
   * Useful as a `ConnectomePlugin.graphSchema` value.
   */
  toDDL(): string {
    const parts: string[] = [];
    for (const kind of this.entities.keys()) {
      const ddl = this.entityToDDL(kind);
      if (ddl) parts.push(ddl);
    }
    for (const kind of this.edges.keys()) {
      const ddl = this.edgeToDDL(kind);
      if (ddl) parts.push(ddl);
    }
    return parts.join('\n\n');
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Map a `PropertyType` to its Kuzu DDL equivalent. */
function propTypeToKuzu(type: PropertyType): string {
  switch (type) {
    case 'string':   return 'STRING';
    case 'int64':    return 'INT64';
    case 'double':   return 'DOUBLE';
    case 'boolean':  return 'BOOLEAN';
    case 'int64[]':  return 'INT64[]';
    case 'string[]': return 'STRING[]';
    default: {
      // exhaustiveness guard
      const _: never = type;
      throw new Error(`propTypeToKuzu: unknown type "${_}"`);
    }
  }
}
