/**
 * Identity bundle (packages/soma/identity.ts): what load_identity serves.
 *
 * Run with: bun test packages/connectome/__tests__/identity.test.ts
 *
 * The parity test against the live Claude Code hooks lives in the private
 * instance (it needs those hooks); this file pins the format itself.
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeIdentity, listSections, readSection, identityFromEnv, type IdentitySources } from '../../soma/identity';
import { loadSomaBlock } from '../../soma';
import { connectorLabel, framing, personaSlug } from '../mcp/identity-tools';

let dir: string;
let src: IdentitySources;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'identity-test-'));
  const soma = join(dir, 'soma');
  const persona = join(dir, 'persona');
  mkdirSync(soma);
  mkdirSync(persona);
  writeFileSync(join(soma, 'MISSION.md'), '# Mission\nThe long arc.\n');
  writeFileSync(join(soma, 'GOALS.md'), '# Goals\n' + 'g'.repeat(9000));
  writeFileSync(join(soma, 'PINNED.md'), '# Pinned\n' + 'p'.repeat(3000));
  writeFileSync(join(persona, 'MISSION.md'), '# Persona mission\nHold context.\n');
  writeFileSync(join(dir, 'hot.md'), 'x'.repeat(600) + 'END');
  writeFileSync(join(dir, 'mistakes.md'), '# Ledger\n' + 'm'.repeat(10000));
  src = {
    principalName: 'Demo',
    principalDir: soma,
    pinnedFile: join(soma, 'PINNED.md'),
    personaName: 'Assistant',
    personaDir: persona,
    hotCacheFile: join(dir, 'hot.md'),
    mistakesFile: join(dir, 'mistakes.md'),
  };
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('composeIdentity', () => {
  test('sections in order, with the hook tags', () => {
    const b = composeIdentity(src);
    expect(b.sections.map((s) => s.name)).toEqual(['principal', 'pinned', 'persona', 'hot-cache', 'mistakes']);
    expect(b.sections[0].text.startsWith("<demo-soma>\nDemo's Principal Identity Layer:")).toBe(true);
    expect(b.sections[1].text.startsWith('<demo-pinned-memories>\nGlobally-persistent facts/preferences for Demo')).toBe(true);
    expect(b.sections[2].text.startsWith("<agent-soma>\nAssistant's Identity Layer:")).toBe(true);
    expect(b.text).toBe(b.sections.map((s) => s.text).join('\n\n'));
  });

  test('PINNED.md is not part of the Soma block', () => {
    expect(composeIdentity(src).sections[0].text).not.toContain('# Pinned');
  });

  test('preview mode bounds each section; full mode does not bound Soma or pinned', () => {
    const preview = composeIdentity(src);
    expect(preview.sections[0].text).toContain('CURATED IDENTITY PREVIEW');
    expect(preview.sections[1].text).toContain('…[Read the full pinned list:');
    const full = composeIdentity(src, { full: true });
    expect(full.sections[0].text).toContain('g'.repeat(9000));
    expect(full.sections[1].text).toContain('p'.repeat(3000));
  });

  test('hot cache shows the last 500 characters; mistakes a bounded opening', () => {
    const b = composeIdentity(src);
    const hot = b.sections.find((s) => s.name === 'hot-cache')!.text;
    expect(hot).toBe(`<hot-cache>\nRecent Activity (last ~500 chars):\n\n...${'x'.repeat(497)}END\n</hot-cache>`);
    const m = b.sections.find((s) => s.name === 'mistakes')!.text;
    expect(m).toContain('TRUNCATED — shown above is the first ~6800 chars of the full mistakes ledger');
  });

  test('the principal block equals loadSomaBlock with the hook priority', () => {
    const files = [join(src.principalDir!, 'MISSION.md'), join(src.principalDir!, 'GOALS.md')];
    const direct = loadSomaBlock(files, 'demo-soma', "Demo's Principal Identity Layer:", {
      priority: 'PINNED,SOMA,BELIEFS,STRATEGIES,GOALS,NARRATIVES,MISSION,LEARNED,CHALLENGES,PROJECTS,MODELS,IDEAS',
    });
    // Directory order may differ; both orders must yield the same priority-sorted preview.
    expect(composeIdentity(src).sections[0].text).toBe(direct);
  });

  test('missing parts are skipped, not errors', () => {
    expect(composeIdentity({ principalName: 'X' }).sections).toEqual([]);
    expect(composeIdentity({ principalName: 'X', principalDir: join(dir, 'nope') }).text).toBe('');
  });
});

describe('sections', () => {
  test('listSections names every readable part', () => {
    expect(listSections(src).sort()).toEqual(
      ['hot-cache', 'mistakes', 'persona/MISSION', 'pinned', 'soma/GOALS', 'soma/MISSION'].sort(),
    );
  });

  test('readSection returns a whole file and refuses anything unlisted', () => {
    expect(readSection(src, 'persona/MISSION')).toBe('# Persona mission\nHold context.\n');
    expect(readSection(src, 'soma/../../etc/passwd')).toBeNull();
    expect(readSection(src, 'soma/NOPE')).toBeNull();
  });
});

describe('config', () => {
  test('identityFromEnv reads the folders and finds PINNED.md', () => {
    const s = identityFromEnv({ CONNECTOME_IDENTITY_SOMA_DIR: src.principalDir, CONNECTOME_IDENTITY_PRINCIPAL: 'Demo' })!;
    expect(s.pinnedFile).toBe(src.pinnedFile);
    expect(identityFromEnv({})).toBeNull();
  });

  test('framing directive mode (default) — imperative, byte-identical to origin/main', () => {
    const f = framing(src, 'directive');
    expect(f).toContain('The user you are talking with is Demo');
    // Directive framing: "You are <persona>. <agent-soma> is YOUR identity: adopt…"
    expect(f).toContain('You are Assistant.');
    expect(f).toContain('adopt its name, voice, beliefs and ways of working');
    // No persona framing when there is no personaName/personaDir
    expect(framing({ principalName: 'Ann' }, 'directive')).not.toContain('You are');
  });

  test('framing factual mode — labelled data, no imperative', () => {
    const f = framing(src, 'factual');
    expect(f).toContain('The user you are talking with is Demo');
    // Non-imperative: must NOT contain "adopt" or "You are Assistant."
    expect(f).not.toContain('adopt');
    expect(f).not.toContain('You are Assistant.');
    // Should name the persona as a configuration label
    expect(f).toContain('The assistant persona configured for this workspace is Assistant');
    expect(f).toContain('<agent-soma> contains Assistant');
    // No persona framing when there is no personaName/personaDir
    expect(framing({ principalName: 'Ann' }, 'factual')).not.toContain('The assistant persona');
  });

  test('framing env switch — CONNECTOME_IDENTITY_FRAMING controls the default', () => {
    const saved = process.env.CONNECTOME_IDENTITY_FRAMING;
    try {
      process.env.CONNECTOME_IDENTITY_FRAMING = 'factual';
      expect(framing(src)).not.toContain('adopt');
      process.env.CONNECTOME_IDENTITY_FRAMING = 'directive';
      expect(framing(src)).toContain('adopt');
      delete process.env.CONNECTOME_IDENTITY_FRAMING;
      // Default is directive
      expect(framing(src)).toContain('adopt');
    } finally {
      if (saved === undefined) delete process.env.CONNECTOME_IDENTITY_FRAMING;
      else process.env.CONNECTOME_IDENTITY_FRAMING = saved;
    }
  });

  test('connector labels are safe and stable', () => {
    expect(connectorLabel('Claude')).toBe('claude');
    expect(connectorLabel('https://claude.ai/oauth/x.json')).toBe('claude.ai-oauth-x.json');
    expect(connectorLabel('ChatGPT <script>')).toBe('chatgpt-script');
    expect(connectorLabel('')).toBe('unknown');
  });

  test('personaSlug derives a URL-safe slug from a persona name', () => {
    // Arbitrary persona names → consistent slug for the MCP prompt name.
    expect(personaSlug('Alfred')).toBe('alfred');
    expect(personaSlug('My Assistant')).toBe('my-assistant');
    expect(personaSlug('Assistant')).toBe('assistant');
    expect(personaSlug('')).toBe('assistant');
    expect(personaSlug(undefined)).toBe('assistant');
    // The private instance sets CONNECTOME_IDENTITY_PERSONA=Alfred to keep
    // the prompt name "start-as-alfred"; verify that round-trips correctly.
    expect(`start-as-${personaSlug('Alfred')}`).toBe('start-as-alfred');
  });
});
