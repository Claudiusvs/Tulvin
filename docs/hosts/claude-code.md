# Tulvin on Claude Code

Claude Code is Tier A: full behaviour. Hooks run, agents delegate, Soma loads at every session start. This is the primary runtime.

## 1. Connect the memory server

**With Docker** (simplest):

```bash
git clone https://github.com/Claudiusvs/Tulvin.git && cd Tulvin
cp .env.example .env     # set CONNECTOME_MCP_TOKEN
docker compose up -d
```

**From source** (needs Bun ≥ 1.3 and Ollama):

```bash
bun install
ollama pull bge-m3 && ollama pull qwen3:8b
bun run connectome:start   # serves http://127.0.0.1:8766/mcp
```

**Add the MCP server to Claude Code:**

```bash
set -a; . ./.env; set +a
claude mcp add --transport http --scope user connectome http://127.0.0.1:8766/mcp \
  --header "Authorization: Bearer $CONNECTOME_MCP_TOKEN"
```

Verify: `claude mcp list` should show `connectome` with 72 or more tools.

## 2. Install agent roles and skills

```bash
mkdir -p ~/.claude/agents ~/.claude/skills
cp agents/*.md ~/.claude/agents/
cp -R skills/* ~/.claude/skills/
```

Skills load automatically. Agent roles are available as `--agent <name>` or via the orchestrator.

## 3. Connect Soma (identity)

Copy the blank templates, fill in your mission and goals, then register the session-start hook:

```bash
mkdir -p ~/.tulvin && cp -R templates/soma ~/.tulvin/soma
# Edit ~/.tulvin/soma/*.md with your mission, goals and working style
```

Add to `~/.claude/settings.json` (use the absolute path to your Tulvin clone):

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "bun /path/to/Tulvin/packages/soma/session-start.ts" }] }
    ]
  }
}
```

**Identity bundle size note:** the session-start hook injects the Soma content as `additionalContext`. Claude Code shows the model a 2,000-character preview when the bundle exceeds 10,000 characters — keep your Soma concise or split it into sections loaded by `load_identity` on demand.

## 4. Install optional hooks

The six included hooks cover session capture, tool-output capping, risk warnings and skill suggestions. Register examples are in [packages/hooks/docs/hooks.md](../../packages/hooks/docs/hooks.md).

## 5. Doorbell instruction (optional)

No doorbell is needed on Claude Code — the session-start hook loads Soma automatically. For conversations where the hook hasn't run, paste:

```
Call load_identity to load your identity and working context before proceeding.
```

## 6. What works / what doesn't

| Feature | Status |
|---|---|
| Memory tools (all 72 core) | Live |
| Soma at session start (hook) | Live |
| Agent roles | Live |
| Skills | Live |
| Plugins (Cortex, Myelin, code graph) | Live — set env vars in .env |
| Gateway tools (vault, delegate) | Off by default — see .env.example |
| `instructions` field from server | Injected by Claude Code (capped at 4,096 chars) |
