---
name: setup
description: >-
  Interactive Tulvin setup that runs entirely in chat on any Claude surface. No
  terminal required for the identity and workspace stages; terminal commands are
  shown and explained for the server and connector stages. USE WHEN the user
  asks to set up Tulvin, wants to get started, or types /tulvin:setup. NOT FOR
  users who already have Soma files and a running server — use identity-protocol
  instead.
---

# setup

One conversation to get Tulvin running. The no-install stages (identity,
workspaces, personas) run here in chat. The install stages (server, Claude Code
connector) produce exact terminal commands to copy and run.

---

## Stage 0 — Gather preferences (always first)

Ask these three questions **before anything else**, in one message:

1. **Mode**: "Quick setup (essentials in ~10 min) or deep setup (thorough
   customisation)?"
2. **Surfaces**: "Which surfaces will you use? Claude Code (the CLI), Claude
   apps (desktop / iOS / web), or both?"
3. **Expansion packs**: "Core is always included. Which optional packs would
   you like? (You can add them later.)"

Present the packs as a numbered list. After the user picks, read each chosen
pack's `requires:` list from its `pack.yaml` (if the file exists on disk), show
what else is needed in plain words, and ask "Shall I include that too?" — never
add or install anything silently.

### Expansion packs

| Pack | What it adds | Needs |
|------|-------------|-------|
| `research-academic` | Academic skills (research, cite, ideate, submit, revise, flashcards) and Cortex (Zotero as memory) | Zotero desktop or Zotero Web API key; Python for PDF parsing (optional) |
| `learning` | Spaced-repetition skills (flashcards, study-pipeline) and Myelin/Anki sync | Anki desktop with AnkiConnect plugin |
| `engineering` | Architect + engineer agent roles, code graph (indexes your repositories) | Repositories path `CONNECTOME_CODE_ROOTS` |
| `autonomous` | Scheduled daily brief and harness scheduler (runs stations while you sleep) | A always-on host (VPS or server); `HARNESS_ENABLED=on` |

Packs are independent — no pack depends on another. If the user asks why,
explain: keeping packs flat prevents hidden install surprises and makes it safe
to add or remove one at any time.

---

## Stage 1 — Soma interview (no terminal needed)

Ask questions in order, one or two at a time. Adapt the depth to the chosen
mode (quick: minimal set; deep: all questions).

**Core files (always, in this order):**

1. MISSION: name, unifying purpose, five-year success, hard limits
2. GOALS: top 1–3 current goals
3. BELIEFS: 2–4 guiding beliefs
4. STRATEGIES: 2–3 working heuristics
5. NARRATIVES: current context (projects, deadlines); preferred AI persona

After the user answers each file's questions, **show the completed file** in a
fenced code block so they can review it. Tell them:

- If the Connectome connector (`remember` tool) is available in this chat:
  "I'll save this directly to your memory — no file needed." Call `remember`
  with `subtype: identity`, `source: soma/FILENAME.md`.
- Otherwise: "Copy this into `~/.tulvin/soma/FILENAME.md` (create the directory
  first with `mkdir -p ~/.tulvin/soma`)."

Do **not** proceed to Stage 2 until at least MISSION.md and GOALS.md are done.

---

## Stage 2 — Workspace + theme (no terminal needed)

Ask:
- Workspace name (the label for this instance; examples: "research", "work")
- Purpose in one sentence
- Theme preset, from `templates/workspace/themes/`: `neutral` (plain names,
  calm and direct), `workshop` (practical, hands-on, a little warm) or
  `observatory` (quiet, precise, curious)

Then follow the `workspace` skill to write the workspace manifest
(`workspace.yaml`, see `templates/workspace/`) with that name, purpose and theme.

---

## Stage 3 — Round Table personas (no terminal needed)

If the skill `round-table` is available in this session, hand off to it now:
"Passing you to the Round Table setup."

Otherwise, ask briefly:
- How many personas / roles does the user want? (minimum: one default
  assistant; common addition: an editor, a researcher)
- For each: role name and 1–2 sentences of personality

Show the persona stubs and offer to save via `remember` or display for manual
copy to `agents/`.

### Stage 3b — Make it yours, and keep the updates (optional)

Explain in plain words, once:
> Tulvin's plugins install from its marketplace and update by themselves. If you want
> Tulvin to sound like you or follow your own rules, don't edit or copy its files: a copy
> stops getting updates. Instead you keep a small private layer of your own (a few short
> files that add to Tulvin's agents and skills, plus anything private), and a build puts it
> on top of Tulvin's latest version every time. You install that one plugin instead of
> Tulvin's, and both your changes and Tulvin's reach every Claude app.

If they want it, walk them through `templates/personal-plugin/README.md` ("Set it up once"):
a private GitHub repository from the template, Tulvin as the `tulvin` submodule, their name in
`packs/plugin.json`, one build and push, then *Add marketplace* with **Sync automatically**.
Turn what they told you in Stages 1 and 3 into overlays there: their house style as
`agent-overlays/editor.md` and `writer.md`, and the Round Table seats as agents in their pack.
If they don't want it now, say they can run `/tulvin:setup` again later.

---

## Stage 4 — Surfaces and privacy (no terminal needed)

Based on the surfaces chosen in Stage 0:

**Claude Code only** — no extra server configuration needed. Skip to Stage 5.

**Claude apps (desktop / iOS / web)** — explain that the apps need a public
HTTPS address:
> The Claude apps reach Connectome over the internet, so the server needs an
> HTTPS address reachable from outside your local network. The easiest option
> is Tailscale Funnel (free, runs on your Mac or Linux machine). Alternatively,
> a small VPS (the cloud-init guide at `docs/setup/cloud-init.yml` sets one up
> in about 3 minutes).

Ask: "Do you want Tailscale Funnel (run locally) or a VPS (cloud)?" — present
the right terminal commands in Stage 5.

Ask one privacy question: "Should Claude remember everything automatically, or
only what you explicitly ask it to remember?" Record the answer for
`CONNECTOME_AUTO_INGEST` in the `.env` block.

---

## Stage 5 — Install stages (terminal commands)

Say once: "The next steps need a terminal. I'll give you the exact commands to
copy and run. After each block, let me know the output and I'll continue."

Present each block separately, labelled, with a brief plain-English explanation
of what it does and what to expect.

### 5a — Server (if not already running)

For Docker (recommended):
```bash
git clone https://github.com/Claudiusvs/Tulvin.git && cd Tulvin
cp .env.example .env
# Open .env and set CONNECTOME_MCP_TOKEN to a random secret:
#   openssl rand -hex 32
docker compose up -d
```

For source (Bun + Ollama):
```bash
git clone https://github.com/Claudiusvs/Tulvin.git && cd Tulvin
bun install
ollama pull bge-m3 && ollama pull qwen3:8b
cp .env.example .env   # set CONNECTOME_MCP_TOKEN
bun run connectome:start
```

### 5b — Connect to Claude Code (MCP)

```bash
set -a; . ./.env; set +a
claude mcp add --transport http --scope user connectome \
  http://127.0.0.1:8766/mcp \
  --header "Authorization: Bearer $CONNECTOME_MCP_TOKEN"
mkdir -p ~/.claude/agents ~/.claude/skills
cp agents/*.md ~/.claude/agents/
cp -R skills/* ~/.claude/skills/
```

### 5c — Public listener (Claude apps only)

Tailscale Funnel path:
```bash
tailscale funnel --bg --https=443 http://127.0.0.1:8767
```
Then set in `.env`:
```
CONNECTOME_OAUTH_ENABLED=on
CONNECTOME_PUBLIC_URL=https://YOUR-TAILNET-NAME.ts.net
CONNECTOME_OAUTH_SUBJECTS=you:your-group
```
Restart the server, then enroll a passkey:
```bash
bun packages/connectome/mcp/oauth/cli.ts enroll you
```
Full guide: `docs/setup/browser-assist.md`.

### 5d — Run doctor

```bash
bun run doctor        # or: bun scripts/doctor.ts
```

Tell the user to share the output. A `?` (not checked) is not a pass: say what
stopped it from running and fix that first. Explain each red check and what to do —
"server not reachable" means Step 5a did not complete; "soma files missing"
means Stage 1 above needs to run from the terminal with `bun run soma:interview`.

Use the `setup_status` MCP tool if the Connectome connector is available:
call it after each terminal block to confirm the check passed before continuing.

---

## Finishing

After doctor shows no red failures and no `?` (not checked) lines:
- Confirm which expansion packs are active and what else they need.
- Remind the user: "Call `load_identity` at the start of any chat where you
  want your context, or install the session-start hook (see `packages/soma/`)."
- For Claude apps: guide the user to *Settings → Connectors → Add custom
  connector* with their HTTPS address.

Do not close the conversation until the user confirms setup is working or
explicitly says they want to stop.
