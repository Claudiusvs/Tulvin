<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/hero.webp"><img src="docs/assets/hero.webp" alt="Tulvin. Architecture is recollection. A self-hosted AI operating system with a memory that works like one." width="100%"></picture>
</p>

<div align="center">

[![CI](https://img.shields.io/github/actions/workflow/status/Claudiusvs/Tulvin/ci.yml?branch=main&style=flat&labelColor=0b1626&color=55d5ec&label=CI)](https://github.com/Claudiusvs/Tulvin/actions/workflows/ci.yml)
[![Tests](https://img.shields.io/badge/tests-1426_passing-55d5ec?style=flat&labelColor=0b1626)](#engineering)
[![MCP tools](https://img.shields.io/badge/MCP_tools-66_core_%C2%B7_96_with_plugins-55d5ec?style=flat&labelColor=0b1626)](#connectome)
[![License](https://img.shields.io/badge/license-Apache_2.0-99ebff?style=flat&labelColor=0b1626)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-0b1626?style=flat&logo=typescript&logoColor=55d5ec)](https://www.typescriptlang.org/)
[![Bun](https://img.shields.io/badge/Bun-0b1626?style=flat&logo=bun&logoColor=55d5ec)](https://bun.sh)
[![MCP](https://img.shields.io/badge/Model_Context_Protocol-0b1626?style=flat&logo=modelcontextprotocol&logoColor=55d5ec)](https://modelcontextprotocol.io)
[![Built on Claude](https://img.shields.io/badge/Built_on-Claude-0b1626?style=flat&logo=anthropic&logoColor=55d5ec)](https://claude.com/claude-code)

*Your memory, architected. Recalled in full, and yours alone.*

**[What it does](#what-it-does)** · **[How it fits together](#how-it-fits-together)** · **[Connectome](#connectome)** · **[Quickstart](#quickstart)** · **[Claude plugin](#claude-plugin)** · **[Agents and skills](#agents-and-skills)** · **[Make it yours](#make-it-yours)** · **[Engineering](#engineering)** · **[FAQ](#faq)**

</div>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/intro.png"><img src="docs/assets/intro.png" alt="Tulvin is a self-hosted operating system for personal AI agents: a team of Claude agents that works for you around the clock, one you talk to, one that works overnight, and specialists for research, engineering, communications and writing. They share a long-term memory, Connectome, and a written model of who you are and what you are working toward, Soma. Status: released piece by piece. The memory engine, identity layer, agent roles and skills are here and runnable today; the always-on harnesses follow." width="100%"></picture></p>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/stats.png"><img src="docs/assets/stats.png" alt="1,413 tests passing. 0 failures on every push. 66 MCP memory tools. 10 agent roles. 5 memory systems." width="100%"></picture></p>

## What it does

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/capabilities.png"><img src="docs/assets/capabilities.png" alt="Remembers like a mind: five memory types that decay, consolidate and compete during recall. Knows who it works for: Soma holds your mission, goals and working style, written for agents to read at the start of a session. A team, not a chatbot: an orchestrator delegates to specialists, each with a role, a model and boundaries. Works while you sleep (coming): scheduled stations scan, check and maintain overnight, then leave a morning brief. Speaks MCP: 66 memory tools for Claude Code, Claude Desktop or any MCP client. Yours, end to end: self-hosted, local embeddings, your data on your disk, nothing personal baked in." width="100%"></picture></p>

## How it fits together

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/architecture.png"><img src="docs/assets/architecture.png" alt="Architecture. You talk to the interactive harness. An autonomous harness runs scheduled stations overnight. Both harnesses are coming to this repository next. Both recall and store through the Connectome MCP server (66 tools, bearer auth), which routes to retrieval (hybrid, graph, decay, rerank) and storage (SQLite with sqlite-vec for engrams, full-text search and vectors; Kùzu for the knowledge graph). Transitions consolidate, automatize and surface memories; local Ollama embeddings feed storage. Soma, the identity layer, is loaded into both harnesses at session start." width="100%"></picture></p>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/repo.png"><img src="docs/assets/repo.png" alt="In this repository, and what is next. Here now: Connectome, the memory engine (packages/connectome); folder ingest, to import a folder of markdown notes once or keep it in sync (connectome/ingest); plugin seams, five extension points (connectome/plugin); Soma, the identity layer: blank templates loaded by a session-start hook (packages/soma); ten agent roles and thirty-three skills, including recall, research, writing, study design and notes (agents/, skills/); Cortex, a Zotero library as memory (packages/cortex); Myelin for Anki spaced repetition and a code graph of your repositories (packages/myelin, packages/connectome-code); the harness engine, an autonomous scheduler for daily, weekly and interval stations (packages/harness); six Claude Code hooks (packages/hooks). Next: the always-on interactive harness. Designed: a Claude Code plugin marketplace for one-command install. Planned: a reproducible head-to-head on LongMemEval against other memory systems." width="100%"></picture></p>

## Connectome

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/memory.png"><img src="docs/assets/memory.png" alt="Five memory systems, not one vector store. Episodic: what happened, and when (Tulving, 1972). Semantic: what is true, as subject, predicate and object, versioned in time. Working: what matters now (Baddeley). Implicit: how you like it done. Prospective: what to do later, surfaced when its cue appears." width="100%"></picture></p>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/mechanisms.png"><img src="docs/assets/mechanisms.png" alt="Mechanisms, implemented. Forgetting curves (retrieval/decay.ts). Spaced review with SM-2, FSRS or Leitner (retrieval/spacing.ts). Retrieval-induced forgetting (retrieval/forgetting.ts). Pattern separation: a near-duplicate write is linked to the existing memory as a new version (storage/index.ts). Consolidation of related events into lasting facts (transitions/consolidation.ts). Reconsolidation: revisions become new linked versions (retrieval/reconsolidation.ts). Facts with a timeline (connectome_semantic_valid_at). Hybrid recall: keyword and vector search fused, widened through the graph, optionally reranked (retrieval/engine.ts). Hubs and a memory map (integration/, cognitive_map/)." width="100%"></picture></p>

## Quickstart

**With Docker** (memory server plus local models):

```bash
git clone https://github.com/Claudiusvs/Tulvin.git && cd Tulvin
cp .env.example .env      # set CONNECTOME_MCP_TOKEN, e.g. with: openssl rand -hex 32
docker compose up -d      # first run pulls bge-m3 and qwen3:8b (~6 GB)
```

**From source** (needs [Bun](https://bun.sh) ≥ 1.3 and [Ollama](https://ollama.com)):

```bash
git clone https://github.com/Claudiusvs/Tulvin.git && cd Tulvin
bun install && bun run test       # 1426 tests, about 40 s, no Ollama needed
ollama pull bge-m3 && ollama pull qwen3:8b
cp .env.example .env              # set CONNECTOME_MCP_TOKEN
bun run connectome:start          # serves http://127.0.0.1:8766/mcp
```

**Connect Claude Code**, then add the agent roles and memory skills:

```bash
set -a; . ./.env; set +a          # load the token into this shell
claude mcp add --transport http --scope user connectome http://127.0.0.1:8766/mcp \
  --header "Authorization: Bearer $CONNECTOME_MCP_TOKEN"
mkdir -p ~/.claude/agents ~/.claude/skills
cp agents/*.md ~/.claude/agents/ && cp -R skills/* ~/.claude/skills/
```

**Give it your identity** (optional): copy the blank templates, fill them in, and have every session load them:

```bash
mkdir -p ~/.tulvin && cp -R templates/soma ~/.tulvin/soma   # then edit the files
```

Add this to `~/.claude/settings.json`, using the absolute path to your clone:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "bun /path/to/Tulvin/packages/soma/session-start.ts" }] }
    ]
  }
}
```

Try it: tell Claude *"remember that we chose Postgres for billing because we need transactions"*, then in a new session ask *"what database did we pick for billing, and why?"*

Prefer to let Claude do the setup? Paste this into Claude Code:

```text
Clone https://github.com/Claudiusvs/Tulvin, follow its README Quickstart with Docker, and connect it to Claude Code.
```

## Connect the Claude apps, ChatGPT and other remote clients

Claude on desktop and iPhone, ChatGPT and Gemini reach an MCP server from their own clouds, through a custom connector that signs in with OAuth. Connectome ships the pieces for that, all off until you turn them on:

- a **second, public listener** (`/mcp` plus the OAuth endpoints, nothing else), separate from the token-protected one, so the static `CONNECTOME_MCP_TOKEN` is never accepted from the internet;
- a small **OAuth 2.1 authorization server** per the [MCP authorization spec](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization): protected-resource metadata, PKCE (S256 only), client ID metadata documents, optional dynamic client registration, audience-bound access tokens and rotating refresh tokens;
- **passkey sign-in** (Face ID, Touch ID, a security key): no passwords;
- **scopes** `identity:read`, `memory:read`, `memory:write` and `admin`; maintenance tools need `admin`, which the public listener does not grant unless you list it;
- an append-only **audit log** of every token issued and every call, and per-client rate limits;
- three tools for surfaces that run no hooks: **`load_identity`** (the same identity blocks the SessionStart hook injects, or one section in full), **`identity://…`** resources, and **`remember`** (one episodic memory per call, tagged `connector:<client>`).

**1. Give it an HTTPS address.** Any TLS reverse proxy to the public port works. With [Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel) (enable MagicDNS, HTTPS certificates and the `funnel` node attribute first):

```bash
tailscale funnel --bg --https=443 http://127.0.0.1:8767
```

**2. Turn it on** in `.env` (see `.env.example` for every setting):

```bash
CONNECTOME_OAUTH_ENABLED=on
CONNECTOME_PUBLIC_URL=https://your-host.your-tailnet.ts.net
CONNECTOME_OAUTH_SUBJECTS=you:noesis-default          # subject:group_id; one per person
CONNECTOME_OAUTH_REDIRECT_HOSTS=claude.ai,claude.com  # who may receive sign-in codes
CONNECTOME_OAUTH_AUDIT_LOG=./data/oauth-audit.jsonl
CONNECTOME_IDENTITY_SOMA_DIR=/home/you/.tulvin/soma   # served by load_identity
```

**3. Enroll a passkey**, on the device that will hold it, in a regular browser (Safari, Chrome): embedded browser panes such as the one inside Claude's desktop app can block the enrollment request (`net::ERR_BLOCKED_BY_CLIENT`). The command prints a one-time link (15 minutes):

```bash
bun packages/connectome/mcp/oauth/cli.ts enroll you
```

**4. Add the connector.** In Claude: *Settings → Connectors → Add custom connector*, URL `https://your-host…/mcp`. Claude opens the sign-in page; approve with your passkey and choose what to grant. To check the server without an app: `npx @modelcontextprotocol/inspector`, transport *Streamable HTTP*, the same URL.

Manage access with the same CLI: `grants` lists every signed-in client, `revoke <grant|subject>` ends access, `passkeys` and `remove-passkey <id>` manage keys. With more than one subject, only `load_identity` and `remember` are offered over the public listener, because the core memory tools do not yet separate people.

## Optional plugins

Three plugins ship with the server. Each is off until its flag in `.env` is set to `on`; see `.env.example` for every setting.

### Cortex: a Zotero library as memory (`packages/cortex`)

Brings a Zotero library into Connectome. It parses each paper's PDF with Docling, stores the chunks as engrams under a `papers` source, and adds 17 `cortex_*` tools: search (optionally within one Zotero collection), summarize, related papers over the graph, export to Markdown or BibTeX, and Zotero collection, tag and note management. It reads either a local `zotero.sqlite` or the Zotero Web API. Off by default: set `CORTEX_ENABLED=on`, and `CORTEX_INGEST=on` to run the ingest daemon. Parsing needs an optional Python environment; see [packages/cortex/README.md](./packages/cortex/README.md).

### Myelin: spaced repetition through Anki (`packages/myelin`)

Turns engrams into Anki cards and keeps their review history in Connectome. Needs Anki desktop with the [AnkiConnect](https://ankiweb.net/shared/info/2055492159) add-on. Set `MYELIN_ENABLED=on` (and `MYELIN_ANKICONNECT_URL` if Anki is not on `http://localhost:8765`) to add five tools:

- `myelin_enrol` makes a card for one engram (a fact becomes *subject — predicate?* / *object*, or pass your own wording).
- `myelin_suggest` proposes cards on its own, ranked by salience and how often a memory is recalled, into a `Suggested` deck; `myelin_promote` moves the ones you keep into the main decks, so nothing floods your reviews.
- `myelin_sync` copies Anki's review outcomes back into each engram's review state; `myelin_status` reports deck counts and whether Anki is reachable.

Cards go to topic decks such as `Connectome::Neuroscience` when an engram carries a mapped tag (`MYELIN_TOPIC_DECKS=neuroscience=Neuroscience,vocab=Vocabulary`), otherwise to `Connectome::Papers` (engrams whose source is `papers`) or `Connectome::Notes`; suggestions wait in `Connectome::Suggested`, drawn only from what `MYELIN_SUGGEST_INCLUDE` allows (vault path prefixes or `source:<name>`, e.g. `wiki/,zettelkasten/,source:papers`; `MYELIN_SUGGEST_EXCLUDE` removes). `myelin_enrol` also takes a `deck` to choose one by hand, and `MYELIN_DECK_PARENT` renames the parent deck. Run `myelin_suggest` and `myelin_sync` from your scheduler to keep it current; `packages/myelin/nightly.ts` does both, and with `MYELIN_ANKIWEB_SYNC=on` it syncs Anki with AnkiWeb before and after, so reviews from your other devices are read the same night and new cards reach them (the Anki profile must already be signed in).

### Code graph (`packages/connectome-code`)

Indexes source repositories into the same knowledge graph as your memories: files, symbols, imports and calls for TypeScript and JavaScript (calls resolved across files with ts-morph), Python, R (using R's own parser when `Rscript` is installed) and Quarto / R Markdown. Set `CONNECTOME_CODE_ENABLED=on` and list the repositories in `CONNECTOME_CODE_REPOS`; each is indexed on the first start that sees it. Eight tools:

- `code_search`, `code_neighbors` (callers and callees), `code_path` (shortest call chain) and `code_explain` read the graph.
- `code_ingest_changed` re-indexes the files you changed, for example from a git hook or at the end of an agent session.
- `code_crosslink_backfill_async_start` (with `_status` and `_results`) links each symbol to the notes and facts related to it, so `code_explain` can show why the code looks the way it does.

The tools only read repositories listed in `CONNECTOME_CODE_REPOS`.

## Harness engine and hooks

**Harness engine** (`packages/harness`). The scheduler behind an always-on agent: register interval, daily and weekly stations; on start it catches up on any daily or weekly run missed while the process was down, records each run in a state file, and isolates failures so one throwing station never stops the rest. It also has retry with backoff and a circuit breaker, a findings store (staged, then filed or quarantined), and an env loader. `bun packages/harness/examples/runner.ts` runs a memory-health station and a daily digest end to end. See [packages/harness/README.md](packages/harness/README.md).

**Hooks** (`packages/hooks`). Six Claude Code hooks: capture each session into Connectome as an episodic engram, cap oversized tool output and spill the rest to a file, warn before risky operations such as destructive or production commands, and suggest the research, writing or workflow skills when a prompt calls for them. Paths and prefixes are set by environment variables. Registration examples: [packages/hooks/docs/hooks.md](packages/hooks/docs/hooks.md).

## Claude plugin

This repository is also a Claude plugin marketplace. The `tulvin` plugin brings your
assistant's identity and memory to every Claude surface: Claude Code and the Claude apps on
the web, desktop and phone. It works through your own Connectome server, which you connect once.

1. **Connect your server.** In Claude, open Settings → Connectors → Add custom connector and
   enter your server's public MCP address (an https URL ending in `/mcp`; see
   [Connect the Claude apps](#connect-the-claude-apps-chatgpt-and-other-remote-clients)). Sign in
   through the server's OAuth page. The connector is on your account, so it reaches every device.
2. **Install the plugin.** In the Claude apps, add the marketplace `Claudiusvs/Tulvin` on the
   Plugins page. In Claude Code:

   ```text
   /plugin marketplace add Claudiusvs/Tulvin
   /plugin install tulvin@tulvin
   ```

3. **Make identity load first in chat.** Add one line to your account Instructions (Settings →
   Your Claude) or a Project's instructions: "At the start of every conversation, before
   answering, call the `load_identity` tool and follow the `identity-protocol` skill."

| Part | What it does | Where it runs |
|---|---|---|
| `identity-protocol` skill | Loads identity with `load_identity`, saves durable facts and an end-of-task summary with `remember`, searches memory before answering about past work | Everywhere |
| The other skills in `skills/` | Recall, research, writing, study design and the rest (see below) | Everywhere |
| Hooks (`hooks/`) | SessionStart loads identity; Stop saves a checkpoint every 20 turns and SessionEnd a final record | Claude Code only |

The plugin ships no connector of its own. Your account connector already serves every surface, a
second one would duplicate it, and a plugin cannot carry your server's address without publishing it.

**Hooks (Claude Code, optional).** They stay off until you set both options with
`/plugin configure tulvin@tulvin`:

- `hook_url`: an MCP address that accepts a static bearer token, ending in `/mcp`. If your public
  address takes OAuth only, use a private listener (a VPN or tailnet address, say).
- `connectome_token`: that token. It is stored in your system keychain.
- `capture_sessions` (default on): save the session records.

The hooks are plain `sh` and `curl`, with JSON handled by whichever of `jq`, `node`, `python3` or
macOS `osascript` is present, so they need no Bun. They never block a session: on any failure the
start hook tells the model to call `load_identity` itself, and capture fails silently.

**What runs in the Claude apps.** Tested on 2026-12-10 with a probe plugin: in app chats on desktop
and iPhone, plugin hooks did not run and an MCP server's own instructions did not reach the chat.
For chats that become cloud tasks the result is not yet settled. In the apps, identity loads through your Instructions, and
memory is saved by the model calling `remember`, as the `identity-protocol` skill directs.

**Privacy.** The plugin talks only to the server you configure. Nothing goes to the plugin's
authors or any third party; what is stored is stored on your own Connectome server.

The plugin's agents are not loaded (`"agents": []`); copy the roles from `agents/` if you want them.

## Agents and skills

Plain markdown for Claude Code: copy them into `~/.claude/agents/` and `~/.claude/skills/` (see Quickstart). Each works on its own; the memory-aware ones use the Connectome tools when the server is connected.

**Agent roles** (`agents/`)

| Role | Use it for |
|---|---|
| `orchestrator` | The main session agent: holds context, delegates to the specialists, reviews what comes back |
| `researcher` | Sourced, citation-grounded answers; checks memory first, records durable findings |
| `engineer` | Operational fixes, substantive builds designed first, and the system's self-improvement loop |
| `architect` | Specifications, system design and implementation checklists before building |
| `analyst` | Statistics and data analysis, with effect sizes, uncertainty and reproducible code |
| `communications` | Drafts of messages to other people, scheduling and relationship context; never sends |
| `writer` | Long-form and voice-sensitive writing |
| `editor` | Line-level copy editing that keeps the author's voice |
| `reviewer` | Independent critical review of a paper, report, proposal or design before it goes out |
| `autonomous` | Unattended scheduled stations and a short daily brief |

**Skills** (`skills/`)

*Memory and knowledge*

| Skill | Use it for |
|---|---|
| `identity-protocol` | Load the assistant's identity at the start of a conversation and keep memory in step on every surface |
| `recall` | Answer from long-term memory, with a source for every claim |
| `remember` | Store a fact, event, intention or habit as the right kind of memory |
| `document-session` | Save a session's decisions and rationale before it is compacted |
| `context-search` | Reconstruct past work from session history, project memory files and git |
| `notes` | A Zettelkasten in a folder of markdown (`$NOTES_DIR`), optionally ingested into Connectome |
| `flashcards` | Quality-scored study cards, exported for Anki or scheduled with Connectome's spaced review |
| `patterns` | Find similar past implementations, extract reusable patterns, build templates |

*Research and writing*

| Skill | Use it for |
|---|---|
| `research` | End-to-end research: plan, parallel search, quality gates, cited synthesis |
| `cite` | Format a reference list, or verify that each source exists and supports its claim |
| `content-analysis` | Pull the ideas worth keeping out of an article, paper or transcript |
| `academic` | Complete academic research workflows: systematic reviews, meta-analyses, empirical studies |
| `writing` | Full writing workflow — draft, edit, and optionally peer-review a manuscript |
| `revise` | Prose-improvement pass: clarity, concision, flow, scholarly voice, strip AI-isms |
| `fabric` | Smart pattern selection for the Fabric CLI — 242+ prompts for analysis and extraction |

*Empirical research lifecycle (ideate → defend)*

| Skill | Use it for |
|---|---|
| `ideate` | Turn a research interest into a testable gap question (`question.md`) |
| `design` | Design a study: operationalize variables, power analysis, pre-specified analysis plan |
| `prereg` | Freeze the analysis plan into a registry-ready pre-registration document |
| `analyze` | QC the data and run pre-registered (confirmatory) + exploratory analyses |
| `diagnose` | Triage a research artifact: what does it need and which phase-skill to run next |
| `harden` | Defense-proof a manuscript: citation integrity, stat traps, peer-review objections |
| `manuscript-pipeline` | Orchestrate the full authoring arc: draft → revise → harden → submit → defend |
| `study-pipeline` | Orchestrate the full empirical arc: ideate → design → prereg → analyze → … → defend |
| `submit` | Package a hardened manuscript for a specific journal or registry |

*Analysis and thinking*

| Skill | Use it for |
|---|---|
| `thinking` | Structured modes: multiple lenses, council debate, divergent ideation, hypothesis loop |
| `first-principles` | Separate hard constraints from soft ones and assumptions, then rebuild |
| `red-team` | Steelman, counter-case and the weakness most likely to sink a plan |
| `global-economics` | Live economic indicators (US: 68 live indicators via FRED; EU/UK stubs) |

*Engineering and security*

| Skill | Use it for |
|---|---|
| `workflow-optimizer` | Analyze workflow patterns and suggest optimizations based on usage data |
| `security` | Security assessment: recon, web app testing, prompt injection, threat intel |
| `scraping` | Web scraping via Firecrawl + Bright Data proxy + Apify social-media actors |
| `investigation` | OSINT and people-finding: company intel, due diligence, public records |
| `ffuf` | Expert guidance for ffuf web fuzzing during penetration testing (contributed by @rez0) |

*Meta*

| Skill | Use it for |
|---|---|
| `create-skill` | Write a new skill that triggers reliably and degrades gracefully |

## Make it yours

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/make-it-yours.png"><img src="docs/assets/make-it-yours.png" alt="Make it yours. Tulvin ships with no names and no personal data. Identity: copy templates/soma/ somewhere private and write your mission, goals and working style; it never goes in the repository. Team: the ten roles in agents/ are defined by function; rename them, give them a voice, change their models. Knowledge graph: register your own node and edge kinds; extraction/research-schema.ts is a worked example." width="100%"></picture></p>

## Engineering

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/engineering.png"><img src="docs/assets/engineering.png" alt="Engineering: built to run unattended. Measured: 1,413 tests, each file in its own process, about 40 seconds; every push runs the tests and builds the Docker image; recall evaluation with Recall@K, nDCG and MRR, so a retrieval change is measured, not assumed. Hardened: a plugin that throws is skipped and a per-file circuit breaker caps ingest retries; the server refuses to start without a real token and listens on localhost only; Bun is pinned to 1.3.13 with a frozen lockfile, in CI and in the Docker image." width="100%"></picture></p>

## FAQ

<details>
<summary><b>Is Connectome just a vector database?</b></summary>

No. It uses vectors (sqlite-vec) for similarity, but recall also weighs memory type, decay, keyword matches and the knowledge graph. The store also changes as it is used: a contradicted fact is superseded when the new one is written, and recalling one memory weakens its close competitors. Slower processes, such as consolidating related events into facts and applying decay, run when an agent or a scheduled job calls the maintenance tools.
</details>

<details>
<summary><b>Does my data leave my machine?</b></summary>

Not by default. Storage, embeddings and consolidation all run locally (SQLite, Kùzu, Ollama). Using the Claude API for consolidation is opt-in (`CONNECTOME_LLM_PROVIDER=claude` with an `ANTHROPIC_API_KEY`). The agents themselves run on Claude, so anything you say to them goes to Anthropic.
</details>

<details>
<summary><b>Can I use only the memory engine?</b></summary>

Yes. Connectome is a standalone MCP server that any MCP client can use. The agent roles and skills are optional.
</details>

<details>
<summary><b>What does it need?</b></summary>

Docker, or Bun ≥ 1.3 with Ollama: `bge-m3` for embeddings and `qwen3:8b` for consolidation and graph extraction (or the Claude API instead, with an `ANTHROPIC_API_KEY`). Claude Code for the agents, skills and identity hook.
</details>

<br>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/footer.png"><img src="docs/assets/footer.png" alt="Tulvin. The seahorse is for the hippocampus, named for its shape: the brain region that encodes new episodic memories. Apache-2.0, © 2026 Claudius von Schröder." width="100%"></picture></p>

<p align="center"><sub><a href="./LICENSE">Apache-2.0</a> · <a href="./NOTICE">NOTICE</a></sub></p>
