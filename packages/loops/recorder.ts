/**
 * recorder.ts — feed the loops one event at a time, for surfaces with no local
 * transcript (the Claude apps). The connector's hook tools call these:
 *
 *   recordToolEvent    PostToolUse / PostToolUseFailure → skill-use log, and
 *                      a retro section each time a session passes 15 calls
 *   recordPrompt       UserPromptSubmit → a correction staged in the ledger
 *   recordReply        Stop → the last assistant reply, kept as context for
 *                      the next correction
 *
 * Sessions are held in memory (bounded); a restart starts their count again,
 * which can only shorten a retro, never duplicate one (the file is rewritten
 * whole and named by session).
 */

import type { LoopsConfig } from './config';
import { detectCorrection, stageCorrection } from './corrections';
import { writeRetros, TOOL_CALL_THRESHOLD } from './retros';
import type { ToolCall } from './signals';
import { appendSkillUse } from './skill-use';

const SESSION_CAP = 500;
const CALLS_CAP = 600;

interface SessionState {
  calls: ToolCall[];
  lastReply: string;
}

const sessions = new Map<string, SessionState>();

function session(key: string): SessionState {
  let s = sessions.get(key);
  if (s) {
    sessions.delete(key);
  } else {
    s = { calls: [], lastReply: '' };
  }
  sessions.set(key, s);
  while (sessions.size > SESSION_CAP) sessions.delete(sessions.keys().next().value as string);
  return s;
}

/** For tests. */
export function resetRecorder(): void {
  sessions.clear();
}

export interface ToolEvent {
  /** Unique per session; namespaced by subject by the caller. */
  sessionKey: string;
  /** The session id as the client sent it (used in file names and logs). */
  sessionId: string;
  toolName: string;
  toolUseId?: string;
  /** For the Skill tool: the skill name. */
  skill?: string;
  failed: boolean;
  error?: string;
  surface: string;
}

export interface RecordResult {
  skillLogged: number;
  retroPath: string | null;
}

export function recordToolEvent(cfg: LoopsConfig, ev: ToolEvent, now: Date = new Date()): RecordResult {
  const s = session(ev.sessionKey);
  const id = ev.toolUseId || `${ev.sessionId}-${s.calls.length}`;
  // The same tool_use can reach us twice (PostToolUse and a retry): count once.
  if (s.calls.some((c) => c.id === id)) return { skillLogged: 0, retroPath: null };
  const skill = ev.toolName === 'Skill' && ev.skill ? ev.skill.trim().replace(/^\//, '') : undefined;
  const call: ToolCall = {
    id,
    name: ev.toolName,
    skill,
    failed: ev.failed,
    error: ev.error ? ev.error.replace(/\s+/g, ' ').trim().slice(0, 160) : undefined,
    timestamp: now.toISOString(),
  };
  if (s.calls.length < CALLS_CAP) s.calls.push(call);

  const skillLogged = skill ? appendSkillUse(cfg.skillLog, [call], ev.sessionId, ev.surface, now) : 0;
  const retroPath =
    s.calls.length % TOOL_CALL_THRESHOLD === 0 ? writeRetros(cfg.retrosDir, s.calls, ev.sessionId, now, ev.surface) : null;
  return { skillLogged, retroPath };
}

/** Stage a correction if the person's prompt reads as one. Returns true when staged. */
export function recordPrompt(cfg: LoopsConfig, sessionKey: string, sessionId: string, prompt: string, surface: string, now: Date = new Date()): boolean {
  const c = detectCorrection(prompt.slice(0, 4000));
  if (!c) return false;
  const s = session(sessionKey);
  return stageCorrection(cfg.mistakesFile, c, sessionId, surface, s.lastReply, now);
}

export function recordReply(sessionKey: string, reply: string): void {
  if (reply.trim()) session(sessionKey).lastReply = reply.slice(0, 1000);
}
