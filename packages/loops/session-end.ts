#!/usr/bin/env bun
/**
 * session-end.ts — Claude Code SessionEnd hook for setups that run the loops
 * from a local transcript instead of (or as well as) the connector hooks.
 *
 * Reads the hook payload on stdin, then from the transcript: writes the
 * session's retros, appends its skill use, and stages any correction the
 * person made. Needs TULVIN_LOOPS_DIR. Never blocks the session.
 *
 *   { "type": "command", "command": "bun /path/to/tulvin/packages/loops/session-end.ts" }
 */

import { readFileSync } from 'node:fs';
import { loopsConfigFromEnv, type LoopsConfig } from './config';
import { detectCorrection, stageCorrection } from './corrections';
import { writeRetros } from './retros';
import { parseToolCalls, sessionIdFrom, transcriptPathFrom, type HookInput } from './signals';
import { appendSkillUse } from './skill-use';

/** User and assistant text turns, in order. */
export function textTurns(jsonl: string): { role: 'user' | 'assistant'; text: string }[] {
  const out: { role: 'user' | 'assistant'; text: string }[] = [];
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev?.type !== 'user' && ev?.type !== 'assistant') continue;
    const c = ev.message?.content;
    const text =
      typeof c === 'string'
        ? c
        : Array.isArray(c)
          ? c.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('\n')
          : '';
    if (text.trim() && !(ev.type === 'user' && text.trimStart().startsWith('<'))) out.push({ role: ev.type, text });
  }
  return out;
}

export function processTranscript(cfg: LoopsConfig, input: HookInput, surface = 'claude-code', now: Date = new Date()) {
  const path = transcriptPathFrom(input);
  const sessionId = sessionIdFrom(input, path);
  if (!path || !sessionId) return { retro: null as string | null, skills: 0, corrections: 0 };
  let jsonl = '';
  try {
    jsonl = readFileSync(path, 'utf-8');
  } catch {
    return { retro: null, skills: 0, corrections: 0 };
  }
  const calls = parseToolCalls(jsonl);
  const retro = writeRetros(cfg.retrosDir, calls, sessionId, now, surface);
  const skills = appendSkillUse(cfg.skillLog, calls, sessionId, surface, now);
  let corrections = 0;
  let lastReply = '';
  for (const t of textTurns(jsonl)) {
    if (t.role === 'assistant') {
      lastReply = t.text;
      continue;
    }
    const c = detectCorrection(t.text);
    if (c && stageCorrection(cfg.mistakesFile, c, sessionId, surface, lastReply, now)) corrections++;
  }
  return { retro, skills, corrections };
}

if (import.meta.main) {
  try {
    const cfg = loopsConfigFromEnv();
    if (cfg) {
      let raw = '';
      try {
        raw = readFileSync(0, 'utf-8');
      } catch {
        /* no stdin */
      }
      let input: HookInput = {};
      try {
        input = raw.trim() ? JSON.parse(raw) : {};
      } catch {
        /* bad stdin */
      }
      const r = processTranscript(cfg, input);
      if (r.retro || r.skills || r.corrections) console.error(`[loops] retro=${r.retro ?? '-'} skills=${r.skills} corrections=${r.corrections}`);
    }
  } catch (err) {
    console.error('[loops] session-end error:', err);
  }
}
