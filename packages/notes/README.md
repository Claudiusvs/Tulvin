# notes

AI note drafts for a Zettelkasten vault.

1. A SessionEnd hook calls `enqueueSession(vault, { session_id, surface, conversation })`, using `conversationText(transcriptPath, principal, assistant)`. A session under 600 characters is skipped.
2. The `note-drafts` station (`registerNoteDraftsStation(scheduler, { vault, ask, profile })`) runs every 15 minutes. It asks the injected model for at most three ideas worth a permanent note and writes each one as a fleeting draft in `zettelkasten/_inbox/<slug>.md`.
3. Once a day, drafts left in `_inbox/` for 30 days are moved to `4-archives/zettelkasten-inbox/`.

Each draft carries this frontmatter:

- `type: fleeting`, `suggested_type` (`permanent` or `literature`) and `status: suggestion`;
- `source: note-draft`, `ai_generated: true` and `agent`;
- `created` and `review_by`;
- `session` and `surface`;
- `tags`: `inbox` and `ai-draft`, plus topic tags;
- `related`: links to existing notes only.

The body holds the claim, why it may matter, the quote it rests on and candidate links. Each link gives the reason for the connection.

The station never deletes a file, never writes `permanent/` and never touches a note the person wrote. Set `NOTE_DRAFTS=off` to stop it.
