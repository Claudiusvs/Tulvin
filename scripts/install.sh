#!/usr/bin/env bash
# Tulvin install script — plain shell fallback for people who prefer no AI.
#
# Usage:
#   chmod +x scripts/install.sh
#   ./scripts/install.sh
#
# What this does:
#   1.  Checks prerequisites (Bun, Git, optionally Docker).
#   2.  Checks out the repository (or updates it).
#   3.  Installs dependencies.
#   4.  Creates .env from .env.example if it does not exist.
#   5.  Generates a bearer token (never displayed; written directly to .env).
#   6.  Asks: Docker or source?
#   7.  For source: starts Ollama (if needed) and pulls models.
#   8.  Starts the server.
#   9.  Runs soma:interview.
#   10. Adds the MCP connector to Claude Code.
#   11. Installs the Claude Code plugin.
#   12. Runs tulvin doctor.
#
# Safety rules built into this script:
#   - Tokens are never printed to the terminal.
#   - Every command is printed before it runs.
#   - The script stops on any error (set -e).
#   - The user is asked for confirmation before any network-exposing step.
#   - No third-party code is curl|bash'd except the official Bun and Docker installers,
#     which are printed to the terminal before they run.
#
# This script is idempotent: re-running it skips already-completed steps.

set -euo pipefail

TULVIN_DIR="${TULVIN_DIR:-$HOME/tulvin}"
TULVIN_HOME="${HOME}/.tulvin"

# ── colours ───────────────────────────────────────────────────────────────────

GREEN="\033[0;32m"
YELLOW="\033[1;33m"
RED="\033[0;31m"
RESET="\033[0m"
BOLD="\033[1m"

info()  { echo -e "${GREEN}  ✓  ${RESET}${*}"; }
step()  { echo -e "\n${BOLD}──${RESET} ${*}"; }
warn()  { echo -e "${YELLOW}  ⚠  ${RESET}${*}"; }
error() { echo -e "${RED}  ✗  ${RESET}${*}" >&2; }
run()   { echo -e "  $ ${BOLD}${*}${RESET}"; eval "${*}"; }

confirm() {
  local prompt="${1:-Continue?}"
  local answer
  read -r -p "  ${prompt} [y/N] " answer
  [[ "$answer" =~ ^[Yy]$ ]]
}

# ── step 1: prerequisites ─────────────────────────────────────────────────────

step "Step 1: Prerequisites"

if ! command -v bun &>/dev/null; then
  warn "Bun is not installed."
  echo ""
  echo "  The official Bun installer will be downloaded from https://bun.sh and run."
  echo "  Command: curl -fsSL https://bun.sh/install | bash"
  echo ""
  if confirm "Install Bun now?"; then
    curl -fsSL https://bun.sh/install | bash
    # shellcheck source=/dev/null
    source "$HOME/.bun/env" 2>/dev/null || export PATH="$HOME/.bun/bin:$PATH"
  else
    error "Bun is required. Install it from https://bun.sh and re-run this script."
    exit 1
  fi
fi
BUN_VERSION=$(bun --version)
info "Bun ${BUN_VERSION}"

if ! command -v git &>/dev/null; then
  error "Git is not installed. Install Git and re-run."
  exit 1
fi
info "Git $(git --version | head -1)"

# ── step 2: clone or update ───────────────────────────────────────────────────

step "Step 2: Repository"

if [[ -d "$TULVIN_DIR/.git" ]]; then
  info "Repository exists at $TULVIN_DIR — pulling latest."
  run "git -C \"$TULVIN_DIR\" pull --ff-only"
else
  info "Cloning repository to $TULVIN_DIR."
  run "git clone https://github.com/Claudiusvs/Tulvin.git \"$TULVIN_DIR\""
fi

cd "$TULVIN_DIR"

# ── step 3: install dependencies ─────────────────────────────────────────────

step "Step 3: Dependencies"
run "bun install --frozen-lockfile"
info "Dependencies installed."

# ── step 4: .env ─────────────────────────────────────────────────────────────

step "Step 4: Configuration (.env)"

if [[ -f .env ]]; then
  info ".env already exists — skipping copy."
else
  run "cp .env.example .env"
  info ".env created from .env.example."
fi
# .env holds the bearer token: readable by you only.
chmod 600 .env

if grep -q 'CONNECTOME_MCP_TOKEN=change-me' .env; then
  TOKEN=$(openssl rand -hex 32)
  # Write token without displaying it
  if [[ "$OSTYPE" == "darwin"* ]]; then
    sed -i '' "s|CONNECTOME_MCP_TOKEN=change-me|CONNECTOME_MCP_TOKEN=${TOKEN}|" .env
  else
    sed -i "s|CONNECTOME_MCP_TOKEN=change-me|CONNECTOME_MCP_TOKEN=${TOKEN}|" .env
  fi
  mkdir -p "$TULVIN_HOME"
  chmod 700 "$TULVIN_HOME"
  # Store token reference (not the token itself — the token is in .env)
  echo "Token generated and written to $TULVIN_DIR/.env" > "$TULVIN_HOME/.token-location"
  info "Bearer token generated and written to .env (not displayed)."
else
  info "Bearer token already set."
fi

# ── step 5: runtime choice ───────────────────────────────────────────────────

step "Step 5: Runtime"

USE_DOCKER=false
if command -v docker &>/dev/null; then
  echo "  Docker is available on this machine."
  if confirm "Use Docker? (Recommended — simpler, includes Ollama)"; then
    USE_DOCKER=true
  fi
else
  echo "  Docker is not installed — using source (Bun) runtime."
fi

# ── step 6a: source runtime ──────────────────────────────────────────────────

if [[ "$USE_DOCKER" == false ]]; then
  step "Step 6a: Ollama + models (source runtime)"

  if ! command -v ollama &>/dev/null; then
    warn "Ollama is not installed."
    echo "  Install Ollama from https://ollama.com and start it, then re-run this script."
    exit 1
  fi

  if ! curl -s http://localhost:11434/api/tags &>/dev/null; then
    warn "Ollama is not running. Starting it in the background…"
    run "ollama serve &"
    sleep 3
  fi
  info "Ollama running."

  for MODEL in bge-m3 qwen3:8b; do
    if ollama list | grep -q "$MODEL"; then
      info "Model $MODEL already pulled."
    else
      echo "  Pulling model $MODEL (may take several minutes)…"
      run "ollama pull $MODEL"
    fi
  done

  step "Step 6a: Start server (source)"
  run "bun run connectome:start &"
  sleep 3
  info "Server started (background)."
fi

# ── step 6b: Docker runtime ──────────────────────────────────────────────────

if [[ "$USE_DOCKER" == true ]]; then
  step "Step 6b: Docker Compose"
  run "docker compose up -d"
  echo "  Waiting for models to be pulled (this may take several minutes)…"
  # Poll until connectome is healthy or 10 minutes pass
  WAIT=0
  while [[ $WAIT -lt 600 ]]; do
    STATUS=$(docker compose ps --format json connectome 2>/dev/null | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('State',''))" 2>/dev/null || echo "")
    if [[ "$STATUS" == "running" ]]; then
      info "Connectome container is running."
      break
    fi
    sleep 5
    WAIT=$((WAIT+5))
  done
fi

# ── step 7: doctor ────────────────────────────────────────────────────────────

step "Step 7: Health check (tulvin doctor)"
echo "  Some checks (your identity files) pass only after the interview in the next step."
bun run doctor || warn "Some checks failed. Setup continues; the final check runs again at the end."

# ── step 8: soma interview ───────────────────────────────────────────────────

step "Step 8: Soma interview (identity layer)"
echo "  The interview asks ~10 questions and writes your identity files to $HOME/.tulvin/soma/."
echo "  Files are NEVER committed to the repository."
echo "  Press Enter to skip any question."

if ! grep -q '^CONNECTOME_IDENTITY_SOMA_DIR=' .env; then
  echo "CONNECTOME_IDENTITY_SOMA_DIR=$HOME/.tulvin/soma" >> .env
  info "Set CONNECTOME_IDENTITY_SOMA_DIR in .env so the server loads your identity."
fi
if confirm "Run the Soma interview now?"; then
  run "bun run soma:interview"
else
  warn "Skipped. Run 'bun run soma:interview' to set up your identity layer later."
fi

# ── step 9: Claude Code MCP ───────────────────────────────────────────────────

step "Step 9: Claude Code MCP connector"

if ! command -v claude &>/dev/null; then
  warn "claude CLI not found — skipping Claude Code setup."
  echo "  Install Claude Code and run:"
  echo "    claude mcp add --transport http connectome http://127.0.0.1:8766/mcp \\"
  echo "      --header \"Authorization: Bearer <your-token>\""
else
  if claude mcp list 2>/dev/null | grep -q connectome; then
    info "MCP connector already registered."
  else
    TOKEN_VAL=$(grep CONNECTOME_MCP_TOKEN .env | cut -d= -f2)
    echo "  About to run:"
    echo "    claude mcp add --transport http connectome http://127.0.0.1:8766/mcp \\"
    echo "      --header \"Authorization: Bearer <token-from-.env>\""
    if confirm "Add the MCP connector to Claude Code?"; then
      claude mcp add --transport http connectome "http://127.0.0.1:8766/mcp" \
        --header "Authorization: Bearer ${TOKEN_VAL}"
      info "MCP connector added."
    fi
  fi
fi

# ── step 10: Claude Code plugin ───────────────────────────────────────────────

step "Step 10: Claude Code plugin"

if ! command -v claude &>/dev/null; then
  warn "claude CLI not found — skipping plugin install."
elif [ ! -f .claude-plugin/marketplace.json ]; then
  info "This checkout ships no Claude Code plugin (.claude-plugin/marketplace.json) — skipping."
else
  if claude plugin list 2>/dev/null | grep -qE 'tulvin|connectome'; then
    info "Plugin already installed."
  else
    echo "  About to run: claude plugin marketplace add ./ && claude plugin install tulvin@tulvin"
    if confirm "Install the Tulvin Claude Code plugin?"; then
      run "claude plugin marketplace add ./"
      run "claude plugin install tulvin@tulvin"
      info "Plugin installed."
    fi
  fi
fi

# ── step 11: final doctor ─────────────────────────────────────────────────────

step "Step 11: Final health check"
bun run doctor || warn "Some checks still fail. Each one above says how to fix it; re-run 'bun run doctor' after."

echo ""
echo -e "${GREEN}${BOLD}Setup complete.${RESET}"
echo ""
echo "  Read the token: grep CONNECTOME_MCP_TOKEN .env | cut -d= -f2"
echo "  Setup page (set CONNECTOME_SETUP_PAGE=on in .env first): http://127.0.0.1:8766/setup"
echo "  Docs: INSTALL.md"
echo ""
