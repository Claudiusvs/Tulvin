/**
 * roster.ts — read the Round Table roster and the workspace manifest, and
 * route a message to a seat.
 *
 * Routing rule (templates/round-table/README.md): only the orchestrator seat
 * speaks to the user. Every message goes to the orchestrator; when the user
 * names another seat ("ask research to …", "@build …"), that is passed to the
 * orchestrator as a hint so it can delegate. Seats never widen their role's tools.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { readStructuredFile } from './config.js';

export interface Seat {
  id: string;
  role: string;
  name: string;
  voice?: string;
  model?: string;
  specialists: string[];
}

export interface Roster {
  tableName: string;
  seats: Seat[];
}

/** Roster used when no roster file exists yet: one unnamed orchestrator seat. */
export const DEFAULT_ROSTER: Roster = {
  tableName: 'Tulvin',
  seats: [{ id: 'host', role: 'orchestrator', name: 'Assistant', specialists: [] }],
};

export function parseRoster(data: Record<string, unknown>, source = 'roster'): Roster {
  const seatsRaw = data.seats;
  if (!Array.isArray(seatsRaw) || seatsRaw.length === 0) {
    throw new Error(`${source}: "seats" must be a non-empty list`);
  }
  const seen = new Set<string>();
  const seats: Seat[] = seatsRaw.map((s, i) => {
    if (!s || typeof s !== 'object') throw new Error(`${source}: seat ${i} is not a mapping`);
    const r = s as Record<string, unknown>;
    const id = typeof r.id === 'string' ? r.id.trim() : '';
    const role = typeof r.role === 'string' ? r.role.trim() : '';
    if (!id) throw new Error(`${source}: seat ${i} has no id`);
    if (!role) throw new Error(`${source}: seat "${id}" has no role`);
    if (seen.has(id)) throw new Error(`${source}: duplicate seat id "${id}"`);
    seen.add(id);
    return {
      id,
      role,
      name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : id,
      voice: typeof r.voice === 'string' ? r.voice : undefined,
      model: typeof r.model === 'string' ? r.model : undefined,
      specialists: Array.isArray(r.specialists) ? r.specialists.map(String) : [],
    };
  });
  return {
    tableName: typeof data.table_name === 'string' ? data.table_name : DEFAULT_ROSTER.tableName,
    seats,
  };
}

/** Load a roster file; returns DEFAULT_ROSTER when the file does not exist. */
export function loadRoster(file: string): { roster: Roster; fromFile: boolean } {
  if (!fs.existsSync(file)) return { roster: DEFAULT_ROSTER, fromFile: false };
  return { roster: parseRoster(readStructuredFile(file), file), fromFile: true };
}

/** The seat the user talks to: the first seat with role "orchestrator", else the first seat. */
export function orchestratorSeat(roster: Roster): Seat {
  return roster.seats.find((s) => s.role === 'orchestrator') ?? roster.seats[0]!;
}

export interface Route {
  /** Always the orchestrator seat. */
  seat: Seat;
  /** Other seats the message names, passed to the orchestrator as a delegation hint. */
  mentioned: Seat[];
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Route a message. Recognises `@id`, `@name`, and a leading "name:" or "id,"
 * address, case-insensitively, for any non-orchestrator seat.
 */
export function routeMessage(roster: Roster, text: string): Route {
  const seat = orchestratorSeat(roster);
  const mentioned: Seat[] = [];
  for (const s of roster.seats) {
    if (s.id === seat.id) continue;
    const names = [...new Set([s.id, s.name])].map(escapeRe).join('|');
    const at = new RegExp(`(^|\\s)@(${names})\\b`, 'i');
    const lead = new RegExp(`^\\s*(${names})\\s*[:,]`, 'i');
    const ask = new RegExp(`\\b(ask|tell|have|get)\\s+(${names})\\b`, 'i');
    if (at.test(text) || lead.test(text) || ask.test(text)) mentioned.push(s);
  }
  return { seat, mentioned };
}

/** A short roster summary for the orchestrator's system prompt. */
export function describeRoster(roster: Roster): string {
  const lines = roster.seats.map((s) => {
    const spec = s.specialists.length ? `; specialists: ${s.specialists.join(', ')}` : '';
    return `- ${s.name} (seat "${s.id}", role ${s.role}${spec})`;
  });
  return `Round Table "${roster.tableName}":\n${lines.join('\n')}`;
}

// ── Workspace manifest ──────────────────────────────────────────────────────

/**
 * The fields the harness reads from a workspace manifest. The manifest format
 * is owned by the workspace scaffolding; unknown keys are ignored here.
 * Relative paths are resolved against the manifest's folder.
 */
export interface WorkspaceManifest {
  name?: string;
  roster?: string;
  soma?: string;
  vault?: string;
}

export function loadWorkspaceManifest(file: string): WorkspaceManifest {
  const data = readStructuredFile(file);
  const dir = path.dirname(file);
  const rel = (v: unknown): string | undefined =>
    typeof v === 'string' && v.trim() ? (path.isAbsolute(v) ? v : path.resolve(dir, v)) : undefined;
  return {
    name: typeof data.name === 'string' ? data.name : undefined,
    roster: rel(data.roster),
    soma: rel(data.soma),
    vault: rel(data.vault),
  };
}
