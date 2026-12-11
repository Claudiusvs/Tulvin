# Tulvin on a chat harness (Discord etc.)

A chat harness is an always-on agent running on your server — the interactive harness that listens on a channel (Discord, Telegram, iMessage bridge, or any messaging platform) and responds as a Claude agent. It gets the full system, the same as Claude Code.

> **Status:** a turn-key chat harness is not in this repository yet. This guide shows how to connect one you run yourself; `packages/harness` ships only the scheduler.

The harness connects directly to the Connectome server as a backend MCP client, so it uses the token-protected local port — not the OAuth public listener. No passkeys needed.

## What you get

| Feature | Status |
|---|---|
| All 72 core memory tools | Works once connected |
| All agent roles | Works once connected |
| All 33 skills | Works once connected |
| Session capture | Live (via hooks or direct API calls) |
| Soma identity at session start | Live (the harness loads it on boot) |
| Scheduled stations (harness engine) | Live — see `packages/harness` |

## Setup

The turn-key interactive harness binary is in progress. The harness engine (`packages/harness`) ships today and handles the scheduling layer.

To run the harness engine with example stations:

```bash
bun packages/harness/examples/runner.ts
```

For a custom harness connecting to Discord, Telegram or another platform, wire your bot's message handler to the Claude API and mount the Connectome MCP server as a local backend:

```typescript
import { Connectome } from './packages/connectome/engram';
// ... your platform bot setup ...
// Add connectome as a tool provider to your Claude API calls
```

See the architecture drawing in the [README](../../README.md#how-it-fits-together) for how the components fit together.

## Doorbell instruction

No doorbell needed — a harness typically injects Soma directly at startup. For one-off tool calls where identity hasn't been loaded:

```
Call load_identity to load working context before proceeding.
```
