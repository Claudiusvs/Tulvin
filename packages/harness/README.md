# `packages/harness` — Autonomous runner + interactive session engine

The harness package provides the general-purpose infrastructure for building
long-running autonomous agent processes. It is part of the Tulvin framework
(Apache-2.0).

## Concepts

```
Your process
  │
  └─ createScheduler(options)   ← registers interval/daily/weekly tasks
       │
       ├─ Interval tasks        fire every N minutes (also on boot)
       ├─ Daily tasks           fire once per day at hour:minute (local time)
       └─ Weekly tasks          fire once per week at weekday + hour:minute

Each task:
  - is isolated: an unhandled exception never crashes the scheduler
  - is tracked: a successful run is timestamped to a state file
  - catches up: a missed daily/weekly fire runs once on the next boot
```

## Quick start

```ts
import { createScheduler, createFindingStore, loadEnvFile } from '@harness';

// Optional: load secrets from a KEY=VALUE file
loadEnvFile('/etc/myapp/.env');

// Set up a finding store (staging → findings / quarantine pipeline)
const store = createFindingStore({
  stagingDir:    '/data/findings-staging',
  findingsDir:   '/data/findings',
  quarantineDir: '/data/findings-quarantine',
});

// Create a scheduler
const scheduler = createScheduler({
  stateFile: '/data/state/task-runs.json',
  logPrefix: '[myapp]',
});

// Register tasks
scheduler.registerIntervalTask('health-check', 5, async () => {
  // runs every 5 minutes, also fires on start()
});

scheduler.registerDailyTask('morning-report', 7, 0, async () => {
  // fires once per day at 07:00 local time
  // catch-up: fires on boot if the 07:00 window was missed
});

scheduler.registerWeeklyTask('weekly-maintenance', 0, 4, 0, async () => {
  // fires once per week: Sunday 04:00 local time
  // catch-up: disabled by default (weekly tasks don't retry aggressively)
});

scheduler.start();

// On shutdown (SIGTERM/SIGINT):
process.on('SIGTERM', () => { scheduler.stop(); process.exit(0); });
```

See `examples/runner.ts` for a runnable end-to-end example, and `serve.ts`
for the long-running harness with all starter stations wired from the
environment:

```sh
HARNESS_DATA_DIR=~/.tulvin/harness bun packages/harness/serve.ts
```

Running it as a service, on a server beside Connectome, and every
`HARNESS_*` setting: [docs/autonomous-harness.md](../../docs/autonomous-harness.md).

## Modules

| Module | Description |
|--------|-------------|
| `scheduler.ts` | `createScheduler()` — the main scheduler engine |
| `scheduler-utils.ts` | Pure time-matching helpers (testable across timezones) |
| `retry-policy.ts` | `runWithRetry()` — exponential backoff + circuit breaker |
| `finding-store.ts` | `createFindingStore()` — staging → findings / quarantine pipeline |
| `env-loader.ts` | `loadEnvFile()` — idempotent KEY=VALUE env loader |
| `inbox.ts` | Handoff inbox contract: `createRequest()`, `listRequests()`, `claimRequest()`, `transitionRequest()`, … |
| `inbox-cli.ts` | CLI for the interactive side: `add`, `list`, `show`, `ack`, `cancel`, `retry` |
| `frontmatter.ts` | Flat YAML frontmatter parse/serialise shared by findings, requests, briefs, reports |
| `serve.ts` | Long-running entry point: `loadServeConfig()`, `registerStarterStations()` |

## Starter stations

Each station is one exported function, configurable by options or `HARNESS_*`
environment variables, with no hard-coded paths. Copy one to write your own.

| File | What it does |
|------|--------------|
| `examples/memory-health-station.ts` | Probes Connectome (`CONNECTOME_MCP_URL`, path `/mcp`); WARNING finding when down or slow, RESOLVED once on recovery |
| `examples/inbox-poll-station.ts` | Runs queued handoff requests by priority through per-task handlers (`createCommandHandler` runs a command); every outcome is a finding with the `request_id`; recovers abandoned claims |
| `examples/daily-brief-station.ts` | `briefs/brief-YYYY-MM-DD.md`: needs attention, background work finished, other findings grouped and capped |
| `examples/weekly-report-station.ts` | `reports/weekly-YYYY-MM-DD.md`: git activity per repository, findings, quarantine, inbox, scheduled-task health, a "Worth a look" list |
| `examples/daily-digest-station.ts` | Reads recent findings and writes a Markdown digest (full list, no prioritising) |
| `examples/runner.ts` | Runnable demo: wires two stations into a scheduler for two seconds |

## Handoff between the interactive and autonomous harnesses

An interactive session writes a request file into the inbox (skill
`handoff-to-background`, or `inbox-cli.ts add`). `inbox-poll` claims it
(`queued → in_progress`, with a `.lock` file), runs it, writes a finding
carrying the `request_id`, and sets `done` or `failed` with `result` / `error`.
The session reads the outcome back with the `background-report` skill
(`inbox-cli.ts list --unread`, `show`, `ack`). The file format and allowed
status changes are documented at the top of `inbox.ts`.

## Running the example

```sh
bun packages/harness/examples/runner.ts
```

## Running tests

```sh
bun test packages/harness
```

## Design notes

- **Failure isolation**: `runTaskSafely` catches and logs any unhandled error.
  Other tasks continue on their schedules.
- **Catch-up asymmetry**: daily tasks catch up by default (a missed *today*
  matters); weekly tasks do not (a missed weekly window can wait — aggressive
  retry of maintenance jobs historically caused runaway loops).
- **Same-calendar-period deduplication**: catch-up checks whether the task
  already ran during the same calendar day/week, not just whether the last-run
  timestamp is older than the expected fire time. This prevents double-firing
  when a manual run precedes the scheduled window.
- **Finding store**: a simple, three-stage filesystem pipeline. No database, no
  daemon — just atomic file moves. Findings are Markdown with YAML frontmatter.
  The default validator checks `category`, `source`, `confidence`, `timestamp`.
- **Env loader**: idempotent by default (existing env variables win). Pass
  `overwrite: true` to let the file override the environment.
