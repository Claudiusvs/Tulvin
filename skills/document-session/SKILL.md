---
name: document-session
description: >-
  Capture a structured digest of the current session (achievements, decisions with rationale and rejected alternatives, problems solved, open next steps) and store it in Connectome long-term memory before the conversation is compacted or closed, so a later session can recall why things were done, not just what changed. USE WHEN the user says "document this session", "save what we did", "capture the decisions", before a long session is compacted, or at the end of a decision-heavy piece of work.
---

# document-session

The conversation is the only place the reasoning behind a session lives in
real time. Diffs and commit history record what changed; they do not
record why, what else was considered, or what was learned on the way. Once
the conversation is compacted or closed, that reasoning is mostly gone.

This skill extracts it while it is still in context and writes it to
memory where `recall` can find it.

## When to run

- When the user asks.
- On your own initiative, when a session has produced decisions or
  hard-won fixes that a future session would want to know about. Best done
  while the context is still fresh, before compaction.
- Not for sessions that were purely mechanical or read-only. An honest
  "nothing worth recording" is better than a padded digest.

## Step 1: Build the digest

Review the recent conversation and fill this structure. Empty arrays are
fine; honesty beats completeness.

```json
{
  "captured_at": "<ISO timestamp>",
  "summary": "<one or two sentences: what this session was about and where it ended>",
  "achievements": ["Concrete outcomes: features shipped, bugs fixed, documents produced"],
  "decisions": [
    {
      "what": "Moved the job queue from Redis into the primary database",
      "why": "One fewer service to run; throughput needs are modest",
      "alternatives": ["Keep Redis", "Use a managed queue service"],
      "decided_by": "user"
    }
  ],
  "problems_solved": [
    {
      "issue": "Tests passed locally but failed in CI",
      "root_cause": "Date handling assumed the local time zone",
      "solution": "Normalized all timestamps to UTC at the boundary"
    }
  ],
  "next_steps": ["Remove the Redis container from the compose file"],
  "topics": ["infrastructure", "testing"]
}
```

Rules for the content:

- **Be specific.** Names of components, files, commands, versions. This is
  what future queries will match against.
- **Record the why, not the what.** The what is already in the diff.
- **Alternatives matter.** "We chose X over Y because Z" is the most useful
  sentence a future session can find.
- **Attribute decisions honestly.** `decided_by` is `user` only if the user
  made the call; otherwise `agent`, or `agent, approved by user`.
- **Leave out secrets and other people's personal details**, even if they
  appeared in the session.

## Step 2: Store it

1. **The session as an event.** One `connectome_episodic_add`:
   - `description`: the summary followed by a compact rendering of the
     digest (achievements, decisions with their why, problems solved, next
     steps).
   - `source`: `"session-digest"`.
   - `event_time`: now, in Unix milliseconds.
   - `conversation_ref`: the session id, if you have one.
   - `source_provenance`: `{ "kind": "agent", "ref": "<session id>", "time": <now>, "method": "document-session" }`.
   - `base.metadata.topics`: the `topics` array.
2. **Each durable decision as a fact.** For decisions that will still hold
   next month, also call `connectome_semantic_add` (subject / predicate /
   object, `subtype: "general"`, the rationale in `object` or `sources`).
   Search first and use `connectome_semantic_supersede` if the decision
   replaces an earlier one.
3. **Each open next step as an intention.** For next steps the user wants
   tracked, call `connectome_prospective_add` with `trigger_kind: "event"`
   and a `trigger_pattern` describing when it becomes relevant (or
   `"temporal"` with a `trigger_time` if it has a date).

If Connectome is unreachable, write the digest as a markdown file in the
project (for example `docs/sessions/YYYY-MM-DD-<topic>.md`) and tell the
user it was saved to a file instead.

## Step 3: Confirm

Report in two or three lines: how many decisions, fixes and next steps
were captured, and the ids of the engrams written.

## Style

Precise, dense, scannable. No filler, no narration of the conversation
itself, no praise. Each line should be something a future session would be
glad to find.

## See also

- `recall`: reads these digests back ("where did we leave off", "why did
  we choose X").
- `remember`: stores a single item rather than a whole session.
