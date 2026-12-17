#!/usr/bin/env bun
/**
 * apply-overlays.ts — put your own layer on top of Tulvin's public agents and skills,
 * so they keep receiving Tulvin's updates.
 *
 *   bun scripts/personal-plugin/apply-overlays.ts <yourPacksDir> <stageDir>
 *
 * An overlay is a markdown file in one of your packs:
 *   <pack>/agent-overlays/<name>.md  changes agents/<name>.md
 *   <pack>/skill-overlays/<name>.md  changes skills/<name>/SKILL.md
 * wherever that agent or skill sits in the staged build (Core or any pack):
 *   - frontmatter: `description_append` is added to the end of the description;
 *     any other key replaces (or adds) that key; `key: null` removes it.
 *   - body: appended after the original body, separated by a blank line.
 * An overlay whose target no pack has, or two overlays for one target, fail the build:
 * an overlay that silently stops applying would hide that Tulvin renamed something.
 */
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface Doc { front: [string, string][]; body: string }

/** Split a markdown file into top-level frontmatter entries (key, raw value text) and body. */
export function parse(text: string): Doc {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { front: [], body: text };
  const front: [string, string][] = [];
  for (const line of m[1].split('\n')) {
    if (/^#/.test(line)) continue; // a YAML comment at the top level
    const k = line.match(/^([A-Za-z_][\w-]*):(.*)$/);
    if (k) front.push([k[1], k[2]]);
    else if (front.length) front[front.length - 1][1] += '\n' + line;
  }
  return { front, body: m[2] };
}

/** Plain text of a frontmatter value: folded/literal blocks joined, quotes removed. */
export function scalar(raw: string): string {
  const t = raw.trim();
  if (/^[>|][+-]?\s*\n/.test(t + '\n') && t.includes('\n')) {
    return t.split('\n').slice(1).map((l) => l.trim()).filter(Boolean).join(' ');
  }
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.startsWith('"') ? JSON.parse(t) : t.slice(1, -1).replace(/''/g, "'");
  }
  return t;
}

export function render(d: Doc): string {
  const fm = d.front.map(([k, v]) => `${k}:${v}`).join('\n');
  return `---\n${fm}\n---\n${d.body}`;
}

export function applyOverlay(agentText: string, overlayText: string): string {
  const a = parse(agentText);
  const o = parse(overlayText);
  for (const [k, v] of o.front) {
    if (k === 'description_append') {
      const i = a.front.findIndex(([ak]) => ak === 'description');
      const base = i >= 0 ? scalar(a.front[i][1]) : '';
      const joined = `${base} ${scalar(v)}`.trim();
      const val = ` >-\n  ${joined}`;
      if (i >= 0) a.front[i][1] = val; else a.front.push(['description', val]);
    } else if (/^\s*(null|~)\s*$/.test(v)) {
      a.front = a.front.filter(([ak]) => ak !== k);
    } else {
      const i = a.front.findIndex(([ak]) => ak === k);
      if (i >= 0) a.front[i][1] = v; else a.front.push([k, v]);
    }
  }
  const extra = o.body.trim();
  if (extra) a.body = a.body.replace(/\s*$/, '\n') + '\n' + extra + '\n';
  return render(a);
}

/** Every agents/<f> or skills/<name>/SKILL.md under the stage (Core at the root, packs under packs/). */
function targets(stage: string, kind: 'agent' | 'skill', file: string): string[] {
  const roots = [stage, ...(existsSync(join(stage, 'packs')) ? readdirSync(join(stage, 'packs')).map((p) => join(stage, 'packs', p)) : [])];
  const rel = kind === 'agent' ? join('agents', file) : join('skills', file.replace(/\.md$/, ''), 'SKILL.md');
  return roots.map((r) => join(r, rel)).filter((t) => existsSync(t));
}

if (import.meta.main) {
  const [packs, stage] = process.argv.slice(2);
  if (!packs || !stage) { console.error('usage: apply-overlays.ts <yourPacksDir> <stageDir>'); process.exit(2); }
  const seen = new Map<string, string>();
  let failed = false;
  const applied: string[] = [];
  for (const p of readdirSync(packs).sort()) {
    for (const kind of ['agent', 'skill'] as const) {
      const dir = join(packs, p, `${kind}-overlays`);
      if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
      for (const f of readdirSync(dir).filter((e) => e.endsWith('.md')).sort()) {
        const key = `${kind}:${f}`;
        if (seen.has(key)) { console.error(`ERROR ${kind} overlay ${f} exists in packs ${seen.get(key)} and ${p}`); failed = true; continue; }
        seen.set(key, p);
        const t = targets(stage, kind, f);
        if (t.length !== 1) {
          console.error(`ERROR ${p}/${kind}-overlays/${f}: ${t.length ? `the ${kind} is in several packs` : `no pack has this ${kind} (renamed or excluded upstream?)`}`);
          failed = true; continue;
        }
        const out = applyOverlay(readFileSync(t[0], 'utf8'), readFileSync(join(dir, f), 'utf8'));
        const desc = parse(out).front.find(([k]) => k === 'description');
        if (kind === 'skill' && desc && scalar(desc[1]).length > 1024) {
          console.error(`ERROR ${p}/${kind}-overlays/${f}: the description would be ${scalar(desc[1]).length} characters; claude.ai accepts at most 1024`);
          failed = true; continue;
        }
        writeFileSync(t[0], out);
        applied.push(`${kind} ${f.replace(/\.md$/, '')}`);
      }
    }
  }
  if (failed) process.exit(1);
  if (applied.length) console.log(`overlays applied: ${applied.join(', ')}`);
}
