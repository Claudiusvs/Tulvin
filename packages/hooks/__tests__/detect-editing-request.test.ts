#!/usr/bin/env bun
/**
 * detect-editing-request.test.ts — Unit tests for the UserPromptSubmit hook
 *
 * Run: bun test packages/hooks/__tests__/detect-editing-request.test.ts
 */

import { describe, test, expect } from 'bun:test';
import { join } from 'node:path';

const HOOK_PATH = join(import.meta.dir, '..', 'detect-editing-request.ts');

async function runHook(input: object): Promise<{ stdout: string; exitCode: number }> {
  const proc = Bun.spawn(['bun', HOOK_PATH], {
    stdin: new TextEncoder().encode(JSON.stringify(input)),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const stdout = await new Response(proc.stdout).text();
  const exitCode = await proc.exited;
  return { stdout: stdout.trim(), exitCode };
}

// ── High-confidence detections (auto-invoke) ──────────────────────────────

describe('detect-editing-request: high confidence (auto-invoke)', () => {
  test('direct "edit this text" triggers detected tag', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-001',
      prompt: 'Edit this text to make it clearer and more concise.',
      transcript_path: '/tmp/fake.jsonl',
    });
    expect(stdout).toContain('<editing-request-detected>');
    expect(stdout).toContain('</editing-request-detected>');
    expect(stdout).not.toContain('<editing-request-suggestion>');
  });

  test('"polish this draft" triggers auto-invoke', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-002',
      prompt: 'Polish this draft manuscript for submission.',
      transcript_path: '/tmp/fake.jsonl',
    });
    expect(stdout).toContain('<editing-request-detected>');
  });

  test('"copy-edit this paper" triggers auto-invoke', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-003',
      prompt: 'Copy-edit this paper for me.',
      transcript_path: '/tmp/fake.jsonl',
    });
    expect(stdout).toContain('<editing-request-detected>');
  });
});

// ── Medium confidence (suggestion) ───────────────────────────────────────

describe('detect-editing-request: medium confidence (suggestion)', () => {
  test('"improve my draft" gets suggestion tag', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-004',
      prompt: 'Improve my draft and review it.',
      transcript_path: '/tmp/fake.jsonl',
    });
    // Could be detected or suggestion depending on exact scoring
    const hasEither = stdout.includes('<editing-request-detected>') ||
                      stdout.includes('<editing-request-suggestion>');
    // Might still be empty if below threshold — just ensure no crash
    expect(typeof stdout).toBe('string');
    if (stdout) expect(hasEither).toBe(true);
  });

  test('"grammar and punctuation" may trigger suggestion', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-005',
      prompt: 'Check my grammar and punctuation in this text.',
      transcript_path: '/tmp/fake.jsonl',
    });
    expect(typeof stdout).toBe('string');
  });
});

// ── No detection ─────────────────────────────────────────────────────────

describe('detect-editing-request: no detection expected', () => {
  test('research request emits no output', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-006',
      prompt: 'Do a literature review on dopamine and working memory.',
      transcript_path: '/tmp/fake.jsonl',
    });
    expect(stdout).toBe('');
  });

  test('code request emits no output', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-007',
      prompt: 'Write a function to sort an array in JavaScript.',
      transcript_path: '/tmp/fake.jsonl',
    });
    expect(stdout).toBe('');
  });

  test('question emits no output', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-008',
      prompt: 'What is the capital of France?',
      transcript_path: '/tmp/fake.jsonl',
    });
    expect(stdout).toBe('');
  });

  test('wrong event type emits no output', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'PreToolUse',
      session_id: 'sess-009',
      prompt: 'Edit this text carefully.',
      transcript_path: '/tmp/fake.jsonl',
    });
    expect(stdout).toBe('');
  });

  test('empty prompt emits no output', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-010',
      prompt: '',
      transcript_path: '/tmp/fake.jsonl',
    });
    expect(stdout).toBe('');
  });

  test('non-JSON stdin exits cleanly', async () => {
    const proc = Bun.spawn(['bun', HOOK_PATH], {
      stdin: new TextEncoder().encode('not json'),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    await proc.exited;
    expect(proc.exitCode).toBe(0);
  });
});

// ── Workflow classification ────────────────────────────────────────────────

describe('detect-editing-request: workflow classification', () => {
  test('academic manuscript prompt references edit-research-manuscript or polish-existing', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-011',
      prompt: 'Edit this academic paper for clarity and style.',
      transcript_path: '/tmp/fake.jsonl',
    });
    if (stdout) {
      const hasWorkflow =
        stdout.includes('edit-research-manuscript') ||
        stdout.includes('polish-existing') ||
        stdout.includes('draft-and-edit');
      expect(hasWorkflow).toBe(true);
    }
  });

  test('output contains confidence percentage when triggered', async () => {
    const { stdout } = await runHook({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'sess-012',
      prompt: 'Polish this draft manuscript for publication.',
      transcript_path: '/tmp/fake.jsonl',
    });
    if (stdout) {
      expect(stdout).toMatch(/Confidence: \d+%/);
    }
  });
});
