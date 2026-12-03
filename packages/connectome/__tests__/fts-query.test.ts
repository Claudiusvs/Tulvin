/**
 * fts-query.test.ts — unit tests for the FTS5 query builder.
 *
 * Pure logic, no native deps — runs anywhere.
 * Run: bun test packages/connectome/__tests__/fts-query.test.ts
 */

import { describe, expect, test } from 'bun:test';
import { buildFtsMatchExpr } from '../storage/fts-query';

describe('buildFtsMatchExpr — phrase-matching fix', () => {
  test('multi-word query → OR of single-token phrases (NOT one quoted phrase)', () => {
    // The bug: the old code produced `"thesis analysis results"` (exact phrase).
    expect(buildFtsMatchExpr('thesis analysis results')).toBe('"thesis" OR "analysis" OR "results"');
  });

  test('single word → single quoted token', () => {
    expect(buildFtsMatchExpr('thesis')).toBe('"thesis"');
  });

  test('punctuation/operators are tokenized away (no FTS injection)', () => {
    expect(buildFtsMatchExpr("what's the API? (results)")).toBe('"what" OR "s" OR "the" OR "api" OR "results"');
  });

  test('FTS operators in input cannot break the query (tokenized, not passed through)', () => {
    expect(buildFtsMatchExpr('foo AND OR NOT bar')).toBe('"foo" OR "and" OR "or" OR "not" OR "bar"');
  });

  test('unicode letters are preserved (e.g. German)', () => {
    expect(buildFtsMatchExpr('Universität Tübingen')).toBe('"universität" OR "tübingen"');
  });

  test('empty / whitespace / punctuation-only → null', () => {
    expect(buildFtsMatchExpr('')).toBeNull();
    expect(buildFtsMatchExpr('   ?!  ')).toBeNull();
  });
});
