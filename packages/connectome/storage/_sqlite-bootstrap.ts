/**
 * Bootstrap side-effect: point bun:sqlite at a system SQLite that supports
 * loadable extensions BEFORE any Database is opened in this process.
 *
 * MUST be imported (any import — for the side effect) before any code path
 * that opens a `bun:sqlite` Database, otherwise `setCustomSQLite` will
 * throw silently and sqlite-vec will fail to load.
 *
 * Resolution order:
 *   1. CONNECTOME_SQLITE_LIB env var (explicit override)
 *   2. /opt/homebrew/opt/sqlite/lib/libsqlite3.dylib  (Homebrew, Apple Silicon)
 *   3. /usr/local/opt/sqlite/lib/libsqlite3.dylib     (Homebrew, Intel macOS)
 *   4. /usr/lib/x86_64-linux-gnu/libsqlite3.so.0      (Debian/Ubuntu)
 */

import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';

const candidates = [
  process.env.CONNECTOME_SQLITE_LIB,
  '/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib',
  '/usr/local/opt/sqlite/lib/libsqlite3.dylib',
  '/usr/lib/x86_64-linux-gnu/libsqlite3.so.0',
].filter((p): p is string => Boolean(p));

let bootstrapped = false;
for (const path of candidates) {
  if (existsSync(path)) {
    try {
      Database.setCustomSQLite(path);
      bootstrapped = true;
      break;
    } catch {
      // Already bound to bundled SQLite earlier in the process — give up.
    }
  }
}

export const customSqliteBootstrapped = bootstrapped;
