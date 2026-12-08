---
name: diagnose
description: Content-state-aware triage for research/academic work — reads what you ASK plus what the artifact ACTUALLY needs, and recommends the MINIMAL set of skills/phases to run (and which to skip). It changes nothing; it assesses + recommends a plan. Reconciles stated intent vs actual need so the system doesn't over-process (running a whole pipeline on a near-final draft) or under-process (skipping a citation check the content needs). USE WHEN unsure which skill/pipeline applies, "what does this need", "what should I run on this", "just look at this and tell me what to do", "triage this draft", "is this ready", "route this", or as the optional phase-0 of manuscript-pipeline / study-pipeline. NOT FOR doing the actual work (it only recommends — then you run the recommended skills) — and NOT a research phase that produces a lifecycle artifact.
---

# diagnose (v0.1.0 — #062)

The **content-state-aware router** for the research lifecycle. The pipelines already
route by (a) what you *say* and (b) which *artifacts exist*; `diagnose` adds the
missing third signal — **what the content actually needs** — and returns the
**minimal plan**: the smallest set of phase-skills that gets you to your goal, with
everything unnecessary skipped, and any *stated-intent ↔ actual-need* mismatch flagged.

It is **read-only** on your content. Like `defend` ships nothing — `diagnose` changes
nothing. Its output is a recommendation you (or a pipeline) then execute.

## What it is (and isn't)

- **A standalone cross-cutting SKILL** — like `cite`/`notes`/`research`, used across
  phases, not a step in the arc. Invocable on its own ("what does this draft need?").
- **The optional phase-0 of the pipelines** — `manuscript-pipeline` and
  `study-pipeline` call `diagnose` first to trim the run to the minimal phase-subset.
- **NOT a spine** (it doesn't run a sequence) and **NOT a lifecycle phase** (it
  produces a *plan*, not a `question.md`/`manuscript.md`-class artifact).

## Position in the lifecycle

```
[ request + artifacts + content ]
            │
        ┌── diagnose ──┐         ← phase-0 (optional); also standalone
        │  minimal plan │
        └──────┬───────┘
               ▼
   run only the recommended phase-skills
   (e.g. revise + cite  ·  or harden  ·  or the full manuscript-pipeline)
```

## How it works

1. **Parse stated intent.** What did the user actually ask for + their goal (publish?
   polish? lock a design? just check citations?).
2. **Inventory artifacts.** Inspect the project folder: which lifecycle artifacts exist
   (`question.md`, `design.md`, `data/`, `manuscript.md`, `manuscript-final.md`, …) →
   which phases are already done.
3. **Assess content state** — sample the actual content across dimensions, ideally in
   PARALLEL (cheap assessors via the Agent tool; this is the natural first use of the
   deterministic Workflow tool later):
   - **prose** — does it need `revise`? (clarity/flow/AI-isms/structure)
   - **citations** — missing, unverified, or contradicted? → `cite` / `harden`
   - **integrity** — plagiarism / voice / intellectual-smuggling flags? → `harden`
   - **statistics/methods** (if empirical) — stat-trap or soundness concerns? → `harden`/`analyze`/reviewer
   - **submission-readiness** — formatted for a target venue? → `submit`
   - **upstream gaps** (for new projects) — no question/design/prereg/data yet? → `ideate`/`design`/`prereg`/`analyze`
4. **Reconcile intent vs need.** If the user said "take to submission" but the draft is
   already clean → recommend skipping `revise`/`harden`, go straight to `submit`. If the
   user said "just polish" but a citation is fabricated → flag it and recommend adding a
   `harden`/`cite` pass (surfaced, not forced).
5. **Emit the minimal plan** (`diagnosis.md`): ordered list of skills/phases to RUN, the
   ones to SKIP (with why), any flagged mismatches, and a one-line recommended command.
   Then either hand off to the relevant skill(s)/pipeline, or — if invoked standalone —
   present the plan for the user to approve.

## Artifact contract

- **REQUIRES:** a request (intent) + at least one of {a content file/draft, a project
  folder}. Works with as little as a single document.
- **PRODUCES:** `diagnosis.md` — the minimal plan (run / skip / mismatches / recommended
  next command). **No change to the content.**
- **Independently invocable**; also the optional phase-0 of `manuscript-pipeline` and
  `study-pipeline`.

## Operating rules

- **Recommend, don't do.** `diagnose` never edits, never runs the recommended phases
  itself — it produces the plan; execution is a separate, explicit step.
- **Minimal by default.** Recommend the *smallest* sufficient set; justify every phase
  included AND every phase skipped. Over-processing is a failure mode.
- **Surface mismatches, don't override.** When stated intent and actual need diverge,
  flag it and recommend — let the user decide; don't silently expand or shrink scope.
- **Cite the evidence.** Each recommendation names what in the content/artifacts drove it
  ("3 citations lack DOIs → cite"; "no analysis-plan.md but data/ present → design/prereg gap").
- **Cheap + fast.** Assessors sample, not exhaustively process — the goal is routing, not
  the work itself.

## When NOT to use

- When the user has already named the exact skill ("run revise") — just run it.
- To perform the work — `diagnose` only plans; the named skills do the work.

## Status

v0.1.0 (#062). Runs the assessors via the Agent tool; the deterministic-Workflow
backbone (guaranteed-parallel fan-out of assessors) is the planned upgrade — `diagnose`
is the canonical first candidate for it.

First validation run (2026-06-15, #069): exercised end-to-end on a known-answer fixture —
`fixtures/2026-06-15-cite-smoke/` (synthetic excerpt with seeded citation defects + its
cite-VERIFY artifacts + a `diagnosis.md`). Routing matched ground truth (citations→cite,
integrity→harden, upstream/empirical→skip). The fixture is a STRUCTURAL/routing fixture for
the Workflow port; numeric-threshold calibration still needs a real manuscript.

Workflow-backbone STRUCTURE built (2026-06-15, #070, proposal-stage):
`workflow/diagnose-triage.workflow.js` — guaranteed-parallel assessor fan-out + deterministic
routing, with thresholds flagged as PLACEHOLDERS. It is NOT yet the default path (diagnose
still runs assessors via the Agent tool); cutover awaits threshold calibration against a real
manuscript. See `synapse/changes/2026-06-15-070-diagnose-workflow-backbone/`.
