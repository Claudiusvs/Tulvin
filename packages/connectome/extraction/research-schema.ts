/**
 * An example extraction ontology: the node and edge kinds the nightly graph
 * extraction writes. Copy it and change the kinds to fit your own domains.
 *
 * Registers 7 entity kinds and 6 edge kinds for a research-oriented user:
 * constructs, methods, measures, people, papers, brain regions and system components.
 *
 * Usage (once at startup, flag-gated):
 * ```ts
 * import { registerResearchSchema } from './research-schema';
 * registerResearchSchema(connectome.schemaRegistry);
 * ```
 *
 * Flag-gated: registration is a no-op unless CONNECTOME_EXTRACT_SCHEDULE==='on'.
 * This keeps the registry empty (and extraction suppressed) in the default-off
 * state; the schema only occupies memory when extraction is actually running.
 */

import { GraphSchemaRegistry } from '../plugin';

// ─── Entity kind registrations ────────────────────────────────────────────────

/**
 * Register the user's domain ontology into `registry`.
 *
 * No-op unless `process.env.CONNECTOME_EXTRACT_SCHEDULE === 'on'`.
 * Throws on duplicate registration (called twice with the same registry).
 */
export function registerResearchSchema(registry: GraphSchemaRegistry): void {
  if (process.env.CONNECTOME_EXTRACT_SCHEDULE !== 'on') {
    return;
  }

  // ── 7 Entity kinds ─────────────────────────────────────────────────────────

  registry.registerEntity({
    kind: 'Construct',
    partition: 'engram',
    properties: [
      { name: 'name',       type: 'string' },
      { name: 'domain',     type: 'string', optional: true,
        description: 'e.g. "cognitive", "clinical"' },
      { name: 'definition', type: 'string', optional: true },
    ],
    description: 'Psychological/theoretical construct (e.g. working memory, attention, anxiety)',
  });

  registry.registerEntity({
    kind: 'Method',
    partition: 'engram',
    properties: [
      { name: 'name',      type: 'string' },
      { name: 'paradigm',  type: 'string', optional: true },
    ],
    description: 'Research or clinical method/paradigm',
  });

  registry.registerEntity({
    kind: 'Person',
    partition: 'engram',
    properties: [
      { name: 'name', type: 'string' },
      { name: 'role', type: 'string', optional: true,
        description: 'e.g. "researcher", "clinician"' },
    ],
    description: 'Researcher, author, or clinician',
  });

  registry.registerEntity({
    kind: 'Paper',
    partition: 'engram',
    properties: [
      { name: 'title', type: 'string' },
      { name: 'year',  type: 'int64',  optional: true },
      { name: 'doi',   type: 'string', optional: true },
    ],
    description: 'Academic paper or document',
  });

  registry.registerEntity({
    kind: 'Measure',
    partition: 'engram',
    properties: [
      { name: 'name', type: 'string' },
      { name: 'type', type: 'string', optional: true,
        description: 'e.g. "self-report", "neuroimaging", "behavioral"' },
    ],
    description: 'Psychometric instrument or neuroimaging measure',
  });

  registry.registerEntity({
    kind: 'BrainRegion',
    partition: 'engram',
    properties: [
      { name: 'name',         type: 'string' },
      { name: 'abbreviation', type: 'string', optional: true },
    ],
    description: 'Neuroanatomical region',
  });

  registry.registerEntity({
    kind: 'SystemComponent',
    partition: 'engram',
    properties: [
      { name: 'name',  type: 'string' },
      { name: 'layer', type: 'string', optional: true },
    ],
    description: 'Software or system component',
  });

  // ── 6 Edge kinds ───────────────────────────────────────────────────────────

  registry.registerEdge({
    kind: 'MEASURES',
    fromKinds: ['Measure'],
    toKinds: ['Construct'],
    partition: 'engram',
    properties: [
      { name: 'validity', type: 'string', optional: true },
    ],
    description: 'A measure operationalises a construct',
  });

  registry.registerEdge({
    kind: 'PREDICTS',
    fromKinds: ['Construct', 'Paper'],
    toKinds: ['Construct'],
    partition: 'engram',
    properties: [
      { name: 'direction',   type: 'string', optional: true,
        description: 'e.g. "positive", "negative"' },
      { name: 'effect_size', type: 'double', optional: true },
    ],
    description: 'One construct or paper predicts / is associated with another construct',
  });

  registry.registerEdge({
    kind: 'PART_OF',
    fromKinds: ['Construct', 'BrainRegion', 'SystemComponent'],
    toKinds:   ['Construct', 'BrainRegion', 'SystemComponent'],
    partition: 'engram',
    properties: [],
    description: 'Hierarchical containment or component membership',
  });

  registry.registerEdge({
    kind: 'CONTRASTS_WITH',
    fromKinds: ['Construct', 'Method'],
    toKinds:   ['Construct', 'Method'],
    partition: 'engram',
    properties: [],
    description: 'Theoretical or methodological contrast',
  });

  registry.registerEdge({
    kind: 'CITES',
    fromKinds: ['Paper'],
    toKinds:   ['Paper', 'Construct'],
    partition: 'engram',
    properties: [],
    description: 'A paper cites another paper or a construct',
  });

  registry.registerEdge({
    kind: 'IMPLEMENTS',
    fromKinds: ['SystemComponent'],
    toKinds:   ['Construct', 'Method'],
    partition: 'engram',
    properties: [],
    description: 'A system component implements a construct or method',
  });
}

// ─── DDL export ───────────────────────────────────────────────────────────────

/**
 * Kuzu DDL string for the user's schema, generated by registering into a
 * throw-away registry.
 *
 * NOTE: This bypasses the CONNECTOME_EXTRACT_SCHEDULE flag intentionally —
 * the DDL constant is a build-time/test artifact; the flag guards runtime
 * registration only.
 */
function _buildDDL(): string {
  const tmp = new GraphSchemaRegistry();
  // Temporarily override the env check by calling the registration logic
  // directly without the flag. We do this by inline-registering here so the
  // DDL export works regardless of the env flag value.
  _registerWithoutFlag(tmp);
  return tmp.toDDL();
}

function _registerWithoutFlag(registry: GraphSchemaRegistry): void {
  registry.registerEntity({
    kind: 'Construct', partition: 'engram',
    properties: [
      { name: 'name', type: 'string' },
      { name: 'domain', type: 'string', optional: true },
      { name: 'definition', type: 'string', optional: true },
    ],
    description: 'Psychological/theoretical construct',
  });
  registry.registerEntity({
    kind: 'Method', partition: 'engram',
    properties: [
      { name: 'name', type: 'string' },
      { name: 'paradigm', type: 'string', optional: true },
    ],
    description: 'Research or clinical method/paradigm',
  });
  registry.registerEntity({
    kind: 'Person', partition: 'engram',
    properties: [
      { name: 'name', type: 'string' },
      { name: 'role', type: 'string', optional: true },
    ],
    description: 'Researcher, author, or clinician',
  });
  registry.registerEntity({
    kind: 'Paper', partition: 'engram',
    properties: [
      { name: 'title', type: 'string' },
      { name: 'year', type: 'int64', optional: true },
      { name: 'doi', type: 'string', optional: true },
    ],
    description: 'Academic paper or document',
  });
  registry.registerEntity({
    kind: 'Measure', partition: 'engram',
    properties: [
      { name: 'name', type: 'string' },
      { name: 'type', type: 'string', optional: true },
    ],
    description: 'Psychometric instrument or neuroimaging measure',
  });
  registry.registerEntity({
    kind: 'BrainRegion', partition: 'engram',
    properties: [
      { name: 'name', type: 'string' },
      { name: 'abbreviation', type: 'string', optional: true },
    ],
    description: 'Neuroanatomical region',
  });
  registry.registerEntity({
    kind: 'SystemComponent', partition: 'engram',
    properties: [
      { name: 'name', type: 'string' },
      { name: 'layer', type: 'string', optional: true },
    ],
    description: 'Software or system component',
  });
  registry.registerEdge({
    kind: 'MEASURES', fromKinds: ['Measure'], toKinds: ['Construct'], partition: 'engram',
    properties: [{ name: 'validity', type: 'string', optional: true }],
  });
  registry.registerEdge({
    kind: 'PREDICTS', fromKinds: ['Construct', 'Paper'], toKinds: ['Construct'], partition: 'engram',
    properties: [
      { name: 'direction', type: 'string', optional: true },
      { name: 'effect_size', type: 'double', optional: true },
    ],
  });
  registry.registerEdge({
    kind: 'PART_OF',
    fromKinds: ['Construct', 'BrainRegion', 'SystemComponent'],
    toKinds: ['Construct', 'BrainRegion', 'SystemComponent'],
    partition: 'engram', properties: [],
  });
  registry.registerEdge({
    kind: 'CONTRASTS_WITH',
    fromKinds: ['Construct', 'Method'], toKinds: ['Construct', 'Method'],
    partition: 'engram', properties: [],
  });
  registry.registerEdge({
    kind: 'CITES', fromKinds: ['Paper'], toKinds: ['Paper', 'Construct'],
    partition: 'engram', properties: [],
  });
  registry.registerEdge({
    kind: 'IMPLEMENTS', fromKinds: ['SystemComponent'], toKinds: ['Construct', 'Method'],
    partition: 'engram', properties: [],
  });
}

/** Kuzu DDL for the user's full schema (13 kinds: 7 nodes + 6 edges). */
export const RESEARCH_SCHEMA_DDL: string = _buildDDL();
