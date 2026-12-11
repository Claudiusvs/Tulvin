# Tulvin on ChatGPT

ChatGPT is Tier C: memory + doorbell. Full behaviour (hooks, agents) is not available. Memory read and write work via the MCP connector.

## Access requirements

Custom MCP connections ("plugins") in ChatGPT require **Business, Enterprise, or Education** plans. Plus/Pro access is inconsistent across plans — verify before spending time on setup. MCP plugins are **web only**: the desktop and mobile apps do not support custom connectors.

## What you get

| Feature | Status |
|---|---|
| Memory tools (72 core, via MCP connector) | Planned — requires Business/Enterprise/Edu + web |
| `load_identity` and `remember` | Planned |
| `instructions` field from server | **Used** — keep first 512 chars self-contained |
| Skills (via Agent Plugins 1.0) | Planned — format documented below |
| Hooks | None |
| Agents | None |
| Write approval prompt | Automatic — any tool without `readOnlyHint: true` triggers a confirmation |

## Setup

1. Ensure the OAuth public listener is running and reachable at an HTTPS URL. See [docs/hosts/claude-apps.md](./claude-apps.md) steps 1–2 for setup.

2. Enable Dynamic Client Registration for ChatGPT (it uses DCR for OAuth):

   ```bash
   # In .env:
   CONNECTOME_OAUTH_DCR=on
   ```

3. In ChatGPT: Settings → Plugins → Add plugin → enter `https://your-host.example.com/mcp`. ChatGPT will auto-register via DCR and show the sign-in page.

4. Approve the connection and grant the requested scopes.

## Agent Plugins 1.0 format

The official cross-vendor plugin format for ChatGPT, Codex and Cursor is [Agent Plugins 1.0](https://agent-plugins.org). Structure:

```
plugin.json        # name, description, version
mcp.json           # MCP server endpoint and auth
skills/            # skill definitions (same SKILL.md format, one per file)
```

A generated Tulvin plugin bundle for ChatGPT is planned and will emit this format automatically.

## Doorbell instruction

The `instructions` field IS used by ChatGPT. Keep the first 512 characters self-contained. Paste this into your ChatGPT custom instructions:

```
At the start of every conversation: call load_identity to load your identity and working context. Search memory with connectome_retrieve before answering questions about past work. After conversations with durable insights, use remember to store them.
```

## Write tool approval

ChatGPT prompts for confirmation before calling any tool that does not carry `readOnlyHint: true`. The approval resets each conversation — there is no "always allow" that persists across conversations. This is by design and consistent with the annotation table in `packages/connectome/mcp/tool-annotations.ts`.

## Known limits

- **Web only:** custom MCP plugins do not work in the ChatGPT desktop or mobile apps.
- **Plan gate:** currently requires Business/Enterprise/Edu; Plus/Pro status is inconsistent across plan pages — confirm before setup.
- **No hooks:** session capture and skill auto-trigger are not available.
- **Approval resets:** write confirmations do not persist; users confirm again each conversation.
- **Refresh tokens:** ChatGPT needs `offline_access` in the token scope for refresh tokens to work. Add it to `CONNECTOME_OAUTH_SCOPES` if connections drop frequently.
