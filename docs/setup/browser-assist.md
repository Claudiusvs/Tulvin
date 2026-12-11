# Browser-assist setup (opt-in)

This recipe lets a coding agent (Claude Code, Codex CLI) drive a browser to add the Tulvin
connector in claude.ai, chatgpt.com, and gemini.google.com settings — with you approving each
click and doing sign-in yourself.

> **Opt-in only.** This recipe is not part of the automatic install. Run it only if you have
> already started the server and confirmed the connector URL works from a terminal.

---

## Prerequisites

- Tulvin running and reachable at its public HTTPS URL (`CONNECTOME_PUBLIC_URL` set in .env).
- Claude Code with the Claude in Chrome plugin installed (see `claude plugin list | grep chrome`).
  Install: `claude plugin install chrome` (or the equivalent for your agent).
- You are signed in to each service in the browser the agent will drive.
- **You must approve every click the agent makes.** The agent will pause before each step and
  show you what it is about to click.

---

## Safety rules for the agent

Before driving the browser, the agent must tell the user:

1. The agent will navigate to the settings page for each service.
2. The agent will not click "Sign in", "Create account", or any authentication element.
   You must sign in yourself before starting this recipe.
3. The agent will not click "Confirm" or "Allow" on any OAuth permission dialog.
   You will click those yourself.
4. The agent will pause before each field input and show you the exact value it will paste.
5. If anything looks wrong or unexpected, tell the agent "stop" — it will halt immediately.

---

## Claude apps (claude.ai)

> **Verified path as of 2026-12-11.** The settings path below was confirmed against
> claude.ai. Paths may change — if the step fails, check the current settings UI.

Steps the agent should follow:

1. Navigate to `https://claude.ai/settings/integrations` (or the equivalent path for the
   claude.ai web app — check Settings → Integrations in the left nav).
2. Wait for the page to load. If not signed in, **stop and ask the user to sign in**.
3. Click "Add integration" or "Connect a new MCP server" (button text varies).
4. In the "Server URL" field, paste the connector URL: `${CONNECTOME_PUBLIC_URL}/mcp`
5. Show the user the filled-in form and ask "Does this look correct? Shall I click Add?"
6. Wait for the user's confirmation before clicking.
7. The integration may start an OAuth flow. **Pause** — the user must click "Allow" or
   complete passkey authentication themselves.
8. After the user confirms the flow is complete, take a screenshot and report the result.

**Expected result:** The connector appears in the integrations list with a green "Connected"
badge.

---

## ChatGPT (chatgpt.com)

> **Verified path as of 2026-12-11** against chatgpt.com Settings → Plugins.
> ChatGPT's connector UI has changed several times — verify the current path before running.

Steps:

1. Navigate to `https://chatgpt.com/#settings/Plugins` (or Settings → Plugins).
2. If not signed in, **stop and ask the user to sign in**.
3. Click "Add plugin" or the equivalent button.
4. Paste the connector URL: `${CONNECTOME_PUBLIC_URL}/mcp`
5. ChatGPT will fetch the server's metadata via CIMD (`/.well-known/oauth-authorization-server`).
   Wait for it to complete (up to 10 s).
6. Show the user the form and ask for confirmation before clicking "Install" or "Add".
7. ChatGPT may open a pop-up for OAuth. **Stop — the user must approve the OAuth grant.**
8. Report the result.

**Note:** DCR must be enabled on the server (`CONNECTOME_OAUTH_DCR=on`) for ChatGPT to
auto-register as a client. If the server returns an error at this step, ask the user to enable it.

---

## Gemini (gemini.google.com)

> **Status: partially verified as of 2026-12-11.** Gemini's connector UI for custom MCP
> servers (outside the official directory) is not yet publicly documented. The steps below
> are based on the Antigravity CLI docs and the Gemini settings page structure observed in
> December 2026 — **treat them as a best-effort guide, not a guaranteed path.**

Steps:

1. Navigate to `https://gemini.google.com/app` and open Settings.
2. Look for "Extensions" or "Integrations" (varies by account type and region).
3. If a "Custom MCP server" or "Add connector" option is present:
   - Paste the connector URL: `${CONNECTOME_PUBLIC_URL}/mcp`
   - Show the user the form and ask for confirmation.
   - Pause for any OAuth flow.
4. If no such option is visible, the browser path is not currently available.
   Use the Antigravity CLI instead: `gemini mcp add --url "${CONNECTOME_PUBLIC_URL}/mcp"`

---

## Verifying the connection

After adding the connector on any surface, test it with the `setup_status` tool:
start a conversation with the AI assistant and type:

```
Check my Tulvin setup status.
```

The assistant should call `setup_status` and return a "✓ Setup complete" message.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| "Server not found" at the connector URL | Server not running or wrong URL | Check `bun run doctor` — server_up and oauth_listener checks |
| OAuth pop-up does not appear | DCR not enabled | Set `CONNECTOME_OAUTH_DCR=on` and restart |
| "Passkey required" after OAuth | No passkey enrolled for your subject | Run `bun packages/connectome/mcp/oauth/cli.ts enroll <subject>` |
| Connection appears but tools return errors | Token or scope mismatch | Check `CONNECTOME_OAUTH_SCOPES` includes `identity:read memory:read memory:write` |
