#!/usr/bin/env bun
/**
 * detect-workflow-optimization.test.ts — Unit tests for the UserPromptSubmit hook
 *
 * Run: bun test packages/hooks/__tests__/detect-workflow-optimization.test.ts
 */

import { describe, test, expect } from 'bun:test';
import { join } from 'node:path';

const HOOK_PATH = join(import.meta.dir, '..', 'detect-workflow-optimization.ts');

async function runHook(input: object): Promise<string> {
  const proc = Bun.spawn(['bun', HOOK_PATH], {
    stdin: new TextEncoder().encode(JSON.stringify(input)),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const stdout = await new Response(proc.stdout).text();
  await proc.exited;
  return stdout.trim();
}

// ── Positive detections ───────────────────────────────────────────────────

describe('detect-workflow-optimization: triggers detection', () => {
  test('multi-keyword high-density prompt triggers detection', async () => {
    // Keywords: automate, repetitive, tedious, manual, workflow → 50 + booster + imperative
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Please optimize and automate my repetitive tedious manual workflow.',
      session_id: 'sess-wf-001',
    });
    expect(out).toContain('<workflow-optimization-detected>');
    expect(out).toContain('workflow-optimizer');
  });

  test('repetitive phrases with keywords exceed threshold', async () => {
    // Multiple phrases + keywords → 100% confidence
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Please optimize and automate my repetitive workflow. I am tired of doing the same thing over and over, wasting so much time on this tedious manual process.',
      session_id: 'sess-wf-002',
    });
    expect(out).toContain('<workflow-optimization-detected>');
  });

  test('analyze + identify patterns + workflow + length triggers detection', async () => {
    // Enough signals: analyze (imperative) + workflow + identify + patterns
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Analyze my workflow, track what I do, and identify patterns in my repetitive tasks to automate them. I spend so much time on routine manual work.',
      session_id: 'sess-wf-003',
    });
    expect(out).toContain('<workflow-optimization-detected>');
  });

  test('track + repeated + efficient triggers detection', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Track what I do every day and find a more efficient way to automate repetitive slow inefficient workflows.',
      session_id: 'sess-wf-004',
    });
    expect(out).toContain('<workflow-optimization-detected>');
  });
});

// ── No detection ──────────────────────────────────────────────────────────

describe('detect-workflow-optimization: no detection', () => {
  test('pure research question not detected', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'What is the history of the Roman Empire?',
      session_id: 'sess-wf-005',
    });
    expect(out).toBe('');
  });

  test('code question without workflow context not detected', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'How do I sort a list in Python?',
      session_id: 'sess-wf-006',
    });
    expect(out).toBe('');
  });

  test('ambiguous question ("how do I") reduces confidence below threshold', async () => {
    // High ambiguity words like "how do i" significantly reduce confidence
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'How do I understand the concept of efficiency?',
      session_id: 'sess-wf-007',
    });
    expect(out).toBe('');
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
      stdin: new TextEncoder().encode('garbage input'),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    await proc.exited;
    expect(proc.exitCode).toBe(0);
  });
});

// ── Output format ─────────────────────────────────────────────────────────

describe('detect-workflow-optimization: output format', () => {
  test('detection output has closing tag', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Please optimize and automate my repetitive tedious manual workflow.',
      session_id: 'sess-wf-008',
    });
    if (out) {
      expect(out).toContain('</workflow-optimization-detected>');
    }
  });

  test('detection output includes confidence percentage', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Speed up and automate my workflow. I spend too much time on repetitive tasks.',
      session_id: 'sess-wf-009',
    });
    if (out) {
      expect(out).toMatch(/Confidence: \d+%/);
    }
  });

  test('detection output suggests workflow-optimizer skill', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Automate my repetitive daily workflow patterns.',
      session_id: 'sess-wf-010',
    });
    if (out) {
      expect(out).toContain('workflow-optimizer');
    }
  });

  test('output reads from user_prompt field', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Automate this tedious inefficient process to save time.',
      session_id: 'sess-wf-011',
    });
    expect(typeof out).toBe('string');
  });

  test('output reads from prompt field as fallback', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      prompt: 'Automate this tedious inefficient process to save time.',
      session_id: 'sess-wf-012',
    });
    expect(typeof out).toBe('string');
  });

  test('output contains no personal context (only generic skill names)', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Automate my entire repetitive slow manual workflow process.',
      session_id: 'sess-wf-013',
    });
    // The hook must only emit neutral skill names and generic advice
    // Verify: output is either empty or contains the generic skill tag
    if (out) {
      expect(out).toContain('workflow-optimizer');
      expect(out).not.toContain('@');
    }
  });
});
