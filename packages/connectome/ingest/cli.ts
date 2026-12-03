#!/usr/bin/env bun
/**
 * One-shot import of a folder of markdown into Connectome.
 *
 *   bun run connectome:ingest /path/to/notes
 *
 * Re-running is cheap: unchanged chunks are skipped, so it doubles as the
 * reconciliation sweep for the live watcher. Stop the Connectome server first,
 * because the graph store allows a single writer.
 *
 * Uses the same storage settings as the server (CONNECTOME_SQLITE_PATH,
 * CONNECTOME_KUZU_PATH) and the same exclusion list (CONNECTOME_VAULT_EXCLUDE).
 */

import { Connectome } from '../engram';
import { VaultEmbedIngester } from './vault_embed';

async function main(argv: string[]): Promise<void> {
  const folder = argv[0];
  if (!folder) {
    console.error('usage: bun run connectome:ingest <folder>');
    process.exit(2);
  }

  const connectome = new Connectome({
    sqlite: { path: process.env.CONNECTOME_SQLITE_PATH ?? './data/connectome.db' },
    kuzu: { path: process.env.CONNECTOME_KUZU_PATH ?? './data/connectome-kuzu' },
    embeddingMode: 'eager',
  });
  connectome.init();

  const startedAt = Date.now();
  let ok = true;
  try {
    const ingester = new VaultEmbedIngester({ vaultPath: folder });
    const result = await ingester.importAll(connectome, {
      progress: (p) => console.log(JSON.stringify({ msg: 'connectome.ingest.progress', ...p })),
    });
    console.log(JSON.stringify({ msg: 'connectome.ingest.done', folder, elapsed_ms: Date.now() - startedAt, ...result }));
  } catch (err) {
    ok = false;
    console.error(JSON.stringify({ msg: 'connectome.ingest.failed', folder, error: (err as Error).message }));
  }

  await connectome.close();
  process.exit(ok ? 0 : 1);
}

main(process.argv.slice(2));
