---
name: notes
description: >-
  Keep a Zettelkasten (slip-box) of plain markdown notes: capture fleeting notes, write literature notes from sources in your own words, distil atomic permanent notes, link them to what already exists, and build structure notes once a topic has enough material. Works on any folder of markdown (Obsidian-compatible wiki-links) and can feed that folder into Connectome so recall finds it. USE WHEN the user says "take notes on", "capture this thought", "process this paper/book/chapter", "make a permanent note", "link this to my notes", "daily review", "weekly review", "find orphan notes", "build a structure note", "extract the key ideas", "key takeaways", "what is worth knowing in this article/talk/podcast", or asks how to run a Zettelkasten. NOT FOR one-off facts or decisions that belong in long-term memory (use remember).
---

# notes

A Zettelkasten is a thinking tool, not an archive. Notes are written in
your own words, hold one idea each, and earn their value through links.
This skill applies that method to a folder of markdown files.

## Setup

The notes folder is `$NOTES_DIR` if set; otherwise ask the user once where
their notes live and use that for the session. Expected layout (create
missing folders only with the user's agreement; if the user already has a
layout, follow theirs):

```
$NOTES_DIR/
  inbox/        fleeting notes, processed within a few days
  sources/      literature notes, one per source
  permanent/    atomic permanent notes and structure notes
  templates/    optional
```

File names: a short, descriptive, kebab-case title (`working-memory-capacity.md`).
Links: `[[file-name]]` wiki-links, which Obsidian and most markdown tools
understand.

## Note types

**Fleeting**: a raw capture. Seconds to write; lives in `inbox/`; either
becomes a literature or permanent note or is deleted.

**Literature**: what a source says, in your own words, with the citation.
One file per source in `sources/`. Quotations are marked as quotations,
with page or section.

**Permanent**: one idea, stated so it makes sense to a reader with no
context, in your own words, linked to related notes with a reason for each
link. Lives in `permanent/`.

**Structure**: an entry point to a topic once 15 to 30 permanent notes
exist on it. Lists and orders the notes, with a line on how each
contributes.

### Frontmatter

```yaml
---
title: Working memory capacity is roughly four chunks
type: permanent          # fleeting | literature | permanent | structure
created: 2026-01-14
tags: [cognition, memory]
sources: ["[[cowan-2001-magical-number-four]]"]
---
```

## Workflows

### Capture a fleeting note
Write the thought into `inbox/<date>-<slug>.md` with a one-line context
(where it came from, why it seemed important). Do not polish it.

### Process a source (paper, article, chapter, book)
1. Create `sources/<author>-<year>-<short-title>.md` with the full
   citation.
2. Summarize the argument in your own words: the question, the claim, the
   evidence, the limits. Mark any direct quotation.
3. Pick the two to five ideas worth keeping beyond this source. Each one
   becomes a permanent note (next workflow). Long books: process one
   chapter at a time.

### Process long content (article, paper, talk, podcast, video)
For when the user wants what is worth knowing from something long, not a
summary of everything in it.

1. **Get all of it.** Read pasted text or files whole; fetch web pages;
   work from a transcript for audio and video (ask for one if no transcript
   tool is available). Never analyse from a title and description, and never
   claim to have watched something without its transcript. Note title,
   author or speaker, date and link.
2. **Pick the depth** (default Full): Quick (one section, up to 8 points),
   Brief (3 sections), Full (5 to 10 sections, plus takeaway, best quotes and
   open questions), Comprehensive (adds themes and connections).
3. **Read first, then sort by kind of insight**: contrarian claims, methods,
   surprising data, predictions, hard-won lessons, a disagreement with the
   field. Build sections around what is there, not a template.
4. **Write specific points**: the number, the example, the exact claim, and
   why it matters. Quote sparingly and exactly. Keep claims attributed to the
   source, and say briefly when one contradicts well-established evidence.
5. **Check what we already have** (recall, and Grep over `$NOTES_DIR`):
   say which points are new, which confirm, and which contradict existing
   notes.
6. **Keep it**: the analysis becomes a literature note in `sources/`; the
   two to five ideas worth keeping become fleeting notes in `inbox/`, each
   with its candidate links and the reason for each link, ready for the
   next workflow. Offer cards (`flashcards`) for what must be remembered and
   `stress-test` when the content makes an argument worth attacking. Fetch
   cited sources worth reading through the **evidence** role (see
   `capabilities`).

### Write a permanent note
1. Search first (Grep over `$NOTES_DIR`, and `recall` if Connectome is
   connected). If a note on the idea exists, extend or link it rather than
   duplicating it.
2. Title the note with its claim, not its topic: "Spaced retrieval beats
   rereading for long-term retention", not "Spacing".
3. Write the idea in a few short paragraphs, precisely and in your own
   words. Cite the literature note it came from.
4. Link to two to five related notes, each with a phrase saying why
   ("contradicts", "a mechanism for", "an example of").
5. Add the backlink in each linked note where the relationship matters.

### Daily review (10 to 15 minutes)
List files in `inbox/`. For each: turn it into a permanent or literature
note, or delete it. Anything older than a week that still is not worth
processing should go.

### Weekly review
1. Orphans: permanent notes with no inbound or outbound links. Link them or
   question whether they belong.
2. Clusters: topics with 15 or more notes and no structure note. Propose
   one.
3. Inbox backlog and stale literature notes with no permanent notes drawn
   from them.

Report findings as a list; change notes only with the user's agreement when
the change is more than adding a link.

## Make notes recallable

If Connectome is running, the notes folder can be imported so `recall`
searches it alongside memory:

```bash
bun run connectome:ingest "$NOTES_DIR"
```

Run from a Tulvin checkout with the Connectome server stopped (the graph
store allows a single writer). Re-running is cheap: unchanged chunks are
skipped.

## Rules

- **Own words.** A permanent note that is a paraphrase-in-disguise of the
  source is a literature note.
- **One idea per note.** If the title needs "and", split it.
- **Every link has a reason.** A bare list of links is a tag, not a
  connection.
- **Confirm before bulk changes.** When an operation would create, move or
  rewrite more than five notes, show the plan and wait for agreement.
- **Never delete permanent notes** without explicit instruction.

## See also

- `remember`: short facts and decisions go into memory, not notes.
- `flashcards`: turn permanent notes into review cards.
- `recall`: search notes and memory together.
- `capabilities`: which tools exist on this surface (literature, vault, memory).
