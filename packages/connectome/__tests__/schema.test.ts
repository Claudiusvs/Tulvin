/**
 * Schema tests — applies SQLite schema to in-memory database
 * and parse-checks Kuzu Cypher schema for expected node + edge tables.
 *
 * Run with: bun test packages/connectome/__tests__/schema.test.ts
 *
 * Verifies (post-textbook-audit):
 *   - SQLite schema applies to fresh in-memory DB cleanly
 *   - `engrams` table exists with all 16 common metadata columns
 *   - Type-specific extracted columns exist (episodic / episodic_group /
 *     semantic / working / prospective)
 *   - All expected indexes exist
 *   - CHECK constraints reject bad data for all post-audit fields
 *   - Kuzu Cypher parse-checks the 4 node tables + 6 edge tables
 *     (full Kuzu integration is covered by the storage tests)
 */

import { describe, expect, test, beforeAll } from 'bun:test';
import '../storage/_sqlite-bootstrap';  // must precede bun:sqlite import
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SCHEMA_DIR = join(import.meta.dir, '..', 'schema');
const SQLITE_SCHEMA_PATH = join(SCHEMA_DIR, 'sqlite.sql');
const KUZU_SCHEMA_PATH = join(SCHEMA_DIR, 'kuzu.cypher');

// ─── SQLite schema ─────────────────────────────────────────────────────────

describe('SQLite schema (sqlite.sql)', () => {
  let db: Database;
  let columns: { name: string; type: string; notnull: number; dflt_value: string | null; pk: number }[];
  let indexes: { name: string }[];

  beforeAll(() => {
    const sql = readFileSync(SQLITE_SCHEMA_PATH, 'utf8');
    db = new Database(':memory:');
    db.exec(sql);
    columns = db.query('PRAGMA table_info(engrams);').all() as typeof columns;
    indexes = db
      .query("SELECT name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL ORDER BY name;")
      .all() as typeof indexes;
  });

  test('engrams table exists', () => {
    const tables = db
      .query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;")
      .all() as { name: string }[];
    expect(tables.map((t) => t.name)).toContain('engrams');
  });

  test('all 16 common metadata columns exist', () => {
    const colNames = new Set(columns.map((c) => c.name));
    const expected = [
      'activation_strength',
      'decay_rate',
      'decay_floor',                // Bahrick 1984; replaces former `never_decay`
      'retrieval_count',
      'last_accessed',
      'content_confidence',         // Johnson, Hashtroudi & Lindsay 1993 split
      'source_confidence',          //   ditto
      'feeling_of_knowing_score',
      'uncertainty',
      'source_provenance',
      'priority',
      'salience_score',
      'identity_relevance_score',
      'emotional_valence',
      'review_state',
      'eligibility_trace',
    ];
    for (const col of expected) {
      expect(colNames.has(col)).toBe(true);
    }
  });

  test('former `never_decay` column is GONE (replaced by decay_floor)', () => {
    const colNames = new Set(columns.map((c) => c.name));
    expect(colNames.has('never_decay')).toBe(false);
    expect(colNames.has('decay_floor')).toBe(true);
  });

  test('former monolithic `confidence` column is GONE (replaced by content + source confidence)', () => {
    const colNames = new Set(columns.map((c) => c.name));
    expect(colNames.has('confidence')).toBe(false);
    expect(colNames.has('content_confidence')).toBe(true);
    expect(colNames.has('source_confidence')).toBe(true);
  });

  test('type CHECK constraint includes all 6 types including episodic_group', () => {
    db.exec("INSERT INTO engrams (id, type, created_at, updated_at, last_accessed, group_id, content, source_provenance) VALUES ('eg-test', 'episodic_group', 1, 1, 1, 'g', '{}', '{}');");
    const row = db.query("SELECT type FROM engrams WHERE id = 'eg-test';").get() as { type: string };
    expect(row.type).toBe('episodic_group');
  });

  test('all 6 engram types insertable', () => {
    for (const t of ['episodic', 'semantic', 'implicit', 'working', 'prospective']) {
      db.exec(`INSERT INTO engrams (id, type, created_at, updated_at, last_accessed, group_id, content, source_provenance) VALUES ('all-${t}', '${t}', 1, 1, 1, 'g', '{}', '{}');`);
    }
    // episodic_group already inserted above
    const counts = db.query('SELECT type, COUNT(*) as n FROM engrams GROUP BY type ORDER BY type;').all() as { type: string; n: number }[];
    const types = counts.map((r) => r.type);
    for (const t of ['episodic', 'episodic_group', 'semantic', 'implicit', 'working', 'prospective']) {
      expect(types).toContain(t);
    }
  });

  test('invalid type CHECK rejected', () => {
    expect(() =>
      db.exec("INSERT INTO engrams (id, type, created_at, updated_at, last_accessed, group_id, content, source_provenance) VALUES ('bad-type', 'unknown_type', 1, 1, 1, 'g', '{}', '{}');"),
    ).toThrow(/CHECK constraint/);
  });

  test('decay_floor > 1 rejected by CHECK constraint', () => {
    expect(() =>
      db.exec("INSERT INTO engrams (id, type, created_at, updated_at, last_accessed, group_id, content, source_provenance, decay_floor) VALUES ('bad-floor', 'episodic', 1, 1, 1, 'g', '{}', '{}', 1.5);"),
    ).toThrow(/CHECK constraint/);
  });

  test('content_confidence out-of-range rejected', () => {
    expect(() =>
      db.exec("INSERT INTO engrams (id, type, created_at, updated_at, last_accessed, group_id, content, source_provenance, content_confidence) VALUES ('bad-cc', 'episodic', 1, 1, 1, 'g', '{}', '{}', 2.0);"),
    ).toThrow(/CHECK constraint/);
  });

  test('source_confidence out-of-range rejected', () => {
    expect(() =>
      db.exec("INSERT INTO engrams (id, type, created_at, updated_at, last_accessed, group_id, content, source_provenance, source_confidence) VALUES ('bad-sc', 'episodic', 1, 1, 1, 'g', '{}', '{}', -0.1);"),
    ).toThrow(/CHECK constraint/);
  });

  test('semantic_subtype CHECK accepts Renoult 4-fold', () => {
    for (const subtype of ['general', 'conceptual_self', 'autobiographical_fact', 'repeated_personal_event']) {
      db.exec(`INSERT INTO engrams (id, type, created_at, updated_at, last_accessed, group_id, content, source_provenance, semantic_subtype) VALUES ('sst-${subtype}', 'semantic', 1, 1, 1, 'g', '{}', '{}', '${subtype}');`);
    }
    const count = db.query("SELECT COUNT(*) as n FROM engrams WHERE id LIKE 'sst-%';").get() as { n: number };
    expect(count.n).toBe(4);
  });

  test('semantic_subtype CHECK rejects invalid subtype', () => {
    expect(() =>
      db.exec("INSERT INTO engrams (id, type, created_at, updated_at, last_accessed, group_id, content, source_provenance, semantic_subtype) VALUES ('bad-sst', 'semantic', 1, 1, 1, 'g', '{}', '{}', 'wrong_subtype');"),
    ).toThrow(/CHECK constraint/);
  });

  test('group_kind CHECK accepts Conway 4-tier hierarchy', () => {
    for (const kind of ['general_event', 'lifetime_period', 'theme', 'life_story']) {
      db.exec(`INSERT INTO engrams (id, type, created_at, updated_at, last_accessed, group_id, content, source_provenance, group_kind) VALUES ('gk-${kind}', 'episodic_group', 1, 1, 1, 'g', '{}', '{}', '${kind}');`);
    }
    const count = db.query("SELECT COUNT(*) as n FROM engrams WHERE group_kind IS NOT NULL;").get() as { n: number };
    expect(count.n).toBe(4);
  });

  test('group_kind CHECK rejects invalid kind', () => {
    expect(() =>
      db.exec("INSERT INTO engrams (id, type, created_at, updated_at, last_accessed, group_id, content, source_provenance, group_kind) VALUES ('bad-gk', 'episodic_group', 1, 1, 1, 'g', '{}', '{}', 'nonexistent_tier');"),
    ).toThrow(/CHECK constraint/);
  });

  test('recollection_mode CHECK accepts remember | know', () => {
    for (const mode of ['remember', 'know']) {
      db.exec(`INSERT INTO engrams (id, type, created_at, updated_at, last_accessed, group_id, content, source_provenance, recollection_mode) VALUES ('rm-${mode}', 'episodic', 1, 1, 1, 'g', '{}', '{}', '${mode}');`);
    }
  });

  test('recollection_mode CHECK rejects other values', () => {
    expect(() =>
      db.exec("INSERT INTO engrams (id, type, created_at, updated_at, last_accessed, group_id, content, source_provenance, recollection_mode) VALUES ('bad-rm', 'episodic', 1, 1, 1, 'g', '{}', '{}', 'maybe');"),
    ).toThrow(/CHECK constraint/);
  });

  test('priority CHECK accepts 3 values', () => {
    for (const p of ['critical', 'normal', 'low']) {
      db.exec(`INSERT INTO engrams (id, type, created_at, updated_at, last_accessed, group_id, content, source_provenance, priority) VALUES ('pri-${p}', 'episodic', 1, 1, 1, 'g', '{}', '{}', '${p}');`);
    }
  });

  test('post-audit type-specific extracted columns exist', () => {
    const colNames = new Set(columns.map((c) => c.name));
    // Episodic
    expect(colNames.has('event_time')).toBe(true);
    expect(colNames.has('recollection_mode')).toBe(true);
    expect(colNames.has('parent_group_id')).toBe(true);
    // Episodic-group
    expect(colNames.has('group_kind')).toBe(true);
    // Semantic
    expect(colNames.has('semantic_subtype')).toBe(true);
    expect(colNames.has('valid_from')).toBe(true);
    expect(colNames.has('valid_to')).toBe(true);
    expect(colNames.has('expired_at')).toBe(true);
    expect(colNames.has('valid_until')).toBe(true);
    // Working
    expect(colNames.has('session_id')).toBe(true);
    expect(colNames.has('expires_at')).toBe(true);
    // Prospective
    expect(colNames.has('trigger_time')).toBe(true);
    expect(colNames.has('completion_status')).toBe(true);
    // Review
    expect(colNames.has('next_due')).toBe(true);
  });

  test('expected indexes exist (post-audit additions)', () => {
    const indexNames = new Set(indexes.map((i) => i.name));
    const expected = [
      'idx_engrams_type',
      'idx_engrams_group_id',
      'idx_engrams_namespace',
      'idx_engrams_created_at',
      'idx_engrams_last_accessed',
      'idx_engrams_priority',
      'idx_engrams_activation',
      'idx_engrams_uncertainty',
      'idx_engrams_salience',
      'idx_engrams_parent_id',
      'idx_engrams_parent_group_id',  // post-audit (Conway)
      'idx_engrams_event_time',
      'idx_engrams_group_kind',        // post-audit (Conway)
      'idx_engrams_semantic_subtype',  // post-audit (Renoult)
      'idx_engrams_valid_from',
      'idx_engrams_valid_to',
      'idx_engrams_valid_until',
      'idx_engrams_session_id',
      'idx_engrams_expires_at',
      'idx_engrams_trigger_time',
      'idx_engrams_completion',
      'idx_engrams_next_due',
    ];
    for (const idx of expected) {
      expect(indexNames.has(idx)).toBe(true);
    }
  });

  test('FOREIGN KEY parent_group_id → engrams(id) exists', () => {
    const fks = db.query('PRAGMA foreign_key_list(engrams);').all() as { table: string; from: string; to: string }[];
    const fkPairs = fks.map((fk) => `${fk.from}->${fk.table}.${fk.to}`);
    expect(fkPairs).toContain('parent_id->engrams.id');
    expect(fkPairs).toContain('parent_group_id->engrams.id');
  });
});

// ─── Kuzu Cypher schema (parse-only) ─────────

describe('Kuzu Cypher schema (kuzu.cypher) — parse-check', () => {
  let cypher: string;

  beforeAll(() => {
    cypher = readFileSync(KUZU_SCHEMA_PATH, 'utf8');
  });

  test('all 4 expected node tables defined', () => {
    const expected = [
      'SemanticEngram',
      'EpisodicEngram',
      'EpisodicGroupEngram',  // post-audit (Conway 2005)
      'ImplicitEngram',
    ];
    for (const node of expected) {
      const re = new RegExp(`CREATE\\s+NODE\\s+TABLE\\s+${node}\\b`, 'i');
      expect(cypher).toMatch(re);
    }
  });

  test('all 6 expected edge tables defined', () => {
    const expected = [
      'RELATED',
      'DERIVED_FROM',
      'AUTOMATIZED_FROM',         // post-audit rename from HABITUATED_FROM
      'REFERENCES',
      'AGGREGATES_INTO',          // post-audit (Conway hierarchy: leaf → group)
      'GROUP_AGGREGATES_INTO',    // post-audit (Conway hierarchy: group → group)
    ];
    for (const edge of expected) {
      const re = new RegExp(`CREATE\\s+REL\\s+TABLE\\s+${edge}\\b`, 'i');
      expect(cypher).toMatch(re);
    }
  });

  test('former HABITUATED_FROM edge name is GONE (renamed to AUTOMATIZED_FROM)', () => {
    // The string may appear in comments documenting the rename history;
    // what matters is that no `CREATE REL TABLE HABITUATED_FROM` exists.
    expect(cypher).not.toMatch(/CREATE\s+REL\s+TABLE\s+HABITUATED_FROM\b/i);
    expect(cypher).toMatch(/CREATE\s+REL\s+TABLE\s+AUTOMATIZED_FROM\b/i);
  });

  test('SemanticEngram node carries Renoult subtype field', () => {
    // Crude regex: anywhere within the SemanticEngram block, `subtype` appears
    const semBlock = cypher.match(/CREATE\s+NODE\s+TABLE\s+SemanticEngram\s*\(([^)]+)\)/i);
    expect(semBlock).toBeTruthy();
    expect(semBlock![1]).toMatch(/\bsubtype\s+STRING\b/);
  });

  test('EpisodicEngram node carries recollection_mode field', () => {
    const epBlock = cypher.match(/CREATE\s+NODE\s+TABLE\s+EpisodicEngram\s*\(([^)]+)\)/i);
    expect(epBlock).toBeTruthy();
    expect(epBlock![1]).toMatch(/\brecollection_mode\s+STRING\b/);
  });

  test('EpisodicGroupEngram node carries Conway kind field', () => {
    const egBlock = cypher.match(/CREATE\s+NODE\s+TABLE\s+EpisodicGroupEngram\s*\(([^)]+)\)/i);
    expect(egBlock).toBeTruthy();
    expect(egBlock![1]).toMatch(/\bkind\s+STRING\b/);
    expect(egBlock![1]).toMatch(/\btitle\s+STRING\b/);
  });

  test('AGGREGATES_INTO edge: EpisodicEngram → EpisodicGroupEngram', () => {
    const re = /CREATE\s+REL\s+TABLE\s+AGGREGATES_INTO\s*\([^)]*FROM\s+EpisodicEngram\s+TO\s+EpisodicGroupEngram/i;
    expect(cypher).toMatch(re);
  });

  test('GROUP_AGGREGATES_INTO edge: EpisodicGroupEngram → EpisodicGroupEngram', () => {
    const re = /CREATE\s+REL\s+TABLE\s+GROUP_AGGREGATES_INTO\s*\([^)]*FROM\s+EpisodicGroupEngram\s+TO\s+EpisodicGroupEngram/i;
    expect(cypher).toMatch(re);
  });

  test('AUTOMATIZED_FROM edge: ImplicitEngram → SemanticEngram (Schneider & Shiffrin direction)', () => {
    const re = /CREATE\s+REL\s+TABLE\s+AUTOMATIZED_FROM\s*\([^)]*FROM\s+ImplicitEngram\s+TO\s+SemanticEngram/i;
    expect(cypher).toMatch(re);
  });
});
