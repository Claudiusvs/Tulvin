<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/hero.webp"><img src="docs/assets/hero.webp" alt="Tulvin. Architecture is recollection. A self-hosted AI operating system with a memory that works like one." width="100%"></picture>
</p>

<div align="center">

[![CI](https://img.shields.io/github/actions/workflow/status/Claudiusvs/Tulvin/ci.yml?branch=main&style=flat&labelColor=0b1626&color=55d5ec&label=CI)](https://github.com/Claudiusvs/Tulvin/actions/workflows/ci.yml)
[![Tests](https://img.shields.io/badge/tests-1607_passing-55d5ec?style=flat&labelColor=0b1626)](#engineering)
[![MCP tools](https://img.shields.io/badge/MCP_tools-73_core_%C2%B7_103_with_plugins-55d5ec?style=flat&labelColor=0b1626)](#connectome)
[![License](https://img.shields.io/badge/license-Apache_2.0-99ebff?style=flat&labelColor=0b1626)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-0b1626?style=flat&logo=typescript&logoColor=55d5ec)](https://www.typescriptlang.org/)
[![Bun](https://img.shields.io/badge/Bun-0b1626?style=flat&logo=bun&logoColor=55d5ec)](https://bun.sh)
[![MCP](https://img.shields.io/badge/Model_Context_Protocol-0b1626?style=flat&logo=modelcontextprotocol&logoColor=55d5ec)](https://modelcontextprotocol.io)
[![Built on Claude](https://img.shields.io/badge/Built_on-Claude-0b1626?style=flat&logo=anthropic&logoColor=55d5ec)](https://claude.com/claude-code)

*Your memory, architected. Recalled in full, and yours alone.*

**[What it does](#what-it-does)** · **[Architecture](#architecture)** · **[Connectome](#connectome)** · **[Memory science](#memory-science)** · **[Quickstart](#quickstart)** · **[Remote connector](#remote-connector)** · **[Agents and skills](#agents-and-skills)** · **[Security](#security)** · **[FAQ](#faq)**

</div>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/intro.png"><img src="docs/assets/intro.png" alt="Tulvin is a self-hosted AI operating system: a team of AI agents that works for you, one you talk to, one that runs scheduled tasks overnight, and specialists for research, engineering, writing and analysis. They share a long-term memory — Connectome — and a written model of who you are and what you are working toward — Soma. The memory engine, identity layer, agent roles and skills are here and runnable today." width="100%"></picture></p>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/stats.png"><img src="docs/assets/stats.png" alt="1,607 tests passing. 0 failures on every push. 73 core MCP memory tools. 10 agent roles. 6 memory types." width="100%"></picture></p>

## What it does

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/capabilities.png"><img src="docs/assets/capabilities.png" alt="What it does. Remembers like a mind: six memory types that decay, consolidate and compete during recall — not a vector store. Knows who it works for: Soma holds your mission, goals and working style in plain text, loaded at every session start. A team, not a chatbot: an orchestrator delegates to ten specialists, each with a role, a model and boundaries. Works while you sleep: the harness engine runs scheduled stations overnight, ships today. Speaks MCP: 73 core memory tools for Claude Code, Claude apps, ChatGPT, Gemini or any MCP client. Yours, end to end: self-hosted, local embeddings, your data on your server, nothing personal baked in." width="100%"></picture></p>

## Architecture

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/architecture.png"><img src="docs/assets/architecture.png" alt="One core, every surface. State, definitions and services run once on your server. Every host — coding tool, chat app, mobile, another AI — connects to the same MCP endpoint and gets the same memory and identity. Tier A (full behaviour): Claude Code, the interactive chat harness, the autonomous harness. Hooks run, agents delegate, Soma loads at session start. Tier B (knowledge and skills): Claude Desktop, iOS, Web via the OAuth connector. Plugin skills on every surface; hooks run where unified Claude is available; writes are quarantined pending review. Tier C (knowledge and remember): ChatGPT, Gemini and other MCP clients. Connect the endpoint, paste a doorbell instruction, use load_identity and remember. No hooks; memory via tools only." width="100%"></picture></p>

| Host | Skills | Hooks | Memory tools | Status |
|---|---|---|---|---|
| Claude Code | All 33 | All 6 events | 73 core + plugins | Live |
| Claude apps (Desktop / iOS / Web) | Plugin skills | With unified Claude | 73 core (writes quarantined) | Live |
| Chat harness (Discord etc.) | All 33 | Native | 73 core + plugins | Live |
| ChatGPT | Agent Plugins 1.0 | None | 73 core (Business/Enterprise/Edu, web) | Planned |
| Gemini | CLI extension | CLI only | 73 core (US, personal, web setup) | Planned |

Per-host setup guides: [Claude Code](docs/hosts/claude-code.md) · [Claude apps](docs/hosts/claude-apps.md) · [Chat harness](docs/hosts/chat-harness.md) · [ChatGPT](docs/hosts/chatgpt.md) · [Gemini](docs/hosts/gemini.md)

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/repo.png"><img src="docs/assets/repo.png" alt="In this repository. Here now: Connectome the memory engine (packages/connectome); folder ingest (connectome/ingest); plugin seams with five extension points (connectome/plugin); Soma the identity layer (packages/soma); ten agent roles and 33 skills (agents/, skills/); Cortex a Zotero library as memory (packages/cortex); Myelin for Anki spaced repetition (packages/myelin); code graph for TS/JS/Python/R (packages/connectome-code); harness engine with interval/daily/weekly stations (packages/harness); six Claude Code hooks (packages/hooks); OAuth 2.1 public listener with passkey sign-in (packages/connectome/mcp/oauth/). Next: always-on interactive harness binary; Claude plugin for one-command install; ChatGPT and Gemini agent packs; LongMemEval benchmark head-to-head." width="100%"></picture></p>

## Connectome

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/memory.png"><img src="docs/assets/memory.png" alt="Six memory types, not one vector store. Episodic: what happened, when. Episodic groups: the Conway (2005) Self-Memory System hierarchy — events nest into periods, themes and life stories. Semantic: what is true, as subject-predicate-object triples versioned in time. Working: what matters now, session-scoped. Implicit: how you like it done, promoted from semantic facts after repeated access. Prospective: what to do later, surfaced when its trigger appears." width="100%"></picture></p>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/mechanisms.png"><img src="docs/assets/mechanisms.png" alt="Mechanisms, implemented. Forgetting curves (Ebbinghaus 1885). Spaced review — SM-2, FSRS, Leitner. Retrieval-induced forgetting (Anderson, Bjork & Bjork 1994). Pattern separation: near-duplicate writes linked as new versions. Consolidation: related events grouped into lasting semantic facts overnight. Reconsolidation: revisions create linked child versions. Hebbian plasticity / LTP / LTD / STDP (Hebb 1949; Bliss & Lømo 1973; Ito 1989; Markram et al. 1997). Spreading activation and cell assemblies with daily PageRank hub detection (Lorente de Nó). Conway Self-Memory System hierarchy — four levels (Conway 2005). Bartlett schema meta-facts (Bartlett 1932). Automatization Semantic to Implicit (Schneider & Shiffrin 1977). Cognitive map with UMAP loci and place-cell analogy (O'Keefe & Nadel 1978). Community detection (Leiden/Louvain). Eligibility traces and temporal-difference feedback (Sutton & Barto 1998)." width="100%"></picture></p>

## Memory science

Connectome models memory as the brain sciences describe it — not as a lookup table or a similarity search.

### What is an engram?

Richard Semon coined *engram* in 1904: the physical trace a memory leaves in the brain. Susumu Tonegawa's lab confirmed engram cells in 2012 — specific hippocampal neurons that encode, store and reinstate an experience. Connectome stores every memory as one engram: a typed, versioned record carrying everything the brain sciences tell us an accessible memory needs.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/engram.png"><img src="docs/assets/engram.png" alt="Engram anatomy. Identity and type: id, type (episodic / episodic_group / semantic / implicit / working / prospective), content, tags, namespace. Plasticity and decay (Hebb 1949 / Ebbinghaus 1885 / Bahrick 1984): activation_strength, decay_rate, decay_floor, retrieval_count. Metamemory (Nelson & Narens 1990 / Johnson et al. 1993): content_confidence, source_confidence, feeling_of_knowing_score, uncertainty. Provenance: source_provenance (kind, ref, time, method), salience_score, emotional_valence. Spaced review: review_state, eligibility_trace. Graph and structure: parent_id, parent_group_id, locus (UMAP place field), bi-temporal fields." width="100%"></picture></p>

The engram schema lives at [`packages/connectome/schema/sqlite.sql`](packages/connectome/schema/sqlite.sql). Every field carries a citation to the neuroscience that motivated it.

### Memory's life

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/memory-lifecycle.png"><img src="docs/assets/memory-lifecycle.png" alt="Memory lifecycle. Encode: a tool call writes an engram; pattern separation links near-duplicates as new versions. Consolidate: a nightly pass groups related episodes and extracts lasting semantic facts, mirroring hippocampal-to-neocortical transfer during sleep. Retrieve: hybrid recall — keyword + vector, filtered by decay, blended with graph proximity, reranked — with Hebbian strengthening, LTP co-activation and RIF inhibition as plastic side effects. Reconsolidate: a recalled engram enters a labile window; new information writes a linked child version, never overwrites. Forget / Automatize: activation decays exponentially; a semantic fact retrieved 5+ times becomes an implicit pattern (Schneider & Shiffrin 1977)." width="100%"></picture></p>

**Encode** (`storage/index.ts`) → **Consolidate** (`transitions/consolidation.ts`) → **Retrieve** (`retrieval/engine.ts`) → **Reconsolidate** (`retrieval/reconsolidation.ts`) → **Forget / Automatize** (`transitions/automatization.ts`)

### Why the names

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/glossary.png"><img src="docs/assets/glossary.png" alt="Why the names are what they are. Connectome: the complete map of neural connections in a brain — Tulvin's memory engine stores everything you know as a graph of engrams. Engram: Semon 1904, the physical trace of a memory — the atom of memory in Connectome. Soma: the cell body, the neuron's core — your identity layer: mission, goals, working style. Cortex: the outer layer of the brain, the seat of reasoning — the academic knowledge layer, Zotero papers in the same substrate as personal notes. Myelin: the insulating sheath that speeds neural transmission — the spaced-repetition bridge to Anki, reinforcing well-used pathways. Hippocampus (the seahorse): the brain region that encodes new episodic memories, named for its shape — mirroring how Connectome encodes before consolidation." width="100%"></picture></p>

## Quickstart

**With Docker** (memory server plus local models):

```bash
git clone https://github.com/Claudiusvs/Tulvin.git && cd Tulvin
cp .env.example .env      # set CONNECTOME_MCP_TOKEN, e.g.: openssl rand -hex 32
docker compose up -d      # first run pulls bge-m3 and qwen3:8b (~6 GB)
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

Prefer to let Claude do the setup? See [docs/hosts/claude-code.md](docs/hosts/claude-code.md) for the full walkthrough, or paste into Claude Code:

```text
Clone https://github.com/Claudiusvs/Tulvin, follow its README Quickstart with Docker, and connect it to Claude Code.
```

## Remote connector

Claude Desktop, iOS and Web, ChatGPT and Gemini connect through a **public OAuth listener** — a separate port from the token-protected local server, so the static `CONNECTOME_MCP_TOKEN` is never accepted from the internet.

**What it ships:**

- **OAuth 2.1** per the [MCP authorization spec](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization): protected-resource metadata, PKCE (S256 only), Client ID Metadata Documents (2026-07-28 era) and optional Dynamic Client Registration (older era); audience-bound access tokens and rotating refresh tokens.
- **Passkey sign-in** — Face ID, Touch ID, security key. No passwords.
- **Two connector profiles:** `tulvin` (standard: `identity:read memory:read memory:write`, writes quarantined) and `tulvin-ops` (all scopes, no quarantine, off by default via `CONNECTOME_OAUTH_OPS_ENABLED`).
- **Write quarantine:** all writes from the standard connector land in a pending queue; `connectome_quarantine_*` tools let you review, promote or reject them.
- **Tool annotations:** every tool carries `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint` and, for irreversible operations, `_meta["anthropic/requiresUserInteraction"]: true`.
- **`CONNECTOME_IDENTITY_FRAMING`:** `directive` (default — "You are …, adopt its name, voice …") or `factual` (labelled-data preamble per Anthropic secure-MCP guidelines).
- **`load_identity`:** serves Soma identity and `identity://…` resources over MCP without a session-start hook.
- **`remember`:** one episodic write per call, tagged with the calling client, for surfaces where the hook does not run.
- **Audit log** and per-client rate limits (120 MCP calls / client / minute; 30 auth requests / address / minute).

**Setup:**

1. Give the server an HTTPS address. With [Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel):

   ```bash
   tailscale funnel --bg --https=443 http://127.0.0.1:8767
   ```

2. Enable in `.env` (see [docs/configuration.md](docs/configuration.md) for every setting):

   ```bash
   CONNECTOME_OAUTH_ENABLED=on
   CONNECTOME_PUBLIC_URL=https://your-host.example.com
   CONNECTOME_OAUTH_SUBJECTS=your-username:your-group-id
   CONNECTOME_OAUTH_REDIRECT_HOSTS=claude.ai,claude.com
   CONNECTOME_OAUTH_AUDIT_LOG=./data/oauth-audit.jsonl
   ```

3. Enroll a passkey in a regular browser (not the embedded pane inside a Claude app):

   ```bash
   bun packages/connectome/mcp/oauth/cli.ts enroll your-username
   ```

4. Add the connector in the Claude app: *Settings → Connectors → Add custom connector*, URL `https://your-host.example.com/mcp`.

Full setup guide: [docs/hosts/claude-apps.md](docs/hosts/claude-apps.md). For ChatGPT and Gemini: [docs/hosts/chatgpt.md](docs/hosts/chatgpt.md) · [docs/hosts/gemini.md](docs/hosts/gemini.md).

Manage access: `bun packages/connectome/mcp/oauth/cli.ts grants` · `revoke <id>` · `passkeys` · `remove-passkey <id>`.

## Optional plugins

Three plugins ship with the server. Each is off until its flag in `.env` is set to `on`; see [docs/configuration.md](docs/configuration.md) for every setting.

<details>
<summary><b>Cortex: a Zotero library as memory</b> (<code>packages/cortex</code>)</summary>

Brings a Zotero library into Connectome. Parses each paper's PDF with Docling, stores chunks as engrams under a `papers` source, and adds 17 `cortex_*` tools: search (optionally within one collection), summarize, related papers over the graph, export to Markdown or BibTeX, and Zotero collection/tag/note management. Reads either a local `zotero.sqlite` or the Zotero Web API. Set `CORTEX_ENABLED=on` and `CORTEX_INGEST=on` to run the ingest daemon. Parsing needs an optional Python environment; see [packages/cortex/README.md](./packages/cortex/README.md).
</details>

<details>
<summary><b>Myelin: spaced repetition through Anki</b> (<code>packages/myelin</code>)</summary>

Turns engrams into Anki cards and keeps review history in Connectome. Needs Anki desktop with [AnkiConnect](https://ankiweb.net/shared/info/2055492159). Set `MYELIN_ENABLED=on`. Five tools: `myelin_enrol` (make a card), `myelin_suggest` (propose cards ranked by salience and recall frequency), `myelin_promote` (keep suggestions), `myelin_sync` (copy Anki review outcomes back to engrams), `myelin_status` (deck counts, Anki reachability). Cards route to topic decks via `MYELIN_TOPIC_DECKS`, to `Connectome::Papers` for `source:papers` engrams, or `Connectome::Notes` otherwise; suggestions wait in `Connectome::Suggested`. With `MYELIN_ANKIWEB_SYNC=on`, the nightly pass syncs with AnkiWeb before and after.
</details>

<details>
<summary><b>Code graph</b> (<code>packages/connectome-code</code>)</summary>

Indexes source repositories into the same knowledge graph as your memories: files, symbols, imports and calls for TypeScript/JavaScript (cross-file resolution via ts-morph), Python, R and Quarto/R Markdown. Set `CONNECTOME_CODE_ENABLED=on` and list repos in `CONNECTOME_CODE_REPOS`. Eight tools: `code_search`, `code_neighbors` (callers/callees), `code_path` (shortest call chain), `code_explain`, `code_ingest_changed` (re-index changed files), `code_crosslink_backfill_async_{start,status,results}` (link symbols to related notes). Tools only read repositories listed in `CONNECTOME_CODE_REPOS`.
</details>

## Harness engine and hooks

**Harness engine** (`packages/harness`). The scheduler behind an always-on agent: interval, daily and weekly stations with catch-up for missed runs, failure isolation, retry with backoff, a circuit breaker, a findings store and an env loader. `bun packages/harness/examples/runner.ts` runs a memory-health station and a daily digest end to end. See [packages/harness/README.md](packages/harness/README.md).

**Hooks** (`packages/hooks`). Six Claude Code hooks: capture sessions into Connectome as episodic engrams, cap oversized tool output, warn before risky operations, and suggest relevant skills. See [packages/hooks/docs/hooks.md](packages/hooks/docs/hooks.md).

## Agents and skills

Plain markdown for Claude Code. Copy into `~/.claude/agents/` and `~/.claude/skills/` (see [Quickstart](#quickstart)). Memory-aware ones use Connectome automatically when the server is connected.

**Agent roles** (`agents/`)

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
<summary><b>Skills</b> (<code>skills/</code>) — 33 total</summary>

*Memory and knowledge*

| Skill | Use it for |
|---|---|
| `recall` | Answer from long-term memory, with a source for every claim |
| `remember` | Store a fact, event, intention or habit as the right memory type |
| `document-session` | Save a session's decisions and rationale before it is compacted |
| `context-search` | Reconstruct past work from session history and git |
| `notes` | A Zettelkasten in a folder of markdown, optionally ingested into Connectome |
| `flashcards` | Quality-scored study cards, exported for Anki or scheduled spaced review |
| `patterns` | Find similar past implementations, extract reusable patterns |

*Research and writing*

| Skill | Use it for |
|---|---|
| `research` | End-to-end research: plan, parallel search, quality gates, cited synthesis |
| `cite` | Format a reference list, or verify each source exists and supports its claim |
| `content-analysis` | Pull the ideas worth keeping out of an article, paper or transcript |
| `academic` | Systematic reviews, meta-analyses, empirical studies |
| `writing` | Full writing workflow — draft, edit, optionally peer-review |
| `revise` | Prose-improvement pass: clarity, concision, flow, strip AI-isms |
| `fabric` | Smart pattern selection for the Fabric CLI — 242+ prompts |

*Empirical research lifecycle*

| Skill | Use it for |
|---|---|
| `ideate` | Turn a research interest into a testable gap question |
| `design` | Operationalize variables, power analysis, pre-specified plan |
| `prereg` | Freeze the analysis plan into a registry-ready pre-registration |
| `analyze` | QC data, run pre-registered and exploratory analyses |
| `diagnose` | Triage a research artifact: what does it need next |
| `harden` | Defense-proof a manuscript: citation integrity, stat traps, objections |
| `manuscript-pipeline` | Orchestrate the full authoring arc |
| `study-pipeline` | Orchestrate the full empirical arc |
| `submit` | Package for a specific journal or registry |

*Analysis and thinking*

| Skill | Use it for |
|---|---|
| `thinking` | Structured modes: multiple lenses, council debate, hypothesis loop |
| `first-principles` | Separate hard constraints from assumptions, then rebuild |
| `red-team` | Steelman, counter-case and the weakness most likely to sink a plan |
| `global-economics` | Live economic indicators (US: 68 live via FRED; EU/UK stubs) |

*Engineering and security*

| Skill | Use it for |
|---|---|
| `workflow-optimizer` | Analyze workflow patterns and suggest optimizations |
| `security` | Security assessment: recon, web app testing, prompt injection |
| `scraping` | Web scraping via Firecrawl + Bright Data + Apify |
| `investigation` | OSINT and people-finding: company intel, due diligence |
| `ffuf` | Expert guidance for ffuf web fuzzing (contributed by @rez0) |

*Meta*

| Skill | Use it for |
|---|---|
| `create-skill` | Write a new skill that triggers reliably and degrades gracefully |

</details>

## Make it yours

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/make-it-yours.png"><img src="docs/assets/make-it-yours.png" alt="Make it yours. Tulvin ships with no names and no personal data. Identity: copy templates/soma/ somewhere private and write your mission, goals and working style; it never enters the repository. Team: the ten roles in agents/ are defined by function; rename them, give them a voice, change their models. Knowledge graph: register your own node and edge kinds; extraction/research-schema.ts is a worked example." width="100%"></picture></p>

## Engineering

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/engineering.png"><img src="docs/assets/engineering.png" alt="Engineering: built to run unattended. Measured: 1,607 tests, each file in its own process, about 40 seconds. Recall evaluation with Recall@K, nDCG and MRR — a retrieval change is measured, not assumed. Hardened: a plugin that throws is skipped; a per-file circuit breaker caps ingest retries; the server refuses to start without a real token and listens on localhost only; Bun is pinned with a frozen lockfile. CI: every push runs tests and builds the Docker image; annotation coverage test verifies every tool has an entry." width="100%"></picture></p>

## Security

Connectome stores whatever your agents remember. See [SECURITY.md](SECURITY.md) for the full policy. In brief:

- **Local by default.** Binds to `127.0.0.1`. No data leaves the machine; storage, embeddings and consolidation run locally. Claude API for consolidation is opt-in.
- **OAuth public listener is off by default.** Enable with `CONNECTOME_OAUTH_ENABLED=on`.
- **Write quarantine.** All writes from the standard connector are quarantined pending review. The Ops profile (no quarantine) is off by default.
- **No passwords.** Passkeys only: Face ID, Touch ID or a hardware security key.
- **No token passthrough.** The gateway proxy routes calls to upstream MCP servers using its own credentials — the caller never sees upstream tokens.
- **Tool annotations.** Irreversible tools carry `requiresUserInteraction: true`; this forces a confirmation prompt in Claude Code even in auto-approve mode.
- **SSRF protection.** The automation tools block requests to loopback, link-local and VPN addresses.

## FAQ

<details>
<summary><b>Is Connectome just a vector database?</b></summary>

No. It uses vectors (sqlite-vec) for similarity, but recall weighs memory type, decay, keyword matches and graph distance. The store changes as it is used: a recalled memory is Hebbian-strengthened; retrieving one memory weakens its close competitors (retrieval-induced forgetting); a contradicted fact is superseded when the new one is written. Slower processes — consolidation, automatization, decay — run on a schedule or on demand.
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

**mem0** is a hosted service with a client library that extracts facts using an LLM and stores them in a vector database. Tulvin is self-hosted and local-first; Connectome also models decay, plasticity, episodic groups, spaced review and the knowledge graph — not just vector similarity.

**Letta** (formerly MemGPT) is an agent framework with a paging model that swaps context in and out. Tulvin is a memory substrate, not an agent framework; it integrates with Claude Code's native agents and hooks.

**Zep** is a hosted memory service focused on conversation history and entity graphs. Tulvin is self-hosted and extends memory across all AI surfaces (Claude Code, Claude apps, ChatGPT, Gemini), not just one application's conversation history.

**Basic Memory** stores notes in Markdown and uses Claude to query them. Tulvin stores typed, schema-enforced engrams with neuroscience-grounded fields, runs real retrieval algorithms (hybrid search, decay, graph rerank), and operates across surfaces without a Claude.app dependency.

An independent head-to-head on the LongMemEval benchmark is planned.
</details>

<details>
<summary><b>What does it need?</b></summary>

Docker, or Bun ≥ 1.3 with Ollama: `bge-m3` for embeddings and `qwen3:8b` for consolidation and graph extraction (or the Claude API instead, with `ANTHROPIC_API_KEY`). Claude Code for agents, skills and the identity hook. The OAuth public listener additionally needs an HTTPS address.
</details>

<br>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/footer.png"><img src="docs/assets/footer.png" alt="Tulvin. Architecture is recollection. The seahorse is for the hippocampus, named for its shape: the brain region that encodes new episodic memories before consolidation moves them to neocortex. Apache-2.0." width="100%"></picture></p>

<p align="center"><sub><a href="./LICENSE">Apache-2.0</a> · <a href="./NOTICE">NOTICE</a> · <a href="./SECURITY.md">Security</a> · <a href="./CHANGELOG.md">Changelog</a> · <a href="./docs/configuration.md">Configuration</a></sub></p>
