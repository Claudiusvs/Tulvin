# Tulvin on a chat harness (Discord etc.)

A chat harness is an always-on agent running on your server — the interactive harness that listens on a channel (Discord, Telegram, iMessage bridge, or any messaging platform) and responds as a Claude agent. It gets the full system, the same as Claude Code.

> **Status:** an early interactive harness is in [`packages/interactive`](../../packages/interactive/README.md). It runs in a terminal today; the Discord bridge is not written yet, so connecting a chat platform still means writing a small adapter. `packages/harness` is the scheduler for autonomous work.

The harness connects directly to the Connectome server as a backend MCP client, so it uses the token-protected local port — not the OAuth public listener. No passkeys needed.

## What you get

| Feature | Status |
|---|---|
| All 72 core memory tools | Works once connected |
| All agent roles | Works once connected |
| All 36 skills | Works once connected |
| Session capture | Live (via hooks or direct API calls) |
| Soma identity at session start | Live (the harness loads it on boot) |
| Scheduled stations (harness engine) | Live — see `packages/harness` |

## Setup

The interactive harness routes each message to your Round Table's orchestrator seat, keeps one agent session per conversation, and attaches the Connectome memory server over MCP:

```bash
bun add @anthropic-ai/claude-agent-sdk     # its default agent runtime
export CONNECTOME_MCP_TOKEN=...
bun packages/interactive/cli.ts --check    # print the resolved setup
bun packages/interactive/cli.ts            # chat in this terminal
```

See [`packages/interactive/README.md`](../../packages/interactive/README.md) for configuration, the optional triage step and what is not built yet.

To put it on a chat platform, implement the `ChatAdapter` interface in `packages/interactive/chat/adapter.ts` and pass your adapter to `createInteractiveHarness`. A Discord adapter is planned.

The scheduler (`packages/harness`) is separate and handles autonomous, timed work. To run it with example stations:

```bash
bun packages/harness/examples/runner.ts
```

For a custom harness of your own, wire your bot's message handler to an agent runtime and mount the Connectome MCP server (the token-protected listener) as a tool provider; `packages/interactive/runner.ts` shows one way.

See the architecture drawing in the [README](../../README.md#how-it-fits-together) for how the components fit together.

## Doorbell instruction

No doorbell needed when a Soma folder is configured: `packages/interactive` puts the identity block in each fresh session. Without one, it tells the orchestrator to call `load_identity`. For one-off tool calls where identity hasn't been loaded:

```
Call load_identity to load working context before proceeding.
```
