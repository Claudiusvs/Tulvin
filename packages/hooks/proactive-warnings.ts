#!/usr/bin/env bun
/**
 * proactive-warnings — PreToolUse hook
 *
 * Checks for risky operations (destructive commands, sensitive-directory commits,
 * production cloud commands, high file churn) and emits warnings before
 * the tool executes.
 *
 * Configuration (environment variables):
 *   PROACTIVE_WARNINGS_PATTERN_DIR   Optional directory holding pattern-analysis JSON
 *                                    files (e.g. ~/.tulvin/analysis). If absent or
 *                                    empty, the hook still fires for the core rules.
 *
 * Registration (settings.json):
 *   "PreToolUse": [{ "matcher": "*", "hooks": [
 *     { "type": "command",
 *       "command": "bun /path/to/packages/hooks/proactive-warnings.ts" }
 *   ]}]
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';

interface ToolInput {
  tool_name: string;
  tool_input: Record<string, unknown>;
  session_id?: string;
  timestamp?: number;
}

// ── Read stdin ─────────────────────────────────────────────────────────────────

let toolData: ToolInput | null = null;
try {
  const input = readFileSync(0, 'utf-8');
  if (!input || input.trim() === '') process.exit(0);
  toolData = JSON.parse(input);
} catch {
  process.exit(0);
}

if (!toolData) process.exit(0);

// ── Optional pattern analysis (best-effort) ────────────────────────────────────

const patternDir = process.env.PROACTIVE_WARNINGS_PATTERN_DIR
  || join(homedir(), '.tulvin', 'analysis');

const cwd = process.cwd();

let patternAnalysis: Record<string, unknown> | null = null;
try {
  if (existsSync(patternDir)) {
    const files = readdirSync(patternDir)
      .filter(f => f.startsWith('pattern-analysis-'))
      .sort()
      .reverse();
    if (files.length > 0) {
      patternAnalysis = JSON.parse(readFileSync(join(patternDir, files[0]), 'utf-8'));
    }
  }
} catch {
  // Pattern analysis not available — skip enrichments silently
}

// ── Warning accumulator ────────────────────────────────────────────────────────

const warnings: string[] = [];

// ── Rule 1: Sensitive-directory git commit ─────────────────────────────────────

if (toolData.tool_name === 'Bash' && toolData.tool_input?.command) {
  const command = toolData.tool_input.command as string;

  if (command.includes('git commit')) {
    const sensitivePatterns = ['.claude', 'private', 'secrets', 'credentials', '.env', 'keys'];
    // Match per path segment, skipping two false positives: macOS's system
    // prefix (/private/var, /private/tmp) and git worktrees that Claude Code
    // creates under .claude/worktrees/, which are ordinary checkouts.
    const segments = cwd.split('/').filter((seg, i, all) => {
      if (i === 1 && seg === 'private' && /^(var|tmp|etc)$/.test(all[2] ?? '')) return false;
      if (seg === '.claude' && all[i + 1] === 'worktrees') return false;
      return seg.length > 0;
    });
    for (const pattern of sensitivePatterns) {
      if (segments.some(seg => seg.includes(pattern))) {
        warnings.push(`
SECURITY WARNING: Git Commit in Sensitive Directory

You are about to commit in: ${cwd}

This directory contains "${pattern}" which suggests SENSITIVE DATA.

Before committing:
1. Run: git remote -v
2. Verify this is NOT a public repository
3. Check: git status (review what will be committed)
4. Consider: git diff --staged (review actual changes)

Recommended actions:
- Add sensitive files to .gitignore
- Use git add with specific files instead of git add -A
`);
        break;
      }
    }
  }

  // ── Rule 2: Destructive command patterns ────────────────────────────────────

  const destructivePatterns: Array<{ pattern: RegExp; message: string }> = [
    { pattern: /rm -rf (?!\/tmp)/, message: 'Recursive force deletion detected' },
    { pattern: /git reset --hard/, message: 'Hard reset will lose uncommitted changes' },
    { pattern: /git clean -fd/, message: 'This will delete untracked files' },
    { pattern: /truncate .* --size=0/, message: 'This will empty the file' },
    { pattern: /> (?!\/dev\/null)/, message: 'File overwrite detected (stdout redirect)' },
  ];

  for (const { pattern, message } of destructivePatterns) {
    if (pattern.test(command)) {
      warnings.push(`
Potentially Destructive Command

${message}

Command: ${command}

Double-check before proceeding!
`);
      break;
    }
  }

  // ── Rule 3: Production cloud commands ───────────────────────────────────────

  if (/\b(aws|gcloud|az|terraform|kubectl)\b/.test(command) && /\bprod(uction)?\b/.test(command)) {
    warnings.push(`
PRODUCTION ENVIRONMENT WARNING

You are about to run a cloud command that appears to target PRODUCTION.

Command: ${command}

Verify:
1. Is this the intended environment?
2. Do you have proper backups?
3. Is this change approved?
4. Consider testing in staging first
`);
  }
}

// ── Rule 4: Edit high-churn file ───────────────────────────────────────────────

if (toolData.tool_name === 'Edit' && toolData.tool_input?.file_path) {
  const fileName = basename(toolData.tool_input.file_path as string);
  const fileEdits = (patternAnalysis?.file_edits as Record<string, number> | undefined)?.[fileName];
  if (fileEdits && fileEdits > 10) {
    warnings.push(`
High File Churn Detected

"${fileName}" has been edited ${fileEdits} times recently.

This might indicate unstable implementation, missing tests, or architectural issues.

Consider:
- Writing tests first (TDD)
- Planning changes before implementing
- Refactoring for stability
`);
  }
}

// ── Output ─────────────────────────────────────────────────────────────────────

if (warnings.length > 0) {
  console.log('<proactive-warnings>');
  for (const warning of warnings) {
    console.log(warning);
  }
  console.log('</proactive-warnings>');
}

process.exit(0);
