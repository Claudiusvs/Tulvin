/**
 * cli.test.ts — argument parsing, setup resolution and the terminal adapter.
 *
 * Run with: bun test packages/interactive/__tests__/cli.test.ts
 */

import { describe, test, expect } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { PassThrough } from 'node:stream';

import { parseArgs, resolveSetup } from '../cli.js';
import { defaultConfig } from '../config.js';
import { stdioAdapter } from '../chat/stdio-adapter.js';
import type { IncomingMessage } from '../chat/adapter.js';

describe('parseArgs', () => {
  test('flags and values', () => {
    expect(parseArgs(['--check', '--config', 'a.yaml', '--env', '.env']))
      .toEqual({ check: true, help: false, config: 'a.yaml', env: '.env' });
  });
  test('unknown flags are rejected', () => {
    expect(() => parseArgs(['--nope'])).toThrow(/unknown argument/);
  });
});

describe('resolveSetup', () => {
  test('a workspace manifest supplies the roster and Soma folder', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'interactive-cli-'));
    try {
      fs.writeFileSync(path.join(dir, 'roster.yaml'), 'table_name: T\nseats:\n  - id: lead\n    role: orchestrator\n');
      fs.mkdirSync(path.join(dir, 'soma'));
      fs.writeFileSync(path.join(dir, 'soma', 'MISSION.md'), '# Mission\nBe useful.');
      fs.writeFileSync(path.join(dir, 'workspace.yaml'), 'roster: roster.yaml\nsoma: soma\n');
      const config = { ...defaultConfig(dir), workspaceManifest: path.join(dir, 'workspace.yaml') };
      const s = resolveSetup(config, {});
      expect(s.rosterPath).toBe(path.join(dir, 'roster.yaml'));
      expect(s.roster.seats[0]!.id).toBe('lead');
      expect(s.identitySources?.principalDir).toBe(path.join(dir, 'soma'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('without manifest or Soma env, identity is left to the load_identity tool', () => {
    const s = resolveSetup(defaultConfig('/nonexistent-home'), {});
    expect(s.rosterFromFile).toBe(false);
    expect(s.identitySources).toBeNull();
  });
});

describe('stdioAdapter', () => {
  test('delivers lines as messages and writes replies', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let written = '';
    output.on('data', (d) => { written += d.toString(); });
    const got: IncomingMessage[] = [];
    const a = stdioAdapter({ input, output, prompt: '' });
    await a.start(async (m) => { got.push(m); await a.send(m.conversationId, `echo ${m.text}`); });
    input.write('hello\n\nworld\n');
    await new Promise((r) => setTimeout(r, 20));
    await a.stop();
    expect(got.map((m) => m.text)).toEqual(['hello', 'world']);
    expect(got[0]).toMatchObject({ conversationId: 'local', userId: 'local-user' });
    expect(written).toContain('echo hello\n');
    expect(written).toContain('echo world\n');
  });
});
