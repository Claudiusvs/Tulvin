---
name: prereg
description: Freeze the hypotheses, study design, and analysis plan into a registry-ready PRE-REGISTRATION document (OSF / AsPredicted / Registered Report). The GATE between planning and data collection — after prereg, anything not specified is "exploratory," not confirmatory. Orchestrates methodologist (verify the design + analysis plan are complete and lockable), author (write the prereg in the target registry's structure), and analyst (confirm the analysis plan is fully pre-specified). USE WHEN prereg, pre-registration, pre-register, OSF registration, AsPredicted, registered report, lock my hypotheses, lock my analysis plan, freeze the design, register before collecting data. NOT for designing the study (use design) or running the analysis after data (use analyze).
---

# prereg (v0.1.0 — #062)

**Phase 3 of the empirical research lifecycle.** Take a finished study design and
analysis plan and **freeze them** into a registry-ready pre-registration document. This
is the *gate* between planning and data: everything specified here is **confirmatory**;
everything you do later that is *not* specified here is, by definition, **exploratory**.
For a reproducibility-sensitive field, pre-registration is central, not optional — it is
the contract that lets a reader trust your confirmatory claims.

> Position in the `study-pipeline` arc (#062 `-pipeline` family, artifact-coupled):
>
> ```
> ideate → research → design → ★ prereg ★ → [collect] → analyze → draft → revise → harden → submit → defend
> ```
>
> `prereg` is a **standalone phase-skill** — independently invocable, and the third leg
> of `study-pipeline`. It does not design the study (that is `design`, which produces the
> inputs this skill freezes) and it does not touch data (that is `analyze`, after collection).
> `[collect]` is bracketed because data collection happens outside the system — prereg is
> the last thing you do before it.

## The gate (why this phase is non-negotiable)

The single function of this skill is to **lock the confirmatory plan before any data is
seen**. That lock is what makes the downstream confirmatory analysis credible. Concretely,
the prereg must close every degree of freedom that would otherwise permit p-hacking after
the fact:

- **Hypotheses** — directional, numbered, each tied to a specific test. No vague "we expect a relationship."
- **Sampling plan + stopping rule** — exact target N, *how* you decided it (power analysis), and the rule for when you stop collecting. "Optional stopping" without a sequential-testing correction is the classic leak; close it here.
- **Variables** — every independent, dependent, and control variable operationalized. No "we'll measure mood" without the instrument and scoring.
- **Analysis plan** — the exact model for each hypothesis, the covariates, the exclusions, and the multiple-comparison handling. Specified to the point that an independent analyst would run the same test.
- **Exclusions** — participant- and data-level exclusion rules, defined *before* you can see which exclusions help your result.
- **Confirmatory vs. exploratory split** — an explicit statement of what is locked (confirmatory) and what you reserve the right to explore (exploratory, reported as such).

If any of these is underspecified, the gate is leaky. The orchestration below exists
specifically to find and close those leaks before you register.

## Artifact contract

State lives in the per-project folder (default `research/<project>/`), shared with the
rest of `study-pipeline`. This phase reads the design artifacts and writes one prereg.

| Phase | Requires | Produces |
|---|---|---|
| **prereg** | `design.md` + `analysis-plan.md` (from the `design` phase) | `prereg.md` (registry-ready) + a chosen-registry note (OSF / AsPredicted / Registered Report) |

**`prereg.md`** is the registry-ready document. Its sections are exactly the lockable
elements above: **hypotheses · design · sampling plan + stopping rule · variables ·
analysis plan · exclusions · exploratory-vs-confirmatory split**, in the structure the
chosen registry expects.

**The chosen-registry note** records which registry was selected and why (see format
selection below). It travels with `prereg.md` so a later reader knows where the locked
plan was filed.

If `design.md` or `analysis-plan.md` is missing, stop and route the user back to the
`design` phase — there is nothing to freeze yet.

## Registry formats

Choose the target format first; it determines the structure `author` writes to.

- **OSF Pre-registration** — the general-purpose default (the OSF Prereg / "AsPredicted on OSF" template). Full sections, hosted on the Open Science Framework, gets a timestamped frozen registration + DOI. Use for most empirical studies.
- **AsPredicted** — nine fixed short questions, fast and lightweight. Use when the design is simple and you want a quick, citable lock without the full OSF apparatus.
- **Registered Report** — the design + analysis plan is peer-reviewed *before* data collection (Stage 1), and in-principle acceptance precedes results. The strongest form. Use when the target journal offers the Registered Report track and the question warrants it.

Record the choice (and the one-line rationale) in the chosen-registry note.

## How to run

1. **Check inputs.** Confirm `design.md` and `analysis-plan.md` exist in the project
   folder. If either is missing, route to `design` and stop. Confirm the target registry
   format with the user (OSF / AsPredicted / Registered Report); write the chosen-registry
   note.

2. **Verify the plan is lockable — methodologist.** Via the Agent tool, brief
   `methodologist` with the design + analysis plan and the explicit task:
   *audit for lockability.* It should confirm the design is complete and flag anything
   underspecified that would let researcher degrees of freedom (and thus p-hacking) in
   later — in particular: missing stopping rule, undefined exclusion criteria, vague
   operationalizations, hypotheses not tied to a specific test, and any "we'll decide
   later" gap. Return a list of leaks to close.

3. **Confirm the analysis plan is fully pre-specified — analyst.** Via the
   Agent tool, brief `analyst` to verify the analysis plan is specified to
   the point of reproducibility: the exact model/test for each hypothesis, all covariates,
   the data- and participant-level exclusion rules, and the multiple-comparison handling
   (Bonferroni / FDR / permutation / pre-registered family). Anything ambiguous is a leak;
   it returns the gaps.

4. **Close the leaks.** Resolve every gap surfaced in steps 2–3 *with the user* before
   writing. This is the point of the phase — do not paper over an unresolved degree of
   freedom in the prose. If a leak cannot be closed (genuinely undecidable before data),
   move that element explicitly into the exploratory section rather than leaving it vague
   in the confirmatory plan.

5. **Write the prereg — author.** Via the Agent tool, brief `author`
   to write `prereg.md` in the chosen registry's structure, with the locked content from
   steps 2–4. author already knows the OSF / AsPredicted / ClinicalTrials.gov
   templates and the confirmatory-vs-exploratory distinction; have it produce the full
   document with the seven lockable sections, and an explicit closing statement of the
   confirmatory-vs-exploratory split.

6. **Vibe-check before declaring the gate closed.** Pre-registration is a commitment you
   cannot cleanly walk back once filed. Call `mcp__vibe-check__vibe_check` with the locked
   plan before telling the user it is registry-ready; weigh the verdict. A `warn`/`fail`
   typically means a degree of freedom is still open.

7. **Checkpoint + hand off.** Write `prereg.md` and the chosen-registry note to the
   project folder. The user files `prereg.md` with the chosen registry (OSF freeze /
   AsPredicted submit / Registered Report Stage 1 submission) — that filing, not this
   skill, is the legal moment of registration. The locked plan then governs `analyze`
   (phase 5): the analyze phase reads `prereg.md` and treats anything not in it as
   exploratory.

## Orchestrated agents

| Agent | Role in this phase |
|---|---|
| **methodologist** | Verify the design + analysis plan are complete and lockable; flag every underspecification that would admit p-hacking later (stopping rule, exclusions, operationalization, hypothesis-to-test mapping). |
| **analyst** | Confirm the analysis plan is fully pre-specified — exact models, covariates, exclusions, multiple-comparison handling — to the reproducibility standard. |
| **author** | Write `prereg.md` in the target registry's structure (OSF / AsPredicted / Registered Report) with the locked content and the confirmatory-vs-exploratory split. |

These run via the Agent tool. methodologist and analyst can run in
parallel (both read the same design inputs, neither depends on the other); author
runs after both, on the cleaned-and-closed plan.

## Position in the lifecycle

Part of the #062 `-pipeline` family. Phase-skills are artifact-coupled and standalone;
`study-pipeline` is the thin orchestrator that sequences them. `prereg` sits between
`design` (its input producer) and `analyze` (its downstream consumer), with data
collection in between. The defining property of this phase: **it is a gate, and the gate
locks the confirmatory plan.**

## Status

v0.1.0 (#062). Standalone, independently invocable, third leg of `study-pipeline`.
Runs the three agents via the Agent tool with artifact checkpoints to the project folder.
