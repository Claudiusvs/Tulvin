# Tulvin Hooks — `packages/hooks/`

Claude Code hooks that run at specific lifecycle events. All hooks exit 0
and never block the agent — warnings are informational only.

Each hook is a standalone Bun script: no runtime dependencies beyond
standard Node.js built-ins and the `@modelcontextprotocol/client` package
(session-to-connectome only, lazily imported).

---

## Available hooks

| File | Event | Purpose |
|------|-------|---------|
| `tool-output-cap.ts` | `PostToolUse` | Cap oversized tool output; spill full payload to disk |
| `session-to-connectome.ts` | `SessionEnd` / `PreCompact` / `PostCompact` / `Stop` | Ingest session transcript into Connectome |
| `detect-editing-request.ts` | `UserPromptSubmit` | Detect text-editing intent; suggest or auto-invoke writing skill |
| `detect-workflow-optimization.ts` | `UserPromptSubmit` | Detect workflow-optimization intent; suggest skill |
| `suggest-research-skill.ts` | `UserPromptSubmit` | Detect multi-source research intent; suggest research skill |
| `proactive-warnings.ts` | `PreToolUse` | Warn before destructive commands, sensitive-dir commits, production cloud ops |

---

## Registration examples

### Minimal `~/.claude/settings.json`

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": ".*",
        "hooks": [
          {
            "type": "command",
            "command": "bun /path/to/packages/hooks/tool-output-cap.ts"
          }
        ]
      }
    ],
    "UserPromptSubmit": [
      {
        "matcher": "",
        "hooks": [
          {
            "type": "command",
            "command": "bun /path/to/packages/hooks/detect-editing-request.ts"
          },
          {
            "type": "command",
            "command": "bun /path/to/packages/hooks/detect-workflow-optimization.ts"
          },
          {
            "type": "command",
            "command": "bun /path/to/packages/hooks/suggest-research-skill.ts"
          }
        ]
      }
    ],
    "PreToolUse": [
      {
        "matcher": ".*",
        "hooks": [
          {
            "type": "command",
            "command": "bun /path/to/packages/hooks/proactive-warnings.ts"
          }
        ]
      }
    ],
    "SessionEnd": [
      {
        "matcher": "",
        "hooks": [
          {
            "type": "command",
            "command": "bun /path/to/packages/hooks/session-to-connectome.ts"
          }
        ]
      }
    ],
    "PreCompact": [
      {
        "matcher": "",
        "hooks": [
          {
            "type": "command",
            "command": "bun /path/to/packages/hooks/session-to-connectome.ts --event-type PreCompact"
          }
        ]
      }
    ],
    "Stop": [
      {
        "matcher": "",
        "hooks": [
          {
            "type": "command",
            "command": "bun /path/to/packages/hooks/session-to-connectome.ts --event-type Stop"
          }
        ]
      }
    ]
  }
}
```

---

## Hook details

### `tool-output-cap.ts`

**Event:** `PostToolUse`

Prevents oversized tool responses from consuming context. When a tool
response exceeds `TOOL_OUTPUT_CAP_CHARS` (default: 200,000 characters),
the full output is written to `TOOL_OUTPUT_SPILL_DIR` and the tool output
is replaced with a 2 KB preview plus the spill file path.

**Environment variables:**

| Variable | Default | Description |
|----------|---------|-------------|
| `TOOL_OUTPUT_CAP_CHARS` | `200000` | Character threshold before spilling |
| `TOOL_OUTPUT_SPILL_DIR` | `~/.tulvin/tool-results` | Directory to write spill files |

**Output contract:** Returns `hookSpecificOutput.updatedToolOutput` per the
Claude Code `PostToolUse` hook spec.

---

### `session-to-connectome.ts`

**Events:** `SessionEnd`, `PreCompact`, `PostCompact`, `Stop`

Reads the session transcript, classifies it by domain (research, academic,
synapse, workflow, development, finding), and writes an `EpisodicEngram`
to Connectome via streamable-HTTP MCP.

Idempotent: a `conversation_ref` derived from `session_id + content_hash`
prevents duplicate writes. Stop mode is gated to every 10 human turns.

**Environment variables:**

| Variable | Required | Description |
|----------|----------|-------------|
| `CONNECTOME_MCP_URL` | Yes | Connectome MCP daemon endpoint |
| `CONNECTOME_MCP_TOKEN` | No | Bearer token for auth |
| `TULVIN_DATA_DIR` | No (default: `~/.tulvin`) | State/log/queue directory |
| `TULVIN_HARNESS_TRANSCRIPTS_DIR` | No | Extra path to look for harness transcripts |

**Domain classification:**

| Domain | Signal |
|--------|--------|
| `research` | Subagent names matching researcher/perplexity patterns |
| `academic` | Subagent names matching academic/reviewer/statistical patterns |
| `synapse` | Keywords: synapse, synapse:apply, proposal.md; also openspec keywords (the OpenSpec method, https://github.com/Fission-AI/OpenSpec) |
| `workflow` | Keywords: workflow-optimizer, automate, streamline |
| `development` | Heavy Bash/Edit/Write + dev keywords (implement, refactor, debug) |
| `finding` | Catch-all for all other sessions |

---

### `detect-editing-request.ts`

**Event:** `UserPromptSubmit`

Detects text-editing intent using a confidence-scoring system (0–1):
- ≥ 0.85: emits `<editing-request-detected>` (auto-invoke suggestion)
- ≥ 0.60: emits `<editing-request-suggestion>` (soft suggestion)
- < 0.60: silent

Classifies into three workflow types: `edit-research-manuscript`,
`polish-existing`, `draft-and-edit`.

No environment variables. No external dependencies.

---

### `detect-workflow-optimization.ts`

**Event:** `UserPromptSubmit`

Scores workflow-optimization signals using keyword matching and phrase
detection. Fires when confidence ≥ 75%.

The confidence score is penalized by ambiguity indicators ("how do I",
"explain", "what is") and boosted by imperative-mood verbs at the start
of the prompt.

No environment variables. No external dependencies.

---

### `suggest-research-skill.ts`

**Event:** `UserPromptSubmit`

Detects research intent via pattern matching. Suppressed when the prompt
names a single-source backend (search my library, use Perplexity, etc.).
When triggered, classifies the query as:

- `academic-first (sequential gated)` — papers/studies mentioned, no current-news signal
- `web-focused` — current/news signal, no academic signal
- `hybrid (academic + current)` — both signals present
- `comprehensive (all backends)` — explicit "comprehensive" / "thorough" language
- `standard research` — none of the above

Outputs `<research-skill-suggestion>…</research-skill-suggestion>`.

No environment variables. No external dependencies.

---

### `proactive-warnings.ts`

**Event:** `PreToolUse`

Applies four rules, emitting `<proactive-warnings>…</proactive-warnings>` XML:

1. **Sensitive-directory commit** — git commit in a path containing
   `.claude`, `private`, `secrets`, `credentials`, `.env`, or `keys`.
2. **Destructive command** — `rm -rf` (outside `/tmp`), `git reset --hard`,
   `git clean -fd`, file truncation, or stdout redirect.
3. **Production cloud command** — AWS/gcloud/az/terraform/kubectl targeting
   `prod` or `production`.
4. **High-churn file** — Edit on a file that has been edited > 10 times
   according to pattern analysis data at `PROACTIVE_WARNINGS_PATTERN_DIR`.

Always exits 0 (never blocks the tool call).

**Environment variables:**

| Variable | Default | Description |
|----------|---------|-------------|
| `PROACTIVE_WARNINGS_PATTERN_DIR` | `~/.tulvin/analysis` | Directory holding `pattern-analysis-*.json` files |

---

## Running tests

Each test file must be run in its own process (Kùzu segfaults when
multiple test files share a process):

```bash
# Run each test file individually
bun test packages/hooks/__tests__/tool-output-cap.test.ts
bun test packages/hooks/__tests__/session-to-connectome.test.ts
bun test packages/hooks/__tests__/detect-editing-request.test.ts
bun test packages/hooks/__tests__/detect-workflow-optimization.test.ts
bun test packages/hooks/__tests__/suggest-research-skill.test.ts
bun test packages/hooks/__tests__/proactive-warnings.test.ts
```

Total: 102 tests across 6 files.
