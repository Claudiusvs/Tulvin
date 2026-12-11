#!/usr/bin/env bun
/**
 * proactive-warnings.test.ts — Unit tests for the PreToolUse hook
 *
 * Run: bun test packages/hooks/__tests__/proactive-warnings.test.ts
 */

import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { join } from 'node:path';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const HOOK_PATH = join(import.meta.dir, '..', 'proactive-warnings.ts');

// On macOS, tmpdir() resolves to /var/folders/... but the kernel returns
// /private/var/... for process.cwd() — /private matches the sensitive-pattern
// check. So we place SENSITIVE dirs under a /tmp-based path (they SHOULD
// trigger), but let SAFE tests use no custom cwd (the worktree dir is clean).
const BASE_TMP   = join(tmpdir(), `proactive-warnings-test-${Date.now()}`);
const CLAUDE_DIR = join(BASE_TMP, '.claude', 'projects');
const PRIVATE_DIR_LITERAL = join(BASE_TMP, 'private', 'data');
const SAFE_DIR     = join(BASE_TMP, 'project');
const WORKTREE_DIR = join(BASE_TMP, 'repo', '.claude', 'worktrees', 'feature');

// dirs that must exist on disk for the subprocess to chdir into
beforeAll(() => {
  mkdirSync(CLAUDE_DIR, { recursive: true });
  mkdirSync(PRIVATE_DIR_LITERAL, { recursive: true });
  mkdirSync(SAFE_DIR, { recursive: true });
  mkdirSync(WORKTREE_DIR, { recursive: true });
});

afterAll(() => {
  rmSync(BASE_TMP, { recursive: true, force: true });
});

async function runHook(input: object, cwd?: string): Promise<{ stdout: string; exitCode: number }> {
  const proc = Bun.spawn(['bun', HOOK_PATH], {
    stdin: new TextEncoder().encode(JSON.stringify(input)),
    stdout: 'pipe',
    stderr: 'pipe',
    ...(cwd ? { cwd } : {}),
    env: { ...process.env },
  });
  const stdout = await new Response(proc.stdout).text();
  const exitCode = await proc.exited;
  return { stdout: stdout.trim(), exitCode };
}

// ── Rule 1: Sensitive-directory git commit ────────────────────────────────

describe('proactive-warnings: sensitive-directory commit', () => {
  test('git commit in .claude dir triggers warning', async () => {
    // The resolved path /private/var/.../.claude/projects contains ".claude"
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'git commit -m "update settings"' },
    }, CLAUDE_DIR);
    expect(stdout).toContain('<proactive-warnings>');
    expect(stdout).toContain('SECURITY WARNING');
  });

  test('git commit in private subpath triggers warning', async () => {
    // The resolved path /private/var/.../private/data contains "private"
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'git commit -m "save secrets"' },
    }, PRIVATE_DIR_LITERAL);
    expect(stdout).toContain('<proactive-warnings>');
    expect(stdout).toContain('SECURITY WARNING');
  });

  test('git commit in an ordinary directory emits no warning', async () => {
    // A plain project dir under the temp root. On macOS that root resolves to
    // /private/var/…, which must not count as a "private" directory.
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'git commit -m "feat: add feature"' },
    }, SAFE_DIR);
    expect(stdout).toBe('');
  });

  test('git commit in a Claude Code worktree (.claude/worktrees/…) emits no warning', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'git commit -m "feat: add feature"' },
    }, WORKTREE_DIR);
    expect(stdout).toBe('');
  });
});

// ── Rule 2: Destructive commands ──────────────────────────────────────────

describe('proactive-warnings: destructive commands', () => {
  test('rm -rf triggers warning', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf /home/user/data' },
    });
    expect(stdout).toContain('<proactive-warnings>');
    expect(stdout).toContain('Destructive');
  });

  test('rm -rf /tmp does NOT trigger (exception pattern)', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf /tmp/test-dir' },
    });
    // /tmp is excluded from the destructive pattern
    expect(stdout).toBe('');
  });

  test('git reset --hard triggers warning', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'git reset --hard HEAD~1' },
    });
    expect(stdout).toContain('<proactive-warnings>');
    expect(stdout).toContain('Destructive');
  });

  test('git clean -fd triggers warning', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'git clean -fd' },
    });
    expect(stdout).toContain('<proactive-warnings>');
    expect(stdout).toContain('Destructive');
  });

  test('safe command (git status) emits no warning', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'git status' },
    });
    expect(stdout).toBe('');
  });
});

// ── Rule 3: Production cloud commands ─────────────────────────────────────

describe('proactive-warnings: production cloud commands', () => {
  test('aws command targeting production triggers warning', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'aws s3 sync . s3://prod-bucket' },
    });
    expect(stdout).toContain('<proactive-warnings>');
    expect(stdout).toContain('PRODUCTION');
  });

  test('terraform apply with production target triggers warning', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'terraform apply -var-file=prod.tfvars' },
    });
    expect(stdout).toContain('<proactive-warnings>');
    expect(stdout).toContain('PRODUCTION');
  });

  test('kubectl staging command is safe (no "prod" keyword)', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'kubectl apply -f staging-deploy.yaml' },
    });
    expect(stdout).toBe('');
  });

  test('regular npm install does not trigger production warning', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'npm install lodash' },
    });
    expect(stdout).toBe('');
  });
});

// ── Non-Bash tool ─────────────────────────────────────────────────────────

describe('proactive-warnings: non-Bash tool handling', () => {
  test('Edit tool on non-high-churn file emits no warning', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
      tool_input: { file_path: '/usr/local/my-project/index.ts', old_string: 'foo', new_string: 'bar' },
    });
    // Without a pattern analysis file, no churn data → no warning
    expect(stdout).toBe('');
  });

  test('Read tool never triggers any warning', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Read',
      tool_input: { file_path: '/usr/local/my-project/.env' },
    });
    expect(stdout).toBe('');
  });
});

// ── Output format and exit codes ──────────────────────────────────────────

describe('proactive-warnings: format and robustness', () => {
  test('warnings have opening and closing tags', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf /home/user/work' },
    });
    expect(stdout).toContain('<proactive-warnings>');
    expect(stdout).toContain('</proactive-warnings>');
  });

  test('always exits 0 (never blocks)', async () => {
    const { exitCode } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf /very/dangerous/path' },
    });
    expect(exitCode).toBe(0);
  });

  test('empty stdin exits cleanly', async () => {
    const proc = Bun.spawn(['bun', HOOK_PATH], {
      stdin: new TextEncoder().encode(''),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    await proc.exited;
    expect(proc.exitCode).toBe(0);
  });

  test('non-JSON stdin exits cleanly', async () => {
    const proc = Bun.spawn(['bun', HOOK_PATH], {
      stdin: new TextEncoder().encode('invalid json {{'),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    await proc.exited;
    expect(proc.exitCode).toBe(0);
  });

  test('output contains the offending command when warning fires', async () => {
    const command = 'git reset --hard HEAD~5';
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command },
    });
    expect(stdout).toContain(command);
  });
});
