---
name: harden
version: 1.0.0
description: |
  Defense-proofing / integrity phase of the research lifecycle. Makes a near-final
  manuscript HOLD UP under scrutiny: verify every citation against its source,
  run adversarial pre-submission peer review (including the viva-grade Forensic
  Defense Audit), check integrity (plagiarism, authorial voice, intellectual
  smuggling), and stress-test statistical and methodological claims. The "does it
  hold up" phase — distinct from `revise` (prose improvement) and `submit`
  (packaging). USE WHEN: "harden", "verify citations", "integrity check",
  "pre-submission audit", "peer review my draft", "make this bulletproof",
  "defense-proof", "check for plagiarism / intellectual smuggling",
  "stress-test claims", "will this survive review", "viva prep", "forensic audit",
  "are my stats sound", "fact-check my references". NOT FOR prose/clarity editing
  (use `revise`) or submission packaging — cover letters, formatting, bibliography
  export (use `submit`).
triggers:
  - "harden"
  - "verify citations"
  - "integrity check"
  - "pre-submission audit"
  - "peer review my draft"
  - "make this bulletproof"
  - "defense-proof"
  - "check for plagiarism"
  - "intellectual smuggling"
  - "stress-test claims"
  - "will this survive review"
  - "forensic defense audit"
---

# Harden — Integrity / Defense-Proofing Phase (v1.0.0)

`harden` is the phase that asks one question of a manuscript: **does it hold
up?** Not "is it well-written" (that is `revise`) and not "is it packaged for
the journal" (that is `submit`) — but: when a hostile reviewer, a viva
examiner, or a research-integrity officer goes at it, does it survive?

It answers that by running four independent audits in parallel, then
consolidating their findings into one report and one final manuscript:

1. **Citation verification** — every citation fact-checked, instance-level,
   against its actual source.
2. **Adversarial peer review** — pre-submission critique plus the viva-grade
   Forensic Defense Audit (ontological drift, limitation overreach,
   intellectual smuggling, mock-viva questions).
3. **Integrity validation** — plagiarism / patchwriting, authorial-voice
   preservation, originality, and Citation Faithfulness.
4. **Stat-trap + methodology audit** — for empirical claims: double-dipping,
   forking paths, uncorrected multiple comparisons, exploratory-results
   dressed up as confirmatory.

## Position in the lifecycle

`harden` is a phase in the `-pipeline` family — a set of
**artifact-coupled standalone phases**. Each phase reads a manuscript
artifact, does its work, and writes the next artifact; each is also
independently invocable on its own.

```
draft → revise → HARDEN → submit
                  └── you are here
```

- **`revise`** (upstream) hands you `manuscript-revised.md` — prose-improved,
  clarity-edited, voice-consistent.
- **`harden`** stress-tests it for survival and emits `manuscript-final.md`.
- **`submit`** (downstream) packages `manuscript-final.md` — cover letter,
  reporting-guideline compliance, bibliography export, journal formatting.

It is also a phase called by the higher-level `manuscript-pipeline` and
`study-pipeline` orchestrators, which sequence the whole chain.

**Looping back to `revise`.** `harden` is a gate, not just a stamp. When an
audit surfaces an issue that requires *rewriting* — an intellectual-smuggling
flag, a plagiarism hit, an overclaim that needs walking back, a statistical
claim that has to be re-framed — `harden` does not silently rewrite it. It
flags it as a **required revision** and recommends a loop back to `revise`
(or, for new analysis, back upstream). Cosmetic citation fixes (a wrong year,
a missing co-author) it can apply in place; substantive rewrites it kicks back.

## Artifact Contract

**REQUIRES (input)**
- A near-final / revised manuscript. Default: `manuscript-revised.md`.
  Falls back to `manuscript.md` if the revised artifact is absent.
- Optionally: a bibliography / reference list (in the manuscript or alongside).
- Optionally: source materials — read live via your reference library (Zotero,
  through the Connectome MCP) and the open-literature MCPs (pubmed, biorxiv,
  tooluniverse). No local PDF corpus is required.

**PRODUCES (output)**
- **`manuscript-final.md`** — the input manuscript with *in-place safe fixes
  applied* (cosmetic citation corrections, formatting of statistical reporting),
  carrying inline flags for everything that needs a `revise` loop. This is the
  artifact `submit` consumes.
- **`harden-report.md`** — the consolidated audit report, four sections:
  citation-verification, peer-review (incl. Forensic Defense Audit), integrity,
  and stat-trap/methodology findings, each with a PASS / FLAG verdict.
- **Required-revisions list** — the subset of findings that block forward
  progress and demand a rewrite, ranked by severity, with the recommended
  loop-back target (`revise` vs upstream analysis).

**Independently invocable** — run `harden` on any manuscript at any time.
**Also a pipeline phase** — `manuscript-pipeline` / `study-pipeline` call it
between `revise` and `submit`.

## How it works

`harden` is an orchestrator. It does not do the auditing itself — it launches
the specialist agents via the **Agent tool** (`subagent_type`), lets them run
**in parallel** (they are independent: each reads the same input manuscript and
writes its own findings), then consolidates.

### Step 0 — Resolve the input

Locate the manuscript: `manuscript-revised.md` → else `manuscript.md`. Confirm
with the user if neither default is present. Note whether the manuscript is
empirical (has data / statistics / a methods section) — if so, the stat-trap
audit (Step 1d) runs; if it is purely theoretical or a review, skip it.

### Step 1 — Launch the four audits in parallel

Issue all applicable Agent calls in a **single message** so they run
concurrently. Brief each with: the manuscript path, the specific audit scope,
and any Soma context (target venue, discipline norms, the author's voice spec
described in the `writing` skill's voice specification).

**1a. Citation verification** — `subagent_type: reviewer`
> Instance-level fact-check of every citation against its source. Three-tier
> hierarchy: Cortex first (async-first — `cortex_search_async_start` →
> `_async_status` → `_async_results`, via the Connectome MCP; never the
> synchronous variants, they time out), then pubmed / biorxiv / tooluniverse
> (SemanticScholar / scite / iCite / EuropePMC) for open literature, then
> permissioned external research. Returns VERIFIED / PARTIAL / CONTRADICTED /
> UNFOUND per instance, plus a bibliography-validation report. APA 7th as the
> formatting benchmark (`cite`).

**1b. Adversarial peer review** — `subagent_type: reviewer`
> Full pre-submission review (the six-criterion rubric: clarity,
> methodological soundness, originality, significance, ethical compliance,
> citation quality) **plus** the **Forensic Defense Audit** — its four
> viva-grade vectors: ontological / framework drift, limitation-scope
> overreach, intellectual smuggling (citations used against their source's
> intent), and three hostile mock-viva questions. For dissertation chapters and
> high-stakes manuscripts the Forensic Defense Audit is mandatory, not optional.

**1c. Integrity validation** — `subagent_type: reviewer`
> Plagiarism / patchwriting (n-gram similarity, <40% threshold), synthesis
> quality (≥3/5), direct-quote ratio (<10%), authorial-voice preservation
> (three-tier: semantic ≥80%, stylometric ≥70%, AI-risk <30%, user-validation
> for ambiguous cases), and **Citation Faithfulness** — the intellectual-
> smuggling check at the *use* level (Faithful / Stretched / Misrepresented per
> load-bearing citation). This overlaps deliberately with 1b's smuggling vector;
> consolidation reconciles the two reads.

**1d. Stat-trap + methodology audit** (empirical manuscripts only) —
`subagent_type: analyst`
> Audit every empirical claim for the classic statistical traps: **double-
> dipping** (circular analysis — selecting on a contrast then testing it),
> **forking paths** / researcher degrees of freedom, **uncorrected multiple
> comparisons**, and **exploratory-as-confirmatory** (HARKing — post-hoc
> hypotheses framed as a priori). Check that the reported statistics match the
> design, that effect sizes and CIs accompany p-values, and that the methods
> support the conclusions drawn. Returns per-claim PASS / FLAG with the trap
> named and a remedy. Route directly to `analyst` /
> Use `analyst` for all methodology and stat-trap audits.

### Step 2 — Consolidate

When all agents return, merge their findings into `harden-report.md` (four
sections, each PASS / FLAG). Reconcile the two intellectual-smuggling reads
(1b + 1c) into a single faithfulness verdict per citation. De-duplicate
overlapping flags. Classify every flag as:

- **Safe-fix** — apply in place to `manuscript-final.md` (wrong year, missing
  co-author, p-value formatting, a quotation-mark fix).
- **Required-revision** — needs rewriting; add to the required-revisions list
  with severity and loop-back target. Do **not** rewrite here.

### Step 3 — Gate

- **All PASS / only safe-fixes** → write `manuscript-final.md`, hand to `submit`.
- **Any required-revision** → emit the required-revisions list, recommend the
  loop back to `revise` (or upstream analysis for stat re-work), and write
  `manuscript-final.md` *with the flags inline* so the loop has a target.

### Step 4 — Converge (dissertations and high-stakes manuscripts)

One pass finds most problems, not all. When the manuscript is a thesis or
dissertation, or Step 3 produced many required revisions, offer
**`committee-review`**: rounds of review by a configured panel, each finding
verified at source, a ledger so refuted points are not raised again, until
two clean rounds. Seed its ledger with this report's confirmed and refuted
flags so it starts where harden ended.

### Vibe-check before destructive consolidation

Before overwriting an existing `manuscript-final.md` or before kicking a
manuscript back upstream, call `mcp__vibe-check__vibe_check` with the
consolidation plan and weigh the verdict — Weigh the vibe-check verdict before proceeding.

## Agents orchestrated

| Audit | Agent (`subagent_type`) | Verifies |
|-------|------------------------|----------|
| Citation verification | `reviewer` | Each citation against its source (Cortex async-first → pubmed/biorxiv/tooluniverse); APA 7th formatting |
| Adversarial peer review | `reviewer` | Six-criterion rubric + Forensic Defense Audit (drift / overreach / smuggling / mock-viva) |
| Integrity validation | `reviewer` | Plagiarism, voice, originality, Citation Faithfulness |
| Stat-trap + methodology | `analyst` | Double-dipping, forking paths, multiple comparisons, exploratory-as-confirmatory |

## Benchmarks referenced

- **`cite` verification + `cite`** — the citation benchmark.
  Citation accuracy is judged against actual sources (`cite` verification
  discipline) and APA 7th edition formatting standards (`cite`).
- **Authorial-voice baseline** — the voice consistency principles in the `writing` and `revise` skills.

## When NOT to use `harden`

- The prose needs clarity / concision / flow work → **`revise`**.
- The manuscript is verified and you need a cover letter, reporting-guideline
  compliance check, bibliography export, or journal formatting → **`submit`**.
- You only need a single citation checked → call `reviewer` directly.
- The work is still a draft with gaps → finish `revise` first; `harden` audits
  near-final manuscripts, not work-in-progress.

## Directory structure

```
skills/harden/
├── SKILL.md          # This file — orchestration + artifact contract
└── workflows/        # (reserved for future per-audit standalone workflows)
```

## Success criteria

- ✅ Input manuscript resolved (`manuscript-revised.md` → `manuscript.md`).
- ✅ All four audits run in parallel (stat-trap skipped iff non-empirical).
- ✅ Findings consolidated into `harden-report.md` (four sections, PASS/FLAG).
- ✅ Intellectual-smuggling reads (peer-review + integrity) reconciled.
- ✅ Safe-fixes applied in place; required-revisions flagged, not silently fixed.
- ✅ `manuscript-final.md` written (clean if all-pass; flagged if loop needed).
- ✅ Gate decision made: hand to `submit`, or loop back to `revise`.
