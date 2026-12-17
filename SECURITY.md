# Security

Connectome stores whatever your agents remember, so treat a running instance as you would a database of personal notes.

## What is exposed by default

The default configuration is minimal:

- The MCP server binds to `127.0.0.1:8766` only. It is not reachable from other machines.
- Bearer-token authentication is enforced. The server refuses to start with the placeholder value or no token.
- No data leaves the machine: storage, embeddings and consolidation all run locally (SQLite, Kùzu, Ollama). Using the Claude API for consolidation is opt-in (`CONNECTOME_LLM_PROVIDER=claude`).
- The OAuth public listener is **off by default**. Enable it only when you want Claude apps, ChatGPT or Gemini to reach the server.
- The gateway tools (vault reads, vault writes, delegate/job dispatch) are all **off by default**, each behind its own env flag.

## Running it safely

- **Set a real token.** Generate one with `openssl rand -hex 32` and put it in `.env`. The server refuses to start with the placeholder `change-me`.
- **Keep it local.** It binds to `127.0.0.1` by default. Docker publishes on `127.0.0.1:8766` only. Put TLS in front before exposing it beyond your machine.
- **Keep `.env` and `data/` out of git.** Both are already in `.gitignore`.

## OAuth, passkeys and scopes

When the public listener is enabled:

- **No passwords.** Sign-in uses passkeys only: Face ID, Touch ID or a hardware security key. There are no passwords to leak.
- **Two connector profiles.** `tulvin` (the default) grants `identity:read memory:read memory:write`. All writes via this profile land in a **quarantine queue** until reviewed and promoted. The `tulvin-ops` profile grants all scopes including vault writes and job dispatch — it is off by default and requires `CONNECTOME_OAUTH_OPS_ENABLED=on`.
- **Scopes are enforced server-side.** The `admin` scope is not grantable from the public listener unless you explicitly add it to `CONNECTOME_OAUTH_SCOPES`.
- **Audit log.** Set `CONNECTOME_OAUTH_AUDIT_LOG` to a file path to get a JSON-lines record of every token issued and every tool call made via OAuth.
- **Per-client rate limits.** Default: 120 MCP calls per client per minute; 30 auth requests per address per minute.

## Write quarantine

All writes from the OAuth connector (`tulvin` profile) are quarantined — stored in a pending queue — rather than committed directly to the main engram store. The `connectome_quarantine_*` tools let you review, promote or reject queued writes. This is the default and is intended to prevent prompt-injection attacks from web pages or emails from poisoning memory without review.

The Ops profile (`tulvin-ops`) skips quarantine. Use it only for trusted, authenticated sessions where you control both sides.

## Server-side confirmation

Irreversible tools carry `_meta["anthropic/requiresUserInteraction"]: true`, which forces a confirmation prompt in Claude Code even in auto/bypass mode. The write-confirmation model in ChatGPT (triggered by the absence of `readOnlyHint: true`) provides a similar gate there.

Over the public listener, every tool that needs the `admin` or `delegate` scope and changes state (decay, purges, raw memory writes, quarantine promote/reject, vault writes and moves, `ops_run`, `delegate_start`, and any tool not yet classified) asks the person first, independent of tool annotations. The server answers the first call with an MCP `input_required` result carrying a confirmation form (protocol 2026-07-28, multi round-trip), and runs the tool only when the repeated call carries "accept" with the box ticked **and** a sealed `requestState` that matches that exact call: same tool, same arguments, same client and subject, within ten minutes. The seal is an HMAC with a key that lives only in the server process, so a yes cannot be replayed for different arguments or forged by the client. Everything else fails closed: decline, cancel, an unticked box, a client that declares no `elicitation` capability on the call, and 2025-era clients on the stateless public listener (which cannot receive a server-to-client request). See `packages/connectome/mcp/confirm.ts`.

## No token passthrough

The gateway proxy routes calls to upstream MCP servers using the **server's own credentials** for each upstream — not the caller's OAuth token. The calling client never sees upstream credentials.

## SSRF protection

The Playwright automation used by some gateway tools blocks requests to loopback addresses, link-local addresses, and Tailscale/VPN subnet ranges by default. This prevents a malicious tool call from reaching internal services.

## Sandboxed delegate worker

The delegate tool (job dispatch to the interactive harness) is behind `CONNECTOME_DELEGATE=on` and runs in a sandboxed context: no access to `~/.ssh`, read-only vault mount, a strict tool allowlist, and per-job token/turn/time budgets. This is not yet enforced at the container level; the full sandbox is in progress.

## Memory poisoning

Persistent memory is a known attack surface. A prompt-injection payload in an email or web page, if stored as an engram, can influence future sessions. Mitigations in place:

- Writes from the public connector are quarantined by default.
- The `load_identity` tool serves only reviewed, static content (Soma files on disk) — not engrams written by external clients. It does not execute instructions from stored content.
- The quarantine promotion workflow requires explicit human review before untrusted content reaches the main store.

## Reporting a vulnerability

Please report security issues privately through GitHub: **Security → Report a vulnerability** on this repository. Do not open a public issue. Reports are acknowledged within a few days.
