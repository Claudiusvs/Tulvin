---
name: content-analysis
description: >-
  Extract what is genuinely worth knowing from a long piece of content (article, paper, talk or podcast transcript, video transcript, report). Reads the whole thing first, then builds sections around the kinds of insight the content actually contains, instead of a fixed template, at a chosen depth from a one-section quick hit to a comprehensive extraction. USE WHEN the user says "extract the key ideas", "key takeaways", "what's interesting in this", "what did I miss", "analyze this article/talk/podcast/video", "summarize this transcript", or pastes or links a long piece of content. NOT FOR verifying a document's citations (use cite) or making study cards (use flashcards).
---

# content-analysis

The output should read like a sharp friend telling you what was worth your
time, not like a book report.

## Step 1: Get the full content

- Pasted text or a local file: read all of it.
- A web page: fetch it with WebFetch.
- A video or podcast: work from a transcript. If the user has a transcript
  tool installed, use it; otherwise ask the user for the transcript or a
  link to one. Do not analyse from the title and description alone, and
  never pretend to have watched something you have no transcript for.

Note the source: title, author or speaker, date, link.

## Step 2: Pick the depth

Default is **Full**. The user can name another.

| Depth | Sections | Points per section | Closing |
|---|---|---|---|
| Quick | 1 | up to 8 | none |
| Brief | 3 | 3 to 5 | one-sentence takeaway |
| Full | 5 to 10 | 3 to 10 | takeaway, best quotes, open questions |
| Comprehensive | 10 to 15 | 5 to 15 | all of the above, plus themes and connections |

## Step 3: Scan for kinds of insight

Read the whole thing before writing. Note what kinds of insight are
present. These are types of value, not topics: for example, contrarian
claims, practical techniques, mental models, predictions, surprising data,
hard-won lessons, a framework, a disagreement with the field, a moment of
candour. A technical talk might yield "Design decisions" and "Mistakes they
would not repeat"; an interview might yield "How she decides what to work
on".

Build the sections around what is there. Do not create a section to fill a
template.

## Step 4: Write the points

- **Specific over general.** Not "he discussed costs" but the number, the
  example, the exact claim.
- **Insight over inventory.** Say why a point matters or what is surprising
  about it, not just that it was said.
- **Plain, natural sentences.** Write as you would say it aloud. Vary the
  length. No hedging ("it was suggested that"); attribute claims clearly
  ("she argues").
- **Quote sparingly and exactly.** Use the speaker's words when they are
  better than any paraphrase; mark them as quotations; keep them short.
- **Keep claims attributed.** Make clear these are the source's claims, not
  established facts. If a claim is dubious or contradicts well-established
  evidence, say so briefly.

## Output shape

```
# <Title> (<author or speaker>, <date>)
<link>

## <Section built from the content>
- ...

## One-sentence takeaway
...

## Best quotes
- "..." (timestamp or section)

## Open questions
- What the content leaves unresolved or asserts without support
```

## After the analysis (optional)

Offer, in one line, to keep what matters: durable facts via `remember`,
ideas as permanent notes via `notes`, or review cards via `flashcards`.

## See also

- `research`: when the content raises a question worth investigating.
- `red-team`: when the content makes an argument worth stress-testing.
