---
name: committee-review
description: >-
  Review a manuscript, thesis or dissertation the way an examining committee would, in rounds until nothing new is found. Each round a panel (supervisor, examiners, methodologist, statistician, any configured member) sweeps the text through distinct lenses; every finding passes a mechanical gate (quotes and numbers checked at source), a scope gate and, when contested, a refuter; planted canary errors prove the reviewers are catching things; fixes get a check that would have fired on the old text; a ledger keeps confirmed and refuted findings so nothing is raised twice. Stops after two clean rounds, the second by the committee itself. USE WHEN "committee review", "review it like my committee", "examiner review", "convergence rounds", "keep reviewing until it's clean", a dissertation or thesis before submission or defence, or when harden finds many required revisions. NOT FOR a single adversarial pass (stress-test) or line editing (revise).
---

# committee-review

`stress-test` is one pass. A committee keeps going: it reviews, fixes are
made, and it reviews again, until a full round finds nothing new that
survives checking. This skill runs that loop with the discipline that makes
its "clean" mean something: every finding verified at source, refuted points
never raised again, and planted errors proving the reviewers are awake.

Roles and tools are resolved through the `capabilities` skill. Long runs go
to the **long-run** capability; a round never needs to fit in one sitting.

## Setup (once per manuscript)

1. **The text.** One assembled file is the target of every round (for a
   dissertation, the assembled chapters). Record its size and a checksum in
   the ledger header; a round on a different text than the ledger expects is
   void.
2. **The panel.** Read `committee.yaml` next to the manuscript, or create it
   from `panel-template.yaml` (in this folder) with the person. Each member
   has a role (resolved through `capabilities`: peer-review, methodology,
   statistics, citation-check, integrity, evidence), a focus, and the
   standard they hold the work to. A user's private setup may describe their
   real committee's interests here; it never goes public.
3. **The lenses.** Six by default, each a distinct way to fail:
   - claims vs evidence (does every claim have its support, at the strength
     stated?)
   - numbers and tables (does every reported value match its source table or
     output?)
   - methods and statistics (design, assumptions, corrections, effect sizes,
     exploratory vs confirmatory)
   - citations (exist, say what is claimed, used with their intent, not
     retracted)
   - scope and framing (limitations honest, conclusions within what was
     tested, terms used consistently)
   - argument and structure (does the thesis hold together; would an
     examiner find the through-line)
4. **The ledger** (`review/ledger.jsonl` plus `review/round.txt`): one line
   per finding with id, round, lens or member, location, claim, evidence,
   status (`confirmed`, `refuted`, `fixed`, `wontfix` with reason), and the
   check that proves a fix.
5. **Recall** earlier review rounds of this work and decisions the person
   already made about scope, so the panel starts from them.

## One round

1. **Plant canaries.** In a scratch copy, introduce three to six known
   defects that match the lenses (a wrong number, a misattributed citation,
   an overreaching sentence). Record them privately. The reviewers do not
   know which.
2. **Sweep.** Each lens (or, in a committee round, each member) reviews the
   scratch copy independently, using the **independent-voices** capability.
   Each returns findings with location, claim and evidence. Give each the
   ledger's refuted list: those points are not to be raised again without
   new evidence.
3. **Canary check.** If any canary was missed, the round is **void**: note
   which lens missed it, strengthen that lens's brief, and rerun it. A clean
   round that missed a planted error proves nothing.
4. **Mechanical gate.** Every finding that rests on a quote, a number or a
   citation is checked at source (the table, the output file, the paper via
   **citation-verification** and **literature**). Findings that fail are
   `refuted` with the evidence.
5. **Scope gate.** Is the finding in scope and consequential (would an
   examiner raise it; does it change a claim, a number or the reader's
   trust)? Out-of-scope findings are `wontfix` with the reason.
6. **Refuter.** Each finding the gates leave contested goes to an
   independent agent told to refute it. What survives is `confirmed`.
7. **Report the round** to the person: confirmed findings by severity,
   refuted counts, canaries caught, lenses that missed anything. Nothing in
   the manuscript changes without the person.

## Fixing

For each confirmed finding the person accepts: apply the fix to the real
text (not the scratch copy), and add a **check that would have fired on the
old text** (a script assertion, a search, a recomputed number), run it on
both versions, and record it in the ledger. A check that passes on the old
text is vacuous; rewrite it. Re-run every earlier check after each batch of
fixes, so a fix never reopens an old finding.

## Stopping

Stop after **two consecutive clean rounds**: no new confirmed finding, every
lens returned, every canary caught. The second clean round is run **by the
committee** (the panel members in role, not the six lenses), so the
confirming round fails in a different way from the ones before it.

## After

- **findings** / **save-decision**: the final state (confirmed, fixed,
  refuted, wontfix) and the stop round.
- Hand the panel to `defend`: the same members ask the mock-viva questions,
  and every confirmed or near-miss finding becomes a drill. Offer
  **spaced-review** for what must be answered without notes.
- Keep `committee.yaml` and the ledger with the manuscript; a later revision
  resumes from them.

## Rules

- **Verify at source before counting.** An unverified finding is a
  hypothesis.
- **Never re-raise a refuted point** without new evidence.
- **A void round is not a clean round.**
- **Draft only.** Reviewers report; the person decides every change.
- **Cost is visible.** Before a full round on a long manuscript, say how
  many agents it will start and offer a smaller panel.

## See also

- `harden`: the one-pass pre-submission audit that usually comes first.
- `stress-test`: a single adversarial pass on any argument or plan.
- `defend`, where installed: mock viva with the same panel.
- `capabilities`: how roles and tools resolve on this surface.
