// Connectome code-graph schema — Kuzu (Cypher dialect)
//
// These node + relation tables live in the SAME Kuzu DB as the engram
// tables (one graph). Keeping it one graph lets a query traverse from a
// CodeSymbol into a SemanticEngram, e.g. the design-decision note that
// explains why the code looks the way it does.
//
// Contributed through the `ConnectomePlugin.graphSchema` seam and applied
// idempotently AFTER the core engram schema, so SYMBOL_RELATES_TO can
// reference SemanticEngram.
//
// IMPORTANT — Kuzu 0.11.3 has NO ALTER TABLE and NO IF NOT EXISTS.
// `KuzuAdapter.applySchema()` runs each statement independently and
// swallows already-exists / Binder / Catalog errors, making the apply
// idempotent. A full rebuild requires DETACH DELETE of the old nodes
// (scoped by repo_id) followed by re-ingestion — never a schema drop.
//
// Node table design notes:
//   - All PKs are STRING ids constructed by the ingester
//     (format: `repo:<repoId>`, `mod:<repoId>:<path>`, `file:<repoId>:<commitSha>:<path>`,
//      `sym:<fileId>:<name>:<kind>:<spanStart>`).
//   - `lang` uses lowercase extension-derived tags: "ts", "tsx", "js", "py", "r", ...
//   - `kind` for CodeSymbol: function | class | method | interface | type | const | enum | variable
//   - `span_start` / `span_end` are 0-based line numbers from the parser.
//   - `is_exported` is a boolean stored as INT8 (0/1) — Kuzu BOOL type
//     lacks MERGE support in 0.11.3; INT8 is safe.
//   - `signature` is the first line of the symbol text (truncated to 512 chars).

// ───────────────────────────────────────────────────────────────────────────
// Node tables
// ───────────────────────────────────────────────────────────────────────────

// A code repository — the top-level grouping.
CREATE NODE TABLE CodeRepo (
  id        STRING,
  name      STRING,
  root_path STRING,
  PRIMARY KEY (id)
);

// A logical module / directory within a repo. Useful for grouping files
// that share a namespace or package boundary.
CREATE NODE TABLE CodeModule (
  id      STRING,
  repo_id STRING,
  path    STRING,
  name    STRING,
  PRIMARY KEY (id)
);

// A source file.
CREATE NODE TABLE CodeFile (
  id         STRING,
  repo_id    STRING,
  commit_sha STRING,
  path       STRING,
  lang       STRING,
  line_count INT64,
  PRIMARY KEY (id)
);

// A named symbol extracted from a file by the tree-sitter parser.
CREATE NODE TABLE CodeSymbol (
  id          STRING,
  file_id     STRING,
  repo_id     STRING,
  commit_sha  STRING,
  name        STRING,
  kind        STRING,
  lang        STRING,
  span_start  INT64,
  span_end    INT64,
  signature   STRING,
  is_exported INT8,
  PRIMARY KEY (id)
);

// ───────────────────────────────────────────────────────────────────────────
// Structural relation tables
// ───────────────────────────────────────────────────────────────────────────

// A repo contains one or more logical modules.
CREATE REL TABLE REPO_CONTAINS_MODULE ( FROM CodeRepo TO CodeModule );

// A module contains files.
CREATE REL TABLE MODULE_CONTAINS_FILE ( FROM CodeModule TO CodeFile );

// A file contains symbols (the primary structural edge).
CREATE REL TABLE FILE_CONTAINS_SYMBOL ( FROM CodeFile TO CodeSymbol );

// A symbol calls another symbol.
// `is_resolved` = 1 when the target was resolved to a concrete CodeSymbol id;
// 0 when the callee was unresolved (external or cross-file stub).
// `call_count` = occurrences of the call site within the caller's scope.
CREATE REL TABLE CALLS (
  FROM CodeSymbol TO CodeSymbol,
  call_count  INT64,
  is_resolved INT8
);

// A file imports another file (resolved import edges).
// `import_specifier` is the literal string from the import statement
// (e.g. `"../storage/kuzu"`, `"zod"`, `"node:fs"`).
CREATE REL TABLE IMPORTS (
  FROM CodeFile TO CodeFile,
  import_specifier STRING
);

// A file or symbol defines a type / interface (secondary provenance edge,
// separate from FILE_CONTAINS_SYMBOL so type-traversal queries are cheap).
CREATE REL TABLE DEFINES ( FROM CodeFile TO CodeSymbol );

// A symbol references another symbol (non-call usage: type annotation,
// decorator, extends clause, etc.). Lower-weight than CALLS.
CREATE REL TABLE REFERENCES_SYMBOL ( FROM CodeSymbol TO CodeSymbol );

// ───────────────────────────────────────────────────────────────────────────
// Cross-graph bridge: code ↔ Connectome engrams
// ───────────────────────────────────────────────────────────────────────────

// A CodeSymbol relates to a SemanticEngram — the bridge between the code
// graph and the engram graph.
// `relation` is a human-readable tag for the relationship type, e.g.
// "implements", "documents", "cited-by", "explains".
CREATE REL TABLE SYMBOL_RELATES_TO (
  FROM CodeSymbol TO SemanticEngram,
  relation STRING
);
