/**
 * config.test.ts — config file + environment resolution.
 *
 * Run with: bun test packages/interactive/__tests__/config.test.ts
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

import { defaultConfig, loadInteractiveConfig } from '../config.js';

let home: string;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'interactive-cfg-')); });
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

describe('loadInteractiveConfig', () => {
  test('defaults when no file and no env', () => {
    const { config, source } = loadInteractiveConfig({ env: {}, home });
    expect(source).toBeUndefined();
    expect(config).toEqual(defaultConfig(home));
    expect(config.roster).toBe(path.join(home, '.tulvin', 'round-table', 'roster.yaml'));
    expect(config.triage.enabled).toBe(false);
  });

  test('reads the default YAML file under ~/.tulvin', () => {
    fs.mkdirSync(path.join(home, '.tulvin'), { recursive: true });
    fs.writeFileSync(path.join(home, '.tulvin', 'interactive.yaml'),
      'model: sonnet\nroster: ~/team.yaml\ntriage:\n  enabled: true\nbands:\n  deep: opus-big\nallowedUserIds: [1, "2"]\n');
    const { config, source } = loadInteractiveConfig({ env: {}, home });
    expect(source).toBe(path.join(home, '.tulvin', 'interactive.yaml'));
    expect(config.model).toBe('sonnet');
    expect(config.roster).toBe(path.join(home, 'team.yaml'));
    expect(config.triage.enabled).toBe(true);
    expect(config.triage.model).toBe('haiku');
    expect(config.bands.deep).toBe('opus-big');
    expect(config.bands.fast).toBe('sonnet');
    expect(config.allowedUserIds).toEqual(['1', '2']);
  });

  test('reads JSON from an explicit file and env overrides it', () => {
    const file = path.join(home, 'c.json');
    fs.writeFileSync(file, JSON.stringify({ model: 'a', memoryUrl: 'http://x/' }));
    const { config } = loadInteractiveConfig({
      file, home,
      env: { TULVIN_INTERACTIVE_MODEL: 'b', TULVIN_TRIAGE: 'on', TULVIN_ALLOWED_USER_IDS: 'u1, u2', TULVIN_INTERACTIVE_RESUME: 'true' },
    });
    expect(config.model).toBe('b');
    expect(config.memoryUrl).toBe('http://x/');
    expect(config.triage.enabled).toBe(true);
    expect(config.allowedUserIds).toEqual(['u1', 'u2']);
    expect(config.resumeAcrossRestarts).toBe(true);
  });

  test('missing explicit file is an error', () => {
    expect(() => loadInteractiveConfig({ file: path.join(home, 'nope.yaml'), env: {}, home })).toThrow(/not found/);
  });

  test('secret-looking keys in the file are ignored with a warning', () => {
    const file = path.join(home, 'c.yaml');
    fs.writeFileSync(file, 'memoryToken: abc\napiKey: def\nmystery: 1\n');
    const { config, warnings } = loadInteractiveConfig({ file, env: {}, home });
    expect(JSON.stringify(config)).not.toContain('abc');
    expect(warnings.filter((w) => w.includes('environment only'))).toHaveLength(2);
    expect(warnings.some((w) => w.includes('"mystery"'))).toBe(true);
  });
});
