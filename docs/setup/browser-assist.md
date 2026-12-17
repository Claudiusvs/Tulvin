# Browser-assist setup (opt-in)

This recipe lets a coding agent (Claude Code, Codex CLI) drive a browser to add the Tulvin
connector in claude.ai, chatgpt.com, and gemini.google.com settings — with you approving each
click and doing sign-in yourself.

> **Opt-in only.** This recipe is not part of the automatic install. Run it only if you have
> already started the server and confirmed the connector URL works from a terminal.

---

## Prerequisites

- Tulvin running and reachable at its public HTTPS URL (`CONNECTOME_PUBLIC_URL` set in .env).
- A coding agent that can drive a browser with your approval of each step (for Claude Code: the
  Claude in Chrome extension, or computer use). How to install it changes between releases — check
  the vendor's current documentation.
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

## Vendor settings paths are not pinned here

None of the settings paths below is verified against a cited vendor document. Connector settings
move between app versions and account types, so the agent must **find the current path on the
vendor's own help page first** (search the vendor's help centre for "custom connector" or
"remote MCP server"), show the user that page, and only then navigate. If the page and the UI
disagree, stop and ask the user.

## Claude apps (claude.ai)

Steps the agent should follow:

1. Open the vendor's current help page for adding a custom connector and find the settings path.
2. Navigate there. If not signed in, **stop and ask the user to sign in**.
3. Find the control for adding a custom connector (its label varies).
4. In the URL field, paste the connector URL: `${CONNECTOME_PUBLIC_URL}/mcp`
5. Show the user the filled-in form and ask "Does this look correct? Shall I click Add?"
6. Wait for the user's confirmation before clicking.
7. The connector may start an OAuth flow. **Pause** — the user must approve it and complete
   passkey authentication themselves.
8. After the user confirms the flow is complete, take a screenshot and report the result.

**Expected result:** the connector appears in the app's connector list as connected.

---

## ChatGPT (chatgpt.com)

1. Open OpenAI's current help page for adding a custom connector (MCP server) and find the
   settings path; availability depends on plan and workspace settings.
2. Navigate there. If not signed in, **stop and ask the user to sign in**.
3. Paste the connector URL: `${CONNECTOME_PUBLIC_URL}/mcp`
4. Show the user the form and ask for confirmation before clicking the add/create button.
5. If an OAuth window opens, **stop — the user must approve the grant.**
6. Report the result.

**Note:** clients that register themselves need dynamic client registration on the server
(`CONNECTOME_OAUTH_DCR=on`). If the server rejects the registration, ask the user to enable it.

---

## Gemini

1. Open Google's current help page for connecting a remote MCP server and find the path.
2. If the web app offers a custom-connector option for the user's account, follow the same
   pattern: paste `${CONNECTOME_PUBLIC_URL}/mcp`, show the form, wait for confirmation, pause for
   any OAuth flow.
3. If it does not, use the Gemini command-line tool instead. Its `gemini mcp add --help`
   (checked on version 0.38.2) takes:
   `gemini mcp add --transport http connectome "${CONNECTOME_PUBLIC_URL}/mcp"`.
   Check the help output of the installed version first.

---

## Verifying the connection

After adding the connector on any surface, test it with the `setup_status` tool (enabled on the
server with `CONNECTOME_SETUP_TOOLS=on`; off by default): start a conversation and type:

```
Check my Tulvin setup status.
```

The assistant should call `setup_status` and report what is configured and what is missing.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| "Server not found" at the connector URL | Server not running or wrong URL | Check `bun run doctor` — server_up and oauth_listener checks |
| OAuth pop-up does not appear | DCR not enabled | Set `CONNECTOME_OAUTH_DCR=on` and restart |
| "Passkey required" after OAuth | No passkey enrolled for your subject | Run `bun packages/connectome/mcp/oauth/cli.ts enroll <subject>` |
| Connection appears but tools return errors | Token or scope mismatch | Check `CONNECTOME_OAUTH_SCOPES` includes `identity:read memory:read memory:write` |
