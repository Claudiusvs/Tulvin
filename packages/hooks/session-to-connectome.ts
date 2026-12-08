#!/usr/bin/env bun
/**
 * session-to-connectome.ts — SessionEnd / PreCompact / PostCompact / Stop hook
 *
 * Reads the session transcript when a Claude Code session ends (or compacts),
 * detects the artifact type by agent subtype or tool pattern, and writes an
 * EpisodicEngram to the Connectome daemon via `connectome_episodic_add`.
 *
 * This consolidates all domain-specific ingest hooks into ONE, eliminating
 * race conditions at SessionEnd.
 *
 * Usage: bun session-to-connectome.ts [--event-type SessionEnd|PreCompact|PostCompact|Stop]
 *
 * Configuration (environment variables):
 *   CONNECTOME_MCP_URL       Required. Connectome MCP daemon URL.
 *   CONNECTOME_MCP_TOKEN     Optional. Bearer token for Connectome auth.
 *   TULVIN_DATA_DIR          State/log directory (default: ~/.tulvin).
 *   TULVIN_HARNESS_TRANSCRIPTS_DIR
 *                            Optional extra path to look for transcripts
 *                            (harness-specific layout; defaults to none).
 *
 * Registration (settings.json):
 *   "SessionEnd": [{ "matcher": "", "hooks": [
 *     { "type": "command",
 *       "command": "bun /path/to/packages/hooks/session-to-connectome.ts" }
 *   ]}]
 *   For PreCompact/Stop modes, add with --event-type flag:
 *   "PreCompact": [{ "hooks": [
 *     { "command": "bun /path/to/packages/hooks/session-to-connectome.ts --event-type PreCompact" }
 *   ]}]
 *
 * Artifacts captured:
 *   research    — sessions that called researcher-type subagents
 *   academic    — sessions that called academic/reviewer subagents
 *   openspec    — sessions mentioning openspec/proposal keywords
 *   workflow    — sessions mentioning workflow-optimizer patterns
 *   development — sessions with heavy Bash/Edit/Write tool use + dev keywords
 *   finding     — catch-all for all other sessions
 *
 * Idempotency: each episodic write carries a unique `conversation_ref` derived
 * from session_id + artifact hash; re-runs at the same SessionEnd do not
 * duplicate engrams.
 *
 * Stop mode: fires every 10 human turns (gated to avoid too-frequent writes).
 * Post-compact mode: writes a compact marker + skips if PreCompact already ran.
 */

import { existsSync, readFileSync, mkdirSync, writeFileSync, readdirSync, unlinkSync, renameSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import { createHash } from 'crypto';

// ─── Configuration ─────────────────────────────────────────────────────────

const DATA_DIR  = process.env.TULVIN_DATA_DIR ?? join(homedir(), '.tulvin');
const LOG_DIR   = join(DATA_DIR, 'connectome-ingest-logs');
const QUEUE_DIR = join(DATA_DIR, 'connectome-ingest-queue');
const DEDUP_CACHE            = join(QUEUE_DIR, 'dedup-cache.json');
const STOP_CHECKPOINT_STATE  = join(QUEUE_DIR, 'stop-checkpoint-state.json');

/** Minimum content length to bother writing an engram. */
const MIN_CONTENT_LEN = 80;

// ─── Types ─────────────────────────────────────────────────────────────────

interface HookPayload {
  session_id?: string;
  payload?: {
    session_id?: string;
    transcript_path?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

interface TranscriptEntry {
  type?: string;
  message?: {
    content?: Array<{ type?: string; name?: string; text?: string; input?: Record<string, unknown> }> | string;
    role?: string;
  };
  payload?: {
    tool_name?: string;
    tool_input?: {
      subagent_type?: string;
      prompt?: string;
      description?: string;
      [key: string]: unknown;
    };
    tool_response?: {
      content?: Array<{ type?: string; text?: string }>;
    };
  };
  hook_event_type?: string;
  session_id?: string;
}

interface SessionArtifact {
  domain: 'research' | 'academic' | 'openspec' | 'workflow' | 'development' | 'finding';
  description: string;
  tags: string[];
  source_ref: string;
}

interface PendingQueueEntry {
  queuedAt: string;
  sessionId: string;
  description: string;
  domain: string;
  tags: string[];
  conversationRef: string;
  attempts: number;
}

interface StopCheckpointState {
  sessionId: string;
  lastCheckpointTurnCount: number;
  lastCheckpointAt: string;
}

// ─── projectKey helper (exported for tests) ───────────────────────────────

/**
 * Convert a cwd path to the Claude Code project-dir key.
 * Replaces ALL non-safe characters (including dots) with dashes.
 * Does NOT strip the leading dash — this matches Claude Code's real naming.
 *
 * Example:
 *   '/home/user/my.project/sub'
 *   → '-home-user-my-project-sub'
 */
export function cwdToProjectKey(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9_-]/g, '-');
}

// ─── Logging ───────────────────────────────────────────────────────────────

function log(msg: string, sessionId: string): void {
  try {
    if (!existsSync(LOG_DIR)) mkdirSync(LOG_DIR, { recursive: true });
    const entry = `${new Date().toISOString()} [${sessionId.slice(0, 8)}] ${msg}\n`;
    const date = new Date().toISOString().slice(0, 10);
    const logFile = join(LOG_DIR, `connectome-ingest-${date}.log`);
    writeFileSync(logFile, entry, { flag: 'a' });
    console.error(msg);
  } catch {
    // silent
  }
}

// ─── Dedup cache ───────────────────────────────────────────────────────────

function readDedupCache(): Set<string> {
  try {
    if (!existsSync(DEDUP_CACHE)) return new Set();
    const data = JSON.parse(readFileSync(DEDUP_CACHE, 'utf-8'));
    if (Array.isArray(data)) return new Set(data as string[]);
    return new Set();
  } catch {
    return new Set();
  }
}

function appendDedupCache(conversationRef: string): void {
  try {
    if (!existsSync(QUEUE_DIR)) mkdirSync(QUEUE_DIR, { recursive: true });
    const cache = readDedupCache();
    cache.add(conversationRef);
    writeFileSync(DEDUP_CACHE, JSON.stringify([...cache], null, 2));
  } catch {
    // silent — dedup failure is non-fatal
  }
}

function isDedupCached(conversationRef: string): boolean {
  return readDedupCache().has(conversationRef);
}

// ─── Queue management ──────────────────────────────────────────────────────

function queuePending(
  sessionId: string,
  description: string,
  domain: string,
  tags: string[],
  conversationRef: string,
  logFn: (msg: string) => void,
): void {
  try {
    if (!existsSync(QUEUE_DIR)) mkdirSync(QUEUE_DIR, { recursive: true });
    const entry: PendingQueueEntry = {
      queuedAt: new Date().toISOString(),
      sessionId, description, domain, tags, conversationRef, attempts: 0,
    };
    const filename = `pending-${sessionId.slice(0, 8)}-${Date.now()}.json`;
    writeFileSync(join(QUEUE_DIR, filename), JSON.stringify(entry, null, 2));
    logFn(`Queued pending ingest: ${filename}`);
  } catch (err) {
    logFn(`Failed to queue pending ingest: ${(err as Error).message}`);
  }
}

async function drainQueue(logFn: (msg: string) => void): Promise<void> {
  try {
    if (!existsSync(QUEUE_DIR)) return;
    const files = readdirSync(QUEUE_DIR).filter(f => f.startsWith('pending-') && f.endsWith('.json'));
    if (files.length === 0) return;
    logFn(`Draining ${files.length} queued item(s)...`);
    for (const file of files) {
      const filePath = join(QUEUE_DIR, file);
      let entry: PendingQueueEntry;
      try {
        entry = JSON.parse(readFileSync(filePath, 'utf-8')) as PendingQueueEntry;
      } catch {
        continue;
      }
      if (isDedupCached(entry.conversationRef)) {
        unlinkSync(filePath);
        continue;
      }
      const ok = await writeConnectomeEpisodic(
        entry.description, entry.domain, entry.sessionId, entry.tags, logFn, entry.conversationRef,
      );
      if (ok) {
        appendDedupCache(entry.conversationRef);
        unlinkSync(filePath);
        logFn(`Drained queued ingest: ${file}`);
      } else {
        entry.attempts = (entry.attempts ?? 0) + 1;
        if (entry.attempts >= 3) {
          const failedPath = filePath.replace('.json', '.failed');
          renameSync(filePath, failedPath);
          logFn(`Queue item exceeded max attempts, marked failed: ${file}`);
        } else {
          writeFileSync(filePath, JSON.stringify(entry, null, 2));
        }
      }
    }
  } catch (err) {
    logFn(`Queue drain error: ${(err as Error).message}`);
  }
}

// ─── Stop checkpoint gating ────────────────────────────────────────────────

function countHumanTurns(entries: TranscriptEntry[]): number {
  return entries.filter(e => e.message?.role === 'user' || e.type === 'user').length;
}

function readStopCheckpointState(): StopCheckpointState | null {
  try {
    if (!existsSync(STOP_CHECKPOINT_STATE)) return null;
    return JSON.parse(readFileSync(STOP_CHECKPOINT_STATE, 'utf-8')) as StopCheckpointState;
  } catch {
    return null;
  }
}

function writeStopCheckpointState(state: StopCheckpointState): void {
  try {
    if (!existsSync(QUEUE_DIR)) mkdirSync(QUEUE_DIR, { recursive: true });
    writeFileSync(STOP_CHECKPOINT_STATE, JSON.stringify(state, null, 2));
  } catch {
    // silent
  }
}

// ─── Transcript parsing ────────────────────────────────────────────────────

function resolveTranscriptPath(sessionId: string, transcriptPath?: string): string | null {
  // 1. Explicit path from the hook payload (some harnesses pass this directly).
  if (transcriptPath && existsSync(transcriptPath)) return transcriptPath;

  // 2. Optional harness-specific transcript directory (e.g. a custom harness
  //    that writes per-session JSONL files). Configure via
  //    TULVIN_HARNESS_TRANSCRIPTS_DIR.
  const harnessDir = process.env.TULVIN_HARNESS_TRANSCRIPTS_DIR;
  if (harnessDir) {
    for (const name of [`${sessionId}.jsonl`, `${sessionId}.json`]) {
      const p = join(harnessDir, name);
      if (existsSync(p)) return p;
    }
  }

  // 3. Claude Code project layout: ~/.claude/projects/<key>/<session>.jsonl.
  //    Uses cwdToProjectKey which replaces ALL non-safe chars (incl. dots)
  //    with dashes — matching Claude Code's real project dir naming.
  const cwd = process.cwd();
  const projectKey = cwdToProjectKey(cwd);
  const ccPath = join(homedir(), '.claude', 'projects', projectKey, `${sessionId}.jsonl`);
  if (existsSync(ccPath)) return ccPath;

  return null;
}

/**
 * Normalize a flat `{role, text, ts}` transcript entry (emitted by some custom
 * harnesses) into the Claude Code–shaped TranscriptEntry format. CC-native
 * entries pass through unchanged.
 */
export function normalizeEntry(raw: unknown): TranscriptEntry {
  if (!raw || typeof raw !== 'object') return raw as TranscriptEntry;
  const r = raw as Record<string, unknown>;
  const isFlat =
    typeof r.role === 'string' &&
    typeof r.text === 'string' &&
    r.type === undefined &&
    r.message === undefined;
  if (!isFlat) return raw as TranscriptEntry;
  const role = r.role === 'user' ? 'user' : 'assistant';
  return {
    type: role,
    message: { role, content: [{ type: 'text', text: String(r.text ?? '') }] },
  };
}

function readTranscript(path: string): TranscriptEntry[] {
  try {
    const raw = readFileSync(path, 'utf-8');
    return raw.split('\n')
      .filter(l => l.trim())
      .map(l => { try { return normalizeEntry(JSON.parse(l)); } catch { return null; } })
      .filter((e): e is TranscriptEntry => e !== null);
  } catch {
    return [];
  }
}

// ─── Domain detection ──────────────────────────────────────────────────────

const RESEARCH_AGENT_PATTERNS = ['researcher', 'research-pipeline', 'semantic-scholar', 'perplexity', 'gemini-research'];
const ACADEMIC_AGENT_PATTERNS = ['academic', 'reviewer', 'statistical', 'quantitative', 'manuscript'];
const WORKFLOW_KEYWORDS       = ['workflow-optimizer', 'workflow optimization', 'automate', 'streamline', 'pattern-analysis'];
const OPENSPEC_KEYWORDS       = ['openspec', 'proposal.md', 'tasks.md', '/openspec:', 'openspec:apply', 'openspec:proposal'];
const DEV_KEYWORDS            = ['implement', 'refactor', 'fix', 'debug', 'deploy', 'build'];

function matchesAny(text: string, patterns: string[]): boolean {
  const lower = text.toLowerCase();
  return patterns.some(p => lower.includes(p));
}

function firstBlock(e: TranscriptEntry): {
  type?: string; name?: string; text?: string; input?: Record<string, unknown>;
} | undefined {
  const c = e.message?.content;
  return Array.isArray(c) ? c[0] : undefined;
}

function detectDomain(entries: TranscriptEntry[], sessionText: string): {
  domain: SessionArtifact['domain'];
  dominantContent: string;
} {
  const tools = entries.flatMap(e => {
    const n = firstBlock(e)?.name ?? e.payload?.tool_name ?? '';
    return n ? [n] : [];
  });
  const toolCounts: Record<string, number> = {};
  tools.forEach(t => { toolCounts[t] = (toolCounts[t] ?? 0) + 1; });

  const agentCalls = entries.filter(e =>
    (e.payload?.tool_name ?? firstBlock(e)?.name) === 'Task'
  );
  const agentTypes = agentCalls.map(e =>
    e.payload?.tool_input?.subagent_type ?? ''
  ).filter(Boolean);

  if (agentTypes.some(t => matchesAny(t, RESEARCH_AGENT_PATTERNS))) {
    const researchEntries = agentCalls.filter(e =>
      matchesAny(e.payload?.tool_input?.subagent_type ?? '', RESEARCH_AGENT_PATTERNS)
    );
    return { domain: 'research', dominantContent: buildResearchSummary(researchEntries) };
  }

  if (agentTypes.some(t => matchesAny(t, ACADEMIC_AGENT_PATTERNS))) {
    const academicEntries = agentCalls.filter(e =>
      matchesAny(e.payload?.tool_input?.subagent_type ?? '', ACADEMIC_AGENT_PATTERNS)
    );
    return { domain: 'academic', dominantContent: buildAcademicSummary(academicEntries) };
  }

  if (matchesAny(sessionText, OPENSPEC_KEYWORDS)) {
    return { domain: 'openspec', dominantContent: buildOpenSpecSummary(sessionText) };
  }

  if (matchesAny(sessionText, WORKFLOW_KEYWORDS)) {
    return { domain: 'workflow', dominantContent: buildWorkflowSummary(sessionText) };
  }

  const devToolCount = (toolCounts['Bash'] ?? 0) + (toolCounts['Edit'] ?? 0) + (toolCounts['Write'] ?? 0);
  if (devToolCount > 4 && matchesAny(sessionText, DEV_KEYWORDS)) {
    return { domain: 'development', dominantContent: buildDevSummary(entries, sessionText) };
  }

  return { domain: 'finding', dominantContent: sessionText.slice(0, 1200) };
}

// ─── Content builders ─────────────────────────────────────────────────────

function extractAgentText(entries: TranscriptEntry[]): string[] {
  return entries
    .map(e => {
      const content = e.payload?.tool_response?.content ?? [];
      return content.map(c => c.text ?? '').join('\n');
    })
    .filter(t => t.length > MIN_CONTENT_LEN);
}

function buildResearchSummary(entries: TranscriptEntry[]): string {
  const prompts = entries.map(e => e.payload?.tool_input?.prompt ?? '').filter(Boolean);
  const texts = extractAgentText(entries);
  return `Research session. Queries: ${prompts.slice(0, 3).join('; ') || 'N/A'}.\n\n${texts[0]?.slice(0, 600) ?? ''}`;
}

function buildAcademicSummary(entries: TranscriptEntry[]): string {
  const tasks = entries.map(e => e.payload?.tool_input?.prompt ?? '').filter(Boolean);
  const texts = extractAgentText(entries);
  return `Academic work. Tasks: ${tasks.slice(0, 3).join('; ') || 'N/A'}.\n\n${texts[0]?.slice(0, 600) ?? ''}`;
}

function buildOpenSpecSummary(sessionText: string): string {
  const changeIds = [...sessionText.matchAll(/\d{4}-\d{2}-\d{2}-\d{3}-[a-z0-9-]+/g)].map(m => m[0]);
  const changeList = [...new Set(changeIds)].slice(0, 5).join(', ');
  return `OpenSpec session. Changes: ${changeList || 'see transcript'}.\n${sessionText.slice(0, 500)}`;
}

function buildWorkflowSummary(sessionText: string): string {
  return `Workflow optimization session.\n${sessionText.slice(0, 800)}`;
}

function buildDevSummary(entries: TranscriptEntry[], sessionText: string): string {
  const editedFiles = entries
    .filter(e => ['Edit', 'Write'].includes(e.payload?.tool_name ?? firstBlock(e)?.name ?? ''))
    .map(e => String(e.payload?.tool_input?.file_path ?? firstBlock(e)?.input?.file_path ?? ''))
    .filter(Boolean);
  const uniqueFiles = [...new Set(editedFiles)].slice(0, 8);
  return `Development session. Files changed: ${uniqueFiles.join(', ') || 'see transcript'}.\n${sessionText.slice(0, 400)}`;
}

// ─── Session text extraction ──────────────────────────────────────────────

function buildSessionText(entries: TranscriptEntry[]): string {
  return entries
    .flatMap(e => {
      const parts: string[] = [];
      type Block = { type?: string; name?: string; text?: string; input?: Record<string, unknown> };
      const rawContent = e.message?.content;
      const contentBlocks: Block[] = Array.isArray(rawContent)
        ? rawContent
        : typeof rawContent === 'string'
          ? [{ type: 'text', text: rawContent }]
          : [];
      contentBlocks.forEach((b: Block) => {
        if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
        if (b.input && typeof b.input === 'object') {
          const inp = b.input as Record<string, unknown>;
          if (typeof inp.prompt === 'string') parts.push(inp.prompt);
          if (typeof inp.description === 'string') parts.push(inp.description);
          if (typeof inp.command === 'string') parts.push(inp.command);
        }
      });
      return parts;
    })
    .join('\n')
    .slice(0, 8000);
}

// ─── Connectome ingestion via authenticated MCP tools/call ────────────────

/**
 * Write an Episodic Engram by calling the Connectome daemon's
 * `connectome_episodic_add` tool over streamable-HTTP MCP.
 *
 * Uses `basic: true` (cheap-write, no embedding at hook time) so the call
 * does not block on CPU-bound embedding; a nightly soak / backfill embeds it.
 *
 * Returns true on a successful write, false otherwise (never throws).
 */
async function writeConnectomeEpisodic(
  description: string,
  domain: string,
  sessionId: string,
  tags: string[],
  logFn: (msg: string) => void,
  overrideConversationRef?: string,
): Promise<boolean> {
  const url   = process.env.CONNECTOME_MCP_URL;
  const token = process.env.CONNECTOME_MCP_TOKEN;
  if (!url) {
    logFn('CONNECTOME_MCP_URL not set — skipping Connectome write');
    return false;
  }

  const artifactHash    = createHash('md5').update(description.slice(0, 200)).digest('hex').slice(0, 8);
  const conversationRef = overrideConversationRef ?? `session:${sessionId.slice(0, 8)}-${artifactHash}`;

  let Client: typeof import('@modelcontextprotocol/sdk/client/index.js').Client;
  let StreamableHTTPClientTransport: typeof import('@modelcontextprotocol/sdk/client/streamableHttp.js').StreamableHTTPClientTransport;
  try {
    ({ Client } = await import('@modelcontextprotocol/sdk/client/index.js'));
    ({ StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js'));
  } catch (err) {
    logFn(`MCP SDK unavailable — skipping Connectome write: ${(err as Error).message}`);
    return false;
  }

  const authedFetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const headers = new Headers(init?.headers);
    if (token) headers.set('authorization', `Bearer ${token}`);
    return fetch(input as RequestInfo, { ...(init ?? {}), headers, signal: AbortSignal.timeout(30_000) });
  }) as unknown as typeof fetch;

  const transport = new StreamableHTTPClientTransport(new URL(url), {
    fetch: authedFetch as unknown as typeof fetch,
  });
  const client = new Client({ name: 'session-to-connectome', version: '1.0.0' });

  try {
    await client.connect(transport);
    await client.callTool({
      name: 'connectome_episodic_add',
      arguments: {
        description: description.slice(0, 2000),
        source: `session-end:${domain}`,
        conversation_ref: conversationRef,
        recollection_mode: 'remember',
        source_provenance: {
          kind: 'agent',
          ref: `tulvin:session:${sessionId.slice(0, 8)}`,
          time: Math.floor(Date.now() / 1000),
          method: 'session-to-connectome',
        },
        base: {
          tags: [`domain:${domain}`, 'auto-ingested', 'session-end', ...tags],
          namespace: 'sessions',
          priority: 'normal',
        },
        basic: true,
      },
    });
    return true;
  } catch (err) {
    logFn(`Connectome MCP write failed: ${(err as Error).message}`);
    return false;
  } finally {
    try { await client.close(); } catch { /* ignore */ }
    try { await transport.close(); } catch { /* ignore */ }
  }
}

// ─── Core ingest logic ────────────────────────────────────────────────────

async function runIngest(
  sessionId: string,
  transcriptPath: string | undefined,
  extraTags: string[],
  logFn: (msg: string) => void,
): Promise<void> {
  const resolved = resolveTranscriptPath(sessionId, transcriptPath);
  if (!resolved) {
    logFn(`No transcript found for session ${sessionId} — skipping Connectome ingest`);
    return;
  }

  const entries = readTranscript(resolved);
  if (entries.length < 3) {
    logFn(`Transcript too short (${entries.length} entries) — skipping`);
    return;
  }

  const sessionText = buildSessionText(entries);
  const { domain, dominantContent } = detectDomain(entries, sessionText);

  if (!dominantContent || dominantContent.trim().length < MIN_CONTENT_LEN) {
    logFn(`No substantive content detected (domain=${domain}) — skipping`);
    return;
  }

  const domainTags: Record<typeof domain, string[]> = {
    research:    ['research', 'knowledge'],
    academic:    ['academic', 'literature'],
    openspec:    ['openspec', 'infra'],
    workflow:    ['workflow', 'automation'],
    development: ['development', 'code'],
    finding:     ['finding'],
  };

  const allTags = [...domainTags[domain], ...extraTags];

  const artifactHash    = createHash('md5').update(dominantContent.slice(0, 200)).digest('hex').slice(0, 8);
  const conversationRef = `session:${sessionId.slice(0, 8)}-${artifactHash}`;

  if (isDedupCached(conversationRef)) {
    logFn(`Already ingested (dedup cache hit): ${conversationRef} — skipping`);
    return;
  }

  const ok = await writeConnectomeEpisodic(
    dominantContent, domain, sessionId, allTags, logFn, conversationRef,
  );

  if (ok) {
    appendDedupCache(conversationRef);
    logFn(`Wrote connectome_episodic_add (basic): domain=${domain}, session=${sessionId.slice(0, 8)}`);
  } else {
    logFn(`Connectome write did NOT persist: domain=${domain}, session=${sessionId.slice(0, 8)}`);
    queuePending(sessionId, dominantContent, domain, allTags, conversationRef, logFn);
  }
}

// ─── Main ──────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  let sessionId = 'unknown-session';
  let transcriptPath: string | undefined;

  const eventTypeIdx = process.argv.indexOf('--event-type');
  const eventType = eventTypeIdx >= 0 ? process.argv[eventTypeIdx + 1] ?? 'SessionEnd' : 'SessionEnd';

  try {
    const raw = await Bun.stdin.text();
    if (!raw || !raw.trim()) process.exit(0);

    const payload = JSON.parse(raw) as HookPayload;
    sessionId = payload.session_id ?? payload.payload?.session_id ?? 'unknown-session';
    transcriptPath = payload.payload?.transcript_path as string | undefined;

    const logFn = (m: string) => log(m, sessionId);

    await drainQueue(logFn);

    if (eventType === 'Stop') {
      const resolved = resolveTranscriptPath(sessionId, transcriptPath);
      if (!resolved) {
        log(`Stop hook: No transcript found for session ${sessionId} — skipping`, sessionId);
        process.exit(0);
      }
      const entries = readTranscript(resolved);
      const currentTurnCount = countHumanTurns(entries);
      const state = readStopCheckpointState();
      const lastCount = (state?.sessionId === sessionId) ? (state.lastCheckpointTurnCount ?? 0) : 0;
      if (currentTurnCount - lastCount < 10) {
        logFn(`Stop hook: only ${currentTurnCount - lastCount} new turns since checkpoint — skipping`);
        process.exit(0);
      }
      writeStopCheckpointState({
        sessionId,
        lastCheckpointTurnCount: currentTurnCount,
        lastCheckpointAt: new Date().toISOString(),
      });
      await runIngest(sessionId, transcriptPath, ['stop-hook'], logFn);

    } else if (eventType === 'PreCompact') {
      await runIngest(sessionId, transcriptPath, ['precompact'], logFn);

    } else if (eventType === 'PostCompact') {
      const compactRef = `session:${sessionId.slice(0, 8)}-compact`;
      if (isDedupCached(compactRef)) {
        logFn(`PostCompact: already recorded compact marker for ${sessionId.slice(0, 8)} — skipping`);
        process.exit(0);
      }
      const resolved = resolveTranscriptPath(sessionId, transcriptPath);
      if (resolved) {
        const cache = readDedupCache();
        const precompactRef = `session:${sessionId.slice(0, 8)}-`;
        const precompactAlreadyRan = [...cache].some(ref => ref.startsWith(precompactRef) && !ref.endsWith('-compact'));
        if (precompactAlreadyRan) {
          logFn(`PostCompact: PreCompact already ingested for ${sessionId.slice(0, 8)} — compact marker only`);
        }
        const markerDesc = `Session compacted. Context window was reset. Session: ${sessionId.slice(0, 8)}.`;
        const ok = await writeConnectomeEpisodic(markerDesc, 'finding', sessionId, ['postcompact', 'compact-marker'], logFn, compactRef);
        if (ok) {
          appendDedupCache(compactRef);
          logFn(`PostCompact: wrote compact marker for ${sessionId.slice(0, 8)}`);
        } else {
          queuePending(sessionId, markerDesc, 'finding', ['postcompact', 'compact-marker'], compactRef, logFn);
        }
      } else {
        logFn(`PostCompact: No transcript found for session ${sessionId} — skipping`);
      }

    } else {
      // Default: SessionEnd
      await runIngest(sessionId, transcriptPath, [], logFn);
    }

  } catch (err) {
    log(`Error: ${err}`, sessionId);
  }

  process.exit(0);
}

// Guard: only run main() when executed directly, not when imported by tests.
if (import.meta.main) {
  await main();
}
