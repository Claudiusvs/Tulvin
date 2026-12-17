#!/usr/bin/env bun
/**
 * check-pack-deps: no pack may depend on another pack silently.
 *
 * Core is the repository root plugin (skills/, agents/, commands/, hooks/).
 * Every other pack is a folder under packs/ with a pack.yaml. Packs are found
 * by scanning packs/*, so a pack added later is checked with no setup.
 *
 * For each pack, the text of its skills, agents, commands and hooks is scanned
 * for references to a skill, agent or command that lives in another pack. A
 * reference to Core is always allowed; a reference to any other pack must be
 * listed in this pack's `requires:` (needed to work) or `optional:` (used when
 * installed; the text must say what happens without it). Core's manifest is
 * pack.yaml at the repository root; Core may require nothing, only list
 * optional packs.
 *
 * Usage: bun scripts/check-pack-deps.ts [repo-root]
 * Exit 0 when every cross-pack reference is declared, 1 otherwise.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

export interface Pack {
  name: string;
  dir: string;
  requires: string[];
  optional: string[];
  skills: string[];
  agents: string[];
  commands: string[];
}

export interface Violation {
  pack: string;
  file: string;
  line: number;
  item: string;
  owner: string;
}

const CORE = 'core';
const TEXT_EXT = /\.(md|ya?ml|json|sh|ts|txt)$/;

function listDirs(p: string): string[] {
  return existsSync(p) ? readdirSync(p).filter((n) => statSync(join(p, n)).isDirectory()) : [];
}
function listFiles(p: string, ext: string): string[] {
  return existsSync(p) ? readdirSync(p).filter((n) => n.endsWith(ext)).map((n) => n.slice(0, -ext.length)) : [];
}

export function parseList(yaml: string, key = 'requires'): string[] {
  const inline = yaml.match(new RegExp(`^${key}:\\s*\\[(.*?)\\]\\s*$`, 'm'));
  if (inline) return inline[1].split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
  const block = yaml.match(new RegExp(`^${key}:\\s*\\n((?:\\s*-\\s*.+\\n?)*)`, 'm'));
  if (block) return block[1].split('\n').map((l) => l.replace(/^\s*-\s*/, '').trim()).filter(Boolean);
  return [];
}

function scanPack(name: string, dir: string, yaml: string): Pack {
  return {
    name,
    dir,
    requires: parseList(yaml, 'requires'),
    optional: parseList(yaml, 'optional'),
    skills: listDirs(join(dir, 'skills')),
    agents: listFiles(join(dir, 'agents'), '.md'),
    commands: listFiles(join(dir, 'commands'), '.md'),
  };
}

/** Returns the parse error, or '' when the manifest is valid YAML. */
function invalidYaml(text: string): string {
  const yaml = (globalThis as { Bun?: { YAML?: { parse(t: string): unknown } } }).Bun?.YAML;
  if (!yaml) return '';
  try {
    yaml.parse(text);
    return '';
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

export function discoverPacks(root: string): { packs: Pack[]; errors: string[] } {
  const errors: string[] = [];
  const coreManifest = join(root, 'pack.yaml');
  if (!existsSync(coreManifest)) errors.push('pack.yaml (Core) is missing at the repository root');
  const coreText = existsSync(coreManifest) ? readFileSync(coreManifest, 'utf8') : '';
  const coreBad = coreText && invalidYaml(coreText);
  if (coreBad) errors.push(`pack.yaml (Core): not valid YAML (${coreBad}). Quote values that contain ": ".`);
  const core = scanPack(CORE, root, coreText);
  if (core.requires.length) errors.push(`pack.yaml (Core): Core may not require other packs (found: ${core.requires.join(', ')}); list them under optional`);
  const packs: Pack[] = [core];
  for (const name of listDirs(join(root, 'packs'))) {
    const dir = join(root, 'packs', name);
    const manifest = join(dir, 'pack.yaml');
    if (!existsSync(manifest)) {
      errors.push(`packs/${name}: no pack.yaml. Every pack declares what it needs (use scripts/new-pack.sh).`);
      continue;
    }
    const text = readFileSync(manifest, 'utf8');
    const bad = invalidYaml(text);
    if (bad) errors.push(`packs/${name}/pack.yaml: not valid YAML (${bad}). Quote values that contain ": ".`);
    packs.push(scanPack(name, dir, text));
  }
  const names = new Set(packs.map((p) => p.name));
  for (const p of packs) {
    for (const r of [...p.requires, ...p.optional]) {
      if (r === CORE) continue;
      if (!names.has(r)) errors.push(`${p.name}/pack.yaml: names unknown pack "${r}"`);
      if (r === p.name) errors.push(`${p.name}/pack.yaml: names itself`);
    }
  }
  return { packs, errors };
}

function filesOf(pack: Pack): string[] {
  const out: string[] = [];
  const walk = (p: string) => {
    if (!existsSync(p)) return;
    for (const n of readdirSync(p)) {
      const f = join(p, n);
      if (statSync(f).isDirectory()) walk(f);
      else if (TEXT_EXT.test(n)) out.push(f);
    }
  };
  for (const sub of ['skills', 'agents', 'commands', 'hooks']) walk(join(pack.dir, sub));
  return out;
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Explicit reference forms only, so ordinary words such as "design" don't count. */
function referencePatterns(item: string, kind: 'skill' | 'agent' | 'command'): RegExp[] {
  const n = escape(item);
  const pats = [
    new RegExp(`\`${n}\``),
    new RegExp(`tulvin(?:-[a-z-]+)?:${n}\\b`),
    new RegExp(`subagent_type["']?\\s*[:=]\\s*["']?${n}\\b`),
    new RegExp(`\\bthe ${n} (?:skill|agent|role|seat|command)\\b`),
    new RegExp(`\\b${n} (?:skill|agent)\\b`),
    new RegExp(`skills/${n}\\b`),
    new RegExp(`agents/${n}\\.md\\b`),
  ];
  if (kind === 'command') pats.push(new RegExp(`(?:^|\\s)/${n}\\b`));
  return pats;
}

export function checkPacks(root: string): { violations: Violation[]; errors: string[]; packs: Pack[] } {
  const { packs, errors } = discoverPacks(root);
  const owner = new Map<string, { pack: string; kind: 'skill' | 'agent' | 'command' }>();
  for (const p of packs) {
    for (const [kind, items] of [['skill', p.skills], ['agent', p.agents], ['command', p.commands]] as const) {
      for (const i of items) {
        const prev = owner.get(i);
        if (prev && prev.pack !== p.name) errors.push(`"${i}" exists in both ${prev.pack} and ${p.name}`);
        owner.set(i, { pack: p.name, kind });
      }
    }
  }
  const violations: Violation[] = [];
  for (const p of packs) {
    const allowed = new Set([p.name, CORE, ...p.requires, ...p.optional]);
    for (const file of filesOf(p)) {
      const lines = readFileSync(file, 'utf8').split('\n');
      for (const [item, o] of owner) {
        if (allowed.has(o.pack)) continue;
        const pats = referencePatterns(item, o.kind);
        lines.forEach((text, idx) => {
          if (pats.some((re) => re.test(text))) {
            violations.push({ pack: p.name, file: relative(root, file), line: idx + 1, item, owner: o.pack });
          }
        });
      }
    }
  }
  return { violations, errors, packs };
}

if (import.meta.main) {
  const root = process.argv[2] ?? join(import.meta.dir, '..');
  const { violations, errors, packs } = checkPacks(root);
  for (const e of errors) console.error(`ERROR ${e}`);
  for (const v of violations) {
    console.error(`UNDECLARED ${v.file}:${v.line} (${v.pack}) uses "${v.item}" from ${v.owner}. Declare "${v.owner}" in ${v.pack === CORE ? '' : `packs/${v.pack}/`}pack.yaml (requires, or optional if it works without it), or move "${v.item}" to Core.`);
  }
  if (errors.length || violations.length) process.exit(1);
  const summary = packs
    .map((p) => p.name + (p.requires.length ? ` requires ${p.requires.join('+')}` : '') + (p.optional.length ? ` optional ${p.optional.join('+')}` : ''))
    .join('; ');
  console.log(`OK: ${packs.length} packs, every cross-pack reference declared (${summary})`);
}
