#!/usr/bin/env bun
/**
 * Claude Code SessionStart hook: prints your Soma as one context block.
 *
 * Claude Code adds a SessionStart hook's stdout to the session's context, so
 * every session opens knowing your mission, goals and working style.
 *
 *   SOMA_DIR   folder holding your filled-in Soma files (default: ~/.tulvin/soma)
 *
 * Register it in ~/.claude/settings.json (see the README, "Make it yours").
 */

import { readdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loadSomaBlock } from './index';

const dir = process.env.SOMA_DIR ?? join(homedir(), '.tulvin', 'soma');

if (existsSync(dir)) {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => join(dir, f));
  const block = loadSomaBlock(
    files,
    'soma',
    "The user's identity layer (Soma): who they are and what they are working toward. Let it guide your judgement.",
  );
  if (block) process.stdout.write(block + '\n');
}
