---
name: stress-test
description: >-
  Attack a finished argument, plan, design, analysis or draft before reality does: break it into numbered atomic claims, attack the load-bearing ones from the roles that would really object (resolved to the user's own reviewers and specialists), check the objections against evidence, and return the steelman, the strongest case against, the one weakness most likely to sink it, and a verdict. Context profiles for research, engineering, writing, decisions and learning; weaknesses are saved so they are not rediscovered. USE WHEN the user says "stress test", "red team this", "poke holes", "devil's advocate", "what's wrong with this", "find the weaknesses", "attack this argument", "will this survive review", or before a decision that is expensive to reverse. For a manuscript that needs rounds until nothing new is found, use committee-review. NOT FOR rebuilding a problem from scratch (thinking, first-principles mode) or line editing (the editor).
---

# stress-test

The goal is not to win an argument but to find what breaks before reality
does. A good stress test makes the plan stronger or kills it early; both
are wins.


Roles and tools are resolved through the `capabilities` skill.

## Step 0: Profile and memory

Pick the profile; it sets who attacks and what counts as evidence.

| Profile | Attackers (roles) | An objection counts when backed by |
|---|---|---|
| research (paper, chapter, analysis, preregistration) | peer-review, methodology, statistics, data-quality, citation-check, evidence | a source (literature, counter-evidence) or a reproducible number; cited claims go through citation-check |
| engineering (design, change, deploy plan) | architecture, implementation, peer-review, plus an operator and an adversary voice | a test, a doc (library-docs) or the code (code-graph); vibe-check for a quick first pass |
| writing (essay, post, argument) | peer-review, line-editing, integrity, plus the intended reader | the text itself and its sources |
| decision (a plan for life, work or the system) | orchestrator and the roles it touches, plus a cost voice | the person's stated goals, past decisions, data |
| learning (defending one's own work, a viva, an exam) | peer-review, methodology, statistics, tutor | the work and its sources; every weakness becomes a drill |

Then **recall**: earlier stress tests of the same work, weaknesses already
found and fixed, objections already refuted (do not raise them again unless
something changed).

## Step 1: Understand before attacking

Restate the target in your own words: its central claim, what it is for,
and what success would look like. If you cannot restate it fairly, ask a
clarifying question. Attacking a misreading wastes everyone's time.

## Step 2: Decompose into atomic claims

List every claim the argument or plan depends on, one per line, including
the unstated ones. Number them. A typical plan has 8 to 25. Mark which
claims are load-bearing: if they fall, the whole thing falls.

## Step 3: Attack from several perspectives

Take four to eight attackers from the profile, resolved through
`capabilities` to the user's own agents where they exist (a methodologist,
not "a domain expert"). Add outside voices only where the profile lacks
them, for example:

- **Domain expert**: is it technically correct?
- **Operator**: what happens at 3 a.m. when it breaks?
- **Adversary**: how would someone abuse or defeat it?
- **Economist**: what does it really cost, and who pays?
- **End user**: will anyone actually behave the way this assumes?
- **Skeptical newcomer**: which steps only make sense if you already
  believe the conclusion?
- **Future maintainer**: what will be painful in a year?

For each perspective, go through the load-bearing claims and record
strengths as well as weaknesses. An honest attack notes what holds.

**Parallel mode.** With the **independent-voices** capability and a large
target, give each attacker to its own agent with the numbered claim list and
the instruction to return its three strongest objections and two strongest
defences, each tied to a claim number and to its evidence. Then synthesize.

**Check before you count.** An objection that rests on a fact (a number, a
citation, a behaviour of the code) is verified at its source before it goes
in the report; an unverified one is marked so.

## Step 4: Synthesize

- Where do several perspectives converge on the same weak claim? That is
  the real problem.
- Which objections are fatal, which are fixable, which are cosmetic?
- Is there one issue that, if true, collapses the whole thing?

## Step 5: Report

```
## Stress test: <target>

**Steelman** (the strongest honest version of the case):
1. ...
(up to 8 points)

**Counter-case** (the strongest honest case against):
1. ... (claim #n)
(up to 8 points, each tied to a numbered claim)

**Fatal or near-fatal:** <the one issue most likely to sink it, and what
would have to be true for it not to>

**Fixable:** <objections with a concrete mitigation each>

**Verdict:** proceed / proceed with changes / rethink, and why
```

## Adversarial-generation mode

When the user wants the best solution rather than a critique ("which
approach is better", "battle these options"): have two to four perspectives
each propose a solution, have each critique the others, then synthesize a
final answer that keeps the strongest parts and states what was discarded
and why.

## After: keep the result

- **findings** or **save-decision**: the verdict, the fatal or near-fatal
  issue, and the fixes agreed.
- Objections that were checked and **refuted** are saved too, so a later
  pass does not raise them again.
- **learning** profile: each weakness becomes a question the person must
  answer; offer to enrol them in **spaced-review**.
- For a manuscript with many findings, offer `committee-review` to run
  rounds until nothing new turns up.

## Rules

- **Steelman first.** If your steelman is weaker than the author's own
  case, you have not understood it.
- **Tie every objection to a claim.** Free-floating criticism is not
  actionable.
- **No manufactured doubt.** If the plan is sound, say so. Do not invent
  weaknesses to fill the template.
- **Evidence over rhetoric.** An objection backed by a number, a precedent
  or a failure case outranks one backed by tone.

## See also

- `committee-review`: rounds of review with verification gates and a
  ledger, until two clean rounds.
- `thinking`: first-principles mode rebuilds from what is actually fixed;
  council weighs options.
- `capabilities`: how roles and tools resolve on this surface.
