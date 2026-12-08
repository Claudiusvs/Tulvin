/**
 * env-loader.test.ts — Tests for the env file loader.
 *
 * Run with: bun test packages/harness/__tests__/env-loader.test.ts
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

import { loadEnvFile } from '../env-loader.js';

const TEST_DIR = path.join(os.tmpdir(), `harness-env-test-${Date.now()}`);
const ENV_FILE = path.join(TEST_DIR, '.env');

function setup() {
  fs.mkdirSync(TEST_DIR, { recursive: true });
}

function teardown() {
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
  // Clean up any test env vars
  delete process.env['HARNESS_TEST_VAR_A'];
  delete process.env['HARNESS_TEST_VAR_B'];
  delete process.env['HARNESS_TEST_QUOTED_S'];
  delete process.env['HARNESS_TEST_QUOTED_D'];
}

beforeEach(setup);
afterEach(teardown);

describe('loadEnvFile', () => {
  test('loads basic KEY=VALUE pairs', () => {
    fs.writeFileSync(ENV_FILE, 'HARNESS_TEST_VAR_A=hello\nHARNESS_TEST_VAR_B=world\n', 'utf8');
    const applied = loadEnvFile(ENV_FILE);
    expect(applied).toBe(2);
    expect(process.env['HARNESS_TEST_VAR_A']).toBe('hello');
    expect(process.env['HARNESS_TEST_VAR_B']).toBe('world');
  });

  test('strips double-quoted values', () => {
    fs.writeFileSync(ENV_FILE, 'HARNESS_TEST_QUOTED_D="quoted value"\n', 'utf8');
    loadEnvFile(ENV_FILE);
    expect(process.env['HARNESS_TEST_QUOTED_D']).toBe('quoted value');
  });

  test('strips single-quoted values', () => {
    fs.writeFileSync(ENV_FILE, "HARNESS_TEST_QUOTED_S='single quoted'\n", 'utf8');
    loadEnvFile(ENV_FILE);
    expect(process.env['HARNESS_TEST_QUOTED_S']).toBe('single quoted');
  });

  test('skips comment lines', () => {
    fs.writeFileSync(ENV_FILE, '# This is a comment\nHARNESS_TEST_VAR_A=value\n', 'utf8');
    loadEnvFile(ENV_FILE);
    expect(process.env['HARNESS_TEST_VAR_A']).toBe('value');
  });

  test('skips blank lines', () => {
    fs.writeFileSync(ENV_FILE, '\n\nHARNESS_TEST_VAR_A=value\n\n', 'utf8');
    const applied = loadEnvFile(ENV_FILE);
    expect(applied).toBe(1);
  });

  test('skips lines without =', () => {
    fs.writeFileSync(ENV_FILE, 'NOEQUALSSIGN\nHARNESS_TEST_VAR_A=value\n', 'utf8');
    const applied = loadEnvFile(ENV_FILE);
    expect(applied).toBe(1);
  });

  test('does not overwrite existing env vars by default', () => {
    process.env['HARNESS_TEST_VAR_A'] = 'existing';
    fs.writeFileSync(ENV_FILE, 'HARNESS_TEST_VAR_A=from-file\n', 'utf8');
    loadEnvFile(ENV_FILE);
    expect(process.env['HARNESS_TEST_VAR_A']).toBe('existing');
  });

  test('overwrites existing vars when overwrite=true', () => {
    process.env['HARNESS_TEST_VAR_A'] = 'existing';
    fs.writeFileSync(ENV_FILE, 'HARNESS_TEST_VAR_A=from-file\n', 'utf8');
    loadEnvFile(ENV_FILE, { overwrite: true });
    expect(process.env['HARNESS_TEST_VAR_A']).toBe('from-file');
  });

  test('returns 0 and calls log when file does not exist', () => {
    const logs: string[] = [];
    const applied = loadEnvFile('/nonexistent/.env', {
      log: (msg) => logs.push(msg),
    });
    expect(applied).toBe(0);
    expect(logs.some(m => m.includes('not found'))).toBe(true);
  });

  test('calls log on successful load', () => {
    fs.writeFileSync(ENV_FILE, 'HARNESS_TEST_VAR_A=x\n', 'utf8');
    const logs: string[] = [];
    loadEnvFile(ENV_FILE, { log: (msg) => logs.push(msg) });
    expect(logs.length).toBeGreaterThan(0);
  });
});
