---
name: revise
description: The PROSE-IMPROVEMENT phase of the research lifecycle — makes a draft READ well through clarity, concision, flow, structure, and scholarly voice. Orchestrates the editor (line-level Strunk & White) and author (structural/argumentative arc) agents, applies the canonical scholarly-writing-style voice spec, and strips AI-isms (delve, furthermore, testament, landscape). DISTINCT from `harden` (integrity/defense-proofing — citations, peer-review, stat-traps) and from `writing`/`draft` (first-draft production). USE WHEN the user says "revise", "improve the writing", "polish prose", "clarity pass", "tighten", "edit for style", "make this read better", "smooth the flow", "this reads clunky", "strip the AI-isms", or hands you a completed draft (manuscript.md) for the readability pass before defense-proofing. Full-manuscript or targeted (named-section) modes; section-by-section for long docs. Requires a draft; produces manuscript-revised.md + revise-changelog.md.
---

# Revise Skill — The Prose-Improvement Phase (v1.0.0)

`revise` is the phase that makes a draft **read well**. Not "is it true?" — that
is `harden`. Not "does it exist yet?" — that is `draft`/`writing`. The single
question `revise` answers is: **does it read well?** Clarity, concision, flow,
structure, and the author's scholarly voice — nothing else.

It does this by orchestrating two existing agents over a draft, applying the
canonical Tulvin voice spec throughout, and emitting a revised manuscript plus a
change log so every editorial decision is traceable.

## Position in the lifecycle

```
draft / writing  →  REVISE  →  harden  →  submit
   (produce)        (read       (defend     (ship)
                     well)       it)
                       ▲
                  you are here
```

`revise` is one phase of the **#062 `-pipeline` family** — the research
lifecycle decomposed into artifact-coupled standalone skills. Each phase
*requires* a named input artifact and *produces* a named output artifact, so the
phases chain by file handoff and each is independently runnable on any draft.

`revise` and `harden` are the **two halves that today's `section` skill bundles**.
`revise` owns the prose half (reads well); `harden` owns the integrity half
(citations verified, peer-review survived, statistical traps closed). Keeping them
separate lets you run a pure readability pass without triggering the heavier
integrity machinery, and vice versa.

It is invocable two ways:
- **Standalone** — run `revise` on any draft, by itself, any time.
- **As a phase** — called by the `manuscript-pipeline` / `study-pipeline`
  orchestrators between the draft and harden phases.

## Artifact contract (this is a lifecycle phase — honor it)

| | Artifact | Default path | Notes |
|---|---|---|---|
| **REQUIRES** (input) | Draft manuscript | `manuscript.md` (project folder) | Any markdown draft. If absent, ask for the path. |
| **PRODUCES** (output) | Revised manuscript | `manuscript-revised.md` | Clean, final revised prose — never overwrites the input. |
| **PRODUCES** (output) | Change log | `revise-changelog.md` | What changed, why, and per-section statistics. |

The contract is non-negotiable because the orchestrators depend on it: a
downstream phase (`harden`) expects to find `manuscript-revised.md`, and the
pipeline reads `revise-changelog.md` to report what the prose pass did. Never
edit the input file in place; always write the two outputs.

## Modes

1. **Full-manuscript revise** — revise the whole draft. For documents longer than
   a few sections, fall back to **section-by-section** (process one section,
   deliver it, get approval, proceed) to preserve voice consistency and keep each
   pass reviewable. This is the same section-by-section discipline the
   `editor` agent enforces.
2. **Targeted revise** — revise a single named section ("revise the
   Discussion"). Output is the revised section plus a change-log entry scoped to
   that section.

## What it orchestrates

Invoke these via the **Agent tool** (`subagent_type`). They are the real Tulvin
agents at `agents/editor.md` and `agents/author.md`.

| Agent | `subagent_type` | Owns | When in the pass |
|---|---|---|---|
| **author** | `author` | Structure & argumentative arc — paragraph order, transitions, topic sentences, register, logical progression | First — fix the *shape* before polishing the line |
| **editor** | `editor` | Line level — clarity, concision, word choice, active voice, Strunk & White, AI-ism removal | Second — polish the line once the shape is sound |

Order matters: structural fixes reshape paragraphs, so run `author`
first and `editor` second, or you will polish sentences you are about to
move. For a pure line-polish (the draft's structure is already sound), skip
straight to `editor`.

### The voice spec — applied throughout

Both agents already load the canonical Tulvin voice spec, and `revise` enforces
it at the skill level too:

`read ~/.claude/context/behavioral/scholarly-writing-style.md`

Key tenets: precise, elegant, intellectually rigorous, authoritative yet
accessible; no unnecessary words; **preserve the author's voice — do not impose a
generic one**. The goal is *their* prose made sharper, not your prose substituted
for theirs. The `editor`'s vibe-check edit-intensity gate guards against
over-editing that strips voice (target edit ratio typically < 30%).

### Strip the AI-isms

Direct, precise prose carries no machine tells. During the line pass, hunt and
remove the stock register:

- **delve**, **furthermore**, **moreover**, **testament to**, **landscape**,
  **realm**, **tapestry**, **navigate** (figurative), **leverage** (as verb),
  **it is worth noting that**, **in today's world**, **a wide range of**,
  **plays a crucial/vital role**, **rich history**, **stands as**, **underscores**.

Replace each with the plain, specific word the author would actually use. If a
sentence only exists to perform fluency, cut it.

## How it runs

1. **Locate the input.** Default `manuscript.md`; if missing, ask for the path.
2. **Pick the mode.** Full vs. targeted; for long docs, confirm section-by-section
   and ask which section first.
3. **Load the voice spec** (`scholarly-writing-style.md`) so both passes share it.
4. **Structural pass** — `Agent(subagent_type: "author")` with the draft
   (or section), brief: improve arc, transitions, register; preserve voice; do
   not touch citations or claims (that is `harden`).
5. **Line pass** — `Agent(subagent_type: "editor")` on the structurally
   revised text, brief: Strunk & White line edit, strip AI-isms, hold edit ratio
   under ~30%, preserve voice. (Its built-in vibe-check gate fires here.)
6. **Assemble outputs** — write `manuscript-revised.md` (clean final) and
   `revise-changelog.md` (per-section: word-count delta, passive→active count,
   AI-isms removed, structural moves, voice-preservation notes).
7. **Report** — surface the change log summary; for section-by-section, stop for
   approval before the next section.

## Scope guardrails (what `revise` does NOT do)

- **No citation work, no fact-checking, no peer-review, no statistical-trap
  hunting.** That is `harden`. If you notice an integrity problem while revising,
  flag it in the change log for the harden phase — do not fix it here.
- **No first-draft generation.** If there is no draft, this is the wrong phase
  (use `writing`/`draft`).
- **No silent in-place edits.** Always produce the two named output artifacts.
- **No voice substitution.** Sharpen the author's prose; never replace it.

## Example invocations

**Standalone, full draft**
```
User: "Revise my manuscript — make it read better and strip the AI-isms."
→ input: manuscript.md
→ author (structure/arc) → editor (line + AI-ism strip)
→ writes manuscript-revised.md + revise-changelog.md
```

**Targeted section**
```
User: "Just tighten the Discussion — it reads clunky."
→ targeted mode, section = Discussion
→ editor line pass (+ author if the arc is off)
→ revised Discussion + scoped change-log entry
```

**As a pipeline phase**
```
manuscript-pipeline: draft → REVISE → harden → submit
→ revise consumes manuscript.md, emits manuscript-revised.md
→ harden picks up manuscript-revised.md
```

## Supplementary workflows

- `workflows/full-revise.md` — whole-manuscript pass (structural → line),
  section-by-section for long docs.
- `workflows/targeted-revise.md` — single named section.

## Related skills

- **harden** — the other half of the lifecycle's old `section` bundle: integrity
  and defense-proofing (runs *after* `revise`).
- **writing** / **draft** — first-draft production (runs *before* `revise`).
- **section** — the legacy bundle that `revise` + `harden` decompose (#062).
- **manuscript-pipeline** / **study-pipeline** — orchestrators that call `revise`
  as a phase.
