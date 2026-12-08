#!/usr/bin/env bun
/**
 * runner.ts — Runnable example for the @tulvin/harness package.
 *
 * Demonstrates:
 *   - Creating a scheduler with two example stations
 *   - Registering an interval task (every 999 minutes but fires immediately)
 *   - Registering a daily task (fires via catch-up if missed)
 *   - Running for a few seconds then shutting down cleanly
 *
 * Run with:
 *   bun packages/harness/examples/runner.ts
 *
 * Expected output (approximate):
 *   [example] registered interval task: memory-health (every 999 min)
 *   [example] registered daily task: daily-digest (at 05:30)
 *   [example] starting scheduler...
 *   [example] checking for missed daily/weekly tasks...
 *   [example] catch-up pass complete (...)
 *   [example] [memory-health] starting...
 *   [memory-health] Connectome unreachable at http://127.0.0.1:1 — finding staged
 *   [example] [memory-health] completed
 *   [example] [daily-digest] starting...
 *   [daily-digest] wrote .../digest-YYYY-MM-DD.md (0 findings)
 *   [example] [daily-digest] completed
 *   [example] scheduler stopped
 *   Example complete. State file: .../runner-state/task-runs.json
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

import { createScheduler } from '../scheduler.js';
import { createFindingStore } from '../finding-store.js';
import { runMemoryHealthStation } from './memory-health-station.js';
import { runDailyDigestStation } from './daily-digest-station.js';

// Use a temporary directory so the example is self-contained and idempotent.
const BASE = path.join(os.tmpdir(), `tulvin-harness-example-${Date.now()}`);
const DIRS = {
  stagingDir:    path.join(BASE, 'findings-staging'),
  findingsDir:   path.join(BASE, 'findings'),
  quarantineDir: path.join(BASE, 'findings-quarantine'),
  digestsDir:    path.join(BASE, 'digests'),
  stateDir:      path.join(BASE, 'state'),
};

for (const d of Object.values(DIRS)) {
  fs.mkdirSync(d, { recursive: true });
}

// Override CONNECTOME_MCP_URL to a known-unreachable address so the
// memory-health station generates a warning finding without needing a live server.
process.env.CONNECTOME_MCP_URL = 'http://127.0.0.1:1';

// Set up the finding store and stations.
const store = createFindingStore({
  stagingDir:    DIRS.stagingDir,
  findingsDir:   DIRS.findingsDir,
  quarantineDir: DIRS.quarantineDir,
});

// Create a scheduler.
const scheduler = createScheduler({
  stateFile:  path.join(DIRS.stateDir, 'task-runs.json'),
  logPrefix:  '[example]',
});

// Register an interval task: memory health check.
scheduler.registerIntervalTask('memory-health', 999, async () => {
  await runMemoryHealthStation(store);
  // Flush staged findings to the findings directory.
  await store.flush();
});

// Register a daily task: digest.
scheduler.registerDailyTask('daily-digest', 5, 30, async () => {
  await runDailyDigestStation({
    findingsDir: DIRS.findingsDir,
    digestsDir:  DIRS.digestsDir,
  });
});

// Start, let it run, then stop.
scheduler.start();

await new Promise(r => setTimeout(r, 2000));

scheduler.stop();

// Report results.
const stateFile = path.join(DIRS.stateDir, 'task-runs.json');
console.error(`\nExample complete.`);
console.error(`State file: ${stateFile}`);
if (fs.existsSync(stateFile)) {
  const runs = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  console.error(`Recorded runs:`, runs);
}

const findings = fs.readdirSync(DIRS.findingsDir);
console.error(`Promoted findings (${findings.length}):`, findings);

const staging = fs.readdirSync(DIRS.stagingDir);
if (staging.length > 0) {
  console.error(`Staged (not yet flushed):`, staging);
}
