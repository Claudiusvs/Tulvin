# `packages/interactive` — interactive (chat) harness

A generic harness for talking to your Round Table: each message goes to the
orchestrator seat, which runs as an agent with the Connectome memory tools and
delegates to the other seats. It keeps one agent session per conversation and
survives restarts. It is part of the Tulvin framework (Apache-2.0).

> **Status: early.** The harness core, the terminal adapter and the tests are
> here. A Discord bridge is not written yet (see [Chat bridge](#chat-bridge)).
> The default runtime needs `@anthropic-ai/claude-agent-sdk`, which is not a
> dependency of this repository; install it yourself.

## Concepts

```
chat adapter ──► createInteractiveHarness ──► AgentRunner (Claude Agent SDK)
 (stdio; Discord: TODO)    │                        │  + Connectome over MCP
                           ├─ allowlist, /reset     │
                           ├─ triage (optional) ────┘ trivial → answered directly
                           ├─ route → orchestrator seat (+ hint for named seats)
                           └─ session store: session id + transcript per conversation
```

- **Routing.** Only the orchestrator seat speaks to you, as the
  [Round Table templates](../../templates/round-table/README.md) require. When you
  name another seat (`@research …`, `Nova: …`, `ask Rook to …`) the harness tells
  the orchestrator, which delegates. A seat never gets more tools than its role.
- **Sessions.** The runtime's session id is saved per conversation and resumed on
  the next turn. A fresh session gets the roster, the seat's persona file, the
  identity block and the tail of the transcript in its system prompt, so a
  restart does not lose the thread. By default a session id is resumed only by
  the process that created it, because some runtimes lose session state on
  restart; set `resumeAcrossRestarts: true` if yours keeps sessions on disk.
- **Triage (optional, off by default).** A small model with no tools classifies
  each message. Chit-chat is answered directly; everything else goes to the
  orchestrator with a recommended model band (`fast` / `standard` / `deep`).
  Upgrades switch model at once; downgrades need two recommendations in a row.
  A deterministic gate (`triage-gate.ts`) sends any live-state question ("is it
  done yet?", "did you send it?") to the full agent whatever the classifier
  says, because a model with no tools can only invent a status.

## Quick start

```bash
bun add @anthropic-ai/claude-agent-sdk        # the default agent runtime
export CONNECTOME_MCP_TOKEN=...               # same token as the memory server
bun packages/interactive/cli.ts --check       # print the resolved setup
bun packages/interactive/cli.ts               # chat in this terminal
```

`--env FILE` loads a `KEY=VALUE` file first (useful under launchd or systemd).
Type `/reset` to start a new conversation.

Tools: a chat surface cannot answer permission prompts, so tools that are not
pre-approved in the settings under `cwd` are denied. Set
`TULVIN_AUTO_ALLOW_TOOLS=on` to allow every tool, only for a bot that answers to
you alone (keep `allowedUserIds` set).

## Configuration

Defaults, then a config file (JSON or YAML: `--config`, `TULVIN_INTERACTIVE_CONFIG`,
or `~/.tulvin/interactive.yaml`), then environment variables. See
[`examples/interactive.example.yaml`](examples/interactive.example.yaml).

| Key | Env | Default |
|---|---|---|
| `workspaceManifest` | `TULVIN_WORKSPACE_MANIFEST` | none |
| `roster` | `TULVIN_ROSTER` | `~/.tulvin/round-table/roster.yaml` |
| `model` | `TULVIN_INTERACTIVE_MODEL` | `opus` |
| `triage.enabled` / `triage.model` | `TULVIN_TRIAGE` / `TULVIN_TRIAGE_MODEL` | `false` / `haiku` |
| `bands.fast/standard/deep` | none | `sonnet` / `opus` / `opus` |
| `memoryUrl` | `CONNECTOME_MCP_URL` | `http://localhost:8766/` |
| `cwd` | `TULVIN_INTERACTIVE_CWD` | `~/.tulvin/interactive` |
| `stateDir` | `TULVIN_INTERACTIVE_STATE_DIR` | `~/.tulvin/interactive/state` |
| `resumeAcrossRestarts` | `TULVIN_INTERACTIVE_RESUME` | `false` |
| `allowedUserIds` | `TULVIN_ALLOWED_USER_IDS` (comma-separated) | empty |

Secrets are read from the environment only: `CONNECTOME_MCP_TOKEN` for the memory
server, `ANTHROPIC_API_KEY` for the triage classifier. A secret-looking key in the
config file is ignored with a warning.

**Workspace manifest.** If set, the harness reads `roster` and `soma` from it
(relative paths resolve against the manifest's folder); `TULVIN_ROSTER` still
wins. Other keys are ignored here. **Identity.** With a Soma folder (from the
manifest or `CONNECTOME_IDENTITY_SOMA_DIR`) the identity block is composed by
`@soma` and put in the system prompt; otherwise the orchestrator is told to call
`load_identity`. Seat personas are read from `~/.tulvin/soma/personas/<seat id>.md`.

## Chat bridge

`chat/adapter.ts` defines `ChatAdapter` (`start`, `send`, `stop`,
`maxMessageChars`) and `chunkText()`; `chat/stdio-adapter.ts` is the example
implementation. **TODO:** a Discord adapter (gateway listener, one conversation
per channel, 2000-character limit). Until then, write an adapter for your
platform against the interface and pass it to `createInteractiveHarness`.

## Modules

| Module | Description |
|---|---|
| `config.ts` | `loadInteractiveConfig()` — file + env config |
| `roster.ts` | roster and workspace-manifest loading, `routeMessage()` |
| `session-store.ts` | `createSessionStore()` — session ids, transcripts, replay |
| `triage.ts`, `triage-gate.ts` | optional fast path and the live-state gate |
| `bands.ts` | `nextBand()` — model-band hysteresis |
| `runner.ts` | `AgentRunner` and `claudeAgentSdkRunner()` |
| `harness.ts` | `createInteractiveHarness()` |
| `chat/` | adapter interface, `chunkText()`, terminal adapter |
| `cli.ts` | the launcher |

## Not included yet

- Discord (or any network) chat bridge.
- Streaming replies into the chat while a turn runs, and cancelling a turn.
  The runner reports text as it streams (`onText`), but the harness posts the
  final reply only.
- A long-lived streaming-input session per conversation; each turn is one
  runtime call that resumes the saved session.
- Running a launchd/systemd service; use `--env` and your own unit file.

## Tests

```bash
bun test packages/interactive
```
