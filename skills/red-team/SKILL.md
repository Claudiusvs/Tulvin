---
name: red-team
description: >-
  Stress-test an argument, plan, design or draft adversarially: break it into atomic claims, attack each from several hostile expert perspectives, then return the strongest version of the case (steelman), the strongest case against it, and the single weakness most likely to sink it. USE WHEN the user says "red team this", "poke holes", "stress test", "devil's advocate", "what's wrong with this plan", "find the weaknesses", "attack this argument", or before committing to a decision that is expensive to reverse. NOT FOR rebuilding a problem from scratch (use first-principles) or line editing prose (use the editor agent).
---

# red-team

The goal is not to win an argument but to find what breaks before reality
does. A good red-team pass makes the plan stronger or kills it early; both
are wins.

## Step 1: Understand before attacking

Restate the target in your own words: its central claim, what it is for,
and what success would look like. If you cannot restate it fairly, ask a
clarifying question. Attacking a misreading wastes everyone's time.

## Step 2: Decompose into atomic claims

List every claim the argument or plan depends on, one per line, including
the unstated ones. Number them. A typical plan has 8 to 25. Mark which
claims are load-bearing: if they fall, the whole thing falls.

## Step 3: Attack from several perspectives

Pick four to eight perspectives that would actually have something to say
about this target. For example:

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

**Parallel mode.** If the Agent tool is available and the target is large,
give each perspective to its own subagent with the numbered claim list and
the instruction to return its three strongest objections and two strongest
defences, each tied to a claim number. Then synthesize.

## Step 4: Synthesize

- Where do several perspectives converge on the same weak claim? That is
  the real problem.
- Which objections are fatal, which are fixable, which are cosmetic?
- Is there one issue that, if true, collapses the whole thing?

## Step 5: Report

```
## Red team: <target>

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

- `first-principles`: rebuild a problem from what is actually fixed.
- `thinking`: other analytical modes.
