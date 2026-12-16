---
name: handoff-to-background
description: >-
  Hand slow, high-volume or non-urgent work from this conversation to Tulvin's autonomous harness: write one self-contained request into the harness inbox folder, where the inbox-poll station picks it up, runs it in the background and files the result as a finding. USE WHEN the user says "do this in the background", "run this overnight", "hand this off", "queue this for later", "have the harness look into it", or when a task would take many minutes of scraping, reading or analysis that the user does not need to watch. NOT FOR work the user needs answered now, anything that needs the user's judgment or approval mid-way, sending messages or making purchases on the user's behalf, or reading results back (use background-report).
---

# Handoff to background

Write one request file into the harness inbox. The background worker has none of
this conversation, so the request must stand on its own.

## Step 1: Check it belongs in the background

Hand off when the work is slow or bulky and the user can wait: a survey of many
pages, a long read-through, a report over weeks of logs. Keep it here when the
user needs the answer in this session, when it needs a decision from them part
way through, or when it would act in the world for them (send, buy, sign,
publish). The background may only gather, read, analyse and write findings.

## Step 2: Find the inbox

Use the first that is set: `$HARNESS_INBOX_DIR`, then `$HARNESS_DATA_DIR/inbox`.
Otherwise ask the user where their harness keeps its inbox (a common choice is
`~/.tulvin/harness/inbox`). If the folder does not exist, say so: the harness is
probably not set up on this machine, and a request written there would never run.

## Step 3: Write the request

Agree the title and the scope with the user in one short exchange. Then either run
this from the Tulvin repository, with the description on stdin:

```sh
bun packages/harness/inbox-cli.ts add --title "<title>" --by <who> \
  [--priority low|normal|high] [--task default] [--deadline <ISO 8601>] < description.md
```

or write the file yourself as `<inbox>/<YYYYMMDD-HHMMSS>-<slug>.md`:

```markdown
---
request_id: req-20261216-091500-3f2a
title: Compare three open-source vector stores
status: queued
priority: normal
task: default
requested_by: interactive
created_at: 2026-12-16T09:15:00.000Z
updated_at: 2026-12-16T09:15:00.000Z
attempts: 0
---

# Compare three open-source vector stores

(the description)
```

`request_id` is `req-` + the timestamp + four random hex characters. `status` must
be `queued`. `deadline` is optional: past it, the request is marked failed rather
than run late. `task` picks the handler; leave it `default` unless the user's
harness defines others.

The description says: the goal; everything needed from this conversation (names,
links, constraints, what has already been tried); what the result should look
like; and where to stop. Never put passwords, tokens or keys in it.

## Step 4: Tell the user

Give the request id and the file path, say when it is likely to run (inbox-poll
runs every few minutes while the harness is up), and that the outcome arrives as
a finding and in the next daily brief, which the background-report skill reads
back. To withdraw a request before it starts:
`bun packages/harness/inbox-cli.ts cancel <request_id>`, or set its `status` to
`cancelled`.
