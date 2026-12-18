---
name: flashcards
description: >-
  Turn material worth mastering (a paper, notes, a conversation, a document) into high-quality retrieval-practice flashcards: one concept per card, scored against a quality rubric before they are kept, de-duplicated, and delivered either as an Anki-importable file or enrolled in Connectome's built-in spaced-review schedule. USE WHEN the user says "make flashcards", "turn this into cards", "extract concepts for Anki", "help me memorize this", "quiz me later on this", "build a deck", "what's due for review". NOT FOR summarizing a source (use notes, long-content workflow) or note-taking (use notes).
---

# flashcards

Good cards make review fast and memory durable. Bad cards (vague, compound,
recognizable rather than recallable) waste every future review. Quality
first: ten excellent cards beat thirty mediocre ones.

## Step 1: Scope

Establish what the source is, who the learner is (beginner or expert), and
why they want to remember it (an exam, a talk, daily work). The purpose
decides what is worth a card. Default to the ideas the learner would be
embarrassed not to know, not every fact in the text.

## Step 2: Extract concepts

List the candidate concepts: definitions, distinctions, mechanisms, causes,
key numbers that matter, procedures, and common misconceptions. Order them
from foundational to integrative.

## Step 3: Write cards

Card types:

| Type | Use for | Example front |
|---|---|---|
| Basic Q/A | Facts, definitions, mechanisms | "What does the B-tree's fan-out control?" |
| Cloze | Key terms inside a sentence | "Retrieval practice strengthens memory more than {{c1::rereading}}." |
| Comparison | Distinctions | "How does X differ from Y in what it assumes about Z?" |
| Application | Transfer | "Given <situation>, which approach fits and why?" |
| Reverse | Terms that must be recalled both ways | term to definition and back |

Writing rules:

- **One retrieval per card.** If the answer has parts, split the card.
  Lists of more than three items become several cards or a cloze set.
- **Unambiguous.** Exactly one correct answer, and the question says what
  kind of answer it wants.
- **Answerable in about ten seconds.**
- **Recall, not recognition.** Avoid yes/no and multiple choice.
- **Context on the back.** The source (author, year, section) and, where
  helpful, one line of why it matters.

## Step 4: Score and filter

Score each card 0 to 100 before keeping it:

| Criterion | Weight | Full marks when |
|---|---|---|
| Atomic | 30 | Tests exactly one thing (all or nothing) |
| Clear | 25 | Only one reasonable answer |
| Retrievable | 20 | Answerable in about ten seconds |
| Sourced | 15 | Origin traceable from the card |
| Not redundant | 10 | Does not duplicate an existing card |

Keep cards scoring 70 or above. Rewrite those between 50 and 69. Drop the
rest. Show the user the kept set; show rejected cards only on request.

## Step 5: Deliver

Ask which delivery the user wants if it is not obvious.

**Anki import file (default).** Write a tab-separated file the user imports
via File > Import in Anki:

```
#separator:tab
#html:false
#notetype column:1
#deck column:2
#tags column:5
Basic	Topic::Subtopic	<front>	<back>	tag1 tag2
Cloze	Topic::Subtopic	<text with {{c1::cloze}}>	<extra>	tag1
```

Save it where the user asks (default: the current directory, named
`<topic>-cards.txt`) and tell them the path. If an Anki MCP server is
connected and the user prefers it, use it instead; the card content is the
same.

**Connectome spaced review.** Store each card as a semantic engram and
enrol it in Connectome's review scheduler:

1. `connectome_semantic_add` with `subject` = the card front, `predicate` =
   `"answer"`, `object` = the card back, `subtype: "general"`, `sources` =
   the source reference, `source_provenance.kind: "document"` and
   `base: { metadata: { topics: ["flashcards", "<topic>"] } }`.
2. `connectome_review_enrol { engram_id, algorithm }` with `"fsrs"`,
   `"sm2"` or `"leitner"` (omit for the default).

## Reviewing with Connectome

When the user asks what is due or wants to be quizzed:

1. `connectome_review_due { limit }` lists engrams due now
   (`connectome_review_stats {}` gives totals).
2. Show the front only. Wait for the user's answer.
3. Reveal the back, compare, and ask the user to grade it, or propose a
   grade: `again`, `hard`, `good` or `easy`.
4. `connectome_review_update { engram_id, difficulty }` records it and
   schedules the next review.

## See also

- `notes`: permanent notes make excellent card sources.
- `notes` (long-content workflow): extract the ideas from a long source first.
- `stress-test` (learning profile): turns weaknesses in your own work into questions worth carding.
