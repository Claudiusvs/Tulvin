#!/usr/bin/env bun
/**
 * session-to-connectome.test.ts — Unit tests for exported helper functions
 *
 * Tests cwdToProjectKey() and normalizeEntry() — the two exported utilities.
 * No Kùzu import in this file (Kùzu segfaults when multiple test files share
 * a process; each test file must be run independently).
 *
 * Run: bun test packages/hooks/__tests__/session-to-connectome.test.ts
 */

import { describe, test, expect } from 'bun:test';
import { cwdToProjectKey, normalizeEntry } from '../session-to-connectome';

// ─── cwdToProjectKey ───────────────────────────────────────────────────────

describe('cwdToProjectKey', () => {
  test('replaces slashes with dashes', () => {
    expect(cwdToProjectKey('/home/user/project')).toBe('-home-user-project');
  });

  test('replaces dots with dashes', () => {
    expect(cwdToProjectKey('/home/user/.claude')).toBe('-home-user--claude');
  });

  test('preserves alphanumeric and existing dashes/underscores', () => {
    expect(cwdToProjectKey('my-project_v2')).toBe('my-project_v2');
  });

  test('replaces spaces', () => {
    expect(cwdToProjectKey('/my project/foo bar')).toBe('-my-project-foo-bar');
  });

  test('empty string returns empty string', () => {
    expect(cwdToProjectKey('')).toBe('');
  });

  test('path with numbers preserved', () => {
    expect(cwdToProjectKey('/home/user/project-123')).toBe('-home-user-project-123');
  });

  test('tilde in path replaced', () => {
    expect(cwdToProjectKey('~/projects/my-app')).toBe('--projects-my-app');
  });

  test('mixed special chars all replaced', () => {
    const key = cwdToProjectKey('/Users/foo.bar/my project (2)/src');
    expect(key).not.toMatch(/[^A-Za-z0-9_-]/);
  });

  test('already-safe path unchanged', () => {
    expect(cwdToProjectKey('SafePath-Name_v1')).toBe('SafePath-Name_v1');
  });

  test('colons and backslashes replaced', () => {
    // C + ':' → '-' + '\' → '-' + Users + '\' → '-' + foo = C--Users-foo
    expect(cwdToProjectKey('C:\\Users\\foo')).toBe('C--Users-foo');
  });
});

// ─── normalizeEntry ────────────────────────────────────────────────────────

describe('normalizeEntry: flat harness entries', () => {
  test('flat user entry is normalized to Claude Code shape', () => {
    const raw = { role: 'user', text: 'Hello world', ts: 1234567890 };
    const entry = normalizeEntry(raw);
    expect(entry.type).toBe('user');
    expect(entry.message?.role).toBe('user');
    const content = entry.message?.content;
    expect(Array.isArray(content)).toBe(true);
    if (Array.isArray(content)) {
      expect(content[0]?.text).toBe('Hello world');
      expect(content[0]?.type).toBe('text');
    }
  });

  test('flat assistant entry is normalized', () => {
    const raw = { role: 'assistant', text: 'I will help.', ts: 1234567891 };
    const entry = normalizeEntry(raw);
    expect(entry.type).toBe('assistant');
    expect(entry.message?.role).toBe('assistant');
    const content = entry.message?.content;
    if (Array.isArray(content)) {
      expect(content[0]?.text).toBe('I will help.');
    }
  });

  test('unknown role defaults to assistant type', () => {
    const raw = { role: 'system', text: 'system message', ts: 1234567892 };
    const entry = normalizeEntry(raw);
    expect(entry.type).toBe('assistant');
  });
});

describe('normalizeEntry: already-shaped entries pass through', () => {
  test('Claude Code shaped entry with message field passes through unchanged', () => {
    const shaped = {
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'Already shaped' }] },
    };
    const result = normalizeEntry(shaped);
    expect(result).toBe(shaped); // same reference — no copy made
  });

  test('entry with explicit type field passes through', () => {
    const shaped = { type: 'tool_result', message: { role: 'tool', content: 'output' } };
    const result = normalizeEntry(shaped);
    expect(result).toBe(shaped);
  });

  test('null passes through unchanged', () => {
    expect(normalizeEntry(null)).toBeNull();
  });

  test('undefined passes through', () => {
    expect(normalizeEntry(undefined)).toBeUndefined();
  });

  test('string passes through', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result: unknown = normalizeEntry('plain string' as any);
    expect(result).toBe('plain string');
  });

  test('flat entry without text gets empty string', () => {
    const raw = { role: 'user', ts: 123 };
    // text is undefined — but role is string, type/message absent → it IS flat
    const entry = normalizeEntry(raw);
    const content = entry.message?.content;
    if (Array.isArray(content)) {
      expect(content[0]?.text).toBe('');
    }
  });
});

describe('normalizeEntry: edge cases', () => {
  test('object with neither role nor text is not flat — passes through', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const obj: any = { data: 'something', value: 42 };
    const result = normalizeEntry(obj);
    expect(result).toBe(obj);
  });

  test('flat entry with extra fields still normalizes', () => {
    const raw = { role: 'user', text: 'Extra field test', ts: 999, session: 'abc' };
    const entry = normalizeEntry(raw);
    expect(entry.type).toBe('user');
  });
});
