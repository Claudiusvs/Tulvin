---
name: first-principles
description: >-
  Reason from first principles: break a problem into its fundamental parts, sort every stated constraint into hard (physics, law, arithmetic), soft (a policy or habit someone chose) or assumption (an untested belief), then rebuild a solution from the hard constraints alone. USE WHEN the user says "first principles", "root cause", "challenge assumptions", "decompose this", "rebuild from scratch", "is this really a constraint", or when a plan rests on "that's how it's done" reasoning or a problem is stuck after incremental fixes. NOT FOR attacking an argument from the outside (use red-team) or open-ended idea generation (use thinking).
---

# first-principles

Most reasoning is by analogy: what did we, or others, do last time? That is
fast and usually good enough. It fails when the analogy carries constraints
that no longer hold. First-principles reasoning asks what the problem is
actually made of, keeps only what is truly fixed, and builds from there.

## Step 1: Deconstruct

State the problem in one sentence, then break it into its parts.

- What is this actually made of? (components, costs, flows, actors)
- What does each part really cost or contribute, measured directly rather
  than taken from a price list or a convention?
- What is the function the whole thing must perform, separate from the form
  it currently takes?

Write the parts down as a list. If a part is still a black box, break it
down again until each item is something you could check.

## Step 2: Challenge

For every constraint stated or implied, fill in this table:

| Constraint | Type | Evidence | If removed? |
|---|---|---|---|
| "Data must be replicated across regions" | Soft | Policy from an earlier outage | Single region plus backups may meet the real recovery target |

Types:

- **Hard**: follows from physics, mathematics, law, or a measured fact.
  Cannot change.
- **Soft**: a decision someone made (a policy, a tool choice, a habit). Can
  change if the reason behind it no longer applies.
- **Assumption**: believed but never tested ("users won't accept that").
  May simply be false.

Ask of each: who decided this, why, and does that reason still hold? What
evidence would show it is wrong? Treat every non-hard constraint as open
until shown otherwise.

## Step 3: Reconstruct

Starting from the hard constraints alone:

- What is the simplest design that satisfies only these?
- Has another field solved an analogous problem differently?
- Are we optimizing the function, or polishing the current form?

Then reintroduce soft constraints one at a time, only where their benefit is
worth their cost, and say so explicitly.

## Output shape

```
## First principles: <topic>

**Parts:** <the fundamental components, with real costs or values>

**Constraints:**
| Constraint | Hard / Soft / Assumption | Evidence | If removed? |

**Rebuilt from the hard constraints:** <the solution>

**Soft constraints kept, and why:** <each one, with its justification>

**Key insight:** <one sentence naming the assumption that was limiting you>
```

## Pitfalls

- **Stopping at a familiar layer.** "We need a database" is not a
  fundamental; "we need these reads to be consistent within a second" is.
- **Mistaking convention for physics.** "Everyone uses X" is evidence about
  people, not about the problem.
- **Rebuilding for its own sake.** If the analysis shows the existing
  solution already fits the hard constraints well, say so. That is a valid
  result.
- **Unverified "facts".** A hard constraint must have evidence. If you can't
  name it, classify the item as an assumption.

## See also

- `red-team`: attack a finished argument or plan from outside.
- `thinking`: other analytical modes (multiple lenses, debate, creative
  divergence, hypothesis testing).
