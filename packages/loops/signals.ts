/**
 * signals.ts — read what a Claude Code session did, for the self-improvement loops.
 *
 * The loops (retros → skill-autogen, the skill-use log → skill-scoring,
 * the mistakes ledger → mistake-escalation) need two signals from each session:
 *   1. the ordered tool calls, with whether each one failed, and
 *   2. the skills that were invoked, with their outcome.
 *
 * Both come from the session transcript: the JSONL file Claude Code names in the
 * hook payload's `transcript_path`. Each line is one event. Assistant events
 * carry `tool_use` blocks ({ id, name, input }); the next user event carries the
 * matching `tool_result` blocks ({ tool_use_id, is_error, content }).
 *
 * This module is the one place that knows where the transcript is and how
 * to read it. In the Claude apps, where there is no local transcript, the
 * connector's hook_tool_event tool receives the same signals one call at a time.
 */

import { existsSync, readFileSync } from 'fs';
/** The fields of a Claude Code hook payload this module reads. */
export interface HookInput {
  session_id?: string;
  transcript_path?: string;
  payload?: { session_id?: string; transcript_path?: string; [key: string]: unknown };
  [key: string]: unknown;
}

export interface ToolCall {
  id: string;
  name: string;
  /** For the Skill tool: the skill's name. */
  skill?: string;
  /** True when the tool_result came back with is_error. */
  failed: boolean;
  /** Short error text when failed. */
  error?: string;
  /** Event timestamp, when the transcript has one. */
  timestamp?: string;
}

/** Transcript path from the hook payload: top-level first, then the wrapped shape. */
export function transcriptPathFrom(input: HookInput): string | undefined {
  const p = input.transcript_path ?? input.payload?.transcript_path;
  return typeof p === 'string' && p.trim() !== '' ? p : undefined;
}

/** Session id from the hook payload, or from the transcript file name. */
export function sessionIdFrom(input: HookInput, transcriptPath?: string): string | undefined {
  const id = input.session_id ?? input.payload?.session_id;
  if (typeof id === 'string' && id.trim() !== '') return id;
  const m = transcriptPath?.match(/([A-Za-z0-9-]{8,})\.jsonl$/);
  return m?.[1];
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : ''))
      .join(' ');
  }
  return '';
}

/** Parse transcript JSONL text into ordered tool calls. Never throws. */
export function parseToolCalls(jsonl: string): ToolCall[] {
  const calls: ToolCall[] = [];
  const byId = new Map<string, ToolCall>();

  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    const content = ev?.message?.content;
    if (!Array.isArray(content)) continue;

    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'tool_use' && typeof block.name === 'string') {
        const call: ToolCall = {
          id: typeof block.id === 'string' ? block.id : `call-${calls.length}`,
          name: block.name,
          failed: false,
          timestamp: typeof ev.timestamp === 'string' ? ev.timestamp : undefined,
        };
        if (block.name === 'Skill') {
          const s = block.input?.skill ?? block.input?.command ?? block.input?.name;
          if (typeof s === 'string' && s.trim() !== '') call.skill = s.trim().replace(/^\//, '');
        }
        calls.push(call);
        byId.set(call.id, call);
      } else if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        const call = byId.get(block.tool_use_id);
        if (call && block.is_error === true) {
          call.failed = true;
          const text = resultText(block.content).replace(/\s+/g, ' ').trim();
          if (text) call.error = text.slice(0, 160);
        }
      }
    }
  }
  return calls;
}

/** Read and parse a transcript file. Missing or unreadable → []. */
export function readToolCalls(transcriptPath: string | undefined): ToolCall[] {
  if (!transcriptPath || !existsSync(transcriptPath)) return [];
  try {
    return parseToolCalls(readFileSync(transcriptPath, 'utf-8'));
  } catch {
    return [];
  }
}

/** The Skill-tool calls only, in order. */
export function skillCalls(calls: ToolCall[]): ToolCall[] {
  return calls.filter((c) => c.name === 'Skill' && c.skill);
}
