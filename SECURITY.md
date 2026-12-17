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
- **One connector.** It grants `identity:read memory:read memory:write` by default; widen it with `CONNECTOME_OAUTH_SCOPES` (for example `vault:read vault:write findings:read`). Memory writes from it land in a **quarantine queue** until reviewed and promoted.
- **Scopes are enforced server-side.** The `admin` scope (decay, purge, prune, backfills, quarantine review, `ops_run`) is never granted over the public listener, even if `CONNECTOME_OAUTH_SCOPES` lists it. Those tools are reachable only on the private network: a deny, not a prompt.
- **Audit log.** Set `CONNECTOME_OAUTH_AUDIT_LOG` to a file path to get a JSON-lines record of every token issued and every tool call made via OAuth.
- **Per-client rate limits.** Default: 120 MCP calls per client per minute; 30 auth requests per address per minute.

## Write quarantine

All memory writes from the OAuth connector are quarantined — stored in a pending queue — rather than committed directly to the main engram store. The `connectome_quarantine_*` tools let you review, promote or reject queued writes. This is the default and is intended to prevent prompt-injection attacks from web pages or emails from poisoning memory without review.

## Writes without prompts

Tulvin does not ask before ordinary writes. Instead:

- **Undoable writes.** `vault_write` copies the current version of a file to a snapshot folder outside the vault (`CONNECTOME_VAULT_SNAPSHOTS`) before it overwrites it, and `vault_move` never replaces an existing file. Nothing reachable from the connector deletes.
- **Irreversible tools stay off the internet.** Purge, prune and decay need `admin`, which the public listener never grants (above).
- **The app's own approvals.** Tools that are irreversible are marked `destructiveHint: true`, so a client's per-tool approvals (claude.ai: *Needs approval* or *Blocked*) and Claude Code's permission rules can guard them. Tulvin no longer runs its own confirmation prompt.
- **Tainted sessions cannot write.** A session that read untrusted content through the gateway proxy is refused vault writes and moves.
- **Audit.** Every write, move and queued job is one JSON line in `CONNECTOME_OPS_AUDIT_LOG`, with client, subject, time and snapshot path.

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
