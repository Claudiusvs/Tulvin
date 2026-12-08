/**
 * finding-store.test.ts — Tests for the harness finding store.
 *
 * Run with: bun test packages/harness/__tests__/finding-store.test.ts
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

import { createFindingStore, defaultValidator } from '../finding-store.js';

const TEST_DIR = path.join(os.tmpdir(), `harness-finding-test-${Date.now()}`);

function dirs() {
  return {
    stagingDir: path.join(TEST_DIR, 'staging'),
    findingsDir: path.join(TEST_DIR, 'findings'),
    quarantineDir: path.join(TEST_DIR, 'quarantine'),
  };
}

function setup() {
  const { stagingDir, findingsDir, quarantineDir } = dirs();
  fs.mkdirSync(stagingDir, { recursive: true });
  fs.mkdirSync(findingsDir, { recursive: true });
  fs.mkdirSync(quarantineDir, { recursive: true });
}

function teardown() {
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
}

beforeEach(setup);
afterEach(teardown);

const VALID_FINDING = `---
category: NEWS
source: test-source
confidence: high
timestamp: 2026-01-15T10:00:00Z
---

# Test Finding

Body text here.
`;

const INVALID_FINDING = `---
source: test-source
confidence: high
timestamp: 2026-01-15T10:00:00Z
---

# Missing category
`;

// ── defaultValidator ──────────────────────────────────────────────────────────

describe('defaultValidator', () => {
  test('accepts valid finding', () => {
    const r = defaultValidator(VALID_FINDING);
    expect(r.valid).toBe(true);
  });

  test('rejects finding with no frontmatter', () => {
    const r = defaultValidator('# Just a heading');
    expect(r.valid).toBe(false);
    expect(r.reason).toContain('frontmatter');
  });

  test('rejects finding with missing category', () => {
    const r = defaultValidator(INVALID_FINDING);
    expect(r.valid).toBe(false);
    expect(r.reason).toContain('category');
  });

  test('rejects finding with invalid category', () => {
    const r = defaultValidator(`---\ncategory: BOGUS\nsource: s\nconfidence: high\ntimestamp: 2026-01-01T00:00:00Z\n---\nbody`);
    expect(r.valid).toBe(false);
    expect(r.reason).toContain('Invalid category');
  });

  test('rejects finding with invalid confidence', () => {
    const r = defaultValidator(`---\ncategory: NEWS\nsource: s\nconfidence: EXTREME\ntimestamp: 2026-01-01T00:00:00Z\n---\nbody`);
    expect(r.valid).toBe(false);
    expect(r.reason).toContain('confidence');
  });

  test('rejects finding with missing timestamp', () => {
    const r = defaultValidator(`---\ncategory: NEWS\nsource: s\nconfidence: high\n---\nbody`);
    expect(r.valid).toBe(false);
    expect(r.reason).toContain('timestamp');
  });

  test('accepts ADVISORY and RESOLVED categories', () => {
    for (const cat of ['ADVISORY', 'RESOLVED', 'WARNING']) {
      const content = `---\ncategory: ${cat}\nsource: s\nconfidence: low\ntimestamp: 2026-01-01T00:00:00Z\n---\nbody`;
      expect(defaultValidator(content).valid).toBe(true);
    }
  });
});

// ── createFindingStore — flush ────────────────────────────────────────────────

describe('flush — promotes valid, quarantines invalid', () => {
  test('promotes a valid finding', async () => {
    const d = dirs();
    const store = createFindingStore(d);
    const src = path.join(d.stagingDir, '2026-01-15-test.md');
    fs.writeFileSync(src, VALID_FINDING, 'utf8');

    const { promoted, quarantined } = await store.flush();

    expect(promoted).toBe(1);
    expect(quarantined).toBe(0);
    expect(fs.existsSync(path.join(d.findingsDir, '2026-01-15-test.md'))).toBe(true);
    expect(fs.existsSync(src)).toBe(false);
  });

  test('quarantines an invalid finding', async () => {
    const d = dirs();
    const store = createFindingStore(d);
    const src = path.join(d.stagingDir, '2026-01-15-bad.md');
    fs.writeFileSync(src, INVALID_FINDING, 'utf8');

    const { promoted, quarantined } = await store.flush();

    expect(promoted).toBe(0);
    expect(quarantined).toBe(1);
    expect(fs.existsSync(path.join(d.quarantineDir, '2026-01-15-bad.md'))).toBe(true);
    const reasonFile = path.join(d.quarantineDir, '2026-01-15-bad.md.reason.txt');
    expect(fs.existsSync(reasonFile)).toBe(true);
    expect(fs.readFileSync(reasonFile, 'utf8')).toContain('category');
  });

  test('handles empty staging directory', async () => {
    const store = createFindingStore(dirs());
    const { promoted, quarantined } = await store.flush();
    expect(promoted).toBe(0);
    expect(quarantined).toBe(0);
  });

  test('processes multiple findings in one flush', async () => {
    const d = dirs();
    const store = createFindingStore(d);
    fs.writeFileSync(path.join(d.stagingDir, 'a.md'), VALID_FINDING, 'utf8');
    fs.writeFileSync(path.join(d.stagingDir, 'b.md'), VALID_FINDING, 'utf8');
    fs.writeFileSync(path.join(d.stagingDir, 'c.md'), INVALID_FINDING, 'utf8');

    const { promoted, quarantined } = await store.flush();
    expect(promoted).toBe(2);
    expect(quarantined).toBe(1);
  });

  test('ignores non-.md files', async () => {
    const d = dirs();
    const store = createFindingStore(d);
    fs.writeFileSync(path.join(d.stagingDir, 'notes.txt'), 'ignore me', 'utf8');
    fs.writeFileSync(path.join(d.stagingDir, 'finding.md'), VALID_FINDING, 'utf8');

    const { promoted } = await store.flush();
    expect(promoted).toBe(1);
    expect(fs.existsSync(path.join(d.stagingDir, 'notes.txt'))).toBe(true);
  });
});

// ── createFindingStore — write ────────────────────────────────────────────────

describe('write — creates finding in staging', () => {
  test('writes a datestamped file', () => {
    const d = dirs();
    const store = createFindingStore(d);
    store.write({
      slug: 'my-finding',
      datestamp: true,
      frontmatter: { category: 'NEWS', source: 'test', confidence: 'high' },
      body: '# My Finding\n\nContent.',
    });

    const files = fs.readdirSync(d.stagingDir);
    expect(files.length).toBe(1);
    expect(files[0]).toMatch(/^\d{4}-\d{2}-\d{2}-my-finding\.md$/);

    const content = fs.readFileSync(path.join(d.stagingDir, files[0]), 'utf8');
    expect(content).toContain('category: NEWS');
    expect(content).toContain('source: test');
    expect(content).toContain('My Finding');
  });

  test('writes without datestamp when datestamp=false', () => {
    const d = dirs();
    const store = createFindingStore(d);
    store.write({
      slug: 'plain',
      datestamp: false,
      frontmatter: { category: 'NEWS', source: 's', confidence: 'low' },
      body: 'body',
    });
    const files = fs.readdirSync(d.stagingDir);
    expect(files[0]).toBe('plain.md');
  });

  test('sanitizes slugs with special characters', () => {
    const d = dirs();
    const store = createFindingStore(d);
    store.write({
      slug: 'Hello World! (Test)',
      datestamp: false,
      frontmatter: { category: 'NEWS', source: 's', confidence: 'low' },
      body: 'body',
    });
    const files = fs.readdirSync(d.stagingDir);
    expect(files[0]).toMatch(/^[a-z0-9-]+\.md$/);
  });

  test('written file passes defaultValidator', () => {
    const d = dirs();
    const store = createFindingStore(d);
    store.write({
      slug: 'valid-test',
      datestamp: false,
      frontmatter: { category: 'TELEMETRY', source: 'unit-test', confidence: 'medium' },
      body: '# Body',
    });
    const content = fs.readFileSync(path.join(d.stagingDir, 'valid-test.md'), 'utf8');
    expect(defaultValidator(content).valid).toBe(true);
  });
});

// ── custom validator ──────────────────────────────────────────────────────────

describe('custom validator', () => {
  test('custom validator is used instead of default', async () => {
    const d = dirs();
    const store = createFindingStore({
      ...d,
      validate: () => ({ valid: true }), // accept everything
    });
    fs.writeFileSync(path.join(d.stagingDir, 'any.md'), 'no frontmatter at all', 'utf8');
    const { promoted } = await store.flush();
    expect(promoted).toBe(1);
  });
});
