---
name: background-report
description: >-
  Report what Tulvin's autonomous harness did in the background: finished and failed handoff requests with their results, the latest daily brief and weekly report, and anything flagged for attention, read from the harness's own folders. Marks results as read once the user has seen them. USE WHEN the user asks "what came back from the background", "is my request done", "what did the harness find", "anything overnight", "show me today's brief", "how is the system doing this week", or at the start of a working session when results are waiting. NOT FOR handing new work to the background (use handoff-to-background), or for searching long-term memory (use recall).
---

# Background report

Read the harness's output and give the user a short, sourced account. Change
nothing except marking results as read.

## Step 1: Find the folders

The harness keeps everything under one data folder. For each folder use the
specific variable if set, else `$HARNESS_DATA_DIR/<sub-folder>`; otherwise ask the
user (a common choice is `~/.tulvin/harness`).

| What | Variable | Sub-folder |
|---|---|---|
| Handoff requests | `HARNESS_INBOX_DIR` | `inbox/` |
| Promoted findings | `HARNESS_FINDINGS_DIR` | `findings/` |
| Findings not yet promoted | `HARNESS_STAGING_DIR` | `findings-staging/` |
| Daily briefs | `HARNESS_BRIEFS_DIR` | `briefs/` |
| Weekly reports | `HARNESS_REPORTS_DIR` | `reports/` |

If none of them exist, say the harness does not seem to run here and stop.

## Step 2: Collect

1. **Handoff results.** From the Tulvin repository,
   `bun packages/harness/inbox-cli.ts list --unread` lists finished requests not yet
   read, and `show <request_id>` prints one with its result finding. Without the
   CLI, read the inbox files with `status: done` or `failed` and no
   `acknowledged_at`. Their `result` field names the finding file, in `findings/`
   or, if not yet promoted, `findings-staging/`.
2. **Still waiting.** Requests with `status: queued` or `in_progress`, with their
   age. One queued for more than a day usually means inbox-poll is not running.
3. **Briefs and reports.** The newest `briefs/brief-YYYY-MM-DD.md` and, when the
   user asks about the week, the newest `reports/weekly-YYYY-MM-DD.md`. Lead with
   their "Needs attention" and "Worth a look" sections.

## Step 3: Report

Start with what needs the user: failures and anything flagged. Then each finished
request: its title, a two- or three-sentence summary of the result, and the file
it came from. Then what is still waiting. State numbers and claims only as the
files give them, and name the file for each. Do not present a result as verified
when the finding's `confidence` is `low`.

For a failed request, give its `error` and offer to retry it
(`inbox-cli.ts retry <request_id>`, or set `status` back to `queued`) or to do the
work here instead.

## Step 4: Mark as read

After the user has seen a result, mark it read: `inbox-cli.ts ack <request_id>`,
or add `acknowledged_at: <ISO time>` to the request's frontmatter. Never delete or
edit findings, briefs or reports.
