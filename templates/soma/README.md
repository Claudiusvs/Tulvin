# Soma — your identity layer (blank templates)

Soma is what makes a Tulvin instance *yours*. Each file is one facet of who you are
and what you are working toward. Once the session-start hook is registered, every
Claude Code session opens with them, so the agents' judgement lines up with yours.

**To use:** copy this folder outside the repository (the hook looks in `~/.tulvin/soma/`
by default; set `SOMA_DIR` to use another folder), fill in each file in your own words,
and register `packages/soma/session-start.ts` as a SessionStart hook (see the main
README, *Make it yours*). Keep your filled-in Soma private: it is personal data, not code.

| File | Answers |
|---|---|
| `MISSION.md` | Why does this system exist for you? What is the long arc? |
| `GOALS.md` | What are you trying to finish in the next 30–90 days? How will you know you're done? |
| `BELIEFS.md` | What do you hold true about how good work gets done? |
| `STRATEGIES.md` | When an agent asks "how should I handle this?", what is your answer? |
| `NARRATIVES.md` | What story are you in the middle of right now? |

Persona names are yours to choose too. Tulvin ships eleven role definitions (orchestrator,
autonomous agent, researcher, analyst, engineer, architect, communications, writer,
editor, reviewer, tutor; see `agents/`); you name and voice them. The `round-table` skill does this by interview; templates are in `templates/round-table/`.
