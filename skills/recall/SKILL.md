---
name: recall
description: >-
  Retrieve what the system already knows from Connectome long-term memory and return a ranked, deduplicated answer with a source for every claim. USE WHEN asked "what do we know about X", "did we decide Y and why", "have we solved this before", "where did we leave off", "what was I going to do about Z", or before searching the web or re-deriving something that may already be on record. NOT FOR reading a file at a known path (use Read), web research (use WebSearch), or exact-string lookups where you already know the term (use Grep).
---

# recall

Route a natural-language question through long-term memory and return an
answer in which every claim carries its source.

Two layers, in priority order:

1. **Connectome** (authoritative): typed memory served over MCP. Tools are
   named `connectome_*` (in Claude Code: `mcp__connectome__connectome_*`
   when the server is registered as `connectome`).
2. **File search** (freshness fallback): plain text search over the user's
   notes or project directory. Connectome only knows what has been written
   or ingested into it; something written an hour ago may only exist as a
   file.

## Step 0: Parse scope tokens (optional)

A query may start with `@` tokens that narrow the search. With no tokens,
search everything.

| Token | Maps to |
|---|---|
| `@facts` | `types: ["semantic"]`: facts, decisions, knowledge |
| `@events` | `types: ["episodic", "episodic_group"]`: what happened, when |
| `@intentions` | `types: ["prospective"]`: reminders, things the user meant to do |
| `@habits` | `types: ["implicit"]`: learned procedures and patterns |
| `@working` | `types: ["working"]`: short-lived working memory |
| `@topic:<tag>` | `topic: "<tag>"`: only engrams tagged with that topic |

Tokens compose: `@facts @topic:billing "refund policy"` searches only
semantic engrams tagged `billing`. A `@topic:` scope queries Connectome
only (file search has no notion of topic tags).

## Step 1: Query Connectome

Pick the tool by question shape. When the shape is unclear,
`connectome_retrieve` is the safe default: it scores across every engram
type with similarity, recency, decay and graph centrality folded in.

| Question shape | Example | Tool |
|---|---|---|
| General "what do we know" | "what do we know about X" | `connectome_retrieve { text, limit, types?, topic? }` |
| Decision or rationale | "why did we choose Y" | `connectome_semantic_search { query, k }`, then `connectome_retrieve` |
| Event, "what happened" | "when did we migrate X" | `connectome_episodic_search { query, k }` or `connectome_episodic_timeline { from, to? }` |
| Where did we leave off | "what was I working on" | `connectome_episodic_recent { limit }`, then `connectome_episodic_search` |
| As-of a date | "what did we believe about X in March" | `connectome_semantic_valid_at { timestamp }` |
| How a belief changed | "how did this decision evolve" | `connectome_history { engram_id }` on the current record |
| Related ideas | "what connects to X" | `connectome_semantic_traverse { seed_id, hops }` from a hit |
| Learned procedure | "how do I usually handle X" | `connectome_implicit_find_by_trigger { substring }` |
| Pending intention | "what was I going to do about X" | `connectome_prospective_check { context }` or `connectome_prospective_surface {}` |

All timestamps are Unix milliseconds.

**Resume questions go episodic-first.** "Where did we leave off" and
work-state questions are answered by episodic engrams (session digests,
events). A broad semantic search tends to surface reference material as
noise.

If Connectome is unreachable, note it and continue to Step 2. Never block
on it.

## Step 2: File-search fallback

Run in parallel with Step 1 unless the query is `@topic:`-scoped. Use Grep
(case-insensitive) over the user's notes or project directory, focusing on
recently modified files. This catches anything written since the last
ingestion and anything that only ever lived in a file.

Exact identifiers, error strings and literal phrases are a Grep job first:
embeddings are semantic and can rank exact matches poorly.

## Step 3: Merge, rank, cite

1. **Deduplicate** by engram id, or by file path plus the first line of the
   matched text.
2. **Rank.** Connectome's score already folds in similarity, decay and
   centrality; weight it above raw file matches. When both layers surface
   the same content, keep the Connectome hit and note the file as its
   source.
3. **Answer** in this shape:

```
**Recall: "<query>"**

<one or two paragraphs that answer the question, stating what is known,
what is inferred, and how current it is>

**Sources**
- engram `<id>` (semantic, score 0.82): <snippet>
- engram `<id>` (episodic, 2026-01-14): <snippet>
- `notes/decisions/caching.md` § Rationale: <snippet> (file search)
```

Every claim in the answer must trace to a listed source. If a claim is your
inference, say so.

If nothing matches anywhere, say so plainly: "No matches in memory or files
for '<query>'. The topic may not be recorded yet; try broader terms."
Never fill the gap with a plausible-sounding answer.

## Failure handling

| Failure | Handling |
|---|---|
| Connectome unreachable | Skip Step 1, answer from file search, say memory was unavailable |
| File search errors or no directory configured | Skip Step 2, answer from Connectome, note it |
| Both fail | Say no memory layer was reachable; do not guess |
| Hits contradict each other | Show both, with dates; prefer the newer record unless the older one is better sourced, and say which you chose |

## After answering (optional)

If the user confirms the recalled information was right and useful, you
may call `connectome_feedback { outcome: "pass", engram_refs: [...] }` to
strengthen those engrams; use `"fail"` when a recalled record turned out to
be wrong, and record the correction with the `remember` skill.

## See also

- `remember`: the write side; decides which engram type new information
  belongs in.
- `document-session`: captures a session's decisions and rationale so a
  later recall can find them.
