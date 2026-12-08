---
name: study-pipeline
description: Orchestrates the FULL empirical research arc — from a research question all the way to defense. Sequences the lifecycle phase-skills ideate → design → prereg → [collect] → analyze → draft → revise → harden → submit → defend, passing artifacts between them so you can start at ANY phase whose inputs already exist. USE WHEN start a new study, run a study end-to-end, take a research question through to publication, plan and run an empirical study, full research pipeline, from idea to paper, run my whole project. For writing up EXISTING work or a non-empirical paper (no new design/data), use manuscript-pipeline instead. NOT for a single phase in isolation (invoke that phase's skill directly).
---

# study-pipeline (v0.1.0 — #062)

The **full empirical arc**: take a research question from idea to a submitted,
defended study. A **thin orchestrator** — it does not re-implement any phase; it
sequences the standalone phase-skills and passes **artifacts** between them.

> Sister spine: **`manuscript-pipeline`** runs the *authoring→publication* arc only
> (≈ this pipeline's back half — draft → revise → harden → submit → defend). Same
> shared phase-skills, shorter sequence; not redundant. (#062, `-pipeline` family.)

## The sequence (10 phases + a real-world checkpoint)

```
ideate → design → prereg → [COLLECT] → analyze → draft → revise → harden → submit → defend
  ↓        ↓        ↓          ↓           ↓        ↓        ↓        ↓        ↓        ↓
ideate   design   prereg   (real world) analyze  writing  revise   harden   submit   defend  ← phase-skills
```

- **ideate** → `question.md` (RQ + hypotheses).
- **design** → `design.md` + `analysis-plan.md` (study design + methods + analysis plan — the pre-registerable artifact).
- **prereg** → `prereg.md` (freezes hypotheses + design + analysis plan; the GATE — after this, unplanned analyses are exploratory).
- **[collect]** → data collection: REAL-WORLD, outside the AI pipeline. A checkpoint + materials prep (stimuli, scripts, consent), not an AI "run". The pipeline pauses here until `data/` exists.
- **analyze** → `results.md` (+ outputs): QC + the pre-registered confirmatory analyses; exploratory clearly separated.
- **draft** → the `writing` skill → `manuscript.md`.
- **revise** → prose improvement → `manuscript-revised.md`.
- **harden** → citation-verify + adversarial peer-review + integrity + stat-trap audit → `manuscript-final.md` (may loop back to `revise`).
- **submit** → package for the target venue → `submission-package/`.
- **defend** → mastery/learning (anticipated Qs + Anki decks); trains the author.

## Artifact-coupled handoffs (shared contract with manuscript-pipeline)

All state lives in a **per-project folder** (default `research/<project>/`), not in
this orchestrator. Each phase REQUIRES + PRODUCES files; the pipeline checks which
exist and **starts at the first phase whose inputs are present** — so you can resume
a half-finished study, or jump straight to `analyze` once `data/` lands.

| Phase | Requires | Produces |
|---|---|---|
| ideate | (seed idea) | `question.md` |
| design | `question.md` | `design.md` + `analysis-plan.md` |
| prereg | `design.md` + `analysis-plan.md` | `prereg.md` |
| (collect) | `prereg.md` | `data/` + `materials/` (real-world) |
| analyze | `data/` + `analysis-plan.md` | `results.md` + outputs |
| draft | `results.md` + `question.md` | `manuscript.md` |
| revise | `manuscript.md` | `manuscript-revised.md` |
| harden | `manuscript-revised.md` | `manuscript-final.md` + reports |
| submit | `manuscript-final.md` + venue | `submission-package/` |
| defend | `manuscript-final.md` | `defense-prep.md` + Anki decks |

## How to run

0. **Triage with `diagnose` (optional phase-0, recommended).** Invoke the `diagnose`
   skill first: it reconciles the request + artifacts present + actual content/upstream
   state and returns the MINIMAL plan (which phases to run/skip, mismatches flagged).
   For a brand-new project it'll point you at `ideate`; for a half-finished one it'll
   start you at the right phase. Run only what `diagnose` recommends. (Skip only when
   the user named exact phases.)
1. **Determine the entry phase** (use the `diagnose` plan if it ran) by scanning the
   project folder for the earliest missing downstream artifact; confirm entry + (later)
   target venue with the user.
2. **Run each phase** by invoking its skill in order; checkpoint the produced
   artifact before the next phase. **Hard pause at [collect]** — wait for real data.
   `harden` may loop back to `revise`.
3. **Honor the pre-registration gate:** once `prereg.md` exists, `analyze` runs the
   confirmatory plan as written; anything else is flagged exploratory.
4. **Cross-cutting capabilities** are used within phases, not as steps: `research`
   (lit, heavy in ideate + draft), `notes`, `cite`, methodology/stats (researcher),
   `flashcards` (in defend).
5. **Stop where the user asked** — every phase is also invocable standalone.

## Position in the lifecycle

The canonical full-arc member of the #062 `-pipeline` family (suffix `-pipeline`).
Phases are artifact-coupled standalone skills; this orchestrator is thin. Future
siblings: `review-pipeline`, `grant-pipeline`, `thesis-pipeline` (build when needed).

## Status

v0.1.0 (#062 Phase 1). Runs phases via the Agent tool + artifact checkpoints; a
deterministic-Workflow backbone (guaranteed-parallel + resumable) is a later step.
