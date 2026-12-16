/**
 * roster.test.ts — roster parsing, routing and the workspace manifest.
 *
 * Run with: bun test packages/interactive/__tests__/roster.test.ts
 */

import { describe, test, expect } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

import {
  DEFAULT_ROSTER, describeRoster, loadRoster, loadWorkspaceManifest,
  orchestratorSeat, parseRoster, routeMessage,
} from '../roster.js';

const EXAMPLE = path.join(import.meta.dir, '..', '..', '..', 'templates', 'round-table', 'roster.example.yaml');

describe('roster', () => {
  test('parses the shipped example roster', () => {
    const { roster, fromFile } = loadRoster(EXAMPLE);
    expect(fromFile).toBe(true);
    expect(roster.seats.map((s) => s.id)).toEqual(['host', 'research', 'build']);
    expect(orchestratorSeat(roster).id).toBe('host');
  });

  test('falls back to a single default seat when the file is missing', () => {
    const { roster, fromFile } = loadRoster('/nonexistent/roster.yaml');
    expect(fromFile).toBe(false);
    expect(roster).toEqual(DEFAULT_ROSTER);
  });

  test('rejects bad rosters', () => {
    expect(() => parseRoster({})).toThrow(/non-empty/);
    expect(() => parseRoster({ seats: [{ role: 'x' }] })).toThrow(/no id/);
    expect(() => parseRoster({ seats: [{ id: 'a' }] })).toThrow(/no role/);
    expect(() => parseRoster({ seats: [{ id: 'a', role: 'r' }, { id: 'a', role: 'r' }] })).toThrow(/duplicate/);
  });

  test('first seat is the orchestrator when none has that role', () => {
    const r = parseRoster({ seats: [{ id: 'a', role: 'writer' }, { id: 'b', role: 'editor' }] });
    expect(orchestratorSeat(r).id).toBe('a');
  });

  test('describeRoster lists seats and specialists', () => {
    const text = describeRoster(loadRoster(EXAMPLE).roster);
    expect(text).toContain('seat "research", role researcher; specialists: reviewer');
  });
});

describe('routeMessage', () => {
  const roster = loadRoster(EXAMPLE).roster;

  test('always routes to the orchestrator', () => {
    const r = routeMessage(roster, 'hello there');
    expect(r.seat.id).toBe('host');
    expect(r.mentioned).toEqual([]);
  });

  test('picks up @mentions, leading addresses and "ask X" by id or name', () => {
    expect(routeMessage(roster, '@research find papers').mentioned.map((s) => s.id)).toEqual(['research']);
    expect(routeMessage(roster, 'Nova: what do we know?').mentioned.map((s) => s.id)).toEqual(['research']);
    expect(routeMessage(roster, 'please ask rook to fix it').mentioned.map((s) => s.id)).toEqual(['build']);
  });

  test('does not treat the orchestrator or plain words as mentions', () => {
    expect(routeMessage(roster, '@host hi').mentioned).toEqual([]);
    expect(routeMessage(roster, 'I did some research yesterday').mentioned).toEqual([]);
  });
});

describe('loadWorkspaceManifest', () => {
  test('resolves relative paths against the manifest folder', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'interactive-ws-'));
    try {
      const file = path.join(dir, 'workspace.yaml');
      fs.writeFileSync(file, 'name: demo\nroster: round-table/roster.yaml\nsoma: /abs/soma\ntheme: plain\n');
      const m = loadWorkspaceManifest(file);
      expect(m).toEqual({ name: 'demo', roster: path.join(dir, 'round-table', 'roster.yaml'), soma: '/abs/soma', vault: undefined });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
