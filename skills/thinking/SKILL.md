---
name: thinking
description: >-
  Structured thinking modes for hard or open questions: multi-lens analysis (look at one problem through several distinct frames), council (simulated debate between named perspectives that converges on a recommendation), divergent ideation (many genuinely different options before choosing), and the hypothesis loop (state a goal, form hypotheses, design the cheapest test, update). Routes to first-principles and red-team for decomposition and adversarial review. USE WHEN the user says "think this through", "help me figure out", "look at this from different angles", "brainstorm", "be creative", "weigh these options", "debate this", "what are we missing", "form a hypothesis", "design an experiment", or when a decision has several plausible answers. NOT FOR factual lookups (use recall or research).
---

# thinking

A small toolkit of reasoning modes. Pick the one that fits the question; say
which you picked in one line, then do it.

| The question is... | Mode |
|---|---|
| Complex, and one framing probably misses something | **Lenses** |
| A choice between options with real trade-offs | **Council** |
| Open: we need options, not an answer yet | **Diverge** |
| Empirical: something can be tried and measured | **Hypothesis loop** |
| Stuck on inherited constraints | `first-principles` skill |
| A finished plan or argument to stress-test | `red-team` skill |

If two modes fit, run them in sequence: Diverge then Council is a common
pairing (generate options, then choose).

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

Convene three to five perspectives that would really disagree about this
decision (for example: a cautious operator, an ambitious builder, a
cost-focused skeptic, the end user, a domain specialist). Give each a one-
line brief.

1. **Opening round.** Each states a position and its single best reason.
2. **Challenge round.** Each responds to the strongest opposing point, by
   name. Positions may move; say when they do.
3. **Convergence.** Summarize where they ended up: points of agreement,
   remaining disagreement, and a recommendation with the dissent recorded.

For a quick council, run only the opening round and a one-paragraph
synthesis. With the Agent tool available, each member can be its own
subagent for a more independent debate.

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
in that order.

## Output

Lead with the conclusion or recommendation, then the working. Keep the
working proportionate: a short question gets a short analysis. Mark clearly
what is reasoned, what is assumed and what is known.

## See also

- `first-principles`, `red-team`: the two specialized modes.
- `research`: when the question needs evidence from outside the
  conversation.
