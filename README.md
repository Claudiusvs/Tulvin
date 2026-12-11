<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/hero.webp"><img src="docs/assets/hero.webp" alt="Tulvin. Architecture is recollection. A self-hosted AI operating system with a memory that works like one." width="100%"></picture>
</p>

<div align="center">

[![CI](https://img.shields.io/github/actions/workflow/status/Claudiusvs/Tulvin/ci.yml?branch=main&style=flat&labelColor=0b1626&color=55d5ec&label=CI)](https://github.com/Claudiusvs/Tulvin/actions/workflows/ci.yml)
[![Tests](https://img.shields.io/badge/tests-1607_passing-55d5ec?style=flat&labelColor=0b1626)](#engineering)
[![MCP tools](https://img.shields.io/badge/MCP_tools-73_core_%C2%B7_103_with_plugins-55d5ec?style=flat&labelColor=0b1626)](#connectome)
[![License](https://img.shields.io/badge/license-Apache_2.0-99ebff?style=flat&labelColor=0b1626)](./LICENSE)

*Your memory, architected. Recalled in full, and yours alone.*

Tulvin is a self-hosted AI operating system: a team of agents that shares a long-term memory, your identity, and a set of tools that work on every surface you use. The memory engine, identity layer, agent roles and skills are here and runnable today.

**[Start in 2 minutes →](#quickstart)** · **[Architecture](#architecture)** · **[Connectome](#connectome)** · **[Remote connector](#remote-connector)** · **[Security](#security)** · **[FAQ](#faq)**

</div>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/stats.png"><img src="docs/assets/stats.png" alt="1,607 tests passing · 73 core MCP tools, 103 with plugins · 6 memory types · 10 agent roles · 33 skills · Apache-2.0" width="100%"></picture></p>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/what-is-here.png"><img src="docs/assets/what-is-here.png" alt="What's here and running today. Connectome (live): six neuroscience-grounded memory types, 73 MCP tools, local embeddings. Soma (live): mission, goals and working style in plain Markdown, loaded at session start. Agents + skills (live): ten roles and 33 skills, plain Markdown for Claude Code. Harness engine (live): scheduled stations with failure isolation. OAuth connector (live): Claude Desktop, iOS, Web connected today; writes quarantined pending review. More surfaces (planned): ChatGPT native MCP, Gemini native MCP, LongMemEval benchmark." width="100%"></picture></p>

## Architecture

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/architecture.png"><img src="docs/assets/architecture.png" alt="One core, every surface. State, definitions and services run once on your server. Every host — coding tool, chat app, mobile, another AI — connects to the same MCP endpoint and gets the same memory and identity. Tier A (full behaviour): Claude Code, the interactive chat harness, the autonomous harness. Hooks run, agents delegate, Soma loads at session start. Tier B (knowledge and skills): Claude Desktop, iOS, Web via the OAuth connector. Plugin skills on every surface; hooks run where unified Claude is available; writes are quarantined pending review. Tier C (knowledge and remember): ChatGPT, Gemini and other MCP clients. Connect the endpoint, paste a doorbell instruction, use load_identity and remember. No hooks; memory via tools only." width="100%"></picture></p>

| Host | Skills | Hooks | Memory tools | Status |
|---|---|---|---|---|
| Claude Code | All 33 | All 6 events | 73 core + plugins | Live |
| Claude apps (Desktop / iOS / Web) | Plugin skills | With unified Claude | 73 core (writes quarantined) | Live |
| Chat harness (Discord etc.) | All 33 | Native | 73 core + plugins | Live |
| ChatGPT | Agent Plugins 1.0 | None | 73 core (Business/Enterprise/Edu, web only) | Planned |
| Gemini | CLI extension | CLI only | 73 core (US, personal, web setup) | Planned |

Per-host setup guides: [Claude Code](docs/hosts/claude-code.md) · [Claude apps](docs/hosts/claude-apps.md) · [Chat harness](docs/hosts/chat-harness.md) · [ChatGPT](docs/hosts/chatgpt.md) · [Gemini](docs/hosts/gemini.md)

## Connectome

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/memory.png"><img src="docs/assets/memory.png" alt="Six memory types, not one vector store. Episodic: what happened, when. Episodic groups: the Conway (2005) Self-Memory System hierarchy — events nest into periods, themes and life stories. Semantic: what is true, as subject-predicate-object triples versioned in time. Working: what matters now, session-scoped. Implicit: how you like it done, promoted from semantic facts after repeated access. Prospective: what to do later, surfaced when its trigger appears." width="100%"></picture></p>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/mechanisms.png"><img src="docs/assets/mechanisms.png" alt="Fourteen cognitive mechanisms implemented. Forgetting curves (Ebbinghaus 1885). Spaced review — SM-2, FSRS, Leitner. Retrieval-induced forgetting (Anderson, Bjork & Bjork 1994). Pattern separation: near-duplicate writes linked as new versions. Consolidation: related events grouped into lasting semantic facts overnight. Reconsolidation: revisions create linked child versions. Hebbian plasticity / LTP / LTD / STDP (Hebb 1949; Bliss & Lømo 1973; Ito 1989; Markram et al. 1997). Spreading activation and cell assemblies with daily PageRank hub detection (Lorente de Nó). Conway Self-Memory System hierarchy — four levels (Conway 2005). Bartlett schema meta-facts (Bartlett 1932). Automatization Semantic to Implicit (Schneider & Shiffrin 1977). Cognitive map with UMAP loci and place-cell analogy (O'Keefe & Nadel 1978). Community detection (Leiden/Louvain). Eligibility traces and temporal-difference feedback (Sutton & Barto 1998)." width="100%"></picture></p>

<details>
<summary><b>Engram anatomy</b> — the atom of memory (Semon 1904 · Tonegawa 2012)</summary>

Richard Semon coined *engram* in 1904: the physical trace a memory leaves in the brain. Susumu Tonegawa's lab confirmed engram cells in 2012 — specific hippocampal neurons that encode, store and reinstate an experience. Connectome stores every memory as one engram: a typed, versioned record carrying everything the brain sciences tell us an accessible memory needs. Schema: [`packages/connectome/schema/sqlite.sql`](packages/connectome/schema/sqlite.sql).

| Field group | Fields | Grounded in |
|---|---|---|
| Identity and type | `id`, `type` (episodic / episodic_group / semantic / implicit / working / prospective), `content`, `tags`, `namespace` | — |
| Plasticity and decay | `activation_strength`, `decay_rate`, `decay_floor`, `retrieval_count` | Hebb 1949; Ebbinghaus 1885; Bahrick 1984 |
| Metamemory | `content_confidence`, `source_confidence`, `feeling_of_knowing_score`, `uncertainty` | Nelson & Narens 1990; Johnson et al. 1993 |
| Provenance | `source_provenance` (kind, ref, time, method), `salience_score`, `emotional_valence` | — |
| Spaced review | `review_state`, `eligibility_trace` | — |
| Graph and structure | `parent_id`, `parent_group_id`, `locus` (UMAP place field), bi-temporal fields | O'Keefe & Nadel 1978 |

</details>

<details>
<summary><b>Memory lifecycle</b> — encode → consolidate → retrieve → reconsolidate → forget</summary>

| Stage | What happens | Implementation |
|---|---|---|
| **Encode** | A tool call writes an engram; pattern separation links near-duplicates as new versions | `storage/index.ts` |
| **Consolidate** | A nightly pass groups related episodes and extracts lasting semantic facts, mirroring hippocampal-to-neocortical transfer during sleep | `transitions/consolidation.ts` |
| **Retrieve** | Hybrid recall — keyword + vector, filtered by decay, blended with graph proximity, reranked — with Hebbian strengthening, LTP co-activation and RIF inhibition as plastic side effects | `retrieval/engine.ts` |
| **Reconsolidate** | A recalled engram enters a labile window; new information writes a linked child version, never overwrites | `retrieval/reconsolidation.ts` |
| **Forget / Automatize** | Activation decays exponentially; a semantic fact retrieved ≥5 times becomes an implicit pattern (Schneider & Shiffrin 1977) | `transitions/automatization.ts` |

</details>

<details>
<summary><b>Why the names</b> — Connectome, Soma, Cortex, Myelin, hippocampus</summary>

| Name | Brain origin | Role in Tulvin |
|---|---|---|
| **Connectome** | The complete map of neural connections in a brain | The memory engine: everything stored as a graph of engrams |
| **Engram** | Semon 1904 — the physical trace of a memory | The atom of memory in Connectome |
| **Soma** | The cell body, the neuron's core | Your identity layer: mission, goals, working style |
| **Cortex** | The outer layer of the brain, seat of reasoning | The academic knowledge layer (Zotero papers in the same substrate as personal notes) |
| **Myelin** | The insulating sheath that speeds neural transmission | The spaced-repetition bridge to Anki, reinforcing well-used pathways |
| **Hippocampus** (the seahorse) | The brain region named for its shape; encodes new episodic memories before consolidation | Mirrors how Connectome encodes before the nightly consolidation pass |

</details>

## Quickstart

> **First run pulls `bge-m3` and `qwen3:8b` — about 6 GB combined.** Have space and patience the first time. Set `CONNECTOME_LLM_PROVIDER=claude` with `ANTHROPIC_API_KEY` to skip the local LLM.

**With Docker:**

```bash
git clone https://github.com/Claudiusvs/Tulvin.git && cd Tulvin
cp .env.example .env      # set CONNECTOME_MCP_TOKEN, e.g.: openssl rand -hex 32
docker compose up -d
```

**From source** (needs [Bun](https://bun.sh) ≥ 1.3 and [Ollama](https://ollama.com)):

```bash
git clone https://github.com/Claudiusvs/Tulvin.git && cd Tulvin
bun install && bun run test       # 1,607 tests, about 40 s, no Ollama needed
ollama pull bge-m3 && ollama pull qwen3:8b
cp .env.example .env              # set CONNECTOME_MCP_TOKEN
bun run connectome:start          # serves http://127.0.0.1:8766/mcp
```

**Connect Claude Code:**

```bash
set -a; . ./.env; set +a
claude mcp add --transport http --scope user connectome http://127.0.0.1:8766/mcp \
  --header "Authorization: Bearer $CONNECTOME_MCP_TOKEN"
mkdir -p ~/.claude/agents ~/.claude/skills
cp agents/*.md ~/.claude/agents/ && cp -R skills/* ~/.claude/skills/
```

**Give it your identity** (optional): copy the blank templates, fill them in, and load them at every session start:

```bash
mkdir -p ~/.tulvin && cp -R templates/soma ~/.tulvin/soma   # then edit the files
```

Add to `~/.claude/settings.json`:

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

Prefer guided setup? See [docs/hosts/claude-code.md](docs/hosts/claude-code.md) for the full walkthrough, or paste this into Claude Code:

```text
Clone https://github.com/Claudiusvs/Tulvin, follow its README Quickstart with Docker, and connect it to Claude Code.
```

## Remote connector

Claude Desktop, iOS and Web connect through a **public OAuth listener** — a separate port from the token-protected local server, so the static `CONNECTOME_MCP_TOKEN` is never accepted from the internet.

What it ships: OAuth 2.1 (MCP 2026-07-28 spec), passkey sign-in (Face ID / Touch ID / security key), write quarantine (all writes from the standard connector land in a pending queue), tool annotations (`requiresUserInteraction` on irreversible operations), and `CONNECTOME_IDENTITY_FRAMING` for directive or factual identity framing.

**Setup** (4 steps):

1. Give the server an HTTPS address — for example with Tailscale Funnel: `tailscale funnel --bg --https=443 http://127.0.0.1:8767`
2. Enable in `.env`: `CONNECTOME_OAUTH_ENABLED=on`, `CONNECTOME_PUBLIC_URL=https://your-host.example.com`
3. Enroll a passkey: `bun packages/connectome/mcp/oauth/cli.ts enroll your-username`
4. Add the connector: *Settings → Connectors → Add custom connector*, URL `https://your-host.example.com/mcp`

Full guide: [docs/hosts/claude-apps.md](docs/hosts/claude-apps.md). For ChatGPT and Gemini: [docs/hosts/chatgpt.md](docs/hosts/chatgpt.md) · [docs/hosts/gemini.md](docs/hosts/gemini.md). Every setting: [docs/configuration.md](docs/configuration.md).

## Optional plugins

Three plugins ship off by default. Enable each with its flag in `.env`.

<details>
<summary><b>Cortex: a Zotero library as memory</b> (<code>packages/cortex</code>) — <code>CORTEX_ENABLED=on</code></summary>

Brings a Zotero library into Connectome. Parses each paper's PDF with Docling, stores chunks as engrams under a `papers` source, and adds 17 `cortex_*` tools: search (optionally within one collection), summarize, related papers over the graph, export to Markdown or BibTeX, and Zotero collection/tag/note management. See [packages/cortex/README.md](./packages/cortex/README.md).
</details>

<details>
<summary><b>Myelin: spaced repetition through Anki</b> (<code>packages/myelin</code>) — <code>MYELIN_ENABLED=on</code></summary>

Turns engrams into Anki cards and keeps review history in Connectome. Needs Anki desktop with [AnkiConnect](https://ankiweb.net/shared/info/2055492159). Five tools: `myelin_enrol`, `myelin_suggest`, `myelin_promote`, `myelin_sync`, `myelin_status`.
</details>

<details>
<summary><b>Code graph</b> (<code>packages/connectome-code</code>) — <code>CONNECTOME_CODE_ENABLED=on</code></summary>

Indexes source repositories into the same knowledge graph as your memories: files, symbols, imports and calls for TypeScript/JavaScript, Python, R and Quarto/R Markdown. Eight tools: `code_search`, `code_neighbors`, `code_path`, `code_explain`, and async ingest/crosslink tools.
</details>

## Agents and skills

Plain Markdown for Claude Code. Copy into `~/.claude/agents/` and `~/.claude/skills/` (see [Quickstart](#quickstart)).

**Agent roles** (`agents/`) — 10 total

| Role | Use it for |
|---|---|
| `orchestrator` | Holds context, delegates to specialists, reviews results |
| `researcher` | Sourced, citation-grounded answers; checks memory first |
| `engineer` | Operational fixes, substantive builds |
| `architect` | Specifications, system design, implementation checklists |
| `analyst` | Statistics, data analysis, reproducible code |
| `communications` | Drafts of messages; never sends |
| `writer` | Long-form and voice-sensitive writing |
| `editor` | Line-level copy editing that keeps the author's voice |
| `reviewer` | Critical review before it goes out |
| `autonomous` | Scheduled stations and a short daily brief |

<details>
<summary><b>Skills</b> (<code>skills/</code>) — 33 total; see <a href="docs/skills.md">docs/skills.md</a> for the full table</summary>

*Memory and knowledge:* `recall`, `remember`, `document-session`, `context-search`, `notes`, `flashcards`, `patterns`

*Research and writing:* `research`, `cite`, `content-analysis`, `academic`, `writing`, `revise`, `fabric`

*Empirical research lifecycle:* `ideate`, `design`, `prereg`, `analyze`, `diagnose`, `harden`, `manuscript-pipeline`, `study-pipeline`, `submit`

*Analysis and thinking:* `thinking`, `first-principles`, `red-team`, `global-economics`

*Engineering and security:* `workflow-optimizer`, `security`, `scraping`, `investigation`, `ffuf`

*Meta:* `create-skill`

</details>

## Security

Connectome stores whatever your agents remember. See [SECURITY.md](SECURITY.md) for the full policy.

- **Local by default.** Binds to `127.0.0.1`. No data leaves the machine; storage, embeddings and consolidation run locally.
- **OAuth public listener is off by default.** Enable with `CONNECTOME_OAUTH_ENABLED=on`. *(off by default)*
- **Write quarantine.** All writes from the standard connector are quarantined pending review. The Ops profile (no quarantine) is off by default. *(off by default)*
- **No passwords.** Passkeys only: Face ID, Touch ID or a hardware security key.
- **No token passthrough.** The gateway proxy routes calls to upstream MCP servers using its own credentials — the caller never sees upstream tokens.
- **Tool annotations.** Irreversible tools carry `requiresUserInteraction: true`; this forces a confirmation prompt in Claude Code even in auto-approve mode.
- **SSRF protection.** The automation tools block requests to loopback, link-local and VPN addresses.

## FAQ

<details>
<summary><b>Is Connectome just a vector database?</b></summary>

No. It uses vectors (sqlite-vec) for similarity, but recall weighs memory type, decay, keyword matches and graph distance. The store changes as it is used: a recalled memory is Hebbian-strengthened; retrieving one memory weakens its close competitors (retrieval-induced forgetting); a contradicted fact is superseded when the new one is written.
</details>

<details>
<summary><b>Does my data leave my machine?</b></summary>

Not by default. Storage, embeddings and consolidation all run locally (SQLite, Kùzu, Ollama). Using the Claude API for consolidation is opt-in (`CONNECTOME_LLM_PROVIDER=claude`). The agents themselves run on Claude, so anything you say to them goes to Anthropic.
</details>

<details>
<summary><b>Can I use only the memory engine?</b></summary>

Yes. Connectome is a standalone MCP server that any MCP client can use. Agents, skills and identity are all optional.
</details>

<details>
<summary><b>How is Tulvin different from Claude memory, mem0, Letta, Zep or Basic Memory?</b></summary>

**Claude's built-in memory** (claude.ai) stores facts automatically in a simple list, only for claude.ai conversations, and cannot be queried or inspected programmatically. Tulvin is self-hosted, queryable across all surfaces, and stores six typed memory kinds with provenance, decay and graph structure.

**mem0** is a hosted service with a client library that extracts facts using an LLM and stores them in a vector database. Tulvin is self-hosted and local-first; Connectome also models decay, plasticity, episodic groups, spaced review and the knowledge graph.

**Letta** (formerly MemGPT) is an agent framework with a paging model that swaps context in and out. Tulvin is a memory substrate, not an agent framework; it integrates with Claude Code's native agents and hooks.

**Zep** is a hosted memory service focused on conversation history and entity graphs. Tulvin is self-hosted and extends memory across all AI surfaces (Claude Code, Claude apps, ChatGPT, Gemini), not just one application's conversation history.

**Basic Memory** stores notes in Markdown and uses Claude to query them. Tulvin stores typed, schema-enforced engrams with neuroscience-grounded fields, runs real retrieval algorithms (hybrid search, decay, graph rerank), and operates across surfaces without a Claude.app dependency.

An independent head-to-head on the LongMemEval benchmark is planned.
</details>

<details>
<summary><b>What does it need?</b></summary>

Docker, or Bun ≥ 1.3 with Ollama: `bge-m3` for embeddings and `qwen3:8b` for consolidation and graph extraction (or the Claude API instead, with `ANTHROPIC_API_KEY` and `CONNECTOME_LLM_PROVIDER=claude`). Claude Code for agents, skills and the identity hook. The OAuth public listener additionally needs an HTTPS address.
</details>

<br>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/footer.png"><img src="docs/assets/footer.png" alt="Tulvin. Architecture is recollection. The seahorse is for the hippocampus, named for its shape: the brain region that encodes new episodic memories before consolidation moves them to neocortex. Apache-2.0." width="100%"></picture></p>

<p align="center"><sub><a href="./LICENSE">Apache-2.0</a> · <a href="./NOTICE">NOTICE</a> · <a href="./SECURITY.md">Security</a> · <a href="./CHANGELOG.md">Changelog</a> · <a href="./docs/configuration.md">Configuration</a></sub></p>
