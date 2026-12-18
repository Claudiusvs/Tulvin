---
name: thinking
description: >-
  Structured reasoning for hard or open questions, in five modes: lenses (one problem through several distinct frames), council (a debate between the roles who would really disagree, converging on a recommendation with dissent recorded), diverge (many genuinely different options before choosing), first principles (sort every constraint into hard, soft or untested assumption, then rebuild from the hard ones), and the hypothesis loop (goal, hypotheses, cheapest discriminating test, update). Checks memory for earlier decisions first and saves the conclusion afterwards. USE WHEN the user says "think this through", "help me decide", "weigh these options", "look at this from different angles", "brainstorm", "first principles", "challenge assumptions", "is this really a constraint", "root cause", "form a hypothesis", "why is this broken", or a decision has several plausible answers. NOT FOR attacking a finished plan or draft (use stress-test) or factual lookups (use recall or research).
---

# thinking

A small toolkit of reasoning modes. Pick the one that fits the question; say
which you picked in one line, then do it.

| The question is... | Mode |
|---|---|
| Complex, and one framing probably misses something | **Lenses** |
| A choice between options with real trade-offs | **Council** |
| Open: we need options, not an answer yet | **Diverge** |
| Stuck on inherited constraints, or "that's how it's done" | **First principles** |
| Empirical: something can be tried and measured, or something broke | **Hypothesis loop** |
| A finished plan, argument or draft to attack | `stress-test` skill |

If two modes fit, run them in sequence: Diverge then Council is a common
pairing (generate options, then choose); First principles then Council when
the options all inherit the same constraint.

Roles and tools below are resolved through the `capabilities` skill, so the
same mode works with any Round Table and on any surface.

## Before: what do we already know?

Use the **recall** capability on the topic: earlier decisions and why,
known weaknesses, untested assumptions left from last time, related notes.
Name what you found in one line, or say memory had nothing. Where the
**uncertainty** capability exists, pull the open questions on the topic too.
Do not re-decide something already decided without saying what changed.

## Context profiles

Pick the profile that fits; it sets the voices, what counts as evidence and
where the result goes.

| Profile | Council voices (roles) | Evidence | Result goes to |
|---|---|---|---|
| decision (life, work, the system itself) | orchestrator plus the roles the choice touches; the person's stated goals and values as the yardstick | the person's goals, past decisions, data | save-decision; untested assumptions as reminders |
| research | evidence, methodology, statistics, peer-review | sources, verified (literature, citation-check) | save-decision; open questions to filing |
| engineering | architecture, implementation, peer-review | tests, docs (library-docs), the code itself (code-graph) | a decision record in the repo; save-decision |
| learning | tutor plus the domain the question sits in | sources and worked examples | spaced-review for what must stick |
| writing | drafting, line-editing, peer-review | the text and its sources | notes for the argument, the draft itself |

## Lenses

Analyse the same problem through four to six frames that genuinely differ.
Useful frames include: the user's goal versus the stated request; time
(what changes over a week, a year, five years); the system (incentives,
feedback loops, second-order effects); the stakeholders (each party's view
of a good outcome); constraints and failure modes; and analogy (how a
different field handles the same shape of problem).

For each lens, write what it reveals that the others do not. Finish with:
what the lenses agree on, where they conflict, and what that conflict tells
you. Stop adding lenses when a new one stops producing anything new.

## Council

Convene three to five voices that would really disagree about this
decision. Take them from the profile's roles, resolved through
`capabilities`, so they are the user's own agents where those exist (in a
named Round Table, the seats and their specialists). Add an outside voice
the roles lack only when it matters (the end user, a cost-focused skeptic).
Give each a one-line brief, including what that role cares about most.

1. **Opening round.** Each states a position and its single best reason.
2. **Challenge round.** Each responds to the strongest opposing point, by
   name. Positions may move; say when they do.
3. **Convergence.** Summarize where they ended up: points of agreement,
   remaining disagreement, and a recommendation with the dissent recorded.

For a quick council, run only the opening round and a one-paragraph
synthesis. With the **independent-voices** capability, give each member to
its own agent (the resolved agent itself where one exists) for a genuinely
independent debate; otherwise voice them in turn and keep them distinct.

## Diverge

Generate many options before evaluating any.

1. Write at least ten distinct options. Distinct means different mechanisms,
   not variations on one idea. Include at least two you think are probably
   wrong and one that inverts the problem (what would make it worse, then
   reverse that).
2. Borrow deliberately: take one option each from an unrelated field.
3. Only now evaluate. Cluster the options, pick the two or three strongest,
   and say what would have to be true for each to be the best.

Quantity first, judgement second. Evaluating while generating collapses the
range.

## First principles

For when every option inherits the same constraint.

1. **Deconstruct.** State the problem in one sentence; list what it is
   actually made of (components, costs, flows, actors) and the function the
   whole must perform, separate from its current form. Break any black box
   down until each item could be checked.
2. **Challenge.** For every stated or implied constraint:

   | Constraint | Hard / Soft / Assumption | Evidence | If removed? |
   |---|---|---|---|

   **Hard** follows from physics, mathematics, law or a measured fact.
   **Soft** is a choice someone made (policy, tool, habit). An
   **assumption** is believed but untested. A hard constraint needs
   evidence; if you cannot name it, it is an assumption. Where the
   uncertainty capability lists open questions, check them against the
   table.
3. **Rebuild** from the hard constraints alone: the simplest design that
   satisfies them, and how another field solves the same shape of problem.
   Then reintroduce soft constraints one at a time, only where their benefit
   is worth their cost, and say so.

Pitfalls: stopping at a familiar layer ("we need a database" is not
fundamental; "these reads must agree within a second" is); mistaking
convention for physics; rebuilding for its own sake (if the current design
already fits the hard constraints, that is a valid result).

## Hypothesis loop

For questions that can be settled by trying something.

1. **Goal.** What outcome, measured how? Write the success criterion before
   anything else.
2. **Hypotheses.** List at least three candidate explanations or approaches,
   including the boring one.
3. **Cheapest discriminating test.** For each hypothesis, what observation
   would distinguish it from the others, and what is the cheapest way to
   get that observation?
4. **Run, measure, update.** Record the result against the prediction, not
   against hope. Drop or revise hypotheses the data contradict.
5. **Iterate or stop.** Stop when the success criterion is met or the
   remaining hypotheses are not worth the cost of testing.

For a quick diagnosis (something broke): list what changed, the three most
likely causes in order of likelihood times ease of checking, and check them
in that order. Do not state a cause until a test has confirmed it; until
then call it a hypothesis. In research this loop is the skeleton of a study
design: hand it to `design` and `prereg` rather than finishing it here.

## Output

Lead with the conclusion or recommendation, then the working. Keep the
working proportionate: a short question gets a short analysis. Mark clearly
what is reasoned, what is assumed and what is known.

## After: keep what was decided

- **save-decision**: the conclusion, the main reason, the dissent, and what
  would change it.
- **reminder**: each assumption the decision rests on that nobody has
  tested, with the cheapest test and when to look again.
- **learned-procedure**: when the same mode keeps settling the same kind of
  question, note the pattern so it is offered next time.
- Offer in one line, do not do silently, anything that writes notes or
  cards.

## See also

- `stress-test`: attack a finished plan, argument or draft;
  `committee-review` for manuscripts that need rounds until nothing new is
  found.
- `research`: when the question needs evidence from outside the
  conversation.
- `capabilities`: how roles and tools resolve on this surface.
