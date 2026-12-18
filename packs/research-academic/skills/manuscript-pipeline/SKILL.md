---
name: manuscript-pipeline
description: Orchestrates the authoring→publication arc of a research output — takes work from draft to published paper. Sequences the lifecycle phase-skills (optionally ideate/research for a lit-grounded or non-empirical paper) → draft → revise → harden → submit → defend, passing artifacts between them so you can start at ANY phase whose inputs already exist. USE WHEN write up a paper, take my draft to publication, publish this, manuscript pipeline, turn my results into a paper, write a review/theoretical paper, run the whole paper through to submission, prep a manuscript end-to-end. For a full empirical study from a research question (with design/pre-registration/data/analysis), use study-pipeline instead. NOT for a single isolated edit (use revise) or a single check (use harden/cite).
---

# manuscript-pipeline (v0.1.0)

The **authoring→publication** spine: turn existing work — empirical results you've
already produced, OR a non-empirical paper (review / theoretical / commentary) — into
a submitted, defensible publication. It is a **thin orchestrator**: it does not
re-implement any phase; it sequences the standalone phase-skills and passes
**artifacts** between them.

> Sister spine: **`study-pipeline`** runs the *full empirical arc* (ideate → design →
> prereg → [collect] → analyze → draft → revise → harden → submit → defend).
> `manuscript-pipeline` is roughly its **back half** — same phase-skills, a shorter
> sequence. They are NOT redundant: both are named sequences over one shared phase
> library; the overlap is reuse, not duplication. (`-pipeline` family.)

## The sequence

```
(ideate)? → (research: lit)? → draft → revise → harden → submit → defend
   optional      optional        ↓        ↓         ↓        ↓        ↓
                              writing   revise    harden   submit   defend   ← phase-skills
```

- **ideate / research** *(optional front)* — only for a paper that needs framing or a
  literature foundation (e.g. a review/theoretical paper, or motivating an empirical
  write-up). Skip when you already have a clear paper to write.
- **draft** → the `writing` skill (author + editor): produce `manuscript.md`.
- **revise** → the `revise` skill: prose improvement → `manuscript-revised.md`.
- **harden** → the `harden` skill: citation-verify + adversarial peer-review + integrity
  + stat-trap audit → `manuscript-final.md` + reports. (May loop back to `revise`.)
  For a thesis or dissertation, harden's Step 4 offers `committee-review` (rounds until two clean ones).
- **submit** → the `submit` skill: package for the target venue → `submission-package/`.
- **defend** → the `defend` skill: mastery/learning (anticipated Qs + Anki decks). Trains
  the author; ships nothing. Often run after acceptance / before a talk — also standalone.

## Artifact-coupled handoffs (the modularity contract — shared with study-pipeline)

All state lives in a **per-project folder** (default `research/<project>/`), not in this
orchestrator. Each phase REQUIRES + PRODUCES files; the pipeline checks which exist and
**starts at the first phase whose inputs are present** — so "I only want to harden this
draft" just runs `harden` on an existing `manuscript.md`/`manuscript-revised.md`.

| Phase | Requires | Produces |
|---|---|---|
| draft | (outline / results / notes) | `manuscript.md` |
| revise | `manuscript.md` | `manuscript-revised.md` + `revise-changelog.md` |
| harden | `manuscript-revised.md` (or `manuscript.md`) | `manuscript-final.md` + `harden-report.md` |
| submit | `manuscript-final.md` + target venue | `submission-package/` |
| defend | `manuscript-final.md` (or any content) | `defense-prep.md` + Anki decks |

## How to run

0. **Triage with `diagnose` (optional phase-0, recommended).** Before running phases,
   invoke the `diagnose` skill: it reads the request + inventories artifacts + assesses
   the content's actual state and returns the MINIMAL plan — which phases to run, which
   to skip, and any stated-intent↔actual-need mismatch. This prevents over-processing
   (e.g. "take to submission" on an already-clean draft → skip revise/harden, go to
   submit) and under-processing (a citation gap the request didn't mention). Run only
   the phases `diagnose` recommends. (Skip phase-0 only when the user named exact phases.)
1. **Determine the entry phase.** (If `diagnose` ran, use its plan.) Otherwise scan the
   project folder: run from the earliest phase whose input artifact is missing-downstream.
   (Have a `manuscript.md` and just want it publication-ready? Enter at `revise`. Have a
   `manuscript-final.md`? Enter at `submit` or `defend`.) Confirm the entry + the target
   venue (needed by `submit`).
2. **Run each phase** by invoking its skill in order; checkpoint the produced artifact to
   the project folder before the next phase. `harden` may send the manuscript back to
   `revise` (integrity issues that need rewriting) — loop until clean, then continue.
3. **Cross-cutting capabilities** are used within phases as needed, not as steps:
   `research` (lit), `notes` (Zettelkasten), `cite` (citation format + verify),
   `manuscript-figures` (figures drawn from the data, every value checked against its table),
   methodology/stats (researcher), `flashcards` (in `defend`).
4. **Stop at the phase the user asked for** — the pipeline is sugar; any phase is also
   invocable standalone.

## Position in the lifecycle

Part of the `-pipeline` family (canonical suffix `-pipeline`). Phases are
artifact-coupled standalone skills; this orchestrator is thin. Future siblings:
`review-pipeline`, `grant-pipeline`, `thesis-pipeline` — each another sequence over the
same phase library (build when needed).

## Status

v0.1.0 (Phase 1). Phase-skills: `writing` (draft), `revise`, `harden`, `submit`,
`defend`. Deterministic-Workflow backbone (the Workflow tool, for guaranteed-parallel +
resumable runs) is a later step; v0.1.0 runs the phases via the Agent tool + artifact
checkpoints.
