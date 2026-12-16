# Round Table: name and voice your own team

Tulvin ships eleven generic roles in `agents/`. A **Round Table** turns some of them into
named seats with a persona: a name, a voice, a temperament and a model. Each seat can
have specialists under it. The orchestrator seat is the one you talk to; it routes work
to the other seats, and they never talk to you directly.

Run the `round-table` skill (or `/tulvin:setup`, stage 5) to build one by interview. The
skill reads these templates and writes the results into **your** files, never into this
repository:

| Template | Becomes |
|---|---|
| `roster.example.yaml` | `~/.tulvin/round-table/roster.yaml`: the seats, their roles, names and specialists |
| `seat.md` | One agent file per seat, in your own plugin's `agents/` folder or `~/.claude/agents/` |
| `persona-soma.md` | One persona file per seat, in `~/.tulvin/soma/personas/` |
| `specialist.md` | One agent file per subject specialist under a tutor seat, next to the seat files |

Your names and personas are personal data. Keep them out of the public repository.

## Rules a seat keeps

- A seat keeps its role's job description and tool limits. The persona changes how it
  sounds and what it notices, never what it is allowed to do.
- Only the orchestrator seat speaks to you. The other seats report back to it.
- Every seat reads and writes the same Connectome memory, tagged with its own name.

## A tutor seat with subject specialists

The `tutor` role teaches rather than does: it assesses what you already know with about
three questions, teaches at that level, quizzes you, sums up, and offers to turn what
should last into notes and flashcards. It can call **subject specialists**, thin agents
that each explain one domain from the sources that domain trusts. Tulvin ships no
specialists: you choose the subjects.

For each subject, the `round-table` skill fills `specialist.md` with four things:

- **Domain:** the subject, in a few words.
- **Scope:** what it covers, specifically enough that the tutor can route a question.
- **What it does not do:** specialists explain; they never run analyses, edit your
  files or talk to you directly. Add anything else that belongs to another seat.
- **Sources it trusts:** in order, starting with your own notes and memory.

Specialist files go in the same folder as your seat files, and the tutor seat's
`specialists` list in `roster.yaml` names them. `examples/` holds two filled-in,
clearly marked examples (`statistics-concepts.md`, `writing-craft.md`); they are not
installed.
