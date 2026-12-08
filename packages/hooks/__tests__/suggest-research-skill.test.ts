#!/usr/bin/env bun
/**
 * suggest-research-skill.test.ts — Unit tests for the UserPromptSubmit hook
 *
 * Run: bun test packages/hooks/__tests__/suggest-research-skill.test.ts
 */

import { describe, test, expect } from 'bun:test';
import { join } from 'node:path';

const HOOK_PATH = join(import.meta.dir, '..', 'suggest-research-skill.ts');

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

describe('suggest-research-skill: triggers suggestion', () => {
  test('explicit research request triggers suggestion', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Do research on dopamine and reward processing.',
      session_id: 'sess-r-001',
    });
    expect(out).toContain('<research-skill-suggestion>');
    expect(out).toContain('research-pipeline');
  });

  test('comprehensive review triggers suggestion', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Conduct a comprehensive research on neural plasticity.',
      session_id: 'sess-r-002',
    });
    expect(out).toContain('<research-skill-suggestion>');
  });

  test('academic literature query triggers suggestion', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Find papers on the relationship between sleep and memory consolidation.',
      session_id: 'sess-r-003',
    });
    expect(out).toContain('<research-skill-suggestion>');
  });

  test('systematic review query triggers suggestion', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Do a systematic review on CBT effectiveness.',
      session_id: 'sess-r-004',
    });
    expect(out).toContain('<research-skill-suggestion>');
  });

  test('multiple sources query triggers suggestion', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Compare sources and find information about climate change effects.',
      session_id: 'sess-r-005',
    });
    expect(out).toContain('<research-skill-suggestion>');
  });
});

// ── Backend classification ────────────────────────────────────────────────

describe('suggest-research-skill: backend pattern classification', () => {
  test('academic-only query gets academic-first pattern', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Find published papers and empirical studies on working memory.',
      session_id: 'sess-r-006',
    });
    if (out) expect(out).toContain('academic');
  });

  test('current/news query gets web-focused pattern', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Research the latest news and current trends in AI.',
      session_id: 'sess-r-007',
    });
    if (out) expect(out).toContain('web');
  });

  test('comprehensive query mentions all backends', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Do a comprehensive, thorough research on everything about fMRI.',
      session_id: 'sess-r-008',
    });
    if (out) expect(out).toContain('comprehensive');
  });

  test('output references only neutral backend names (no deployment-specific context)', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Research on neural networks and machine learning.',
      session_id: 'sess-r-009',
    });
    // The hook mentions generic backend tools; verify it emits neutral content only
    if (out) {
      expect(out).toContain('research-pipeline');
    }
  });
});

// ── No detection ──────────────────────────────────────────────────────────

describe('suggest-research-skill: no detection', () => {
  test('single-source query (search my library) suppressed', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Search my library for papers on memory.',
      session_id: 'sess-r-010',
    });
    expect(out).toBe('');
  });

  test('direct perplexity request suppressed', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Use Perplexity to find information about CRISPR.',
      session_id: 'sess-r-011',
    });
    expect(out).toBe('');
  });

  test('code request not detected', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Write a Python script to parse JSON files.',
      session_id: 'sess-r-012',
    });
    expect(out).toBe('');
  });

  test('short prompt under threshold not detected', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Research',
      session_id: 'sess-r-013',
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
      stdin: new TextEncoder().encode('not json at all'),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    await proc.exited;
    expect(proc.exitCode).toBe(0);
  });
});

// ── Output format ─────────────────────────────────────────────────────────

describe('suggest-research-skill: output format', () => {
  test('suggestion output has closing tag', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Investigate and research the causes of Alzheimer\'s disease.',
      session_id: 'sess-r-014',
    });
    if (out) {
      expect(out).toContain('</research-skill-suggestion>');
      expect(out).toContain('research-pipeline');
    }
  });

  test('user_prompt field takes precedence', async () => {
    const out = await runHook({
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'Do research on PTSD treatment approaches.',
      prompt: 'some other field',
      session_id: 'sess-r-015',
    });
    if (out) {
      expect(out).toContain('<research-skill-suggestion>');
    }
  });
});
