/**
 * engines.ts — load a Kùzu-API-compatible engine module by name (#112 task D).
 *
 *   kuzu      the repo's pinned kuzu@0.11.3 (node_modules of this repo)
 *   ladybug   @ladybugdb/core, installed OUT of the repo (see RESULTS.md)
 *   ryugraph  ryugraph,        installed OUT of the repo (see RESULTS.md)
 *
 * The forks are deliberately not repo dependencies: this is a spike. Point
 * ENGINE_MODULES_DIR at a directory whose node_modules holds them.
 * All three expose the same sync surface the Connectome adapter uses:
 * new Database(path, bufferBytes?, compression?, readOnly?), new Connection(db),
 * conn.querySync(cypher) -> QueryResult, result.getAllSync().
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';

export type CypherEngine = 'kuzu' | 'ladybug' | 'ryugraph';

const MODULE_NAME: Record<CypherEngine, string> = {
  kuzu: 'kuzu',
  ladybug: '@ladybugdb/core',
  ryugraph: 'ryugraph',
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyMod = any;

export function loadEngine(engine: CypherEngine): AnyMod {
  if (engine === 'kuzu') {
    const req = createRequire(import.meta.url);
    return req('kuzu');
  }
  const dir = process.env.ENGINE_MODULES_DIR;
  if (!dir) throw new Error(`ENGINE_MODULES_DIR must point at a dir with node_modules/${MODULE_NAME[engine]}`);
  const req = createRequire(join(dir, 'package.json'));
  return req(MODULE_NAME[engine]);
}

export function isCypherEngine(s: string): s is CypherEngine {
  return s === 'kuzu' || s === 'ladybug' || s === 'ryugraph';
}
