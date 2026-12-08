#!/usr/bin/env bun

/**
 * tool-output-cap.ts — PostToolUse hook: context-ceiling guard
 *
 * Root-cause of context-compaction thrashing: a single oversized atomic
 * tool_result overflows the context window. Claude Code's compaction algorithm
 * can summarise dialogue turns but CANNOT shrink an atomic tool_result, so it
 * makes zero progress, retries 3× and the SDK circuit-breaks.
 *
 * This hook intercepts every PostToolUse event. If tool_response serialises to
 * more than TOOL_OUTPUT_CAP_CHARS characters (default 200 000 ≈ 50K tokens),
 * it:
 *   1. Writes the FULL serialised payload to a session-scoped tmp file (nothing lost).
 *   2. Returns updatedToolOutput containing:
 *      - A 2KB preview (first ~2000 chars of the serialised payload).
 *      - The absolute path to the full file.
 *      - A one-line instruction so the model knows it can Read the file in chunks.
 *
 * The model retains full access to the data on demand; the context window never
 * absorbs a 200KB blob.
 *
 * Configuration (environment variables):
 *   TOOL_OUTPUT_CAP_CHARS     Max chars before spill to disk (default: 200 000).
 *                             Set to 0 to disable the hook entirely.
 *   TOOL_OUTPUT_SPILL_DIR     Directory for spill files
 *                             (default: ~/.tulvin/tool-results).
 *
 * Registration (settings.json):
 *   "PostToolUse": [{ "matcher": "*", "hooks": [
 *     { "type": "command",
 *       "command": "bun /path/to/packages/hooks/tool-output-cap.ts" }
 *   ]}]
 *
 * Output contract (SyncHookJSONOutput → PostToolUseHookSpecificOutput):
 *   { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: '<capped string>' } }
 *   The `hookSpecificOutput` wrapper is mandatory — the SDK ignores unwrapped output.
 *
 * If the result is under the cap, the hook emits no output and exits 0 so the
 * original tool_response reaches the model unchanged.
 *
 * Safety:
 *   - Never throws — a broken hook must never block a Claude Code turn.
 *   - process.exit(0) on every path so the hook subprocess terminates cleanly.
 *   - Does NOT use process.exit(1) / non-zero exits (that would surface as a
 *     hook error and interrupt the turn).
 */

import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

// ── Constants ─────────────────────────────────────────────────────────────────

/** Default cap: 200 000 chars ≈ 50K tokens. Env-overridable. */
const DEFAULT_CAP_CHARS = 200_000;

/** Preview length shown in-context. ~2KB — readable, not overwhelming. */
const PREVIEW_CHARS = 2_000;

// ── Helper: resolve the per-session spill dir ──────────────────────────────────

function resolveSpillDir(sessionId: string): string {
  const base = process.env.TOOL_OUTPUT_SPILL_DIR
    || join(homedir(), '.tulvin', 'tool-results');
  const dir = join(base, sessionId.slice(0, 16).replace(/[^a-zA-Z0-9_-]/g, '_'));
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  return dir;
}

// ── Main ───────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  try {
    const capChars = (() => {
      const envVal = process.env.TOOL_OUTPUT_CAP_CHARS;
      if (!envVal) return DEFAULT_CAP_CHARS;
      const parsed = parseInt(envVal, 10);
      return Number.isFinite(parsed) ? parsed : DEFAULT_CAP_CHARS;
    })();

    if (capChars === 0) {
      process.exit(0);
    }

    const stdinData = await Bun.stdin.text();
    if (!stdinData || stdinData.trim() === '') {
      process.exit(0);
    }

    const hookInput = JSON.parse(stdinData) as {
      hook_event_name?: string;
      session_id?: string;
      tool_name?: string;
      tool_use_id?: string;
      tool_response?: unknown;
    };

    if (hookInput.hook_event_name !== 'PostToolUse') {
      process.exit(0);
    }

    const toolResponse = hookInput.tool_response;
    if (toolResponse === undefined || toolResponse === null) {
      process.exit(0);
    }

    const serialised = typeof toolResponse === 'string'
      ? toolResponse
      : JSON.stringify(toolResponse);

    if (serialised.length <= capChars) {
      process.exit(0);
    }

    // ── Overflow path ────────────────────────────────────────────────────────

    const sessionId = hookInput.session_id || 'unknown-session';
    const toolName  = hookInput.tool_name   || 'unknown-tool';
    const toolUseId = hookInput.tool_use_id || `tu-${Date.now()}`;

    const spillDir  = resolveSpillDir(sessionId);
    const fileName  = `${toolName}_${toolUseId.slice(0, 12)}.txt`;
    const spillPath = join(spillDir, fileName);

    writeFileSync(spillPath, serialised, { encoding: 'utf8', mode: 0o600 });

    const sizeKB  = Math.round(serialised.length / 1024);
    const preview = serialised.slice(0, PREVIEW_CHARS);

    const replacementText =
      `Output too large (${sizeKB}KB). Full output saved to: ${spillPath}\n` +
      `Preview (first ${PREVIEW_CHARS} chars):\n\n` +
      `<persisted-output>\n${preview}\n</persisted-output>\n\n` +
      `To read the full output: use the Read tool with file_path="${spillPath}". ` +
      `For very large files, pass offset and limit to read in chunks.`;

    // CRITICAL: the SDK parses subprocess stdout as SyncHookJSONOutput and only
    // reads the hook-specific fields from a `hookSpecificOutput` wrapper.
    // An unwrapped { hookEventName, updatedToolOutput } is silently ignored.
    const hookOutput = {
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        updatedToolOutput: replacementText,
      },
    };

    process.stdout.write(JSON.stringify(hookOutput) + '\n');

    process.stderr.write(
      `[tool-output-cap] ${toolName}(${toolUseId.slice(0, 8)}) ` +
      `${sizeKB}KB > ${Math.round(capChars / 1024)}KB cap — spilled to ${spillPath}\n`
    );

  } catch (err) {
    process.stderr.write(`[tool-output-cap] ERROR (suppressed): ${err}\n`);
  }

  process.exit(0);
}

await main();
