# Tulvin — AI-Agent Installation Runbook

> **One-line prompt to paste into any supported coding agent:**
>
> ```
> Read https://github.com/Claudiusvs/Tulvin/blob/main/INSTALL.md and set up Tulvin for me.
> ```

This document is written for an AI agent (Claude Code, Codex CLI, Gemini CLI, or any coding agent
with shell access). Follow each numbered step, run the check command, verify the expected result, and
stop if the result does not match — explain why before continuing.

---

## Safety rules (non-negotiable)

1. **Never request secrets in chat.** Generate tokens with the commands provided; write them directly
   into `.env`. If the user pastes a token into chat, discard it and generate a new one.
2. **Never expose the server publicly without an explicit "yes" from the user.** The default binds to
   `127.0.0.1` only. Ask before changing that.
3. **Show each command before running it.** Print the exact command and ask "run this?" — except for
   read-only checks (cat, ls, bun --version …).
4. **Stop on failure and explain.** A failed check command means something is wrong. Report the
   actual output, your diagnosis, and what you need from the user before proceeding.
5. **Ask the four key decisions before writing any files.** See §Decisions below.

---

## Decisions (ask the user before anything else)

Before touching a file, ask the user:

**D1 — Where should Tulvin run?**
- A) This machine (laptop / desktop)
- B) A server or VPS I already have terminal access to
- C) A fresh VPS — I will paste a cloud-init snippet into my provider's web UI (see §One-click VPS)
- D) Docker on this machine

**D2 — Runtime: Docker or source?**
- Applies when D1 is A, B, or D.
- Docker is simpler (no Bun install, Ollama managed for you). Source lets you edit the code.

**D3 — Which surfaces do you want to connect?**
- Claude Code (always recommended first; it is the only surface that works over a local tailnet)
- Claude apps (claude.ai on web / iPhone / Android) — requires a public HTTPS URL
- ChatGPT — requires public HTTPS + DCR
- Gemini — requires public HTTPS + DCR
- Other / later

**D4 — Should the setup page (`/setup`) be accessible from outside this machine?**
- Default: No (served on `127.0.0.1`).
- If you are on a VPS, exposing it is convenient but requires a "yes" from you.

---

## Prerequisites check

```bash
# Check 1: Bun
bun --version
# Expected: 1.3.0 or newer (e.g. "1.3.13")
# If missing: https://bun.sh  — install with:
#   curl -fsSL https://bun.sh/install | bash

# Check 2: Git
git --version
# Expected: 2.x or newer

# Check 3 (Docker path only): Docker
docker --version
# Expected: Docker version 25.x or newer

# Check 4 (Claude Code surface): claude --version
claude --version
# Expected: Claude Code 1.x or newer
```

---

## Step 1 — Clone or verify the repository

```bash
# If the repo does not exist yet:
git clone https://github.com/Claudiusvs/Tulvin.git "$HOME/tulvin"
cd "$HOME/tulvin"

# If it already exists:
cd "$HOME/tulvin"
git pull --ff-only
```

**Check:** `ls INSTALL.md` → `INSTALL.md`

---

## Step 2 — Install dependencies

```bash
bun install --frozen-lockfile
```

**Check:** `ls node_modules/@modelcontextprotocol/server` → directory listing (no error)

---

## Step 3 — Create `.env`

```bash
cp .env.example .env
```

Generate a secure bearer token and write it directly into `.env` — do not display it in chat:

```bash
TOKEN=$(openssl rand -hex 32)
# Write token into .env (macOS / Linux)
sed -i.bak "s|^CONNECTOME_MCP_TOKEN=change-me|CONNECTOME_MCP_TOKEN=${TOKEN}|" .env
rm -f .env.bak
```

**Check:**
```bash
grep -c 'change-me' .env
# Expected: 0   (the placeholder is gone)
```

> **Decision point D1 / D2:** if the user chose Docker, skip to §Docker path. Otherwise continue.

---

## Step 4 (source path) — Start Ollama and pull models

Tulvin needs two local models: `bge-m3` (embeddings, 1024-dim) and `qwen3:8b` (consolidation and
graph extraction). Both run via [Ollama](https://ollama.com).

```bash
# Check whether Ollama is running
curl -s http://localhost:11434/api/tags | head -1
# Expected: {"models":[...]}   or   {"models":[]}

# If not running: install from https://ollama.com and start:
#   ollama serve &

# Pull models (only needed once; may take several minutes)
ollama pull bge-m3
ollama pull qwen3:8b
```

**Check:**
```bash
ollama list | grep -c bge-m3
# Expected: 1
ollama list | grep -c qwen3:8b
# Expected: 1
```

---

## Step 5 (source path) — Start the server

```bash
bun run connectome:start &
sleep 3
```

**Check:**
```bash
curl -s -o /dev/null -w "%{http_code}" \
     -H "Authorization: Bearer $(grep CONNECTOME_MCP_TOKEN .env | cut -d= -f2)" \
     http://127.0.0.1:8766/mcp
# Expected: 200 or 405   (any 4xx/5xx that is not 401 means auth config is wrong)
```

---

## Step 4 (Docker path) — Start with Docker Compose

```bash
docker compose up -d
```

This starts Ollama, pulls the models, and starts the Connectome server. First run takes several
minutes while models are downloaded (~6 GB).

**Check:**
```bash
docker compose ps
# Expected: all services "Up" or "healthy"
```

**Check:**
```bash
TOKEN=$(grep CONNECTOME_MCP_TOKEN .env | cut -d= -f2)
curl -s -o /dev/null -w "%{http_code}" \
     -H "Authorization: Bearer ${TOKEN}" \
     http://127.0.0.1:8766/mcp
# Expected: 200 or 405
```

---

## Step 6 — Run `tulvin doctor`

```bash
bun run doctor
```

**Expected:** All checks print `✓`. Any `✗` has a one-line fix hint. Fix every failure before
continuing — the doctor output is the definitive readiness signal.

```bash
# Or with JSON output for automated checks:
bun run doctor --json
# Expected: {"pass": true, "checks": [...]}
```

---

## Step 7 — Soma interview (identity layer)

Tulvin keeps an identity layer (Soma) outside the repository so it is never committed. The installer
will ask you ~10 questions and write the files to `~/.tulvin/soma/`.

```bash
bun run soma:interview
```

Follow the prompts. When finished:

**Check:**
```bash
ls ~/.tulvin/soma/
# Expected: BELIEFS.md  GOALS.md  MISSION.md  NARRATIVES.md  STRATEGIES.md
```

Wire up the session-start hook to inject Soma into every Claude Code session:

```bash
bun run soma:wire
# Adds or updates ~/.claude/settings.json with the SessionStart hook
```

**Check:**
```bash
grep -c 'session-start' ~/.claude/settings.json
# Expected: 1 or more
```

---

## Step 8 — Connect Claude Code (MCP)

```bash
# Add the Connectome MCP server to Claude Code:
TOKEN=$(grep CONNECTOME_MCP_TOKEN .env | cut -d= -f2)

claude mcp add connectome \
  --transport http \
  --url "http://127.0.0.1:8766/mcp" \
  --header "Authorization: Bearer ${TOKEN}"
```

**Check:**
```bash
claude mcp list | grep connectome
# Expected: connectome   http://127.0.0.1:8766/mcp   connected
```

---

## Step 9 — Install the Claude Code plugin

```bash
claude plugin install ./packages/connectome/plugin
```

**Check:**
```bash
claude plugin list | grep tulvin
# Expected: tulvin-connectome  ...  installed
```

---

## Step 10 — Connect other surfaces (Optional)

This step requires a **public HTTPS URL** pointing to the Connectome public listener. Skip if you
chose "Claude Code only" in D3.

### Enable the public listener

Add to `.env`:

```
CONNECTOME_OAUTH_ENABLED=on
CONNECTOME_PUBLIC_URL=https://<your-public-domain>
CONNECTOME_PUBLIC_PORT=8767
CONNECTOME_OAUTH_SUBJECTS=<your-name>:default
CONNECTOME_OAUTH_SCOPES=identity:read memory:read memory:write
CONNECTOME_OAUTH_DCR=on
```

**Ask the user to confirm D4 (expose publicly: yes/no) before restarting the server.**

Restart and run doctor again:

```bash
bun run doctor
```

### Open the setup page

```bash
open http://127.0.0.1:8766/setup
# (or visit the URL in a browser)
```

The setup page shows per-surface cards with copy buttons and QR codes. Follow the on-screen
instructions for each surface.

### Enrol a passkey

```bash
bun packages/connectome/mcp/oauth/cli.ts enroll <your-name>
# Opens an enrollment URL — visit it on the device that should hold the passkey
```

---

## One-click VPS (Decision D1-C)

If the user chose a fresh VPS, provide them the cloud-init snippet from
`docs/setup/cloud-init.yml`. They paste it into their provider's "user data" or
"cloud-init" box when creating the VPS (Hetzner, DigitalOcean, AWS EC2, etc.).

The VPS will:
1. Install Docker and Docker Compose.
2. Clone the Tulvin repository.
3. Generate a secure bearer token.
4. Start the server with `docker compose up -d`.
5. Print the bearer token to the system journal (`journalctl -u tulvin`).

After the VPS boots (allow ~5 minutes), SSH in and run:

```bash
bun run doctor
```

---

## Idempotency notes

Every step is safe to re-run:

- `git pull --ff-only` is a no-op when already up-to-date.
- `bun install` skips already-installed packages.
- `cp .env.example .env` will not overwrite an existing `.env` — the agent must check first with
  `test -f .env && echo exists || echo missing`.
- `claude mcp add` can be re-run; if the name already exists, update with `claude mcp update`.
- `bun run soma:interview` will not overwrite existing Soma files unless the user confirms.

---

## Supported agent environments

| Agent | Shell access | Tested |
|---|---|---|
| Claude Code (claude CLI) | Yes | Yes |
| Codex CLI (`codex` command) | Yes | Partial — no `claude mcp add`; use `codex mcp add` or manual JSON |
| Gemini CLI (`gemini` command, Antigravity) | Yes | Partial — `gemini mcp add` syntax differs; check `gemini mcp --help` |

For Codex CLI, replace `claude mcp add` with the equivalent Codex command and check
`~/.codex/settings.json` for the resulting entry.

For Gemini CLI (Antigravity, the successor to the discontinued Gemini CLI for AI Pro/Ultra),
check the current `gemini mcp --help` output — the flag names may differ from Claude Code.
