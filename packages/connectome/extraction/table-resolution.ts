/**
 * Give each extracted entity kind a Kuzu node table it can actually write to.
 *
 * Extraction writes nodes with `MERGE (n:<Table> {id: ...})`, so every entity
 * table must be a NODE table whose primary key is `id`. A graph can already
 * hold a table of the same name built for something else. The live case: the
 * academic graph imported from Cortex's old Neo4j store has a `Paper` table
 * keyed on `item_key`. Kuzu then refuses `CREATE NODE TABLE Paper` (it exists)
 * and every extracted Paper fails with "Cannot find property id".
 *
 * `resolveEntityTables` runs once at startup, after the schema is registered
 * and before its DDL is applied. For each entity kind whose table name is taken
 * by an incompatible table it picks `Extracted<Kind>` (then `Extracted<Kind>2`,
 * … if that is taken too) and records the choice on the registry, so the DDL,
 * node writes, edge endpoints and run rollback all use the new table. The
 * other table is never touched. A kind whose table is missing or compatible
 * keeps its name, so graphs without a clash see no change.
 */

import { queryRows } from '../storage/kuzu-result';
import type { KuzuAdapter } from '../storage/kuzu';
import type { GraphSchemaRegistry } from '../plugin';

/** One entity kind moved to another table, for the startup log. */
export interface TableRemap {
  kind: string;
  from: string;
  to: string;
  /** Why the default table could not be used. */
  reason: string;
}

interface TableShape {
  type: string;
  primaryKey?: string;
}

function readTables(adapter: KuzuAdapter): Map<string, TableShape> {
  const tables = new Map<string, TableShape>();
  for (const row of queryRows(adapter.conn, 'CALL show_tables() RETURN *')) {
    tables.set(String(row['name']), { type: String(row['type'] ?? '') });
  }
  for (const [name, shape] of tables) {
    if (shape.type !== 'NODE') continue;
    const cols = queryRows(adapter.conn, `CALL table_info('${name}') RETURN *`);
    const pk = cols.find((c) => c['primary key'] === true);
    shape.primaryKey = pk ? String(pk['name']) : undefined;
  }
  return tables;
}

/** Why `shape` cannot hold extracted nodes, or undefined when it can. */
function incompatibility(shape: TableShape | undefined): string | undefined {
  if (!shape) return undefined;
  if (shape.type !== 'NODE') return `a ${shape.type} table has that name`;
  if (shape.primaryKey !== 'id') return `its primary key is ${shape.primaryKey ?? 'unknown'}, not id`;
  return undefined;
}

/**
 * Point every entity kind whose default table is taken by an incompatible
 * table at a free `Extracted<Kind>` table. Returns the moves made (empty when
 * nothing clashed). In read-only mode nothing is created, so it only reports.
 */
export function resolveEntityTables(
  adapter: KuzuAdapter,
  registry: GraphSchemaRegistry,
): TableRemap[] {
  const tables = readTables(adapter);
  const claimed = new Set<string>();
  const remaps: TableRemap[] = [];

  for (const entity of registry.listEntities()) {
    const current = registry.tableFor(entity.kind);
    const reason = incompatibility(tables.get(current));
    if (!reason && !claimed.has(current)) {
      claimed.add(current);
      continue;
    }
    let candidate = `Extracted${entity.kind}`;
    for (let n = 2; incompatibility(tables.get(candidate)) || claimed.has(candidate); n++) {
      candidate = `Extracted${entity.kind}${n}`;
    }
    registry.setTable(entity.kind, candidate);
    claimed.add(candidate);
    remaps.push({
      kind: entity.kind,
      from: current,
      to: candidate,
      reason: reason ?? `table ${current} is already used by another kind`,
    });
  }
  return remaps;
}
