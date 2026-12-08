---
name: create-skill
description: >-
  Create or improve a Claude Code skill: decide whether a skill is the right mechanism, write a SKILL.md with valid frontmatter and a description that triggers reliably, keep the body procedural and concise, split long reference material into supporting files, and test that it fires on the right requests and not on the wrong ones. USE WHEN the user says "create a skill", "make this a skill", "new skill for X", "update this skill", "why doesn't my skill trigger", "fix this skill's structure", or repeats the same multi-step instructions across sessions. NOT FOR one-off tasks or for settings and hooks (configure those in settings.json).
---

# create-skill

A skill is a folder containing `SKILL.md`: instructions Claude loads only
when the request matches the skill's description. Good skills are narrow,
procedural and easy to trigger correctly.

## Step 1: Is a skill the right tool?

| Need | Mechanism |
|---|---|
| A repeatable procedure Claude should follow when a kind of request comes up | **Skill** |
| A specialist that works in its own context with its own tool set | Agent (`.claude/agents/<name>.md`) |
| Something that must happen automatically on an event, every time | Hook (settings.json) |
| A fact or preference to remember | Memory (`remember` skill) |
| A one-off task | Just do it |

If the procedure has been explained to Claude more than twice, it is a
skill candidate.

## Step 2: Gather examples

Before writing, collect three to five real requests the skill should handle
and two or three it should not. These become the trigger list and the
tests.

## Step 3: Write the frontmatter

```yaml
---
name: kebab-case-name
description: >-
  What it does, in one or two sentences, with the outcome it produces.
  USE WHEN <the phrases and situations that should trigger it>.
  NOT FOR <near-misses, with the skill to use instead>.
---
```

- `name`: lowercase kebab-case, matching the folder name.
- `description`: the only part Claude sees before deciding to load the
  skill, so it carries the triggering. Name concrete user phrases. The NOT
  FOR clause prevents collisions with neighbouring skills.
- Optional fields such as `argument-hint` are allowed where the harness
  supports them; keep to what you need.

## Step 4: Write the body

- **Lead with purpose** in two or three sentences.
- **Then the procedure** as numbered steps. Each step says what to do and
  how to know it is done.
- **Name real tools exactly** (`connectome_retrieve`, `Grep`, `WebFetch`).
  Never reference a tool, script or file that does not exist.
- **Show the output shape** in a fenced block when the result has a
  standard form.
- **Handle failure**: what to do when a tool is unavailable or nothing is
  found. Degrade gracefully rather than stopping.
- **No personal data.** Use configurable locations (an environment
  variable such as `$NOTES_DIR`, or "ask the user once") instead of
  hard-coded paths, names or accounts.
- **Keep it short.** Aim for under about 200 lines. Move long reference
  material (style guides, catalogues, examples) into sibling files such as
  `references/<topic>.md` and point to them from the body, so they load only
  when needed.

## Step 5: Place it

- Personal skills: `~/.claude/skills/<name>/SKILL.md`.
- Project skills: `<repo>/.claude/skills/<name>/SKILL.md`.

## Step 6: Test

1. In a fresh session, send each of the trigger examples. The skill should
   load.
2. Send each near-miss. It should not load (or the right neighbour should).
3. Follow the procedure once end to end on a real input; fix any step that
   was ambiguous or needed knowledge the skill did not give.
4. If it under-triggers, add the missing phrases to the description; if it
   over-triggers, sharpen NOT FOR.

## Improving an existing skill

Read it fully, then check: does the description name real trigger phrases?
Does every referenced tool and file exist? Is anything stale (renamed tools,
removed files)? Is the body procedural, or has it become an essay? Report
the problems, then fix them with the user's agreement.
