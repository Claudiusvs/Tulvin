#!/usr/bin/env bun
/**
 * kuzu-open-probe.ts — try to open a Kuzu database, in a DISPOSABLE process.
 *
 * Why a separate process exists at all
 * ────────────────────────────────────
 * A corrupt Kuzu write-ahead log can make Kuzu SEGFAULT during WAL replay on
 * open. A segfault in a native binding is not an exception: there is nothing
 * to catch, and the process is simply gone, so the server would die on every
 * boot. The graph is usually the only broken part; SQLite and the vector index
 * are fine. A server that survives a bad graph stays up, keeps serving semantic
 * search and every SQLite-backed tool, and reports one clear error.
 *
 * This file makes that possible. The parent spawns it, and a crash lands here,
 * in a process whose death is an exit code, instead of in the server.
 *
 * Contract: exit 0 = the database opened. Anything else (non-zero, or death
 * by signal, or a timeout the parent enforces) = do not open it in-process.
 * It deliberately does nothing but open and close: any query would widen the
 * surface being tested beyond the thing that actually broke.
 */
import { Database, Connection } from 'kuzu';

const path = process.argv[2];
if (!path) {
  console.error('usage: kuzu-open-probe.ts <kuzu-db-path>');
  process.exit(2);
}

try {
  // Read-only: a probe must never create, migrate or checkpoint anything. If
  // the path does not exist yet, that is NOT corruption — a first boot has no
  // database — so say so distinctly and let the parent proceed to create it.
  const db = new Database(path, undefined, undefined, true);
  new Connection(db);
  console.log('kuzu-open-probe: ok');
  process.exit(0);
} catch (err) {
  const msg = String((err as Error)?.message ?? err);
  // Kuzu raises a normal JS error when the directory is absent or empty; that
  // is a clean first-boot, not a corrupt graph. Distinguishing them matters:
  // treating first boot as corruption would make every fresh install degrade.
  if (/does not exist|No such file|not a valid|empty/i.test(msg)) {
    console.log('kuzu-open-probe: absent (first boot)');
    process.exit(0);
  }
  // A LOCK error means the database is open in another process — healthy and in
  // use, the opposite of corrupt. Kuzu is single-writer, so this is the normal
  // answer whenever the daemon is already running.
  //
  // Getting this wrong would be worse than the bug being fixed: the guard would
  // refuse to open a perfectly good graph and take the daemon down on a false
  // positive. Verified against a live instance, which returns exactly
  // "IO exception: Could not set lock on file".
  if (/lock|already open|in use/i.test(msg)) {
    console.log('kuzu-open-probe: locked by another process (healthy, in use)');
    process.exit(0);
  }
  console.error(`kuzu-open-probe: FAILED — ${msg}`);
  process.exit(1);
}
