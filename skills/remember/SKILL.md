---
name: remember
description: >-
  Store information in Connectome long-term memory as the right kind of engram, so it can be recalled later. Routes each item to episodic (something that happened), semantic (a durable fact or decision), prospective (an intention or reminder) or implicit (a learned procedure), with provenance, confidence and topic tags. USE WHEN the user says "remember this", "note that we decided", "remind me to", "from now on I prefer", or when a conversation produces a decision, fact or commitment worth keeping. NOT FOR secrets or credentials, or for scratch notes that will not matter next week.
---

# remember

Write to long-term memory deliberately: one item, one engram, the right
type, with a source.

## Step 1: Decide whether it is worth keeping

Keep it if a future session would act differently for knowing it:
decisions and their rationale, stable preferences, facts about the user's
projects, commitments, solved problems, lessons from mistakes.

Don't keep:
- **Secrets**: passwords, API keys, tokens, account numbers. Never.
- **Other people's private details** the user has not asked you to record.
- **Ephemera**: intermediate steps, things already in version control,
  anything that will not matter next week.
- **Identity-level statements** ("my mission is...", "I believe..."). These
  belong in the user's Soma files, which the user edits. Suggest the edit;
  don't write it to memory as a substitute.

If in doubt about personal or sensitive content, ask before storing.

## Step 2: Pick the engram type

| The item is... | Type | Tool |
|---|---|---|
| Something that happened, at a time ("we migrated the database on Monday") | episodic | `connectome_episodic_add` |
| A durable fact, decision or preference ("we use Postgres for X because Y") | semantic | `connectome_semantic_add` |
| A fact that replaces an older one ("we moved from Postgres to SQLite") | semantic, superseding | `connectome_semantic_supersede` |
| Something to do later, on a date or when a situation arises ("remind me to renew the cert") | prospective | `connectome_prospective_add` |
| A learned procedure or habit ("when tests fail on CI only, check the time zone first") | implicit | `connectome_implicit_add` |

Before adding a semantic fact, run a quick `connectome_semantic_search` on
it. If an equivalent record exists, don't duplicate it; if a conflicting
one exists, supersede it so the history stays auditable.

## Step 3: Write it

Every write takes a `source_provenance`:

```json
{ "kind": "user", "ref": "<session or message reference>", "time": 1767225600000, "method": "remember-skill" }
```

`kind` is one of `user` (the user said it), `agent` (you concluded it),
`document` (read from a file or page), `inferred` or `consolidation`. Be
honest: a conclusion you drew is `agent` or `inferred`, not `user`. All
times are Unix milliseconds.

Tag the topic so `recall @topic:<tag>` can find it, via
`base: { metadata: { topics: ["<tag>"] } }`.

**Episodic**
```json
{
  "description": "Migrated the job queue from Redis to the database; cut infra cost and removed one service.",
  "source": "conversation",
  "event_time": 1767225600000,
  "source_provenance": { "kind": "user", "ref": "...", "time": 1767225600000, "method": "remember-skill" },
  "base": { "metadata": { "topics": ["infrastructure"] } }
}
```

**Semantic**
```json
{
  "subject": "job queue",
  "predicate": "is implemented with",
  "object": "the primary database (Redis removed to reduce moving parts)",
  "subtype": "general",
  "assertion_confidence": 0.9,
  "sources": ["decision discussed in session on 2026-01-01"],
  "source_provenance": { "kind": "user", "ref": "...", "time": 1767225600000, "method": "remember-skill" }
}
```
Use `subtype: "autobiographical_fact"` for facts about the user's own life
and work, `"conceptual_self"` for how the user describes themselves, and
`"general"` for everything else.

**Prospective**
```json
{
  "trigger_kind": "temporal",
  "trigger_pattern": "certificate renewal",
  "trigger_time": 1769904000000,
  "intended_action": "Renew the TLS certificate for the staging host",
  "completion_criteria": "New certificate installed and expiry date beyond 60 days",
  "source_provenance": { "kind": "user", "ref": "...", "time": 1767225600000, "method": "remember-skill" }
}
```
Use `trigger_kind: "event"` with a descriptive `trigger_pattern` (and no
`trigger_time`) for "next time X comes up" reminders. When an intention is
done, mark it with `connectome_prospective_mark_status`.

**Implicit**
```json
{
  "subtype": "procedural",
  "trigger_pattern": "tests fail only in CI",
  "action": "Check time zone and locale assumptions before anything else",
  "learning_source": "three CI-only failures traced to UTC vs local time",
  "source_provenance": { "kind": "agent", "ref": "...", "time": 1767225600000, "method": "remember-skill" }
}
```

## Step 4: Confirm

Tell the user, in one line, what was stored and as what type, and give the
engram id. If you chose not to store something (a secret, an identity
statement), say why.

## See also

- `recall`: the read side.
- `document-session`: stores a whole session's decisions and rationale in
  one pass.
