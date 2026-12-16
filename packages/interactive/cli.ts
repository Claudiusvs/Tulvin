#!/usr/bin/env bun
/**
 * cli.ts — launch the interactive harness.
 *
 *   bun packages/interactive/cli.ts                 # chat in this terminal
 *   bun packages/interactive/cli.ts --check         # print resolved config, then exit
 *   bun packages/interactive/cli.ts --config FILE   # use a specific config file
 *   bun packages/interactive/cli.ts --env FILE      # load KEY=VALUE env file first
 *
 * The only adapter shipped is the terminal one. A Discord bridge is planned.
 */

import * as os from 'node:os';
import * as path from 'node:path';
import { loadEnvFile } from '../harness/env-loader.js';
import { composeIdentity, identityFromEnv } from '../soma/index.js';
import { loadInteractiveConfig, type InteractiveConfig } from './config.js';
import { loadRoster, loadWorkspaceManifest, orchestratorSeat } from './roster.js';
import { createSessionStore } from './session-store.js';
import { anthropicClassifier } from './triage.js';
import { claudeAgentSdkRunner } from './runner.js';
import { createInteractiveHarness } from './harness.js';
import { stdioAdapter } from './chat/stdio-adapter.js';

export interface CliArgs {
  config?: string;
  env?: string;
  check: boolean;
  help: boolean;
}

export function parseArgs(argv: string[]): CliArgs {
  const out: CliArgs = { check: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') out.check = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--config') out.config = argv[++i];
    else if (a === '--env') out.env = argv[++i];
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

/** Resolve config + manifest + roster into what the harness needs. */
export function resolveSetup(config: InteractiveConfig, env: Record<string, string | undefined> = process.env) {
  const manifest = config.workspaceManifest ? loadWorkspaceManifest(config.workspaceManifest) : undefined;
  // A roster named by the workspace manifest wins over the config default; TULVIN_ROSTER wins over both.
  const rosterPath = env.TULVIN_ROSTER ? config.roster : manifest?.roster ?? config.roster;
  const { roster, fromFile } = loadRoster(rosterPath);
  const somaDir = manifest?.soma ?? env.CONNECTOME_IDENTITY_SOMA_DIR;
  const sources = identityFromEnv({ ...env, ...(somaDir ? { CONNECTOME_IDENTITY_SOMA_DIR: somaDir } : {}) });
  const personaDir = path.join(os.homedir(), '.tulvin', 'soma', 'personas');
  return { manifest, rosterPath, roster, rosterFromFile: fromFile, identitySources: sources, personaDir };
}

const HELP = `Usage: bun packages/interactive/cli.ts [--config FILE] [--env FILE] [--check]`;

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }
  if (args.env) loadEnvFile(args.env, { log: (m) => console.error(`[interactive] ${m}`) });

  const { config, source, warnings } = loadInteractiveConfig({ file: args.config });
  for (const w of warnings) console.error(`[interactive] WARN: ${w}`);
  const setup = resolveSetup(config);
  const seat = orchestratorSeat(setup.roster);

  if (args.check) {
    console.log(JSON.stringify({
      configFile: source ?? null,
      config,
      workspace: setup.manifest ?? null,
      roster: { path: setup.rosterPath, fromFile: setup.rosterFromFile, seats: setup.roster.seats.map((s) => s.id) },
      orchestrator: seat.id,
      identity: setup.identitySources ? 'from Soma folder' : 'via load_identity tool',
      memoryToken: process.env.CONNECTOME_MCP_TOKEN ? 'set' : 'not set',
    }, null, 2));
    return;
  }

  const log = (m: string) => console.error(`[interactive] ${m}`);
  const store = createSessionStore({
    stateDir: config.stateDir,
    resumeAcrossRestarts: config.resumeAcrossRestarts,
    log,
  });
  const runner = claudeAgentSdkRunner({
    cwd: config.cwd,
    memoryUrl: config.memoryUrl,
    memoryToken: process.env.CONNECTOME_MCP_TOKEN,
    autoAllowTools: /^(1|true|on|yes)$/i.test(process.env.TULVIN_AUTO_ALLOW_TOOLS ?? ''),
  });
  const adapter = stdioAdapter();
  const harness = createInteractiveHarness({
    config,
    roster: setup.roster,
    runner,
    store,
    classifier: config.triage.enabled ? anthropicClassifier(config.triage.model) : undefined,
    adapter,
    identityText: setup.identitySources ? composeIdentity(setup.identitySources).text : undefined,
    personaDir: setup.personaDir,
    log,
  });

  log(`talking to ${seat.name} (seat "${seat.id}") on ${adapter.name}; /reset starts a new conversation`);
  await adapter.start(async (msg) => {
    await harness.handleMessage(msg);
  });
  const shutdown = async () => {
    await adapter.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(`[interactive] ${(err as Error).message}`);
    process.exit(1);
  });
}
