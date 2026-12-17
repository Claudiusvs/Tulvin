import { afterEach, describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkPacks, parseList } from '../check-pack-deps';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function repo(): string {
  const d = mkdtempSync(join(tmpdir(), 'packs-'));
  dirs.push(d);
  writeFileSync(join(d, 'pack.yaml'), 'name: core\nrequires: []\noptional: []\n');
  mkdirSync(join(d, 'skills/recall'), { recursive: true });
  writeFileSync(join(d, 'skills/recall/SKILL.md'), '# recall\n');
  pack(d, 'alpha', 'requires: []');
  mkdirSync(join(d, 'packs/alpha/skills/alpha-skill'), { recursive: true });
  writeFileSync(join(d, 'packs/alpha/skills/alpha-skill/SKILL.md'), 'Uses the `recall` skill.\n');
  return d;
}
function pack(root: string, name: string, deps: string) {
  mkdirSync(join(root, 'packs', name), { recursive: true });
  writeFileSync(join(root, 'packs', name, 'pack.yaml'), `name: ${name}\n${deps}\n`);
}
function skill(root: string, pk: string, name: string, text: string) {
  mkdirSync(join(root, 'packs', pk, 'skills', name), { recursive: true });
  writeFileSync(join(root, 'packs', pk, 'skills', name, 'SKILL.md'), text);
}

describe('check-pack-deps', () => {
  test('parses inline and block lists', () => {
    expect(parseList('requires: [a, b]\n')).toEqual(['a', 'b']);
    expect(parseList('optional:\n  - x\n  - y\n', 'optional')).toEqual(['x', 'y']);
    expect(parseList('name: z\n')).toEqual([]);
  });

  test('references to Core are always allowed', () => {
    const r = checkPacks(repo());
    expect(r.errors).toEqual([]);
    expect(r.violations).toEqual([]);
  });

  test('an undeclared reference to another pack fails, and declaring it passes', () => {
    const d = repo();
    pack(d, 'beta', 'requires: []');
    skill(d, 'beta', 'beta-skill', 'Then run the `alpha-skill` skill.\n');
    const bad = checkPacks(d);
    expect(bad.violations.map((v) => [v.pack, v.item, v.owner])).toEqual([['beta', 'alpha-skill', 'alpha']]);
    pack(d, 'beta', 'requires: [alpha]');
    expect(checkPacks(d).violations).toEqual([]);
    pack(d, 'beta', 'requires: []\noptional: [alpha]');
    expect(checkPacks(d).violations).toEqual([]);
  });

  test('ordinary words do not count as references', () => {
    const d = repo();
    pack(d, 'beta', 'requires: []');
    skill(d, 'beta', 'beta-skill', 'We design an alpha-skill like approach.\n');
    expect(checkPacks(d).violations).toEqual([]);
  });

  test('a pack folder without pack.yaml, an unknown pack, or Core requiring a pack is an error', () => {
    const d = repo();
    mkdirSync(join(d, 'packs/nomanifest'), { recursive: true });
    pack(d, 'gamma', 'requires: [nope]');
    writeFileSync(join(d, 'pack.yaml'), 'name: core\nrequires: [alpha]\n');
    const r = checkPacks(d);
    expect(r.errors.some((e) => e.includes('nomanifest'))).toBe(true);
    expect(r.errors.some((e) => e.includes('unknown pack "nope"'))).toBe(true);
    expect(r.errors.some((e) => e.includes('Core may not require'))).toBe(true);
  });

  test('a pack made with new-pack.sh is found and checked with no setup', () => {
    const d = repo();
    mkdirSync(join(d, 'scripts'));
    cpSync(join(import.meta.dir, '..', 'new-pack.sh'), join(d, 'scripts/new-pack.sh'));
    const made = spawnSync('bash', [join(d, 'scripts/new-pack.sh'), 'delta', 'A test pack']);
    expect(made.status).toBe(0);
    skill(d, 'delta', 'delta-skill', 'Hand off to the `alpha-skill` skill.\n');
    expect(checkPacks(d).violations).toHaveLength(1);
    expect(spawnSync('bash', [join(d, 'scripts/new-pack.sh'), 'delta', 'again']).status).not.toBe(0);
  });

  test('an invalid pack.yaml is an error, and new-pack.sh quotes awkward descriptions', () => {
    const d = repo();
    writeFileSync(join(d, 'packs/alpha/pack.yaml'), 'name: alpha\ndescription: Bad: value: here\nrequires: []\n');
    expect(checkPacks(d).errors.some((e) => e.includes('not valid YAML'))).toBe(true);
    writeFileSync(join(d, 'packs/alpha/pack.yaml'), 'name: alpha\nrequires: []\n');
    mkdirSync(join(d, 'scripts'));
    cpSync(join(import.meta.dir, '..', 'new-pack.sh'), join(d, 'scripts/new-pack.sh'));
    const desc = 'Tricky: "quotes", colons: and $HOME';
    expect(spawnSync('bash', [join(d, 'scripts/new-pack.sh'), 'epsilon', desc]).status).toBe(0);
    expect(checkPacks(d).errors).toEqual([]);
    const manifest = Bun.YAML.parse(require('node:fs').readFileSync(join(d, 'packs/epsilon/pack.yaml'), 'utf8')) as { description: string };
    const plugin = JSON.parse(require('node:fs').readFileSync(join(d, 'packs/epsilon/.claude-plugin/plugin.json'), 'utf8'));
    expect(manifest.description).toBe(desc);
    expect(plugin.description).toBe(desc);
  });

  test('the real repository passes', () => {
    const r = checkPacks(join(import.meta.dir, '..', '..'));
    expect(r.errors).toEqual([]);
    expect(r.violations).toEqual([]);
  });
});
