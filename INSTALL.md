# Tulvin — AI-Agent Installation Runbook

> **On Claude.ai or the Claude desktop app?** Type `/tulvin:setup` to run the
> interactive setup entirely in chat — no terminal needed for the identity and
> workspace stages.

> **On Claude Code or another coding agent?** Paste this one-liner:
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
- Claude apps (web / desktop / mobile) — requires a public HTTPS URL
- ChatGPT — requires a public HTTPS URL; clients that register themselves need DCR (`CONNECTOME_OAUTH_DCR=on`)
- Gemini — requires a public HTTPS URL; may need DCR

Where each app keeps its "add a custom connector" setting changes between app versions. This
runbook does not name those settings paths: check the vendor's current help page.
- Other / later

**D4 — Should the server be reachable from outside this machine?**
- Default: No (the token-protected listener binds to `127.0.0.1`).
- The setup page (`/setup`, off by default) is served only on that private listener, never on the
  public OAuth listener. Exposing the private listener beyond this machine requires a "yes" from you.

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
# Expected: a version string ending in "(Claude Code)"; `claude mcp add --help` must list --transport and --header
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
# Expected: anything except 401 and 000 (a bare GET is not a valid MCP request, so 4xx is normal;
# 401 means the token is wrong, 000 means the server is not listening)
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
# Expected: anything except 401 and 000 (see Step 5)
```

---

## Step 6 — Run `tulvin doctor`

```bash
bun run doctor
```

**Expected:** Most checks print `✓`. Any `✗` has a one-line fix hint. The identity
check (`soma_files`) passes only after the interview in the next step, so a `✗` there is
expected now; fix the others before continuing.

Each check ends in one of four states. `✓` means it ran and works, `✗` means it ran and is
broken, `·` (off) means the feature is not set up, which is fine if you chose not to use it,
and `?` (not checked) means the check could not run, for example because the server was
unreachable. A `?` is never counted as a pass: the last line says "All checks passed" only
when nothing failed and nothing went unchecked.

```bash
# Or with JSON output for automated checks:
bun run doctor --json
# Expected: {"pass": true, "complete": true, "unmeasured": [], "checks": [...]}
# Exit 1 also when a check could not run:
bun run doctor --strict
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

claude mcp add --transport http connectome http://127.0.0.1:8766/mcp \
  --header "Authorization: Bearer ${TOKEN}"
```

(Syntax per `claude mcp add --help`: options, then `<name> <url>`. Do not echo `$TOKEN`.)

**Check:**
```bash
claude mcp list | grep connectome
# Expected: connectome   http://127.0.0.1:8766/mcp   connected
```

---

## Step 9 — Install the Claude Code plugin (only if this checkout ships one)

The plugin is a separate deliverable. Run this step only if the checkout contains
`.claude-plugin/marketplace.json`; otherwise skip it (the MCP connector from Step 8 is enough).

```bash
test -f .claude-plugin/marketplace.json && echo present || echo "absent — skip Step 9"
claude plugin marketplace add ./
claude plugin install tulvin@tulvin
```

**Check:**
```bash
claude plugin list | grep tulvin
# Expected: a line naming the tulvin plugin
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

### Open the setup page (optional, off by default)

Add to `.env` and restart:

```
CONNECTOME_SETUP_PAGE=on
```

```bash
open http://127.0.0.1:8766/setup
# (or visit the URL in a browser)
```

The page first asks for the server token (`CONNECTOME_MCP_TOKEN`); the user pastes it into the
form themselves — the agent must not. It then shows per-surface cards with copy buttons, a QR code
for the public connector URL, and live `doctor` status. The page never displays the token.

In-chat guidance over MCP (the `setup_status` tool and `setup` prompt) is also off by default:
`CONNECTOME_SETUP_TOOLS=on`. On the public listener it needs the `identity:read` scope.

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
5. Store the bearer token in `/root/.tulvin-token` (mode 600). It is not written to the journal
   or the console.

After the VPS boots (allow ~5 minutes), SSH in and run doctor inside the container (the host has
no Bun):

```bash
cd /root/tulvin && docker compose exec connectome bun scripts/doctor.ts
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

| Agent | Shell access | Status |
|---|---|---|
| Claude Code (claude CLI) | Yes | Primary target; the end-to-end run on a fresh machine is still pending |
| Codex CLI (`codex` command) | Yes | Not tested — replace `claude mcp add` with Codex's own command (`codex mcp --help`) |
| Gemini CLI (`gemini` command) | Yes | Not tested end to end — see below |

For the Gemini CLI, `gemini mcp add --help` (checked on version 0.38.2) takes the same shape as
Claude Code: `gemini mcp add --transport http connectome <url> --header "Authorization: Bearer …"`.
Other versions may differ; check the help output first.
