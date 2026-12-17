import { describe, expect, test } from 'bun:test';
import { applyOverlay, parse, scalar } from '../personal-plugin/apply-overlays';

const agent = `---
name: editor
description: >-
  Copy editor for drafts.
tools: Read, Edit
---

# Editor

Edit things.
`;

describe('applyOverlay', () => {
  test('appends to the description, replaces and removes keys, appends the body', () => {
    const out = applyOverlay(agent, `---
description_append: "Called by Alfred."
# comments are ignored
tools: null
disallowedTools: Bash
---
## For Bruce

One section at a time.
`);
    const d = parse(out);
    const fm = Object.fromEntries(d.front.map(([k, v]) => [k, scalar(v)]));
    expect(fm.description).toBe('Copy editor for drafts. Called by Alfred.');
    expect(fm.tools).toBeUndefined();
    expect(fm.disallowedTools).toBe('Bash');
    expect(d.body).toContain('Edit things.\n\n## For Bruce\n\nOne section at a time.\n');
  });

  test('a body-only add-on leaves the frontmatter alone', () => {
    const out = applyOverlay(agent, 'Extra line.\n');
    expect(out.startsWith('---\nname: editor\ndescription: >-\n  Copy editor for drafts.\ntools: Read, Edit\n---\n')).toBe(true);
    expect(out.trimEnd().endsWith('Extra line.')).toBe(true);
  });

  test('scalar reads plain, quoted and folded values', () => {
    expect(scalar(' plain')).toBe('plain');
    expect(scalar(' "a \\"b\\""')).toBe('a "b"');
    expect(scalar(" 'it''s'")).toBe("it's");
    expect(scalar(' >-\n  one\n  two')).toBe('one two');
  });
});

describe('personal-plugin build', () => {
  test('builds the template with an agent and a skill overlay, and refuses a stray overlay', () => {
    const { mkdtempSync, cpSync, symlinkSync, renameSync, readFileSync, writeFileSync } = require('node:fs');
    const { tmpdir } = require('node:os');
    const { join } = require('node:path');
    const { spawnSync } = require('node:child_process');
    const root = join(import.meta.dir, '..', '..');
    const w = mkdtempSync(join(tmpdir(), 'pp-'));
    cpSync(join(root, 'templates', 'personal-plugin'), w, { recursive: true });
    symlinkSync(root, join(w, 'tulvin'));
    const ov = join(w, 'packs', 'personal');
    renameSync(join(ov, 'agent-overlays', 'editor.md.example'), join(ov, 'agent-overlays', 'editor.md'));
    renameSync(join(ov, 'skill-overlays', 'notes.md.example'), join(ov, 'skill-overlays', 'notes.md'));
    const run = () => spawnSync('sh', [join(root, 'scripts', 'personal-plugin', 'build.sh')], { cwd: w, encoding: 'utf8' });
    const ok = run();
    expect(ok.status).toBe(0);
    const editor = readFileSync(join(w, 'plugin', 'agents', 'editor.md'), 'utf8');
    expect(editor).toContain('Called by my orchestrator seat');
    expect(editor).toContain('## My house style');
    expect(readFileSync(join(w, 'plugin', 'skills', 'notes', 'SKILL.md'), 'utf8')).toContain('## Where my notes live');
    expect(readFileSync(join(w, 'plugin', '.claude-plugin', 'plugin.json'), 'utf8')).not.toContain('"version"');
    writeFileSync(join(ov, 'agent-overlays', 'no-such-agent.md'), 'x\n');
    const bad = run();
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain('no-such-agent.md');
  }, 60000);
});
