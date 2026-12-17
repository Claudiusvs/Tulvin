#!/usr/bin/env bun
/**
 * soma:wire — registers the Soma session-start hook in ~/.claude/settings.json.
 *
 * The hook injects the user's Soma context block at the start of every Claude
 * Code session, so the AI knows their mission, goals, and working style without
 * being told each time.
 *
 * Usage:
 *   bun packages/soma/wire-hook.ts
 *   bun packages/soma/wire-hook.ts --dry-run   # show what would change
 *   bun packages/soma/wire-hook.ts --remove     # remove the hook
 *
 * Idempotent: safe to re-run; existing hook entries are updated, not duplicated.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const removeHook = args.includes('--remove');

const settingsPath = join(homedir(), '.claude', 'settings.json');
const claudeDir = join(homedir(), '.claude');
const somaDir =
  process.env.TULVIN_SOMA_DIR ??
  process.env.CONNECTOME_IDENTITY_SOMA_DIR ??
  join(homedir(), '.tulvin', 'soma');

// Find the tulvin directory (where this script lives, relative to repo root)
const tulvinDir = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const hookCommand = `bun ${JSON.stringify(`${tulvinDir}/packages/soma/session-start.ts`)}`;

type ClaudeSettings = {
  hooks?: Record<string, Array<{ matcher?: string; hooks: Array<{ type: string; command: string }> }>>;
  [key: string]: unknown;
};

function loadSettings(): ClaudeSettings {
  if (existsSync(settingsPath)) {
    try {
      return JSON.parse(readFileSync(settingsPath, 'utf-8')) as ClaudeSettings;
    } catch {
      // Never rewrite a settings file we can't read: that would drop the user's other settings.
      console.error(`Could not parse ${settingsPath}. Fix the JSON (or move the file aside) and run this again; nothing was changed.`);
      process.exit(1);
    }
  }
  return {};
}

function wireHook(settings: ClaudeSettings): ClaudeSettings {
  const hooks = settings.hooks ?? {};
  const sessionStartHooks = hooks['SessionStart'] ?? [];

  // Check if already wired
  const alreadyWired = sessionStartHooks.some((entry) =>
    entry.hooks?.some((h) => h.command === hookCommand),
  );
  if (alreadyWired && !removeHook) {
    console.log('  SessionStart hook already wired.');
    return settings;
  }

  if (removeHook) {
    // Remove all hooks pointing to our session-start script
    hooks['SessionStart'] = sessionStartHooks
      .map((entry) => ({
        ...entry,
        hooks: entry.hooks.filter((h) => h.command !== hookCommand),
      }))
      .filter((entry) => entry.hooks.length > 0);
    console.log('  SessionStart hook removed.');
  } else {
    // Add hook
    sessionStartHooks.push({
      hooks: [
        {
          type: 'command',
          command: hookCommand,
        },
      ],
    });
    hooks['SessionStart'] = sessionStartHooks;
    console.log(`  SessionStart hook added: ${hookCommand}`);
  }

  return { ...settings, hooks };
}

function main() {
  mkdirSync(claudeDir, { recursive: true });
  const settings = loadSettings();
  const updated = wireHook(settings);

  if (dryRun) {
    console.log('\n[dry-run] Would write to:', settingsPath);
    console.log(JSON.stringify(updated, null, 2));
    return;
  }

  writeFileSync(settingsPath, JSON.stringify(updated, null, 2) + '\n', 'utf-8');
  console.log(`Settings updated: ${settingsPath}`);
  if (!removeHook) {
    console.log(`\nSoma will be injected at the start of every Claude Code session.`);
    console.log(`Soma dir: ${somaDir}`);
  }
}

main();
