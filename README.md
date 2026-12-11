<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/hero.webp"><img src="docs/assets/hero.webp" alt="Tulvin. Architecture is recollection. A self-hosted AI operating system with a memory that works like one." width="100%"></picture>
</p>

<div align="center">

[![CI](https://img.shields.io/github/actions/workflow/status/Claudiusvs/Tulvin/ci.yml?branch=main&style=flat&labelColor=00000c&color=55d5ec&label=CI)](https://github.com/Claudiusvs/Tulvin/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache_2.0-99ebff?style=flat&labelColor=00000c)](./LICENSE)
[![MCP](https://img.shields.io/badge/MCP-server-55d5ec?style=flat&labelColor=00000c)](https://modelcontextprotocol.io)

### One memory and one identity, shared by every AI you use. On your own server.

</div>

Tulvin gives Claude Code, the Claude apps and other MCP clients the same long-term memory and the same picture of who you are. Tell one of them something today; any of them can recall it tomorrow. Its memory engine, **Connectome**, stores what your agents learn as typed, versioned memories that strengthen with use and fade when unused. Its identity layer, **Soma**, holds your goals and working style in plain Markdown. Both run on a machine you control.

<p align="center"><b><a href="#quickstart">Quickstart</a></b> · <a href="#how-it-fits-together">How it fits together</a> · <a href="#memory">Memory</a> · <a href="#use-it-from-the-claude-apps">Claude apps</a> · <a href="#security">Security</a> · <a href="#faq">FAQ</a></p>

## Why Tulvin

- **The same memory everywhere.** Claude Code on your laptop and Claude on your phone read and write one store, so context no longer resets between tools.
- **Memory that behaves like memory.** Six kinds of memory, not one vector list. Facts are versioned instead of overwritten, related events are consolidated overnight, and what you use stays sharp while the rest fades.
- **It knows who it works for.** Your mission, goals and working style load into every session, so you stop re-explaining yourself.
- **Yours, and local by default.** Storage, embeddings and consolidation run on your machine with SQLite and Ollama. Apache-2.0.

## Quickstart

> [!NOTE]
> The first run downloads two local models, `bge-m3` and `qwen3:8b`, about 6 GB together. To skip the local language model, set `CONNECTOME_LLM_PROVIDER=claude` and `ANTHROPIC_API_KEY`.

**Let your AI set it up.** Paste this into Claude Code:

```text
Clone https://github.com/Claudiusvs/Tulvin, follow the Quickstart in its README with Docker,
connect it to Claude Code, and help me fill in my Soma identity files.
```

**Or by hand, with Docker:**

```bash
git clone https://github.com/Claudiusvs/Tulvin.git && cd Tulvin
cp .env.example .env              # set CONNECTOME_MCP_TOKEN, e.g. openssl rand -hex 32
docker compose up -d              # serves http://127.0.0.1:8766/mcp
```

<details>
<summary><b>From source</b> (Bun ≥ 1.3 and Ollama)</summary>

```bash
git clone https://github.com/Claudiusvs/Tulvin.git && cd Tulvin
bun install && bun run test       # about a minute; no Ollama needed
ollama pull bge-m3 && ollama pull qwen3:8b
cp .env.example .env              # set CONNECTOME_MCP_TOKEN
bun run connectome:start          # serves http://127.0.0.1:8766/mcp
```
</details>

**Connect Claude Code**, and install the agents and skills:

```bash
set -a; . ./.env; set +a
claude mcp add --transport http --scope user connectome http://127.0.0.1:8766/mcp \
  --header "Authorization: Bearer $CONNECTOME_MCP_TOKEN"
mkdir -p ~/.claude/agents ~/.claude/skills
cp agents/*.md ~/.claude/agents/ && cp -R skills/* ~/.claude/skills/
```

**Give it your identity** (optional). Fill in the templates, then load them at every session start:

```bash
mkdir -p ~/.tulvin/soma && cp templates/soma/{MISSION,GOALS,BELIEFS,STRATEGIES,NARRATIVES}.md ~/.tulvin/soma/
```

```json
{ "hooks": { "SessionStart": [ { "hooks": [ { "type": "command",
  "command": "bun /path/to/Tulvin/packages/soma/session-start.ts" } ] } ] } }
```

Add that to `~/.claude/settings.json`. Six more hooks, including one that saves each session's transcript to memory, are described in [`packages/hooks`](packages/hooks/docs/hooks.md).

**Try it.** Tell Claude *"remember that we chose Postgres for billing because we need transactions"*. In a new session, ask *"which database did we pick for billing, and why?"*

Step-by-step guides: [Claude Code](docs/hosts/claude-code.md) · [Claude apps](docs/hosts/claude-apps.md) · [every setting](docs/configuration.md)

## How it fits together

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/architecture.png"><img src="docs/assets/architecture.png" alt="One memory, every surface. Everything stateful runs once on a machine you control; each AI connects to the same MCP endpoint. Where you work: Claude Code (live) gets the full system: memory, identity at session start, hooks, 10 agent roles, 33 skills. Claude apps on desktop, iOS and web (live) get memory and identity through the OAuth connector with passkey sign-in. ChatGPT and Gemini (planned): any MCP client can connect; ready-made host packs are next. The core on your server: Connectome, the memory engine with six memory types and 72 MCP tools; Soma, your identity, served with load_identity; a local listener on 127.0.0.1 with a bearer token; an opt-in public listener with OAuth 2.1 and passkeys. SQLite, Kùzu and Ollama, all local. Add-ons, off by default: Cortex, Myelin, Code graph, Gateway." width="100%"></picture></p>

| Part | What it is | Status |
|---|---|---|
| **Core** | **Connectome** (memory engine, [`packages/connectome`](packages/connectome)), **Soma** (identity, [`packages/soma`](packages/soma)), Claude Code **hooks** ([`packages/hooks`](packages/hooks)), a station **scheduler** ([`packages/harness`](packages/harness)), 10 **agent roles** and 33 **skills** | In this repo |
| **Add-ons** | **Cortex** (Zotero papers as memory), **Myelin** (spaced review through Anki), **Code graph** (repositories in the same graph), **Gateway** (notes, findings, delegation, upstream MCP proxy) | In this repo, off by default |
| **Host packs** | Ready-made setups per host: a Claude plugin, a ChatGPT app, a Gemini extension | Planned |

**Where it works today**

| Host | Memory | Identity | Hooks, agents, skills | Status |
|---|---|---|---|---|
| Claude Code | All 72 tools, local | At session start (hook) | Yes | Live |
| Claude apps (desktop, iOS, web) | Through the OAuth connector | On request, with `load_identity` | Not yet | Live |
| Any other MCP client | Through the same endpoint | With `load_identity` | No | Works, unpackaged |
| ChatGPT, Gemini | — | — | — | Planned ([guides](docs/hosts/chatgpt.md)) |

## Memory

Connectome keeps six kinds of memory, each with its own rules for how it is written, recalled and forgotten.

| Type | Holds | Example |
|---|---|---|
| **Episodic** | What happened, and when | "On Tuesday we migrated billing to Postgres." |
| **Semantic** | What is true, with the period it was true | "Billing uses Postgres" (since 3 March) |
| **Episodic groups** | Episodes nested into events, periods and themes | "The billing rewrite", spring 2026 |
| **Working** | What matters in this session | The three files you are editing now |
| **Implicit** | How you like things done | "Use British spelling in reports." |
| **Prospective** | What to do later, when a trigger appears | "When the audit lands, update the risk register." |

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/mechanisms.png"><img src="docs/assets/mechanisms.png" alt="Mechanisms: modelled on memory science, implemented in code. Forgetting curves: unused memories fade at a rate set per type. Spaced review with SM-2, FSRS or Leitner. Retrieval-induced forgetting: recalling one memory slightly weakens its close competitors. Pattern separation: near-duplicates become new versions. Consolidation: related events distilled into lasting facts overnight. Reconsolidation: revisions become linked versions; the original is kept. Facts with a timeline: contradicted facts are superseded, not deleted. Hybrid recall: keyword and vector search fused, widened through the graph, weighed by recency and strength. Strengthening with use: memories recalled together grow linked. Spreading activation with daily hub detection. A life-story hierarchy of episodes, events, periods and themes. Habits from repetition: often-used facts become standing preferences." width="100%"></picture></p>

The engram's fields, a memory's life from encoding to forgetting, the full list of mechanisms and the reasons behind the names are in **[docs/connectome.md](docs/connectome.md)**.

## Use it from the Claude apps

Claude on desktop, iOS and the web connects through a separate **public listener**: OAuth 2.1 with passkey sign-in (Face ID, Touch ID or a security key). The static bearer token of the local server is never accepted from the internet.

1. **Give the server an HTTPS address**, for example with Tailscale Funnel: `tailscale funnel --bg --https=443 http://127.0.0.1:8767`
2. **Enable it in `.env`:** `CONNECTOME_OAUTH_ENABLED=on`, `CONNECTOME_PUBLIC_URL=https://your-host.example.com` and `CONNECTOME_OAUTH_SUBJECTS=you:your-group`. With Docker, also set `CONNECTOME_PUBLIC_HOST: 0.0.0.0` and publish `127.0.0.1:8767:8767` in `docker-compose.yml`.
3. **Enroll a passkey:** `bun packages/connectome/mcp/oauth/cli.ts enroll you`, then open the link it prints.
4. **Add the connector** in Claude: *Settings → Connectors → Add custom connector*, URL `https://your-host.example.com/mcp`.

The apps don't run hooks, so ask Claude to call `load_identity` at the start of a chat, or add that request to your profile instructions. Full guide, including limits: [docs/hosts/claude-apps.md](docs/hosts/claude-apps.md).

## Agents and skills

Plain Markdown files for Claude Code, installed by the Quickstart. When Connectome is connected, the memory-aware ones check what is already known before they start.

| Role | For |
|---|---|
| `orchestrator` | Holding context, delegating to the specialists, reviewing their work |
| `researcher` · `analyst` | Sourced answers; statistics and reproducible analysis |
| `architect` · `engineer` | Specifications and design; building and fixing |
| `writer` · `editor` · `reviewer` | Long-form drafts; line editing that keeps your voice; critical review |
| `communications` | Drafting messages, never sending them |
| `autonomous` | Scheduled work and a short daily brief |

**33 skills** cover memory (`recall`, `remember`, `notes`, `flashcards`), research and writing (`research`, `cite`, `writing`, `revise`), the empirical research cycle from `ideate` to `submit`, structured thinking (`first-principles`, `red-team`) and security work. All of them: [docs/skills.md](docs/skills.md).

<details>
<summary><b>Add-ons</b>: Cortex, Myelin, Code graph, Gateway</summary>

All four are off until you set their flag in `.env`.

- **Cortex** (`CORTEX_ENABLED=on`) brings a Zotero library into Connectome. PDFs are parsed with Docling and stored as memories, and 17 `cortex_*` tools search, summarize, find related papers and manage collections, tags and notes. [More](packages/cortex/README.md).
- **Myelin** (`MYELIN_ENABLED=on`) turns memories into Anki cards and keeps their review history in Connectome. Needs Anki desktop with AnkiConnect. Five `myelin_*` tools.
- **Code graph** (`CONNECTOME_CODE_ENABLED=on`) indexes repositories (TypeScript, JavaScript, Python, R, Quarto) into the same graph as your memories: files, symbols, imports and calls. Eight `code_*` tools.
- **Gateway** (`CONNECTOME_GATEWAY_*`) adds tools for a notes folder, findings and delegated jobs, and can proxy other MCP servers with its own credentials. See [docs/configuration.md](docs/configuration.md).
</details>

## Security

Connectome stores whatever your agents remember, so it starts closed. Full policy: [SECURITY.md](SECURITY.md).

- **Local by default.** The server binds to `127.0.0.1`. Storage, embeddings and consolidation run on your machine.
- **The public listener is opt-in**, and signs you in with a passkey only: there are no passwords to steal.
- **A review queue for app writes.** What Claude in the apps stores with `remember` waits for your approval.
- **Two connector profiles.** The standard one cannot reach the operations tools; the Ops profile is off unless you enable it.
- **Guarded proxy.** When the gateway proxies other MCP servers, it uses its own credentials, never passes your token on, and refuses private and loopback addresses.

## FAQ

<details>
<summary><b>Is Connectome just a vector database?</b></summary>

No. It uses vectors (`sqlite-vec`) for similarity, but recall also weighs memory type, keywords, recency, strength and distance in the knowledge graph. And the store changes as it is used: recalled memories strengthen, close competitors weaken slightly, and a contradicted fact is superseded rather than deleted.
</details>

<details>
<summary><b>Does my data leave my machine?</b></summary>

Not by default. Storage, embeddings and consolidation run locally. Using the Claude API for consolidation is opt-in. The agents themselves run on Claude, so what you say to them goes to Anthropic, as with any Claude session.
</details>

<details>
<summary><b>Can I use only the memory engine?</b></summary>

Yes. Connectome is a standalone MCP server that any MCP client can use. Agents, skills, identity and add-ons are all optional.
</details>

<details>
<summary><b>How does it compare with other memory tools?</b></summary>

Tulvin's choices: self-hosted and local-first; typed memories with provenance, versioning, decay and a knowledge graph rather than a flat list of facts; one store shared across hosts; and an identity layer next to the memory. There is **no public benchmark yet**, so we make no accuracy claims against other systems. A LongMemEval run with a committed, reproducible harness is planned.
</details>

<details>
<summary><b>What does it need?</b></summary>

Docker, or Bun ≥ 1.3 with Ollama. Claude Code for the agents, skills and hooks. An HTTPS address if you want the Claude apps to connect.
</details>

## Contributing and citing

Issues and pull requests are welcome; start with [CONTRIBUTING.md](CONTRIBUTING.md). Changes are listed in the [CHANGELOG](CHANGELOG.md). If Tulvin is useful in your research, please cite it using [CITATION.cff](CITATION.cff).

<br>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/footer.png"><img src="docs/assets/footer.png" alt="Tulvin. The seahorse is for the hippocampus, named for its shape: the brain region that encodes new episodic memories. Apache-2.0." width="100%"></picture></p>

<p align="center"><sub><a href="./LICENSE">Apache-2.0</a> · <a href="./NOTICE">NOTICE</a> · <a href="./SECURITY.md">Security</a> · <a href="./CHANGELOG.md">Changelog</a> · <a href="./docs/configuration.md">Configuration</a></sub></p>
