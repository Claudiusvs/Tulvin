# Workflow: Full-Manuscript Revise

The whole-draft prose-improvement pass. Structural arc first, line polish second.
For long documents, run section-by-section to keep voice consistent and each pass
reviewable.

## Inputs / Outputs

- **Requires:** a draft, default `manuscript.md`. If absent, ask for the path.
- **Produces:** `manuscript-revised.md` (clean final) + `revise-changelog.md`.

## Steps

### 1. Locate and size the draft
- Read the input draft. Count sections/chapters.
- If more than one section → switch to **section-by-section** and ask which to
  process first. Do not revise the whole document silently.

### 2. Load the voice spec
```
Apply the voice and style guidelines described in the `writing` skill.
```
Both passes share it. Goal: the author's voice made sharper, not replaced.

### 3. Structural pass — author
Invoke the real agent via the Agent tool:
```
Agent(subagent_type: "writer", prompt: <<brief>>)
```
Brief it to:
- Improve the argumentative arc, paragraph order, topic sentences, transitions,
  and register.
- **Preserve the author's voice.**
- **Not touch citations, claims, or statistics** — that is the `harden` phase.
- Return the structurally revised text plus a note of the moves made.

### 4. Line pass — editor
Run on the structurally revised text:
```
Agent(subagent_type: "editor", prompt: <<brief>>)
```
Brief it to:
- Apply Strunk & White: omit needless words, active voice, positive form,
  concrete/specific language.
- **Strip AI-isms** (delve, furthermore, moreover, testament, landscape, realm,
  tapestry, leverage-as-verb, "it is worth noting that", "plays a crucial role",
  etc.) — replace with the plain word the author would use; cut fluency-only
  sentences.
- Keep the edit ratio under ~30% (its vibe-check gate enforces this).
- **Preserve the author's voice.**

### 5. Assemble outputs
- Write the clean revised prose to `manuscript-revised.md` (never overwrite the
  input).
- Write `revise-changelog.md` with, per section:
  - word-count before → after (and % delta)
  - passive → active conversions
  - AI-isms removed
  - structural moves (paragraphs reordered, transitions added)
  - voice-preservation notes
  - any integrity concerns spotted (flagged FOR `harden`, not fixed here)

### 6. Report / hand off
- Surface the change-log summary.
- Section-by-section: stop for approval before the next section, maintaining voice
  consistency across sections.
- As a pipeline phase: `harden` will consume `manuscript-revised.md` next.

## Out of scope
Citations, fact-checking, peer-review, statistical-trap hunting, first-draft
generation. Flag integrity issues; do not fix them here.
