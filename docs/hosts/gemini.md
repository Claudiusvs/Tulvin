# Tulvin on Gemini

Gemini is Tier C: memory + doorbell. Full behaviour (hooks, agents) is available via the CLI extension but not the consumer app.

## Access requirements

**Gemini app custom MCP connections ("apps")** require:
- **US-only** (not available in other regions as of 2026-12-10)
- **18+ personal accounts** (not Google Workspace / enterprise)
- **English UI**
- **Activity turned on**
- **Setup on web** (you cannot add custom apps from the mobile app)
- **Invoked with `@`** (e.g. `@your-app-name`)

**Important:** Personal context and memory are **not available inside Gems**. If you use Gems, Tulvin memory tools are unavailable there.

**Gemini CLI** (now Antigravity CLI) supports extensions with full hook and agent support — this is the recommended path for heavy use.

## Gemini app setup

1. Run the OAuth public listener (see [claude-apps.md](./claude-apps.md) steps 1–2).
2. Enable Dynamic Client Registration (Gemini uses DCR):
   ```bash
   # In .env:
   CONNECTOME_OAUTH_DCR=on
   ```
3. Go to [gemini.google.com](https://gemini.google.com) on web → Settings → Connected apps → Add custom app.
4. Enter `https://your-host.example.com/mcp`.
5. Approve the connection; use `@your-app-name` to invoke it in a conversation.

## Gemini CLI extension format

The Antigravity CLI (which replaced Gemini CLI for AI Pro/Ultra accounts on 2026-06-18) uses extensions. A Tulvin Gemini extension includes:

```
gemini-extension.json   # extension manifest
GEMINI.md               # context loaded at session start (doorbell lives here)
hooks/hooks.json        # hook definitions
skills/                 # skill definitions
agents/                 # agent definitions
commands.toml           # slash commands
```

A generated Tulvin extension bundle is planned.

## Doorbell instruction

Paste into the system prompt or `GEMINI.md` for the CLI extension:

```
At the start of every conversation: call load_identity to load your identity and working context. Search memory with connectome_retrieve before answering questions about past work. After conversations with durable insights, use remember to store them.
```

## Conversation capture

There is **no API for capturing Gemini app conversations**. Options:

- Use the Antigravity CLI where hooks can capture sessions.
- Use Google Takeout to export conversation history manually (Gemini data is included); import the export into Connectome's vault inbox as a periodic chore.
- Google offers no documented recurring-export API for Gemini Apps data.

## Known limits

- **US-only** for the consumer app (personal accounts, English UI, web setup).
- **No memory in Gems:** Gems run without personal context or memory.
- **No real-time capture:** no API for live conversation capture in the consumer app.
- **Antigravity CLI required** for hooks, agents and skills (Gemini CLI was discontinued for Pro/Ultra accounts 2026-06-18).
- **CLI `instructions` field status:** not confirmed whether Gemini CLI reads the MCP `instructions` field.
