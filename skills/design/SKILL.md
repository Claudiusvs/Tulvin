---
name: design
description: Research study design, experimental methods, and the pre-registerable analysis plan (research methodology, NOT UI/visual design). Turns a research question into a concrete, pre-registerable protocol — operationalizes variables and conditions, chooses the paradigm and measures, determines sample size via power analysis, plans counterbalancing/randomization/blinding, identifies confounds, and writes the pre-specified statistical analysis plan. Orchestrates the methodologist, analyst, and validator agents. USE WHEN study design, experimental design, "design a study/experiment", research methods, methods section, power analysis, sample size, analysis plan, operationalize variables, choose measures, outcome measures, counterbalancing, randomization, blinding, identify confounds, paradigm design, fMRI/EEG paradigm, pre-registration prep. NOT FOR UI/visual/web design (use claude-design or the designer agent), figures, mockups, or graphic design — this is research methodology only.
---

# Design Skill — Study Design, Methods & Analysis Plan (v1.0.0)

Phase 2 of the research lifecycle. This skill turns a **research question** into a
**concrete, pre-registerable plan**: the experimental design, the methods, and the
pre-specified statistical analysis plan. It is the artifact that gets PRE-REGISTERED.
Methods are settled *here*, before prereg — not invented after data are in hand.

> **Scope guard (read this first):** this is **research study design**, the design of
> experiments and protocols. It is **not** visual, UI, or web design. For interface
> design route to `claude-design` or the `designer` agent. If a request is about
> mockups, wireframes, brand, or layout, this is the wrong skill.

## Position in the research lifecycle

```
ideate  →  DESIGN (you are here)  →  prereg  →  [collect]  →  analyze  →  …
question.md   design.md + analysis-plan.md      registration    data       results
```

Part of the #062 `-pipeline` family (artifact-coupled). Phase 2 of `study-pipeline`,
but **independently invocable** — point it at a `question.md` and it runs standalone.

## Artifact contract

| | Artifact | Description |
|---|---|---|
| **REQUIRES** | `question.md` | The output of `ideate`: research question, hypotheses, constructs, prior-art summary, target population. If absent, the skill will elicit the equivalents inline before proceeding. |
| **PRODUCES** | `design.md` | Full study/experimental design + methods: operationalized variables, conditions, paradigm, measures, sample size + power justification, counterbalancing/randomization/blinding, confound register, procedure, ethics/feasibility notes. |
| **PRODUCES** | `analysis-plan.md` | The *pre-specified* statistical plan: confirmatory hypotheses mapped to models, exact model specifications, exclusion/QC criteria, multiple-comparison strategy, the confirmatory/exploratory boundary. This is what locks at pre-registration. |

The two output files are written to the same directory as the input `question.md` (the
study's working folder) unless the caller specifies otherwise. They are the hand-off
package to the `prereg` phase verbatim — nothing in prereg should *invent* methods, only
format and register what `design.md` and `analysis-plan.md` already fix.

## When to activate

Activate on any of:
- "design a study / experiment", "help me design this", "what design should I use"
- "methods", "write the methods section", "operationalize <construct>"
- "power analysis", "what sample size do I need", "how many participants"
- "analysis plan", "pre-specify the analysis", "what models should I run"
- "choose measures", "which task/paradigm", "counterbalancing", "randomization", "blinding"
- "what confounds should I worry about"
- A `question.md` exists and the user wants to move to phase 2.

Do **not** activate for UI/visual/web design, figures, or graphic design (see scope guard).

## Domain grounding

Adapt recommendations to the user's specific domain and paradigm. For neuroimaging
studies (fMRI, EEG), prefer event-related designs for trial-wise contrasts, jittered
ITIs for deconvolution, and within-subject manipulations where item-level counterbalancing
is feasible. Carry neuroimaging-specific concerns (motion, habituation, scanner timing,
run structure, first-level/second-level modelling) into both the design and the analysis
plan. For other domains, apply the same principles (operationalization, confound control,
power, pre-specification) adapted to the paradigm.

## The agents this skill orchestrates

Delegate via the **Agent** tool. Brief each with (a) the specific sub-task, (b) success
criteria, (c) the relevant `question.md` context they would not otherwise have.

| Agent | Owns | Briefed with |
|---|---|---|
| **methodologist** | Design soundness; design-structure choice; confound identification + control; counterbalancing / randomization / blinding schemes; measure selection; neuroimaging paradigm optimization; ethics & feasibility; pre-registration readiness | The research question, hypotheses, population, constraints (budget, scanner time, recruitment) |
| **analyst** | Power analysis & sample size; the analysis-plan models (mixed-effects, SEM/mediation, multiple-comparison strategy); effect-size sourcing; exclusion-rule statistics; estimation-first reporting plan | Hypotheses → contrasts mapping, design structure from methodologist, expected effect sizes, data structure |
| **validator** | The **QC plan for the data to come** — pre-specified quality-control thresholds and exclusion criteria that belong in `analysis-plan.md` *before* collection (motion thresholds, tSNR floors, trial-count minima, attention-check rules, artifact-rejection criteria) | Modality (fMRI/EEG/behavioral), paradigm structure, planned exclusions |

These run **in sequence with dependencies**, not blindly in parallel:
`methodologist` fixes the design → `analyst` powers it and writes the
models → `validator` specifies the QC/exclusion plan that the analysis plan references.
Where sub-tasks are independent (e.g., measure-reliability lookup vs. confound enumeration)
they may be launched together.

## Workflow

### Phase 0 — Load the question
1. Read `question.md`. Extract: research question, hypotheses (directional where stated),
   constructs to operationalize, target population, prior-art effect sizes, constraints.
2. If `question.md` is missing or thin, elicit the gaps directly before continuing — do not
   guess the hypotheses. (Honor ask-when-unclear; the design is downstream of the question,
   never a substitute for it.)

### Phase 1 — Design structure (→ methodologist)
Delegate the design itself:
- Operationalize each construct into measurable independent and dependent variables; define
  every condition and level.
- Choose the design (within / between / mixed; event-related vs. block for imaging; RCT,
  crossover, longitudinal as the question demands) with explicit rationale.
- Build the counterbalancing / randomization / blinding scheme (concrete and implementable —
  e.g., Latin-square over condition order, item-set rotation across participants).
- Enumerate confounds (demographic, clinical, procedural, measurement, and for imaging:
  motion, habituation, timing) and pair each with a control strategy.
- Select measures with established reliability/validity in the population; name primary
  outcomes, secondary outcomes, and manipulation checks.
- Optimize the paradigm (trial timing, ITI jitter, run structure, trial counts per condition).

The methodologist's two vibe-check gates (design-complexity, sample-feasibility)
fire inside it — respect their verdicts.

### Phase 2 — Power & sample size (→ analyst)
- Source effect sizes from published literature (PubMed, bioRxiv, Semantic Scholar,
  or the user's reference library). Use a conservative estimate when the range is wide.
- Compute required N for the primary contrast at the stated power (0.80/0.90) and α, declaring
  every assumption (effect size, one/two-tailed, repeated-measures correlation). Add the
  attrition/exclusion buffer.
- Run a sensitivity analysis (minimum detectable effect at the achievable N).

### Phase 3 — Analysis plan (→ analyst, with validator)
- Map each **confirmatory** hypothesis to an exact model specification (e.g., for a Think/
  No-Think fMRI study: subject-level GLM with condition regressors → group-level mixed-effects
  contrast No-Think < Think on the recall-success ROI, FDR-corrected). Write the actual model
  formula, not a gesture at one.
- Draw the confirmatory/exploratory line explicitly; everything not pre-specified is exploratory.
- Specify the multiple-comparison strategy (FDR / cluster correction / Bonferroni) and why.
- Get the **validator** to pin the pre-registered QC + exclusion criteria
  (motion-scrubbing thresholds, tSNR floor, minimum usable trials/run, EEG artifact-rejection
  rule, behavioral attention-check exclusions) so the analysis plan references concrete numbers,
  not "as appropriate."
- State the estimation-first reporting plan (effect sizes with CIs alongside any p-values).

### Phase 4 — Assemble & gate
1. Write `design.md` (Phase 1–2 output) and `analysis-plan.md` (Phase 2–3 output) to the
   study folder.
2. Run `mcp__vibe-check__vibe_check` on the assembled plan before declaring it
   pre-registerable — this is a plan-commit point (design locks at prereg, which is costly to
   walk back).
3. Surface to the user: the design in one paragraph, the N with its key assumption, the primary
   confirmatory test, and any open decision that still needs their call. Then hand off to `prereg`.

## `design.md` — required sections

1. **Research question & hypotheses** (carried from `question.md`, directional where known)
2. **Variables** — operationalized IVs/DVs; covariates
3. **Design** — structure + rationale; for imaging: event-related/block, run structure
4. **Conditions** — every condition/level defined
5. **Participants** — population, inclusion/exclusion, recruitment
6. **Sample size** — target N + the power justification summary (full detail in analysis-plan)
7. **Measures** — primary / secondary / manipulation checks, with reliability notes
8. **Paradigm / procedure** — trial structure, timing, ITI, counterbalancing, session flow
9. **Counterbalancing / randomization / blinding** — the concrete scheme
10. **Confound register** — confound → control strategy, one row each
11. **Ethics & feasibility** — risk/benefit, consent, burden, scanner/recruitment constraints

## `analysis-plan.md` — required sections

1. **Confirmatory hypotheses** — numbered, each with its directional prediction
2. **Models** — exact specification per hypothesis (formula + estimator + software)
3. **Primary vs. secondary vs. exploratory** — the explicit boundary
4. **Multiple-comparison strategy** — method + justification
5. **Exclusion & QC criteria** — participant-level and trial-level, with concrete thresholds (from validator)
6. **Missing-data handling** — mechanism assumption + method
7. **Power & sensitivity** — full assumptions, required N, minimum detectable effect
8. **Reporting** — estimation-first; reporting guideline (CONSORT/STROBE/PRISMA as applicable)
9. **Deviations** — how planned deviations will be flagged

## Worked example (cognitive neuroscience)

```
question.md  →  "Does retrieval suppression reduce later recall of suppressed items,
                 and is the reduction tracked by reduced hippocampal engagement?"

Phase 1 (methodologist):
  Design     = within-subject Think/No-Think, event-related fMRI
  Conditions = Think | No-Think | Baseline (item-set rotated, Latin-square)
  Confounds  = item difficulty (counterbalanced), motion (scrubbing), habituation
               (run order), output interference (cued-recall test order)
  Measures   = primary: final cued-recall accuracy; neural: hippocampal BOLD,
               DLPFC BOLD; manipulation check: intrusion ratings

Phase 2 (analyst):
  Effect d ≈ 0.45 (conservative, from suppression literature) → within-subject,
  power 0.90, α .05 two-tailed, r between conditions ≈ .5  →  N ≈ 28; +15% buffer → recruit 32

Phase 3 (analyst + validator):
  Confirmatory H1: recall(No-Think) < recall(Baseline), paired contrast in a
    mixed-effects model: accuracy ~ condition + (1 | subject)
  Confirmatory H2: hippocampal BOLD(No-Think) < (Think), group GLM contrast,
    cluster-corrected p < .05 (voxelwise p < .001)
  QC (validator): exclude runs with >20% volumes FD>0.5mm; tSNR floor 40;
    drop participants with <8 usable No-Think trials; behavioral: drop if
    Baseline recall < 10% (floor) or > 90% (ceiling)
  → design.md + analysis-plan.md  →  prereg
```

(Numbers above are illustrative defaults — the agents source real effect sizes and set real
thresholds per study; do not ship the placeholders.)

## Operating rules

- **The question is upstream and canonical.** Do not redefine hypotheses; if `question.md`
  and the conversation conflict, ask.
- **Pre-specify, don't post-hoc.** Anything not written into `analysis-plan.md` before prereg
  is exploratory by definition. Hold that line.
- **Concrete over gestural.** "Latin-square counterbalancing of the three conditions across
  six item-sets," not "appropriate counterbalancing." "FD > 0.5 mm scrubbing," not "motion
  control." If the agent returns a gesture, send it back.
- **Vibe-check the locked plan.** Prereg is expensive to reverse; gate Phase 4.
- **Estimation-first.** Effect sizes with CIs, not p-values alone, in the reporting plan.
- **Cortex async-first** for any library effect-size search (`cortex_search_async_start` →
  `_async_status` → `_async_results`).

## Progressive disclosure

- **Tier 1 (always on):** this SKILL.md — routing, contract, workflow.
- **Tier 2 (on demand):** the three agents, loaded via the Agent tool when their phase runs.

The agents carry the deep methodological and statistical detail; this skill is the
orchestrator and the artifact contract.
