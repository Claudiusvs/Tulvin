---
name: analyze
version: 1.0.0
description: |
  Data-analysis phase of the research lifecycle. Takes COLLECTED data and turns
  it into TRUSTWORTHY results: quality-control the data (motion/artifacts,
  outliers, exclusions per the pre-registered criteria, preprocessing-output
  validation), run the PRE-REGISTERED confirmatory analyses EXACTLY as the plan
  specified, then any exploratory analyses CLEARLY MARKED as exploratory —
  reproducibility-first (re-runnable code, assumptions stated, uncertainty
  reported). The "what does the data say" phase — distinct from `design`/prereg
  (which fixes the plan, upstream) and `draft` (which writes it up, downstream).
  USE WHEN: "analyze", "analyze my data", "run the analysis", "statistical
  analysis", "data QC", "quality-control the data", "run the pre-registered
  analyses", "fit the model", "run the model", "results", "produce the results",
  "exploratory analysis", "is my data clean". NOT FOR fixing the design or
  computing power before data exists (use `design`/prereg) or writing the results
  up into prose (use the `writing` skill / `draft`).
triggers:
  - "analyze"
  - "analyze my data"
  - "run the analysis"
  - "statistical analysis"
  - "data QC"
  - "quality-control the data"
  - "run the pre-registered analyses"
  - "fit the model"
  - "run the model"
  - "results"
  - "produce the results"
  - "exploratory analysis"
---

# Analyze — Data-Analysis Phase (v1.0.0)

`analyze` is the phase that asks one question of a dataset: **what does the data
actually say — and can you trust it?** Not "is the design sound" (that is
`design`/prereg, upstream, before any data exists) and not "how do we write it
up" (that is `draft` / the `writing` skill, downstream) — but: given the data
you collected and the plan you pre-registered, produce results that would
survive an honest audit.

It answers that by running three stages **in pipeline order** — QC the data,
run the pre-registered confirmatory analyses *exactly as planned*, then any
exploratory analyses *clearly fenced off as exploratory* — and consolidating
into one results document, the analysis code/outputs, and a QC report.

The crucial rule, enforced end-to-end: **the confirmatory/exploratory boundary
the pre-registration set is honored.** Anything not in `analysis-plan.md` is
exploratory and is labelled exploratory. No exploratory finding is reported as
confirmatory. This is the line that makes the results trustworthy; the whole
phase exists to hold it.

## Position in the lifecycle

`analyze` is a phase in the #062 `-pipeline` family — a set of
**artifact-coupled standalone phases**. Each phase reads the artifacts the prior
phase produced, does its work, and writes the next artifact; each is also
independently invocable on its own.

```
… → design/prereg → [collect] → ANALYZE → draft → revise → harden → submit → defend
                                  └── you are here
```

- **`design`/prereg** (upstream) fixed the plan: it produced `analysis-plan.md`
  — the pre-registered hypotheses, models, exclusion criteria, and
  multiple-comparison strategy. That document is **canonical and binding** here.
- **`[collect]`** (upstream, often offline/in-lab) produced `data/` — the raw
  and/or preprocessed data this phase consumes.
- **`analyze`** QCs the data and runs the plan, emitting `results.md`,
  `analysis/` (code + outputs), and `qc-report.md`.
- **`draft`** (downstream — the `writing` skill) turns `results.md` into the
  Methods + Results prose, with APA-grade statistical reporting.

It is also a phase called by the higher-level `study-pipeline` orchestrator,
which sequences the full empirical arc (ideate → design → prereg → [collect] →
**analyze** → draft → revise → harden → submit → defend).

**Looping back.** `analyze` is honest about its limits. If QC forces exclusions
that drop the sample below the pre-registered power floor, or if an assumption
the plan depended on is violated, `analyze` does not quietly improvise — it
flags it and recommends a loop back to `design`/prereg (e.g. a planned
sensitivity analysis, a robust-method substitution that was pre-specified, or a
documented deviation). It never manufactures a finding the data won't support.

## Artifact Contract

**REQUIRES (input)**
- **`data/`** — the collected data. Raw acquisitions and/or preprocessing
  outputs (e.g. fMRIPrep / SPM / FreeSurfer / EEGLAB derivatives, behavioral
  CSV/TSV). BIDS layout preferred for neuroimaging.
- **`analysis-plan.md`** — the **pre-registered** plan from `design`/prereg: the
  confirmatory hypotheses, the exact models (mixed-effects / GLM / mediation /
  ML as planned), the exclusion criteria, the multiple-comparison correction,
  and the pre-specified sensitivity/robustness analyses. This is binding.
  If it is absent, **stop and ask** — without it there is no confirmatory/
  exploratory boundary to enforce, and `analyze` will not invent one.

**PRODUCES (output)**
- **`results.md`** — the results, in two clearly-fenced sections:
  **(1) Confirmatory** first — one result per pre-registered hypothesis, in the
  order the plan listed them, each tied to its planned model; then
  **(2) Exploratory** — everything not pre-registered, under an explicit
  `## Exploratory (not pre-registered)` heading, each finding marked exploratory
  inline. Effect sizes + CIs accompany every p-value; assumptions and any
  deviations from plan are stated.
- **`analysis/`** — the re-runnable analysis code (R / Python — `lme4`/`brms`,
  `statsmodels`/`scikit-learn`/`PyMC` as the plan dictates) plus its outputs:
  model objects, tables, and diagnostic + results figures. Session info /
  package versions captured so another person can re-run it.
- **`qc-report.md`** — the data-quality report: metrics per subject/session,
  exclusions made with the pre-registered criterion each one satisfied,
  resulting sample size, and the methods-section-ready QC paragraph.

**Independently invocable** — run `analyze` on any `data/` + `analysis-plan.md`
pair at any time.
**Also a pipeline phase** — `study-pipeline` calls it between `[collect]` and
`draft`.

## How it works

`analyze` is an orchestrator. It does not do the QC or the modeling itself — it
launches the analytical specialists via the **Agent tool** (`subagent_type`) in
**pipeline order** (each stage's output is the next stage's input), guarded
throughout by `analyst` for the subfield statistical traps. Brief the specialists
with the data modality (e.g. fMRI, EEG, behavioral) context.

### Step 0 — Resolve inputs and load the plan

Locate `data/` and `analysis-plan.md`. **If `analysis-plan.md` is missing, stop
and ask** — the boundary cannot be enforced without it. Read the plan and
extract, explicitly: (a) the confirmatory hypotheses + their exact models, (b)
the exclusion criteria and thresholds, (c) the multiple-comparison correction,
(d) the pre-specified sensitivity/robustness analyses, (e) the power floor /
target N. Note the data modality (fMRI / EEG / MEG / behavioral) — it
determines the QC protocol and the model family.

### Step 1 — QC the data → `validator`

`subagent_type: validator`
> Quality-control the collected data **against the plan's pre-registered
> exclusion criteria** — do not invent new thresholds. For fMRI: framewise
> displacement / DVARS, tSNR, registration quality, preprocessing-output
> validation (fMRIPrep / SPM / FSL / FreeSurfer), confound-regression sanity.
> For EEG/MEG: ICA-based artifact detection, bad-channel detection, epoch
> rejection, filtering/re-referencing validation. For behavioral: outlier
> detection (per the plan's rule), attention/validity checks, missing-data
> pattern, implausible RTs. Return per-subject PASS/FLAG, the exclusion list
> (each exclusion tagged with the pre-registered criterion it met), the
> resulting N, and the methods-ready QC paragraph → write `qc-report.md`.

**Gate after QC.** If exclusions drop N below the pre-registered power floor, or
if a systematic quality problem affects the design, do **not** proceed silently.
Flag it (Step 4) and recommend a loop to `design`/prereg or invoke the plan's
pre-specified contingency.

### Step 2 — Run the pre-registered (confirmatory) analyses → `analyst`

`subagent_type: analyst`
> Run the **confirmatory** analyses **exactly as `analysis-plan.md` specifies** —
> the planned models (mixed-effects / GLM / mediation / ML), on the QC'd
> retained sample, with the pre-registered multiple-comparison correction. Check
> the model assumptions the plan rests on; if violated, apply only the
> *pre-specified* robust/sensitivity alternative (a new method not in the plan
> is exploratory, not confirmatory). Report estimation over testing: effect
> sizes with CIs alongside every p-value. Produce re-runnable code + outputs +
> diagnostics → `analysis/`, and the confirmatory section of `results.md`, one
> result per pre-registered hypothesis in plan order. For ML, honor the planned
> validation scheme; keep test data untouched until the locked evaluation.

### Step 3 — Run exploratory analyses (clearly marked) → `analyst`

`subagent_type: analyst`
> Run any analyses the user wants that are **not** in `analysis-plan.md` — these
> are **exploratory by definition**. Same rigor (effect sizes, CIs, diagnostics,
> re-runnable code), but every output lands under
> `## Exploratory (not pre-registered)` in `results.md` and is marked exploratory
> inline. The provenance of each hypothesis (a priori vs post-hoc) travels with
> its result. Do not re-label any exploratory finding as confirmatory under any
> framing.

### The guard rail — `analyst` (runs across Steps 1–3)

`subagent_type: analyst``analyst` (router → `validator`)
> Throughout, `analyst``analyst` is the rigor lens for the domain-specific
> stat-traps that specifically threaten this phase:
> - **Double-dipping / circular analysis** — selecting voxels/electrodes/trials
>   on a contrast and then testing that same contrast on the same data.
> - **Forking paths** / researcher degrees of freedom — undisclosed analytic
>   flexibility silently inflating the false-positive rate.
> - **Uncorrected multiple comparisons** — mass-univariate maps, many ROIs/
>   electrodes/time-windows without the planned cluster/FDR/permutation control.
> - **Exploratory-as-confirmatory** (HARKing) — the cardinal sin of this phase:
>   a post-hoc result dressed up as a pre-registered prediction.
> Use `analyst` to brief the design-aware constraints into Steps 1–3, to vet
> the returned analyses before consolidation, and to re-delegate any stage that
> trips a trap. For deep cognitive-neuroscience analytical work `analyst` is
> the right seat (it owns the `analysis/` Zettelkasten wing); call the
> specialists directly only if `analyst` is unavailable.

### Step 4 — Consolidate

Assemble `results.md` with **confirmatory first, exploratory second** under its
explicit heading; never interleave them. Verify the confirmatory section maps
one-to-one onto the pre-registered hypotheses and uses the planned models.
Record every deviation from plan with its justification. Confirm `analysis/` is
re-runnable (versions captured) and `qc-report.md` documents each exclusion's
pre-registered criterion. State assumptions and report uncertainty (CIs, not
just points) throughout.

### Vibe-check before destructive or boundary-risking actions

Before overwriting an existing `results.md`/`analysis/`, before finalizing
exclusions that cross the power floor, or before any framing that risks blurring
the confirmatory/exploratory line, call `mcp__vibe-check__vibe_check` with the
plan and weigh the verdict — Weigh the vibe-check verdict before proceeding. A `warn`/`fail`
here usually means you are about to repeat a known statistical mistake.

## Agents orchestrated

| Stage | Agent (`subagent_type`) | Does |
|-------|------------------------|------|
| 1. QC (data trustworthy?) | `validator` | Motion/artifacts, tSNR, outliers, preprocessing-output validation, **exclusions per the pre-registered criteria** → `qc-report.md` |
| 2. Confirmatory (planned) | `analyst` | Runs the **pre-registered** models (mixed-effects/GLM/mediation/ML) exactly as planned, with assumption checks + effect sizes + CIs + re-runnable code |
| 3. Exploratory (marked) | `analyst` | Runs not-pre-registered analyses, same rigor, **fenced + labelled exploratory** |
| Guard (Steps 1–3) | `analyst` → `validator` / `analyst` | Stat-trap rigor lens: double-dipping, forking paths, multiple comparisons, exploratory-as-confirmatory |

## Benchmarks referenced

- **`analysis-plan.md`** — the pre-registered plan is the binding benchmark for
  what counts as confirmatory. The boundary it sets is non-negotiable here.
- **APA 7th statistical reporting** (`skills/cite/SKILL.md`) — the
  format benchmark for stats in `results.md` (e.g. `t(28) = 3.45, p = .002,
  d = 0.82`; effect sizes + CIs with every p-value).
- **Reproducibility** — re-runnable code with captured session info / package
  versions; assumptions stated; uncertainty reported. A result that can't be
  re-run isn't a result yet.
- **Cortex async-first** — if methods/prior-pipeline literature is needed,
  `analyst``analyst` uses available research tools
  (`cortex_search_async_start` → `_async_status` → `_async_results`; never the
  synchronous forms — they time out), using async search methods where available.

## When NOT to use `analyze`

- No data yet — you need the design, power calc, or pre-registration →
  **`design`/prereg**.
- The results exist and you need them written into Methods/Results prose →
  **`draft`** / the `writing` skill.
- You only need a one-off QC check on a dataset → call `validator`
  directly.
- You only need a single model fit, no QC and no boundary to enforce → call
  `analyst` directly.
- The pre-registered plan needs to *change* (not just be executed) → loop back
  to **`design`/prereg** and document the deviation; don't improvise it here.

## Directory structure

```
skills/analyze/
├── SKILL.md          # This file — orchestration + artifact contract
└── workflows/        # (reserved for future per-stage standalone workflows)
```

## Success criteria

- ✅ Inputs resolved; `analysis-plan.md` loaded (or `analyze` stopped and asked).
- ✅ QC run against the **pre-registered** exclusion criteria → `qc-report.md`
     (each exclusion tagged with its criterion; resulting N stated).
- ✅ Power-floor gate checked after exclusions; contingency/loop flagged if breached.
- ✅ Confirmatory analyses run **exactly as planned**, one per pre-registered
     hypothesis, with assumptions checked, effect sizes + CIs reported.
- ✅ Exploratory analyses fenced under `## Exploratory (not pre-registered)` and
     labelled inline — never reported as confirmatory.
- ✅ Stat-traps (double-dipping, forking paths, multiple comparisons,
     exploratory-as-confirmatory) screened via `analyst`.
- ✅ `results.md` (confirmatory first, exploratory second), re-runnable
     `analysis/` (versions captured), and `qc-report.md` all written.
- ✅ Every deviation from plan documented with justification; uncertainty reported.
