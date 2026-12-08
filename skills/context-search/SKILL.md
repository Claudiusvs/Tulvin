---
name: context-search
description: >-
  Reconstruct past work from session history: searches Claude Code conversation history, per-project memory files and git logs to find what was worked on, when, and in which project, then loads that context before continuing. USE WHEN the user asks "what did I do last Tuesday", "which session touched the billing code", "find that conversation about X", "pick up where I left off on X", "what was I working on in this repo", or wants prior work loaded before starting a task. NOT FOR facts, decisions and notes stored in long-term memory (use recall).
argument-hint: "<topic> [+ request]"
---

# context-search

`recall` answers "what do we know". This skill answers "what did we do":
it searches the traces Claude Code and git leave behind, not long-term
memory.

| Skill | Searches | Question shape |
|---|---|---|
| `recall` | Connectome memory and notes | "What did we decide about X?" |
| `context-search` | Session history, project memory files, git log | "When did I last work on X, and where?" |

A question that needs both (a morning briefing, say) should run both.

## Two modes

1. **Standalone** (`/context-search <topic>`): search, present the findings,
   then say "I've loaded context on <topic>. What would you like to do?"
2. **Paired** (`/context-search <topic> + <request>`): search first, then
   carry out the request informed by what was found. Do not start the
   request until the search is complete.

## Step 1: Search (run these in parallel)

All matches are case-insensitive and partial.

**A. Conversation history.** `~/.claude/history.jsonl` holds one JSON object
per line with `display` (the prompt text), `timestamp` (Unix ms), `project`
(working directory) and `sessionId`. Find lines whose `display` matches the
topic; keep the ten most recent. It can be large, so filter with a stream
tool rather than reading it whole, for example:

```bash
grep -i "<topic>" ~/.claude/history.jsonl | tail -n 10
```

**B. Session transcripts.** Full transcripts live in
`~/.claude/projects/<project-slug>/*.jsonl`. Grep them for the topic and
note which session files match and their modification times. Read only the
relevant excerpts of the most recent one or two matches.

**C. Project memory files.** Grep `~/.claude/projects/*/memory/*.md` for
the topic. These hold context that was deliberately saved.

**D. Git history.** In the current project:

```bash
git log --all -i --grep="<topic>" --format="%h %ad %s" --date=short -20
```

If the topic names a file or directory, also run
`git log --format="%h %ad %s" --date=short -15 -- <path>`.

Skip any source that does not exist on this machine; say which were
unavailable.

## Step 2: Present

```
Context search: <topic>

Sessions (newest first)
- <date> <project> <sessionId>: <prompt excerpt>
  <one or two sentences on what that session did, from its transcript>

Commits
- <hash> <date> <message>

Memory files
- <path>: <matching line>

Searched: history, transcripts, memory files, git. Unavailable: <any>.
```

Omit empty sections. Show at most ten items per section and give the total
when there are more.

## Step 3: Load and continue

Read enough of the most recent matching session or commits to state, in two
or three sentences, where the work stood: what was done, what was decided,
what was left open. Then follow the mode: wait for a request (standalone)
or proceed with it (paired).

If nothing matched: "No prior work found on <topic>." In paired mode,
proceed with the request anyway and say that no prior context was found.

## Privacy

History and transcripts may contain secrets the user pasted earlier. Never
repeat credentials, tokens or keys from them, even if they match the topic;
summarize around them.

## See also

- `recall`: long-term memory.
- `document-session`: saves a session's reasoning so it can be found by
  `recall` later, rather than reconstructed from transcripts.
