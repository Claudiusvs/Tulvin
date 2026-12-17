# Self-improvement loops

Tulvin watches how you work with it and turns what it sees into proposals you
approve. Nothing changes on its own: every new skill, every repair and every
new rule waits for your yes.

All of it is off until you set `TULVIN_LOOPS_DIR`. It is plain files in that
folder, so you can read, edit or delete any of it.

## What it collects

| Signal | From Claude Code | From the Claude apps (connector) |
|---|---|---|
| Skill use, success or failure | `SessionEnd` hook reads the transcript | Plugin `PostToolUse` / `PostToolUseFailure` hooks call `hook_tool_event` |
| Retrospective every 15 tool calls (which tools, repeated sequences) | same hook | `hook_tool_event` counts the calls per conversation |
| Corrections ("no, that's wrong", "I said…") with your assistant's last reply | same hook | `hook_context` (prompt) and `hook_capture` (last reply) |

Retrospectives go to `retros/`, skill use to `skill-use.jsonl`, corrections to
`mistakes.md`. Each line or section names its surface (`claude-code`,
`connector:claude`, …). The Claude Code hook is
`bun packages/loops/session-end.ts` on `SessionEnd`; the plugin's
`hooks/hooks.json` already carries the app hooks. The connector tool needs the
`memory:write` scope and only writes for the server's owner.

## What it does with it

The autonomous harness (`packages/harness/serve.ts`) runs these when
`TULVIN_LOOPS_DIR` is set:

| Job | When | Writes |
|---|---|---|
| `loops-skill-scoring` | daily 04:00 | `skill-scores.md` (score over the last 20 uses); a repair proposal in `skill-repairs/` when a skill with 5+ uses scores below 60 |
| `loops-mistake-escalation` | daily 04:15 | `watched-mistakes.md` (a mistake seen 2–4 times); a rule proposal in `skill-proposals/` at 5 |
| `loops-skill-autogen` | daily 04:30 | a new-skill proposal when the same three-tool sequence shows up in 5 retrospectives |
| `loops-consolidate-weekly` | Sunday 05:00 | a section in `improvement-timeline.md` summarizing the week; uses `HARNESS_LLM_COMMAND` (else `HARNESS_INBOX_COMMAND`), with a plain summary when neither works |
| `loops-mirror` | Sunday 05:30 | `as-seen-by-system.md`: your Soma next to what the system observed |
| `loops-report` | Sunday 06:00 | `reports/YYYY-MM-DD.md`: what needs your decision, and which loops got no input |

Proposals carry `status: pending`. Change it to `approved` or `rejected`;
the weekly report lists the ones still waiting.

## Configuration

| Variable | Default | Effect |
|---|---|---|
| `TULVIN_LOOPS_DIR` | *(unset: off)* | Folder for everything below |
| `TULVIN_LOOPS_RETROS_DIR` | `retros/` | Retrospectives |
| `TULVIN_LOOPS_SKILL_LOG` | `skill-use.jsonl` | Skill-use log (JSON lines) |
| `TULVIN_LOOPS_MISTAKES_FILE` | `mistakes.md` | Mistakes ledger; `load_identity` can show it |
| `TULVIN_LOOPS_PROPOSALS_DIR` | `skill-proposals/` | New-skill and rule proposals |
| `TULVIN_LOOPS_REPAIRS_DIR` | `skill-repairs/` | Repair proposals |
| `TULVIN_LOOPS_SCORES_FILE` | `skill-scores.md` | Score table |
| `TULVIN_LOOPS_WATCHED_FILE` | `watched-mistakes.md` | Mistakes seen more than once |
| `TULVIN_LOOPS_TIMELINE_FILE` | `improvement-timeline.md` | Weekly summaries |
| `TULVIN_LOOPS_MIRROR_FILE` | `as-seen-by-system.md` | The mirror |
| `TULVIN_LOOPS_REPORTS_DIR` | `reports/` | Weekly reports |
| `TULVIN_LOOPS_SOMA_DIR` | `CONNECTOME_IDENTITY_SOMA_DIR` | Soma folder the mirror reads |
| `HARNESS_LLM_COMMAND` | *(unset)* | Command for the weekly summary: prompt on stdin, summary on stdout |

Set the same `TULVIN_LOOPS_*` values for the connector and the harness so they
share one folder.
