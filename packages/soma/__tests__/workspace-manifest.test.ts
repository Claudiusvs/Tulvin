/**
 * workspace-manifest.test.ts — Tests for workspace.yaml loading and validation.
 *
 * Run with: bun test packages/soma/__tests__/workspace-manifest.test.ts
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

import {
  CORE_PACK,
  THEME_PRESETS,
  isInside,
  loadTheme,
  loadWorkspaceManifest,
  parseYaml,
  resolvePath,
  validateTheme,
  validateWorkspaceManifest,
  workspaceMemoryScope,
} from '../workspace-manifest';

const REPO = path.resolve(import.meta.dir, '..', '..', '..');
const TEMPLATES = path.join(REPO, 'templates', 'workspace');
const TEST_DIR = path.join(os.tmpdir(), `soma-workspace-test-${Date.now()}`);
const HOME = path.join(TEST_DIR, 'home');

function minimal(extra: Record<string, unknown> = {}) {
  return { schema: 1, id: 'studio', name: 'Studio', vault: { path: '~/vault' }, ...extra };
}

beforeEach(() => fs.mkdirSync(HOME, { recursive: true }));
afterEach(() => fs.rmSync(TEST_DIR, { recursive: true, force: true }));

describe('validateWorkspaceManifest', () => {
  test('fills defaults for a minimal manifest', () => {
    const r = validateWorkspaceManifest(minimal(), { home: HOME, baseDir: TEST_DIR });
    expect(r.ok).toBe(true);
    const m = r.value!;
    expect(m.vault.path).toBe(path.join(HOME, 'vault'));
    expect(m.vault.layout).toBe('para-zettelkasten');
    expect(m.theme).toBe('neutral');
    expect(m.memory.namespace).toBe('studio');
    expect(m.memory.recall_across_workspaces).toBe(true);
    expect(m.harness.interactive.enabled).toBe(true);
    expect(m.harness.autonomous.enabled).toBe(false);
    expect(m.harness.autonomous.timezone).toBe('UTC');
    expect(m.packs).toEqual([CORE_PACK]);
  });

  test('rejects a bad id, unknown keys and a wrong schema version', () => {
    const r = validateWorkspaceManifest({ ...minimal({ id: 'My Space', colour: 'red' }), schema: 2 });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.startsWith('id:'))).toBe(true);
    expect(r.errors.some((e) => e.startsWith('schema:'))).toBe(true);
    expect(r.errors.some((e) => e.includes('colour'))).toBe(true);
  });

  test('requires a vault path', () => {
    const r = validateWorkspaceManifest({ schema: 1, id: 'a', name: 'A', vault: {} });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.startsWith('vault.path'))).toBe(true);
  });

  test('refuses a vault or roster inside the repository', () => {
    const r = validateWorkspaceManifest(minimal({ vault: { path: './vault' }, roster: './roster.yaml' }), {
      baseDir: REPO,
      repoRoot: REPO,
    });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.startsWith('vault.path: must not be inside'))).toBe(true);
    expect(r.errors.some((e) => e.startsWith('roster: must not be inside'))).toBe(true);
  });

  test('core pack is always first and duplicates are dropped', () => {
    const r = validateWorkspaceManifest(minimal({ packs: ['academic', 'academic'] }), { home: HOME });
    expect(r.ok).toBe(true);
    expect(r.value!.packs).toEqual(['core', 'academic']);
    expect(r.warnings.some((w) => w.includes('core'))).toBe(true);
    expect(r.warnings.some((w) => w.includes('duplicate'))).toBe(true);
  });

  test('checks autonomous settings', () => {
    const bad = validateWorkspaceManifest(
      minimal({ harness: { autonomous: { enabled: true, timezone: 'Mars/Base', quiet_hours: '25:00-07:00' } } }),
      { home: HOME },
    );
    expect(bad.ok).toBe(false);
    expect(bad.errors.some((e) => e.includes('timezone'))).toBe(true);
    expect(bad.errors.some((e) => e.includes('quiet_hours'))).toBe(true);

    const empty = validateWorkspaceManifest(
      minimal({ harness: { autonomous: { enabled: true, timezone: 'Europe/Berlin' } } }),
      { home: HOME },
    );
    expect(empty.ok).toBe(true);
    expect(empty.warnings.some((w) => w.includes('no stations'))).toBe(true);
  });

  test('an explicit memory namespace wins over the id', () => {
    const r = validateWorkspaceManifest(minimal({ memory: { namespace: 'writing' } }), { home: HOME });
    expect(r.value!.memory.namespace).toBe('writing');
    expect(workspaceMemoryScope(r.value!)).toEqual({ namespace: 'writing', tags: ['workspace:studio'] });
  });
});

describe('themes', () => {
  test('every preset loads and validates', () => {
    for (const preset of THEME_PRESETS) {
      const r = loadTheme(preset);
      expect(r.errors).toEqual([]);
      expect(r.value!.id).toBe(preset);
    }
  });

  test('neutral preset has no emoji', () => {
    expect(loadTheme('neutral').value!.emoji.enabled).toBe(false);
  });

  test('unknown preset names the presets', () => {
    const r = loadTheme('nope');
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toContain('presets: neutral');
  });

  test('a custom theme file is read relative to the manifest', () => {
    fs.writeFileSync(
      path.join(TEST_DIR, 'mine.yaml'),
      'schema: 1\nid: mine\nname: Mine\nlabels: {workspace: W, interactive: I, autonomous: A, orchestrator: O, vault: V}\nvoice: {tone: Dry}\n',
    );
    const r = loadTheme('./mine.yaml', { baseDir: TEST_DIR });
    expect(r.ok).toBe(true);
    expect(r.value!.voice.address_user_as).toBe('');
  });

  test('validateTheme rejects missing labels', () => {
    const r = validateTheme({ schema: 1, id: 'x', name: 'X', labels: { workspace: 'W' }, voice: { tone: 't' } });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.startsWith('labels.'))).toBe(true);
  });
});

describe('loadWorkspaceManifest', () => {
  test('the shipped example is valid', () => {
    // Loaded in place, the relative roster lands inside the repository: refused.
    const inRepo = loadWorkspaceManifest(path.join(TEMPLATES, 'workspace.example.yaml'), { home: HOME });
    expect(inRepo.ok).toBe(false);
    expect(inRepo.errors[0]).toStartWith('roster: must not be inside');

    // Copied to the user's folder, as the skill does, it is valid.
    const dir = path.join(HOME, '.tulvin', 'workspaces', 'studio');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'workspace.yaml');
    fs.copyFileSync(path.join(TEMPLATES, 'workspace.example.yaml'), file);
    const r = loadWorkspaceManifest(file, { home: HOME });
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.value!.manifest.id).toBe('studio');
    expect(r.value!.manifest.vault.path).toBe(path.join(HOME, 'Tulvin', 'studio', 'vault'));
    expect(r.value!.theme.id).toBe('neutral');
    expect(r.value!.manifest.roster).toBe(path.join(dir, 'round-table', 'roster.yaml'));
  });

  test('reads a manifest from the user folder and warns about missing folders', () => {
    const dir = path.join(HOME, '.tulvin', 'workspaces', 'studio');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'workspace.yaml');
    fs.writeFileSync(
      file,
      'schema: 1\nid: studio\nname: Studio\nvault: {path: ~/notes}\ntheme: workshop\nroster: ./round-table/roster.yaml\npacks: [core, academic]\n',
    );
    const r = loadWorkspaceManifest(file, { home: HOME });
    expect(r.ok).toBe(true);
    expect(r.value!.manifest.source).toBe(file);
    expect(r.value!.manifest.roster).toBe(path.join(dir, 'round-table', 'roster.yaml'));
    expect(r.value!.theme.labels.interactive).toBe('Bench');
    expect(r.warnings.some((w) => w.startsWith('roster: file does not exist'))).toBe(true);
    expect(r.warnings.some((w) => w.startsWith('vault.path: folder does not exist'))).toBe(true);
  });

  test('reports invalid YAML and missing files', () => {
    const file = path.join(TEST_DIR, 'broken.yaml');
    fs.writeFileSync(file, 'schema: 1\nid: [unclosed\n');
    expect(loadWorkspaceManifest(file).errors[0]).toContain('invalid YAML');
    expect(loadWorkspaceManifest(path.join(TEST_DIR, 'none.yaml')).errors[0]).toContain('not found');
  });
});

describe('vault skeleton', () => {
  test('every folder has a README', () => {
    const walk = (d: string): string[] =>
      fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? [path.join(d, e.name), ...walk(path.join(d, e.name))] : [],
      );
    const dirs = [path.join(TEMPLATES, 'vault'), ...walk(path.join(TEMPLATES, 'vault'))];
    for (const d of dirs) expect(fs.existsSync(path.join(d, 'README.md'))).toBe(true);
    for (const top of ['0-inbox', '1-projects', '2-areas', '3-resources', '4-archives', 'wiki', 'zettelkasten']) {
      expect(fs.existsSync(path.join(TEMPLATES, 'vault', top))).toBe(true);
    }
  });
});

describe('helpers', () => {
  test('resolvePath and isInside', () => {
    expect(resolvePath('~', '/x', '/h')).toBe('/h');
    expect(resolvePath('~/a', '/x', '/h')).toBe('/h/a');
    expect(resolvePath('a/b', '/x', '/h')).toBe('/x/a/b');
    expect(resolvePath('/abs', '/x', '/h')).toBe('/abs');
    expect(isInside('/a/b/c', '/a/b')).toBe(true);
    expect(isInside('/a/b', '/a/b')).toBe(true);
    expect(isInside('/a/bc', '/a/b')).toBe(false);
    expect(isInside('/a', '/a/b')).toBe(false);
  });

  test('parseYaml parses flow and block style', () => {
    expect(parseYaml('a: [1, 2]\nb:\n  c: x\n')).toEqual({ a: [1, 2], b: { c: 'x' } });
  });
});
