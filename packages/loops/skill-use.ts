/**
 * skill-use.ts — the skill-use log skill scoring reads.
 *
 * One JSONL line per skill invocation:
 *   { type: 'skill_invocation', skill, timestamp, outcome: 'success'|'failure',
 *     session_id, tool_use_id, surface }
 * A line whose tool_use_id is already in the log is skipped, so a hook that
 * fires twice never double-counts.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { skillCalls, type ToolCall } from './signals';

export interface SkillUseLine {
  type: 'skill_invocation';
  skill: string;
  timestamp: string;
  outcome: 'success' | 'failure';
  session_id: string;
  tool_use_id: string;
  surface: string;
}

export function skillUseLines(calls: ToolCall[], sessionId: string, existingLog: string, surface: string, now: Date = new Date()): string[] {
  return skillCalls(calls)
    .filter((c) => !existingLog.includes(`"tool_use_id":${JSON.stringify(c.id)}`))
    .map((c) =>
      JSON.stringify({
        type: 'skill_invocation',
        skill: c.skill!,
        timestamp: c.timestamp ?? now.toISOString(),
        outcome: c.failed ? 'failure' : 'success',
        session_id: sessionId,
        tool_use_id: c.id,
        surface,
      } satisfies SkillUseLine),
    );
}

/** Append the new skill-use lines for these calls. Returns how many were written. */
export function appendSkillUse(logPath: string, calls: ToolCall[], sessionId: string, surface: string, now: Date = new Date()): number {
  if (skillCalls(calls).length === 0) return 0;
  const existing = existsSync(logPath) ? readFileSync(logPath, 'utf-8') : '';
  const lines = skillUseLines(calls, sessionId, existing, surface, now);
  if (!lines.length) return 0;
  mkdirSync(dirname(logPath), { recursive: true });
  const sep = existing && !existing.endsWith('\n') ? '\n' : '';
  appendFileSync(logPath, sep + lines.join('\n') + '\n');
  return lines.length;
}

/** Parse skill_invocation lines from a log's text. */
export function readSkillUse(text: string): SkillUseLine[] {
  const out: SkillUseLine[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e?.type === 'skill_invocation' && typeof e.skill === 'string') out.push(e);
    } catch {
      /* skip */
    }
  }
  return out;
}
