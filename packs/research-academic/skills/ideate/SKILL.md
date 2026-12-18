---
name: ideate
version: 1.0.0
description: |
  Ideation phase of the research lifecycle — the FRONT of an empirical study.
  Turns a seed idea or domain into a sharp, defensible research question with
  testable hypotheses: grounds it in the background literature, names the gap it
  fills, builds the theoretical rationale, and stress-tests feasibility (can it
  actually be operationalized and powered?). The "what should I study, and is it
  worth doing" phase — distinct from `design` (how to run it) and `prereg` (lock
  it in). USE WHEN: "ideate", "research question", "develop a hypothesis",
  "brainstorm a study", "what should I study", "find a gap", "frame a research
  idea", "sharpen my question", "is this worth studying", "turn this idea into a
  study". NOT FOR designing the experiment once the question is fixed (use
  `design`), preregistering it (use `prereg`), or running the analysis.
triggers:
  - "ideate"
  - "research question"
  - "develop a hypothesis"
  - "brainstorm a study"
  - "what should I study"
  - "find a gap"
  - "frame a research idea"
  - "sharpen my question"
  - "is this worth studying"
---

# Ideate — Ideation Phase (v1.0.0)

`ideate` is the phase that asks one question of a half-formed idea: **what,
exactly, is worth studying here — and could it actually be done?** Not "how do
I run it" (that is `design`) and not "how do I lock it in" (that is `prereg`) —
but: given this seed, what is the sharpest research question, what theory
predicts it, what gap does it fill, and would an honest feasibility check let
it survive?

It answers that by grounding the idea in the literature, sharpening it through
structured framing, and pressure-testing whether it can be operationalized and
powered — then emitting a single artifact, `question.md`, that the rest of the
study pipeline builds on.

## Position in the lifecycle

`ideate` is the **first** phase of the `-pipeline` family — a set of
**artifact-coupled standalone phases**. Each phase reads an upstream artifact,
does its work, and writes the next; each is also independently invocable.

```
IDEATE → design → prereg → …
  └── you are here
```

- **`ideate`** (you are here) takes a seed idea / domain and emits
  `question.md` — the research question, hypotheses, theoretical rationale, the
  gap, and a feasibility note.
- **`design`** (downstream) takes `question.md` and works out *how* to test it:
  paradigm, conditions, measures, sampling, analysis plan.
- **`prereg`** (further downstream) locks the design into a preregistration.

It is also the first phase called by the higher-level `study-pipeline`
orchestrator, which sequences the whole chain from idea to manuscript.

> **Note — `design`, `prereg`, and the `*-pipeline` skills are the other
> phases.** If they are not yet on disk in this stack, `ideate` still runs
> standalone: it requires only a seed idea or a domain. The lifecycle
> references above describe the intended composition, not a hard dependency.

## Artifact Contract

**REQUIRES (input)**
- A **seed idea or domain** — anything from a one-line hunch ("does retrieval
  suppression leave a measurable trace on intrusive memories?") to a broad area
  ("I want to study cognitive control in dissociation"). The looser the seed,
  the more `ideate` leans on its background-search and framing steps to
  converge it.
- Optionally: constraints the user already knows — sample access, available
  methods (fMRI / EEG / behavioral / clinical), time/budget, prior data. These
  feed the feasibility check directly.

**PRODUCES (output)**
- **`question.md`** — the single ideation artifact. Its required sections:
  1. **Research question** — one sharp, answerable question (with sub-questions
     if warranted), stated specifically enough that a study could answer it.
  2. **Hypotheses** — one or more *testable*, directional-where-justified
     predictions, each phrased so it could be confirmed or falsified, with the
     mechanism each one implies.
  3. **Theoretical rationale** — the theory/model that predicts the hypotheses,
     and why; the conceptual chain from construct to prediction.
  4. **The gap** — what the existing literature does and does not establish, and
     precisely where this question sits in (or against) it. Grounded in cited
     background, not assertion.
  5. **Feasibility note** — an honest can-this-be-done read: can the constructs
     be operationalized into measurable variables, is the predicted effect
     plausibly powerable at a realistic sample size, and what are the obvious
     confounds or showstoppers. Ends with a GO / SHARPEN / RECONSIDER verdict.

**Independently invocable** — run `ideate` on any seed at any time.
**Also a pipeline phase** — `study-pipeline` calls it first, then hands
`question.md` to `design`.

## How it works

`ideate` is an orchestrator. It does not do the literature search, the
testability check, or the framing itself — it launches specialists via the
**Agent tool** (`subagent_type`), then synthesizes their returns into
`question.md`.


### Step 0 — Resolve the seed

Read the seed. If it is a tight one-liner, proceed. If it is a broad domain,
note that convergence (not just grounding) is the job, and say so to the user.
Capture any constraints the user supplied (sample, method, budget) — they gate
the feasibility step. If the seed is too vague to act on at all ("study
memory"), ask one or two sharpening questions before launching agents; do not
launch a literature sweep against an empty target.

### Step 1 — Ground + find the gap (`researcher` / `research`)

Launch background literature work to establish what is known and where the
opening is. Prefer **`researcher`** (`subagent_type: researcher`) for sourced,
citation-grounded synthesis; fall back to the `research` skill if the
researcher agent is unavailable.

> Brief: the seed (and any converged framing), the discipline, and the ask —
> *what does the literature establish on this construct, what are the open
> disagreements, and where is the genuine gap a new study could fill?* Require
> citations (academic-first hierarchy: Cortex / Zotero → pubmed / biorxiv /
> tooluniverse → web). Return: a short state-of-the-field synthesis, the
> candidate gap(s), and the key theoretical accounts in play.

### Step 2 — Frame + sharpen (`thinking`)

Turn grounded background into a *sharp* question and candidate hypotheses.
Use the **`thinking`** skill (its **first-principles** mode when the seed rests on
a shaky inherited assumption that needs decomposing to axioms before rebuilding
the question).

> Goal: convert "an interesting area" into one answerable question plus
> falsifiable hypotheses, each tied to a mechanism a theory predicts. First
> principles earns its place when the seed smuggles in an assumption worth
> challenging ("*is* suppression-induced forgetting really the right frame, or
> is it retrieval competition?") — decompose, then rebuild the question on
> verified ground.

### Step 3 — Test testability + feasibility (`stress-test` skill, research profile)

Pressure-test whether the sharpened question can actually become a study.
Use the **`stress-test`** skill (research profile: the methodology and statistics roles attack, resolved through `capabilities`), or launch the methodology role directly with a methodological brief.

> Brief: the candidate question + hypotheses. Ask three things:
> **(a) Operationalization** — can each construct be turned into a measurable
> variable with an established or buildable paradigm? **(b) Power** — is the
> predicted effect plausibly detectable at a realistic sample size (a
> back-of-envelope feasibility power read, not a final calculation — that is
> `design`'s job)? **(c) Confounds / showstoppers** — what would threaten the
> inference, and is any of it fatal at the idea stage? Return a
> GO / SHARPEN / RECONSIDER read with the reasoning.

Steps 1 and 2 can run with Step 1 first (grounding informs framing); Step 3
runs once there is a candidate question to test. If the feasibility read comes
back SHARPEN, loop the question back through Step 2 before writing.

### Step 4 — Synthesize `question.md`

Weave the three returns into the five-section artifact above. The question and
hypotheses come from Step 2, grounded by Step 1's citations; the gap section is
Step 1's synthesis made precise; the feasibility note is Step 3's verdict
written up. Write `question.md`. Do not invent findings the literature step did
not return — an unsupported gap claim is the ideation-stage version of
intellectual smuggling.

### Step 5 — Hand off

Report the question, the headline hypotheses, and the feasibility verdict. If
the verdict is GO, hand `question.md` forward to `design` (or tell the user it
is ready for `design`). If SHARPEN or RECONSIDER, say what specifically needs
to change before the idea is worth designing around.

## Agents orchestrated

| Step | Agent / skill | Produces |
|------|---------------|----------|
| Ground + find gap | **`researcher`** (`researcher`) → fallback `research` skill | State-of-field synthesis, candidate gap, theoretical accounts (cited) |
| Frame + sharpen | **`thinking`** skill (lenses, first-principles mode) | Sharpened question + falsifiable, mechanism-tied hypotheses |
| Testability + feasibility | **`stress-test`** skill (research profile) | Operationalization + power + confound read; GO/SHARPEN/RECONSIDER |
| Synthesize | self | `question.md` (five sections) |

## Operating rules

- **Ground the gap; never assert it.** Every claim about what the field does or
  does not know traces to a citation from Step 1. No sourced gap → no gap.
- **Hypotheses must be falsifiable.** If a prediction cannot be confirmed *or*
  refuted by an achievable study, it is not a hypothesis yet — send it back to
  Step 2.
- **Feasibility is part of the deliverable, not a footnote.** A brilliant
  unpowerable question fails ideation. The note's verdict is load-bearing.
- **Sharpen before you proceed.** A broad seed is converged here, not punted to
  `design`. `design` should receive one answerable question, not an area.
- **Don't do `design`'s job.** `ideate` stops at *what* and *whether worth it*.
  The paradigm, the conditions, the final power calculation, the analysis plan
  — all `design`. A rough feasibility power read is in scope; a full one is not.
- **Vibe-check before overwriting.** Before overwriting an existing
  `question.md`, call `mcp__vibe-check__vibe_check` with the plan and weigh the verdict.

## When NOT to use `ideate`

- The question is already fixed and you need the experiment worked out →
  **`design`**.
- The design is set and you need to preregister it → **`prereg`**.
- You just want a literature review with no question to forge → call the
  `research` / `research` skill directly.
- You only want adversarial critique of an existing idea → use **`stress-test`**
  on its own.

## Quick examples

**Tight seed → sharp question**
```
User: "Does retrieval suppression leave a measurable trace on later intrusions?"
→ Step 1 (researcher): think/no-think + intrusion literature, the open gap on
  trace-level effects, the inhibitory-control account
→ Step 2 (thinking): question + falsifiable hypotheses tied to mechanism
→ Step 3 (stress-test): intrusion measurement operationalizable? effect powerable?
  confounds? → GO
→ Returns: question.md (GO)
```

**Broad domain → converged study**
```
User: "I want to study cognitive control in dissociation. What should I study?"
→ Step 0: flag that convergence is the job; capture sample/method constraints
→ Step 1 (researcher): map the field, surface 2–3 candidate gaps
→ Step 2 (thinking, first-principles mode): challenge the "dissociation = control deficit"
  framing, rebuild a precise question on the strongest gap
→ Step 3 (stress-test): feasibility of the candidate → SHARPEN (sample too hard)
  → loop to Step 2 → GO on the revised framing
→ Returns: question.md (GO) with the discarded alternatives noted
```

**Feasibility kill**
```
User: "Brainstorm a study on real-time hippocampal trace decay in humans."
→ Step 3 (stress-test): no human paradigm operationalizes single-trace decay at
  the needed resolution; not powerable → RECONSIDER
→ Returns: question.md with a RECONSIDER verdict and the nearest feasible
  reframing, rather than a study that cannot be run
```

## Directory structure

```
skills/ideate/
└── SKILL.md          # This file — orchestration + artifact contract
```

## Success criteria

- ✅ Seed resolved (broad domains converged, not punted downstream).
- ✅ Background grounded with citations; the gap is sourced, not asserted.
- ✅ Question is sharp and answerable; hypotheses are testable / falsifiable.
- ✅ Theoretical rationale connects construct → mechanism → prediction.
- ✅ Feasibility note delivers an honest GO / SHARPEN / RECONSIDER verdict.
- ✅ `question.md` written with all five sections.
- ✅ Hand-off made: ready for `design`, or specific sharpening named.
