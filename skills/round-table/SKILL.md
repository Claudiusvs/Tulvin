---
name: round-table
description: >-
  Build or change the user's Round Table: turn Tulvin's generic roles into named seats with a persona (name, voice, model) and specialists, by a short interview, then write one agent file and one persona file per seat into the user's own folders. USE WHEN the user says "set up my Round Table", "name my agents", "give my agents personalities", "add a seat", "add a tutor", "add a subject specialist", "rename a seat", "change a seat's voice", or reaches stage 5 of /tulvin:setup. NOT FOR editing the generic role definitions themselves (edit agents/ in the repository) or for filling in the user's own Soma (use the setup interview).
---

# Round Table

Turn generic roles into a named, voiced team. The user talks only to the orchestrator
seat; every other seat is called by it.

Templates live in `templates/round-table/` of the Tulvin repository (or the plugin's
own copy). Read `README.md` there first.

## Where the results go

Never write into the Tulvin repository or the public plugin. Ask once where seats
should live, and recommend the first option that applies:

1. The user's own personal plugin, if they have one: the `agents/` folder of their pack
   in the repository made from `templates/personal-plugin/` (never the built `plugin/`
   folder, which the build overwrites). Seats then work in Claude Code, claude.ai chats
   and Projects, and the generic roles under them keep receiving Tulvin's updates.
2. `~/.claude/agents/` for Claude Code only.

Persona files go to `~/.tulvin/soma/personas/` (or `$SOMA_DIR/personas/`). The roster
goes to `~/.tulvin/round-table/roster.yaml`.

## Interview

Ask one question at a time. Offer choices with a recommendation, and accept "you pick".

1. **Table name.** What should the team be called? Default: "Round Table".
2. **Seats.** Show the eleven roles in `agents/` with one line each. Recommend:
   orchestrator, researcher, engineer, writer. The orchestrator seat is required.
3. **For each seat:**
   - Name.
   - Voice: offer three short sketches that suit the role, or let the user write one.
   - Model: `inherit` unless the user wants a specific one.
   - Specialists: which other roles this seat may call. Default: none. For a tutor
     seat, specialists are subjects instead (see below).
4. **Persona details**, optional: who the seat is, what it notices first, and what it
   never does. Skip if the user wants to go faster.
5. **Preview.** Write a three-line exchange: the user asks the orchestrator something,
   and it hands off to one seat in that seat's voice. Ask if it feels right, and adjust.

## Writing the files

For each seat:

1. Start from `templates/round-table/seat.md`. Fill `role_body` and
   `role_description` from the matching `agents/<role>.md`, and keep its
   `disallowedTools` line unchanged. A persona never widens a role's tools.
2. Fill `persona-soma.md` with the interview answers.
3. Write `roster.yaml` last, from `roster.example.yaml`.

4. If the seats live in a personal plugin, also write
   `skill-overlays/capabilities.md` in the same pack: a short body headed
   "## Your Round Table" with a table mapping each role in the `capabilities`
   skill to the seat (and its specialists) that now holds it, so
   `thinking`, `stress-test` and `committee-review` call the user's own
   seats. Add any of the user's own tools they named (for example a
   literature connector) to the capability they serve.

Show the list of files and paths before writing anything, and write only after the
user says yes. If a file already exists, show a diff and ask before replacing it.

## A tutor seat with subject specialists

If the user adds a `tutor` seat, ask which subjects they want to learn about, one at a
time, and recommend no more than three to start. For each subject, ask:

1. **Domain and scope:** what it covers, specifically enough to route a question.
2. **What it does not do:** anything beyond the defaults (no analyses, no edits to the
   user's files, no talking to the user directly) that belongs to another seat.
3. **Sources it trusts,** in order. Offer the user's own notes and memory first.

Fill `templates/round-table/specialist.md` for each one, keep its `disallowedTools`
line, and write it to the same folder as the seat files, never into the Tulvin
repository. List the specialist ids under the tutor seat in `roster.yaml`.
`templates/round-table/examples/` has two marked examples to show the user. The user
can add or remove a subject later the same way.

## Changing an existing table

Read `roster.yaml`, ask what to change, and rewrite only the affected seat files. To
remove a seat, move its files to a `retired/` folder next to them rather than
deleting them.

## After writing

- If the seats went into a plugin, tell the user to re-upload or reinstall the plugin
  so claude.ai picks up the change.
- Save one memory with `remember`: the table name and seat names. Leave out the
  persona text.
