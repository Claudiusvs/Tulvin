-- Connectome Engram canonical store — SQLite schema
--
-- Schema captures all 6 Engram types + common metadata fields via a
-- unified engrams table with type-specific indexed columns + JSON content.
-- The sqlite-vec virtual table for embeddings is created by the storage
-- layer (requires the sqlite-vec extension loaded at runtime).
--
-- Cognitive-neuroscience operationalization (post-textbook-audit):
--   - activation_strength + decay_rate + decay_floor + retrieval_count:
--     Hebbian/ACT-R plasticity + Bahrick 1984 permastore floor
--   - content_confidence + source_confidence + feeling_of_knowing_score
--     + uncertainty: metamemory (Nelson & Narens 1990) + source-monitoring
--     framework (Johnson, Hashtroudi & Lindsay 1993)
--   - source_provenance: source memory (Johnson et al. 1993)
--   - emotional_valence: mood-congruent retrieval (Bower 1981)
--   - review_state: spaced-repetition (Ebbinghaus + SM-2/FSRS)
--   - eligibility_trace: temporal-difference feedback (Sutton & Barto)
--   - parent_id: pattern separation lineage (hippocampal DG)
--   - bi-temporal valid_from/valid_to/expired_at/valid_until: Graphiti
--     bi-temporal + Mem0 expiration
--   - episodic_group rows: Conway 2005 Self-Memory System hierarchy
--   - semantic_subtype: Renoult 2012/2016 Personal Semantics taxonomy

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

-- ───────────────────────────────────────────────────────────────────────────
-- engrams table — unified canonical store for all 6 Engram types
-- ───────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS engrams (
  -- Identity
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('episodic', 'episodic_group', 'semantic', 'implicit', 'working', 'prospective')),

  -- Temporal
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_accessed INTEGER NOT NULL,

  -- Scoping
  group_id TEXT NOT NULL,
  namespace TEXT,

  -- Classification
  tags TEXT,                      -- JSON array of strings
  metadata TEXT,                  -- JSON object; type-specific or extension fields

  -- Type-specific content
  content TEXT NOT NULL,          -- JSON; shape depends on type

  -- Plasticity + decay (Hebb 1949 / Bliss & Lømo 1973 / ACT-R / Bahrick 1984)
  activation_strength REAL NOT NULL DEFAULT 1.0,
  decay_rate REAL,                -- per-engram override of per-type default
  decay_floor REAL DEFAULT 0.0 CHECK (decay_floor IS NULL OR (decay_floor BETWEEN 0.0 AND 1.0)),
  retrieval_count INTEGER NOT NULL DEFAULT 0,

  -- Metamemory split per Johnson, Hashtroudi & Lindsay 1993:
  -- content_confidence = certainty content is correct
  -- source_confidence  = certainty source attribution is correct (separable!)
  content_confidence REAL NOT NULL DEFAULT 1.0 CHECK (content_confidence BETWEEN 0.0 AND 1.0),
  source_confidence REAL NOT NULL DEFAULT 1.0 CHECK (source_confidence BETWEEN 0.0 AND 1.0),
  feeling_of_knowing_score REAL,
  uncertainty REAL NOT NULL DEFAULT 0.0 CHECK (uncertainty BETWEEN 0.0 AND 1.0),

  -- Source provenance (Johnson, Hashtroudi, Lindsay 1993)
  source_provenance TEXT NOT NULL,  -- JSON: { kind, ref, time, method }

  -- Constraint / priority
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('critical', 'normal', 'low')),

  -- Salience + identity (Singer & Salovey)
  salience_score REAL NOT NULL DEFAULT 0.5 CHECK (salience_score BETWEEN 0.0 AND 1.0),
  identity_relevance_score REAL,

  -- Emotional (Bower 1981; optional, primarily for episodic)
  emotional_valence TEXT,          -- JSON: { polarity, intensity }

  -- Spaced repetition (Ebbinghaus + SM-2 / FSRS; optional)
  review_state TEXT,               -- JSON: { enabled, algorithm, ease_factor, ... }

  -- Eligibility trace (Sutton & Barto temporal difference)
  eligibility_trace REAL NOT NULL DEFAULT 0.0,

  -- Cognitive-map locus (O'Keefe/Nadel place field analogue)
  -- JSON-serialized [x, y] coordinates derived from UMAP over bge-m3 embeddings.
  -- NULL until locus computation runs. Derived/recomputable; dropping is safe.
  locus TEXT,

  -- Pattern separation lineage (hippocampal DG-inspired)
  parent_id TEXT,                  -- references another engram if this is an iteration

  -- ─── Type-specific extracted columns for fast indexing ────────────────
  -- These are extracted from the JSON `content` field for query performance.
  -- Episodic
  event_time INTEGER,
  recollection_mode TEXT CHECK (recollection_mode IS NULL OR recollection_mode IN ('remember', 'know')),
  parent_group_id TEXT,            -- upward link in Conway hierarchy (episodic + episodic_group)
  -- Episodic-group (Conway 2005)
  group_kind TEXT CHECK (group_kind IS NULL OR group_kind IN ('general_event', 'lifetime_period', 'theme', 'life_story')),
  -- Semantic
  semantic_subtype TEXT CHECK (semantic_subtype IS NULL OR semantic_subtype IN ('general', 'conceptual_self', 'autobiographical_fact', 'repeated_personal_event')),
  valid_from INTEGER,
  valid_to INTEGER,
  expired_at INTEGER,
  valid_until INTEGER,             -- auto-expiration
  -- Working
  session_id TEXT,
  expires_at INTEGER,
  -- Prospective
  trigger_time INTEGER,
  completion_status TEXT,
  -- Spaced-repetition (extracted from review_state for index lookups)
  next_due INTEGER,

  FOREIGN KEY (parent_id) REFERENCES engrams(id) ON DELETE SET NULL,
  FOREIGN KEY (parent_group_id) REFERENCES engrams(id) ON DELETE SET NULL
);

-- ───────────────────────────────────────────────────────────────────────────
-- Indexes
-- ───────────────────────────────────────────────────────────────────────────

-- Common queries
CREATE INDEX IF NOT EXISTS idx_engrams_type             ON engrams(type);
CREATE INDEX IF NOT EXISTS idx_engrams_group_id         ON engrams(group_id);
CREATE INDEX IF NOT EXISTS idx_engrams_namespace        ON engrams(namespace);
CREATE INDEX IF NOT EXISTS idx_engrams_created_at       ON engrams(created_at);
CREATE INDEX IF NOT EXISTS idx_engrams_last_accessed    ON engrams(last_accessed);
CREATE INDEX IF NOT EXISTS idx_engrams_priority         ON engrams(priority);
CREATE INDEX IF NOT EXISTS idx_engrams_activation       ON engrams(activation_strength);
CREATE INDEX IF NOT EXISTS idx_engrams_uncertainty      ON engrams(uncertainty);
CREATE INDEX IF NOT EXISTS idx_engrams_salience         ON engrams(salience_score);
CREATE INDEX IF NOT EXISTS idx_engrams_parent_id        ON engrams(parent_id);
CREATE INDEX IF NOT EXISTS idx_engrams_parent_group_id  ON engrams(parent_group_id);

-- Type-specific partial indexes (filter by type for efficiency)
CREATE INDEX IF NOT EXISTS idx_engrams_event_time       ON engrams(event_time)         WHERE type = 'episodic';
CREATE INDEX IF NOT EXISTS idx_engrams_group_kind       ON engrams(group_kind)         WHERE type = 'episodic_group';
CREATE INDEX IF NOT EXISTS idx_engrams_semantic_subtype ON engrams(semantic_subtype)   WHERE type = 'semantic';
CREATE INDEX IF NOT EXISTS idx_engrams_valid_from       ON engrams(valid_from)         WHERE type = 'semantic';
CREATE INDEX IF NOT EXISTS idx_engrams_valid_to         ON engrams(valid_to)           WHERE type = 'semantic';
CREATE INDEX IF NOT EXISTS idx_engrams_valid_until      ON engrams(valid_until)        WHERE type = 'semantic' AND valid_until IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_engrams_session_id       ON engrams(session_id)         WHERE type = 'working';
CREATE INDEX IF NOT EXISTS idx_engrams_expires_at       ON engrams(expires_at)         WHERE type = 'working';
CREATE INDEX IF NOT EXISTS idx_engrams_trigger_time     ON engrams(trigger_time)       WHERE type = 'prospective';
CREATE INDEX IF NOT EXISTS idx_engrams_completion       ON engrams(completion_status)  WHERE type = 'prospective';

-- Spaced-repetition queries
CREATE INDEX IF NOT EXISTS idx_engrams_next_due         ON engrams(next_due)           WHERE next_due IS NOT NULL;

-- ───────────────────────────────────────────────────────────────────────────
-- Note: the sqlite-vec virtual table (engrams_vec) for 1024-dim bge-m3
-- embeddings is created by the storage adapter at runtime,
-- because it requires the sqlite-vec extension to be loaded first.
-- ───────────────────────────────────────────────────────────────────────────

-- ───────────────────────────────────────────────────────────────────────────
-- Shadow-mode observation log
--
-- When CONNECTOME_AUTO_INVALIDATE=shadow, the contradiction detector runs
-- but expires NOTHING. Each engram that WOULD have been expired is written
-- here so the detector's precision can be reviewed before real expiry
-- is ever enabled. No writes happen to the engrams table in shadow mode.
-- ───────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS p3_shadow_log (
  rowid      INTEGER PRIMARY KEY AUTOINCREMENT,
  detected_at     INTEGER NOT NULL,   -- epoch ms when the would-expire was detected
  subject         TEXT NOT NULL,       -- semantic content.subject of the NEW engram
  predicate       TEXT NOT NULL,       -- semantic content.predicate of the NEW engram
  prior_object    TEXT NOT NULL,       -- content.object of the PRIOR (would-be-expired) engram
  new_object      TEXT NOT NULL,       -- content.object of the NEW engram
  prior_engram_id TEXT NOT NULL,       -- id of the PRIOR engram (stays active)
  namespace       TEXT                 -- namespace scope (NULL = unscoped)
);

-- ───────────────────────────────────────────────────────────────────────────
-- Append-only graph event log (#112)
--
-- The Kùzu graph is a rebuildable projection of this database, except for
-- what the daemon learns at runtime: plasticity weight changes on RELATED
-- edges, edges added by hand, edges removed by hand. Each applied change is
-- appended here so a warm rebuild can replay it after the cold projection.
-- Append-only (triggers abort UPDATE/DELETE); written only by the daemon.
-- Mirrored in storage/engram-events.ts (ENGRAM_EVENTS_DDL) for older DBs.
-- ───────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS engram_events (
  seq     INTEGER PRIMARY KEY,
  ts      INTEGER NOT NULL,           -- epoch ms of the change (replayed as last_updated)
  kind    TEXT NOT NULL CHECK (kind IN ('edge_weight_delta', 'edge_manual_add', 'edge_remove')),
  payload TEXT NOT NULL CHECK (json_valid(payload))   -- JSON; shape per kind (engram-events.ts)
);
CREATE TRIGGER IF NOT EXISTS engram_events_no_update
  BEFORE UPDATE ON engram_events
  BEGIN SELECT RAISE(ABORT, 'engram_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS engram_events_no_delete
  BEFORE DELETE ON engram_events
  BEGIN SELECT RAISE(ABORT, 'engram_events is append-only'); END;
