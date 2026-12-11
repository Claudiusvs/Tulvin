<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/assets/dark/hero.png">
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/hero.png">
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/hero.webp">
    <img src="docs/assets/hero.webp" alt="Tulvin. Architecture is recollection. One memory and one identity, shared by every AI you use." width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/Claudiusvs/Tulvin/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Claudiusvs/Tulvin/ci.yml?branch=main&style=flat-square&labelColor=0d1117&color=55d5ec&label=CI"></a>
  <a href="https://github.com/Claudiusvs/Tulvin/releases"><img alt="Release" src="https://img.shields.io/github/v/release/Claudiusvs/Tulvin?style=flat-square&labelColor=0d1117&color=55d5ec"></a>
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-55d5ec?style=flat-square&labelColor=0d1117"></a>
</p>

<p align="center"><b>Every new chat starts from zero. Tulvin ends that.</b><br>
It gives Claude Code, the Claude apps and any MCP client one long-term memory and one picture of who you are, running on a machine you control.</p>

<p align="center"><a href="#quickstart">Quickstart</a> · <a href="#the-engram">The engram</a> · <a href="#how-it-fits-together">How it fits together</a> · <a href="docs/connectome.md">Docs</a> · <a href="https://github.com/Claudiusvs/Tulvin/releases">Releases</a></p>

<br>

<table>
<tr><td width="30%"><b>One memory, everywhere</b></td><td>Tell Claude Code something today; Claude on your phone can recall it tomorrow. Every tool reads and writes the same store.</td></tr>
<tr><td><b>Memory that behaves like memory</b></td><td>Six kinds of memory, not one vector list. What you use grows stronger, what you don't fades, and related events are consolidated overnight.</td></tr>
<tr><td><b>It knows who it works for</b></td><td>Your mission, goals and working style live in plain Markdown and load into every session, so you stop re-explaining yourself.</td></tr>
<tr><td><b>Nothing is overwritten</b></td><td>A revised memory becomes a new version; a contradicted fact is superseded, so you can ask what was believed at any date.</td></tr>
<tr><td><b>Yours, and local by default</b></td><td>Storage, embeddings and consolidation run on your machine with SQLite and Ollama. Apache-2.0.</td></tr>
</table>

## In practice

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/practice.png">
    <img src="docs/assets/practice.png" alt="An example, two days and two devices apart. In Claude Code on Tuesday: 'remember that billing moved to Postgres, because we need transactions', answered with 'remembered, engram 7f3a9c2e'. The memory goes to Connectome on your server. In Claude on iPhone on Wednesday: 'what database does billing use, and why?', answered with 'Postgres. You moved it on Tuesday because billing needs transactions.'" width="100%">
  </picture>
</p>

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

set -a; . ./.env; set +a
claude mcp add --transport http --scope user connectome http://127.0.0.1:8766/mcp \
  --header "Authorization: Bearer $CONNECTOME_MCP_TOKEN"
mkdir -p ~/.claude/agents ~/.claude/skills
cp agents/*.md ~/.claude/agents/ && cp -R skills/* ~/.claude/skills/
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

**Try it.** Tell Claude *"remember that we chose Postgres for billing because we need transactions"*. In a new session, ask *"which database did we pick for billing, and why?"*

Step-by-step guides: [Claude Code](docs/hosts/claude-code.md) · [Claude apps](docs/hosts/claude-apps.md) · [every setting](docs/configuration.md)

## The engram

Richard Semon named it in 1904: the physical trace an experience leaves in the brain. In 2012, Susumu Tonegawa's lab found engram cells, the neurons that hold one memory and bring it back. In Tulvin, **every memory is an engram**: one typed, versioned record that knows how strong it is, how sure it is, where it came from and what it is linked to. Recall it and it grows stronger; leave it and it fades.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/engram.png">
    <img src="docs/assets/engram.png" alt="FIG 01, every memory is an engram. One memory, 'Billing runs on Postgres, because it needs transactions', shown as a card with its fields, each labelled. Type: semantic, one of six kinds of memory. Version: v2; edits add versions and v1 stays. Strength 0.82: grows with use (Hebb, 1949). Confidence 0.90: how sure it is. Valid since 9 March 2026: superseded, never deleted. Source: Claude Code, session 41. Links: 4 engrams, wired to related memories. Review: in 6 days, before it fades." width="100%">
  </picture>
</p>

Engrams come in six kinds, each with its own rules for being written, recalled and forgotten:

<table>
<tr><td width="22%"><b>Episodic</b></td><td>What happened, and when</td><td><i>"On Tuesday we migrated billing to Postgres."</i></td></tr>
<tr><td><b>Semantic</b></td><td>What is true, and since when</td><td><i>"Billing uses Postgres."</i></td></tr>
<tr><td><b>Episodic groups</b></td><td>Episodes nested into events, periods and themes</td><td><i>"The billing rewrite, spring 2026."</i></td></tr>
<tr><td><b>Working</b></td><td>What matters in this session</td><td><i>The three files you are editing.</i></td></tr>
<tr><td><b>Implicit</b></td><td>How you like things done</td><td><i>"Use British spelling in reports."</i></td></tr>
<tr><td><b>Prospective</b></td><td>What to do later, when a trigger appears</td><td><i>"When the audit lands, update the risk register."</i></td></tr>
</table>

And each one changes with use:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/engram-life.png">
    <img src="docs/assets/engram-life.png" alt="FIG 02, each engram has a life of its own. The same memory over three weeks, its strength on a timeline: written on 3 March as v1 at strength 0.40; recalled on 5 March, 0.58; revised on 9 March to v2, with v1 kept; recalled on 14 March, 0.74; reviewed on 20 March, 0.82. Between events the strength slowly decays. A dashed line shows the other fate: never recalled again, it fades below the recall threshold." width="100%">
  </picture>
</p>

<details>
<summary><b>What happens to an engram</b>: twelve mechanisms, each modelled on memory research</summary>
<br>

| Mechanism | What it does | Modelled on |
|---|---|---|
| Forgetting curves | Unused memories fade at a rate set per type; well-learned ones level off | Ebbinghaus 1885 |
| Spaced review | Memories worth keeping come back at growing intervals (SM-2, FSRS or Leitner) | Ebbinghaus |
| Strengthening with use | Memories recalled together grow linked; unhelpful links weaken | Hebb 1949; LTP/LTD |
| Retrieval-induced forgetting | Recalling one memory slightly weakens its close competitors | Anderson, Bjork & Bjork 1994 |
| Pattern separation | A near-duplicate becomes a new version, not a competitor | Hippocampal dentate gyrus |
| Consolidation | Overnight, related episodes are distilled into lasting facts | McClelland et al. 1995 |
| Reconsolidation | A recalled memory can be revised; the original is kept | Nader et al. 2000 |
| Facts with a timeline | A contradicted fact is superseded, so you can ask what was true at a date | Bi-temporal data |
| Hybrid recall | Keyword and vector search, widened through the graph, weighed by recency and strength | — |
| Spreading activation | Recall spreads to neighbouring memories; a daily pass marks the hubs | Hebb 1949; Lorente de Nó |
| A life-story hierarchy | Episodes nest into events, periods and themes | Conway 2005 |
| Habits from repetition | A fact used often in the same situation becomes a standing preference | Schneider & Shiffrin 1977 |

These are engineering analogies, not claims that the software reproduces the brain. Every field, stage and source file: **[docs/connectome.md](docs/connectome.md)**.
</details>

## How it fits together

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/system.png">
    <img src="docs/assets/system.png" alt="FIG 03, one memory, every surface, drawn as a circuit. Your server sits in the middle as a chip: Connectome and Soma, memory and identity, on SQLite, Kùzu and Ollama. Live traces connect it to Claude Code, Claude desktop, Claude iOS and Claude web; ChatGPT and Gemini are coming. Optional add-ons below: Cortex for Zotero papers, Myelin for Anki review, Code graph for repositories, Gateway for notes, jobs and a proxy." width="100%">
  </picture>
</p>

| | Today | |
|---|---|---|
| **Claude Code** | All 72 memory tools, identity at session start, hooks, 10 agent roles, 33 skills | Live |
| **Claude apps** (desktop, iOS, web) | Memory and identity through the OAuth connector; new memories wait for review | Live |
| **Any other MCP client** | The same endpoint, `load_identity` and `remember` | Works, unpackaged |
| **ChatGPT, Gemini** | Ready-made host packs | Planned |

<details>
<summary><b>What's in the repository</b></summary>
<br>

- **Core:** [Connectome](packages/connectome), the memory engine · [Soma](packages/soma), the identity layer · Claude Code [hooks](packages/hooks/docs/hooks.md) · a station [scheduler](packages/harness) · 10 [agent roles](agents) · 33 [skills](docs/skills.md)
- **Add-ons, off by default:** [Cortex](packages/cortex/README.md) (`CORTEX_ENABLED`) brings a Zotero library into memory · Myelin (`MYELIN_ENABLED`) turns memories into Anki cards · Code graph (`CONNECTOME_CODE_ENABLED`) indexes repositories into the same graph · Gateway (`CONNECTOME_GATEWAY_*`) adds notes, findings, delegated jobs and a guarded MCP proxy
- **Next:** host packs for each platform, a public benchmark
</details>

## Your identity: Soma

Soma is a folder of short Markdown files (mission, goals, beliefs, strategies, the story you are in) that every session loads first. Claude Code reads it through a session-start hook; the Claude apps and other clients call `load_identity`.

```bash
mkdir -p ~/.tulvin/soma && cp templates/soma/{MISSION,GOALS,BELIEFS,STRATEGIES,NARRATIVES}.md ~/.tulvin/soma/
```

Then add the hook to `~/.claude/settings.json`:

```json
{ "hooks": { "SessionStart": [ { "hooks": [ { "type": "command",
  "command": "bun /path/to/Tulvin/packages/soma/session-start.ts" } ] } ] } }
```

## Use it from the Claude apps

Claude on desktop, iOS and the web connects through a separate public listener: OAuth 2.1 with passkey sign-in. The local server's bearer token is never accepted from the internet.

1. **Give the server an HTTPS address**, for example `tailscale funnel --bg --https=443 http://127.0.0.1:8767`
2. **Enable it in `.env`:** `CONNECTOME_OAUTH_ENABLED=on`, `CONNECTOME_PUBLIC_URL=https://your-host.example.com`, `CONNECTOME_OAUTH_SUBJECTS=you:your-group`. With Docker, also set `CONNECTOME_PUBLIC_HOST: 0.0.0.0` and publish `127.0.0.1:8767:8767`.
3. **Enroll a passkey:** `bun packages/connectome/mcp/oauth/cli.ts enroll you`, then open the link it prints.
4. **Add the connector:** *Settings → Connectors → Add custom connector*, URL `https://your-host.example.com/mcp`.

The apps don't run hooks, so ask Claude to call `load_identity` at the start of a chat, or put that in your profile instructions. Full guide: [docs/hosts/claude-apps.md](docs/hosts/claude-apps.md).

## Agents and skills

Plain Markdown for Claude Code, installed by the Quickstart. With Connectome connected, the memory-aware ones check what is already known before they start.

| Role | For |
|---|---|
| `orchestrator` | Holding context, delegating to the specialists, reviewing their work |
| `researcher` · `analyst` | Sourced answers; statistics and reproducible analysis |
| `architect` · `engineer` | Specifications and design; building and fixing |
| `writer` · `editor` · `reviewer` | Long-form drafts; line editing that keeps your voice; critical review |
| `communications` | Drafting messages, never sending them |
| `autonomous` | Scheduled work and a short daily brief |

**33 skills** cover memory (`recall`, `remember`, `notes`, `flashcards`), research and writing (`research`, `cite`, `writing`, `revise`), the empirical research cycle from `ideate` to `submit`, structured thinking (`first-principles`, `red-team`) and security work. All of them: [docs/skills.md](docs/skills.md).

## Security

Connectome stores whatever your agents remember, so it starts closed. Full policy: [SECURITY.md](SECURITY.md).

- **Local by default.** The server binds to `127.0.0.1`; storage, embeddings and consolidation stay on your machine.
- **Passkeys, not passwords.** The public listener is opt-in and signs you in with Face ID, Touch ID or a security key.
- **A review queue for the apps.** Memories stored from the Claude apps wait in quarantine until you approve them (`connectome_quarantine_promote`).
- **Two connector profiles.** The standard one cannot reach the operations tools; the Ops profile stays off unless you turn it on.
- **A guarded proxy.** When the gateway proxies other MCP servers, it uses its own credentials and refuses private and loopback addresses.

## FAQ

<details>
<summary><b>Is Connectome just a vector database?</b></summary>
<br>
No. It uses vectors (<code>sqlite-vec</code>) for similarity, but recall also weighs memory type, keywords, recency, strength and distance in the knowledge graph. And the store changes as it is used: recalled memories strengthen, close competitors weaken slightly, and a contradicted fact is superseded rather than deleted.
</details>

<details>
<summary><b>Does my data leave my machine?</b></summary>
<br>
Not by default. Storage, embeddings and consolidation run locally. Using the Claude API for consolidation is opt-in. The agents themselves run on Claude, so what you say to them goes to Anthropic, as in any Claude session.
</details>

<details>
<summary><b>Can I use only the memory engine?</b></summary>
<br>
Yes. Connectome is a standalone MCP server that any MCP client can use. Agents, skills, identity and add-ons are all optional.
</details>

<details>
<summary><b>How does it compare with other memory tools?</b></summary>
<br>
Tulvin's choices: self-hosted and local-first; typed memories with provenance, versions, decay and a knowledge graph, not a flat list of facts; one store shared across hosts; and an identity layer beside the memory. There is <b>no public benchmark yet</b>, so we make no accuracy claims against other systems. A LongMemEval run with a committed, reproducible harness is planned.
</details>

<details>
<summary><b>Why the names?</b></summary>
<br>
A <b>connectome</b> is the full map of a brain's connections; an <b>engram</b>, the trace of one memory; the <b>soma</b>, a neuron's cell body; the <b>cortex</b>, the seat of reasoning; <b>myelin</b>, the sheath that speeds well-used pathways. The seahorse is the <b>hippocampus</b>, named for its shape: the region that encodes new memories.
</details>

<details>
<summary><b>What does it need?</b></summary>
<br>
Docker, or Bun ≥ 1.3 with Ollama. Claude Code for the agents, skills and hooks. An HTTPS address if you want the Claude apps to connect.
</details>

## Contributing and citing

Issues and pull requests are welcome; start with [CONTRIBUTING.md](CONTRIBUTING.md). Changes are in the [CHANGELOG](CHANGELOG.md). If Tulvin helps your research, please cite it with [CITATION.cff](CITATION.cff).

<br>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/footer.png">
    <img src="docs/assets/footer.png" alt="Tulvin. Architecture is recollection." width="100%">
  </picture>
</p>

<p align="center"><sub><a href="./LICENSE">Apache-2.0</a> · <a href="./NOTICE">NOTICE</a> · <a href="./SECURITY.md">Security</a> · <a href="./CHANGELOG.md">Changelog</a> · <a href="./docs/configuration.md">Configuration</a></sub></p>
