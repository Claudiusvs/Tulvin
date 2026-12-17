# Tulvin on Claude Desktop, iOS, and Web

Claude apps (Desktop, iOS, claude.ai) connect to Connectome through the OAuth 2.1 public listener. You get memory and identity in every chat. Hooks, agents and plugin skills are not available in the apps yet.

## What you get

| Feature | Status |
|---|---|
| Memory: recall, plus state changes such as reminders and review (about 40 tools through the standard connector) | Live |
| `load_identity` and `remember` tools | Live — `remember` writes wait in a review queue |
| Plugin skills | Planned — no Tulvin plugin is published yet |
| Hooks and agents | Not available — a test found plugin hooks do not fire in desktop or iOS chats |
| `instructions` field from server | **Not injected on claude.ai for remote servers** — see doorbell section |

Because hooks don't run in the apps, nothing loads your identity automatically. Ask Claude to call `load_identity` at the start of a chat, or put that request in your Claude profile instructions (see the doorbell section).

## 1. Give your server a public HTTPS address

The OAuth listener is a **separate port** from the token-protected local server — the static bearer token is never accepted from the internet.

With [Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel) (enable MagicDNS, HTTPS certificates and the `funnel` node attribute first):

```bash
tailscale funnel --bg --https=443 http://127.0.0.1:8767
```

Any TLS reverse proxy to port 8767 (the default `CONNECTOME_PUBLIC_PORT`) works.

## 2. Enable the OAuth listener

In your `.env` (see `.env.example` for every setting):

```bash
CONNECTOME_OAUTH_ENABLED=on
CONNECTOME_PUBLIC_URL=https://your-host.example.com
CONNECTOME_OAUTH_SUBJECTS=your-username:your-group-id
CONNECTOME_OAUTH_REDIRECT_HOSTS=claude.ai,claude.com
CONNECTOME_OAUTH_AUDIT_LOG=./data/oauth-audit.jsonl
```

Restart the server. It now serves:
- `https://your-host.example.com/mcp` — the MCP endpoint
- `https://your-host.example.com/.well-known/oauth-protected-resource` — resource metadata
- `https://your-host.example.com/authorize` and `/token` — OAuth 2.1 endpoints
- `https://your-host.example.com/enroll` — passkey enrollment

The standard connector (`tulvin` profile) grants scopes `identity:read memory:read memory:write`. New memories are stored only through `remember`, and its writes are quarantined pending review. Tools that create or rewrite memories directly need the Ops connector. The Ops connector (all scopes, no quarantine) is a separate profile disabled by default — set `CONNECTOME_OAUTH_OPS_ENABLED=on`. Every state-changing Ops tool shows a confirmation form in Claude (MCP elicitation on protocol 2026-07-28) and runs only after you tick the box and accept; see [SECURITY.md](../../SECURITY.md#server-side-confirmation).

## 3. Enroll a passkey

**Use a regular browser** (Safari, Chrome) for enrollment — not the embedded browser pane inside the Claude desktop app, which can block the WebAuthn request.

```bash
bun packages/connectome/mcp/oauth/cli.ts enroll your-username
```

The command prints a one-time enrollment link (valid for 15 minutes). Open it in your browser and register with Face ID, Touch ID or a security key.

## 4. Add the connector in Claude

**Claude Desktop / iOS:** Settings → Connectors → Add custom connector → name it `Tulvin` and enter `https://your-host.example.com/mcp`. Claude opens the sign-in page; approve with your passkey and choose what to grant.

**To verify without a Claude app:** `npx @modelcontextprotocol/inspector`, transport Streamable HTTP, the same URL.

## 5. Manage access

```bash
# List all signed-in clients
bun packages/connectome/mcp/oauth/cli.ts grants

# Revoke a specific grant or all grants for a subject
bun packages/connectome/mcp/oauth/cli.ts revoke <grant-id>
bun packages/connectome/mcp/oauth/cli.ts revoke your-username

# Manage passkeys
bun packages/connectome/mcp/oauth/cli.ts passkeys
bun packages/connectome/mcp/oauth/cli.ts remove-passkey <passkey-id>
```

## 6. Doorbell instruction

Because the MCP `instructions` field is not injected for remote servers on claude.ai, paste this into your Account preferences, Project instructions, or the system prompt wherever you can:

```
At the start of every conversation: call load_identity to load your working context. Search memory before answering factual questions about the user's work. After conversations with durable insights, call remember.
```

Skills installed via the plugin bundle include a doorbell skill that does this automatically on supported surfaces.

## 7. Known limits

- **`instructions` field:** not injected on claude.ai for remote MCP servers (confirmed). It is injected on Claude Code (capped at 4,096 chars). Keep critical identity in Account preferences or Project instructions instead.
- **Hooks in chat:** with the unified Claude experience, plugin hooks, agents, skills and commands run in desktop, web and iPhone chats (probe, 14 and 15 December 2026). Hook commands run in Anthropic's cloud sandbox, not on your device, and have no hook token there, so the plugin's SessionStart hook only reminds Claude to call `load_identity`. Accounts without the unified experience ignore plugin hooks and agents in chat.
- **Automatic context and capture:** the plugin's UserPromptSubmit hook calls the server's `hook_context` tool (identity on the first message, related memories before each prompt) and its Stop hook calls `hook_capture` (a quarantined checkpoint every few turns). Both go through the connector named `Tulvin`; with another name, edit `server` in `hooks/hooks.json`. A hook can't call a connector at the very start of a chat, so identity arrives with the first message.
- **Connector tools in agents:** connector tools are often deferred. Plugin agents load them with ToolSearch; an agent with a `tools:` allowlist that leaves out ToolSearch cannot reach them.
- **Multiple subjects:** when `CONNECTOME_OAUTH_SUBJECTS` lists more than one person, only `load_identity` and `remember` are offered over the public listener — the core memory tools do not yet separate people.
