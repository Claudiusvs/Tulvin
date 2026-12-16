# Round Table: name and voice your own team

Tulvin ships ten generic roles in `agents/`. A **Round Table** turns some of them into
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

Your names and personas are personal data. Keep them out of the public repository.

## Rules a seat keeps

- A seat keeps its role's job description and tool limits. The persona changes how it
  sounds and what it notices, never what it is allowed to do.
- Only the orchestrator seat speaks to you. The other seats report back to it.
- Every seat reads and writes the same Connectome memory, tagged with its own name.
