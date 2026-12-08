# Workflow: Targeted Revise (single named section)

A scoped prose pass on one named section ("revise the Discussion", "tighten the
abstract"). Same discipline as the full pass, narrowed to one section.

## Inputs / Outputs

- **Requires:** a draft (default `manuscript.md`) and a named section.
- **Produces:** the revised section, plus a change-log entry appended to
  `revise-changelog.md`. If the caller wants a full revised file, splice the
  revised section back into `manuscript-revised.md`; otherwise return the section
  inline.

## Steps

### 1. Locate the section
- Read the draft; isolate the named section. If the name is ambiguous, ask.

### 2. Load the voice spec
```
Apply the voice and style guidelines described in the `writing` skill.
```

### 3. Judge whether structure needs work
- If the section's arc/transitions are off → run **author** first:
  ```
  Agent(subagent_type: "writer", prompt: <<brief: fix arc, preserve voice, no citation/claim edits>>)
  ```
- If the structure is already sound and only the line needs polish → skip to the
  line pass.

### 4. Line pass — editor
```
Agent(subagent_type: "editor", prompt: <<brief>>)
```
Brief: Strunk & White line edit, strip AI-isms, edit ratio < ~30%, preserve the
author's voice.

### 5. Output
- Return the clean revised section.
- Append a scoped entry to `revise-changelog.md`: word-count delta, passive→active
  count, AI-isms removed, any structural move, voice-preservation note, and any
  integrity concern flagged FOR `harden`.

## Out of scope
Citations, fact-checking, peer-review, statistical traps, first-draft generation.
Flag integrity issues; do not fix them here.
