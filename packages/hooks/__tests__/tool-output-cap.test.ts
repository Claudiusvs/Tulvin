#!/usr/bin/env bun
/**
 * tool-output-cap.test.ts — Unit tests for the PostToolUse output-cap hook
 *
 * Run: bun test packages/hooks/__tests__/tool-output-cap.test.ts
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// ── Inline the cap logic (mirrors tool-output-cap.ts) for unit tests ──────────

const PREVIEW_CHARS = 2_000;

interface CappedResult {
  capped: boolean;
  replacementText?: string;
  spillPath?: string;
  serialised: string;
}

function capToolOutput(
  toolResponse: unknown,
  capChars: number,
  spillDir: string,
  toolName: string,
  toolUseId: string,
): CappedResult {
  const serialised = typeof toolResponse === 'string'
    ? toolResponse
    : JSON.stringify(toolResponse);

  if (serialised.length <= capChars) return { capped: false, serialised };

  const fileName  = `${toolName}_${toolUseId.slice(0, 12)}.txt`;
  const spillPath = join(spillDir, fileName);
  writeFileSync(spillPath, serialised, { encoding: 'utf8', mode: 0o600 });

  const sizeKB    = Math.round(serialised.length / 1024);
  const preview   = serialised.slice(0, PREVIEW_CHARS);
  const replacementText =
    `Output too large (${sizeKB}KB). Full output saved to: ${spillPath}\n` +
    `Preview (first ${PREVIEW_CHARS} chars):\n\n` +
    `<persisted-output>\n${preview}\n</persisted-output>\n\n` +
    `To read the full output: use the Read tool with file_path="${spillPath}". ` +
    `For very large files, pass offset and limit to read in chunks.`;

  return { capped: true, replacementText, spillPath, serialised };
}

// ── Test setup ────────────────────────────────────────────────────────────────

const TEST_DIR = join(tmpdir(), `tool-output-cap-public-test-${Date.now()}`);

beforeEach(() => { mkdirSync(TEST_DIR, { recursive: true }); });
afterEach(() => { if (existsSync(TEST_DIR)) rmSync(TEST_DIR, { recursive: true, force: true }); });

// ── Passthrough tests ─────────────────────────────────────────────────────────

describe('tool-output-cap: passthrough (under cap)', () => {
  test('short string passes through unchanged', () => {
    const r = capToolOutput('hello world', 200_000, TEST_DIR, 'Bash', 'tu-001');
    expect(r.capped).toBe(false);
    expect(r.serialised).toBe('hello world');
    expect(r.spillPath).toBeUndefined();
  });

  test('exactly at cap boundary is NOT capped', () => {
    const payload = 'x'.repeat(200_000);
    const r = capToolOutput(payload, 200_000, TEST_DIR, 'Read', 'tu-002');
    expect(r.capped).toBe(false);
  });

  test('null response passes through', () => {
    const r = capToolOutput(null, 200_000, TEST_DIR, 'Bash', 'tu-003');
    expect(r.capped).toBe(false);
    expect(r.serialised).toBe('null');
  });

  test('JSON object under cap passes through', () => {
    const r = capToolOutput({ key: 'value', data: [1, 2, 3] }, 200_000, TEST_DIR, 'mcp__foo', 'tu-004');
    expect(r.capped).toBe(false);
    expect(r.serialised).toContain('"key"');
  });
});

// ── Overflow tests ────────────────────────────────────────────────────────────

describe('tool-output-cap: overflow (over cap)', () => {
  test('oversized string is spilled to disk', () => {
    const r = capToolOutput('A'.repeat(201_000), 200_000, TEST_DIR, 'Bash', 'tu-cap-001');
    expect(r.capped).toBe(true);
    expect(r.spillPath).toBeDefined();
    expect(existsSync(r.spillPath!)).toBe(true);
    expect(readFileSync(r.spillPath!, 'utf-8')).toBe('A'.repeat(201_000));
  });

  test('replacement text contains header and path', () => {
    const r = capToolOutput('B'.repeat(210_000), 200_000, TEST_DIR, 'Read', 'tu-cap-002');
    expect(r.replacementText).toContain('Output too large');
    expect(r.replacementText).toContain('Full output saved to:');
    expect(r.replacementText).toContain(r.spillPath!);
  });

  test('replacement text includes 2KB preview in persisted-output tags', () => {
    const payload = 'C'.repeat(210_000);
    const r = capToolOutput(payload, 200_000, TEST_DIR, 'Read', 'tu-cap-003');
    expect(r.replacementText).toContain('<persisted-output>');
    expect(r.replacementText).toContain('</persisted-output>');
    expect(r.replacementText).toContain(payload.slice(0, PREVIEW_CHARS));
  });

  test('replacement text contains Read instruction', () => {
    const r = capToolOutput('D'.repeat(210_000), 200_000, TEST_DIR, 'mcp__obs', 'tu-cap-004');
    expect(r.replacementText).toContain('use the Read tool with file_path=');
    expect(r.replacementText).toContain(r.spillPath!);
  });

  test('JSON object is serialised then capped', () => {
    const bigObj = { results: 'E'.repeat(210_000) };
    const r = capToolOutput(bigObj, 200_000, TEST_DIR, 'mcp__conn__retrieve', 'tu-cap-005');
    expect(r.capped).toBe(true);
    expect(readFileSync(r.spillPath!, 'utf-8')).toBe(JSON.stringify(bigObj));
  });

  test('spill filename includes tool name', () => {
    const r = capToolOutput('F'.repeat(210_000), 200_000, TEST_DIR, 'mcp__playwright', 'tu-cap-006');
    expect(r.spillPath!).toContain('mcp__playwright');
  });

  test('small custom cap threshold triggers spill for moderate payloads', () => {
    const r = capToolOutput('G'.repeat(1_000), 500, TEST_DIR, 'Bash', 'tu-cap-007');
    expect(r.capped).toBe(true);
    expect(existsSync(r.spillPath!)).toBe(true);
  });
});

// ── Subprocess SDK-envelope contract ──────────────────────────────────────────

const HOOK_PATH = join(import.meta.dir, '..', 'tool-output-cap.ts');

async function runHook(input: object, env: Record<string, string> = {}): Promise<string> {
  const proc = Bun.spawn(['bun', HOOK_PATH], {
    stdin: new TextEncoder().encode(JSON.stringify(input)),
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, TOOL_OUTPUT_SPILL_DIR: TEST_DIR, ...env },
  });
  const stdout = await new Response(proc.stdout).text();
  await proc.exited;
  return stdout.trim();
}

describe('tool-output-cap: SDK-envelope contract', () => {
  test('oversized result emits hookSpecificOutput wrapper', async () => {
    const stdout = await runHook({
      hook_event_name: 'PostToolUse',
      session_id: 'sess-env-001',
      tool_name: 'mcp__connectome__retrieve',
      tool_use_id: 'tu-env-001',
      tool_response: 'Z'.repeat(210_000),
    });
    const parsed = JSON.parse(stdout);
    expect(parsed.hookSpecificOutput).toBeDefined();
    expect(parsed.hookSpecificOutput.hookEventName).toBe('PostToolUse');
    expect(typeof parsed.hookSpecificOutput.updatedToolOutput).toBe('string');
    expect(parsed.hookSpecificOutput.updatedToolOutput).toContain('Output too large');
    // Must NOT be at top level (the bug the wrapper guards against)
    expect(parsed.updatedToolOutput).toBeUndefined();
  });

  test('under-cap result emits no stdout', async () => {
    const stdout = await runHook({
      hook_event_name: 'PostToolUse',
      session_id: 'sess-env-002',
      tool_name: 'Bash',
      tool_use_id: 'tu-env-002',
      tool_response: 'small output',
    });
    expect(stdout).toBe('');
  });

  test('non-PostToolUse event is ignored', async () => {
    const stdout = await runHook({
      hook_event_name: 'PreToolUse',
      session_id: 'sess-env-003',
      tool_name: 'Bash',
      tool_use_id: 'tu-env-003',
      tool_response: 'Z'.repeat(210_000),
    });
    expect(stdout).toBe('');
  });
});

// ── Edge cases ────────────────────────────────────────────────────────────────

describe('tool-output-cap: edge cases', () => {
  test('empty string passes through', () => {
    const r = capToolOutput('', 200_000, TEST_DIR, 'Bash', 'tu-edge-001');
    expect(r.capped).toBe(false);
  });

  test('exactly 1 byte over cap triggers spill', () => {
    const r = capToolOutput('H'.repeat(200_001), 200_000, TEST_DIR, 'Bash', 'tu-edge-002');
    expect(r.capped).toBe(true);
  });

  test('toolUseId truncated to 12 chars in filename', () => {
    const r = capToolOutput('I'.repeat(210_000), 200_000, TEST_DIR, 'Read', 'a'.repeat(50));
    const fileName = r.spillPath!.split('/').pop()!;
    expect(fileName).toContain('_' + 'a'.repeat(12));
    expect(fileName.endsWith('.txt')).toBe(true);
  });
});
