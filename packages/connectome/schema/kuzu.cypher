// Connectome Engram graph schema — Kuzu (Cypher dialect)
//
// Kuzu serves graph-traversal queries (cell-assembly detection,
// spreading activation, schema-meta-engrams, Conway hierarchy walks).
// Primary use case: Semantic Engrams + their relationships + bi-temporal
// facts; plus EpisodicGroup hierarchy (Conway 2005 Self-Memory System).
//
// Cognitive-neuroscience operationalization (post-textbook-audit):
//   - RELATED edges with weights: LTP (Bliss & Lømo 1973) / LTD (Ito 1989)
//     / anti-Hebbian decorrelation / spreading activation strength
//   - DERIVED_FROM edges: consolidation provenance (Episodic → Semantic)
//   - AUTOMATIZED_FROM edges (renamed from HABITUATED_FROM): the
//     Sem→Implicit transition is *automatization* (controlled→automatic;
//     Schneider & Shiffrin 1977; Logan instance theory) — NOT habituation
//     in Squire's nonassociative-learning sense (which is reserved for the
//     Implicit subtype).
//   - REFERENCES edges: schema-meta-engram structure (Bartlett 1932)
//   - AGGREGATES_INTO edges: Conway 2005 hierarchy (leaf episodic →
//     general_event → lifetime_period → theme → life_story)
//
// Kuzu does not support IF NOT EXISTS at table creation; the storage
// adapter handles existence-check + idempotent creation in code.

// ───────────────────────────────────────────────────────────────────────────
// Node tables — engrams that participate in graph relationships
// ───────────────────────────────────────────────────────────────────────────

// Semantic engrams — facts, knowledge with bi-temporal supersession.
// Primary graph citizen for LTP/LTD edges + spreading activation.
CREATE NODE TABLE SemanticEngram (
  id STRING,
  subtype STRING,           // Renoult 2012/2016: general | conceptual_self | autobiographical_fact | repeated_personal_event
  subject STRING,
  predicate STRING,
  object STRING,
  valid_from INT64,
  valid_to INT64,
  expired_at INT64,
  assertion_confidence DOUBLE,
  group_id STRING,
  namespace STRING,
  activation_strength DOUBLE,
  centrality_score DOUBLE,  // updated by daily cell-assembly analysis
  PRIMARY KEY (id)
);

// Episodic engrams — referenced by consolidation provenance edges and by
// Conway-hierarchy AGGREGATES_INTO edges.
CREATE NODE TABLE EpisodicEngram (
  id STRING,
  event_time INT64,
  description STRING,
  recollection_mode STRING,  // remember | know (Tulving 1985; Gardiner 1988)
  group_id STRING,
  namespace STRING,
  activation_strength DOUBLE,
  PRIMARY KEY (id)
);

// Episodic-group engrams — Conway 2005 Self-Memory System aggregations.
// Sit above leaf episodics: general_event → lifetime_period → theme → life_story.
CREATE NODE TABLE EpisodicGroupEngram (
  id STRING,
  kind STRING,               // general_event | lifetime_period | theme | life_story
  title STRING,
  description STRING,
  range_start INT64,
  range_end INT64,
  group_id STRING,
  namespace STRING,
  activation_strength DOUBLE,
  PRIMARY KEY (id)
);

// Implicit engrams — referenced when automatization creates new implicit from semantic.
CREATE NODE TABLE ImplicitEngram (
  id STRING,
  subtype STRING,
  trigger_pattern STRING,
  action STRING,
  weight DOUBLE,
  group_id STRING,
  namespace STRING,
  activation_strength DOUBLE,
  PRIMARY KEY (id)
);

// ───────────────────────────────────────────────────────────────────────────
// Edge tables — relationships between engrams
// ───────────────────────────────────────────────────────────────────────────

// Generic relationship between semantic engrams. Weight is updated by
// LTP (co-retrieval strengthens) / LTD (failed retrievals weaken) /
// anti-Hebbian (opposing contexts weaken).
CREATE REL TABLE RELATED (
  FROM SemanticEngram TO SemanticEngram,
  weight DOUBLE DEFAULT 1.0,
  edge_type STRING,            // 'ltp' | 'ltd' | 'manual' | 'automated' | 'spreading'
  last_updated INT64,
  retrieval_count INT64        // how many co-retrievals contributed
);

// Consolidation provenance: a semantic engram derived from clustered episodic engrams.
CREATE REL TABLE DERIVED_FROM (
  FROM SemanticEngram TO EpisodicEngram,
  cluster_score DOUBLE,
  consolidation_time INT64
);

// Automatization provenance: an implicit engram derived from a semantic engram
// that was accessed N+ times in similar contexts (controlled→automatic;
// Schneider & Shiffrin 1977; Logan instance theory). Renamed in v0.2 of the
// design from HABITUATED_FROM — "habituation" is reserved for Squire's
// nonassociative-learning sense (Implicit subtype only).
CREATE REL TABLE AUTOMATIZED_FROM (
  FROM ImplicitEngram TO SemanticEngram,
  access_count INT64,
  automatization_time INT64
);

// Schema-meta-engram reference: a semantic engram references another
// semantic engram as its `object` (single-layer meta; not recursive).
CREATE REL TABLE REFERENCES (
  FROM SemanticEngram TO SemanticEngram,
  relation STRING              // e.g., 'is_kind_of', 'contradicts', 'supports'
);

// Conway hierarchy: leaf episodic aggregated into general_event,
// general_event into lifetime_period, lifetime_period into theme,
// theme into life_story. Operationalizes Conway 2005 Self-Memory System.
CREATE REL TABLE AGGREGATES_INTO (
  FROM EpisodicEngram TO EpisodicGroupEngram,
  membership_strength DOUBLE DEFAULT 1.0,
  added_at INT64
);

// Group-into-group aggregation for the upper Conway tiers
// (general_event → lifetime_period → theme → life_story).
CREATE REL TABLE GROUP_AGGREGATES_INTO (
  FROM EpisodicGroupEngram TO EpisodicGroupEngram,
  membership_strength DOUBLE DEFAULT 1.0,
  added_at INT64
);
