<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/assets/dark/hero.png">
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/hero.png">
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/hero.webp">
    <img src="docs/assets/hero.webp" alt="Tulvin. Remember what matters, everywhere. A living network, modelled on human memory." width="460">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/Claudiusvs/Tulvin/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Claudiusvs/Tulvin/ci.yml?branch=main&style=flat-square&labelColor=0d1117&color=55d5ec&label=CI"></a>
  <a href="https://github.com/Claudiusvs/Tulvin/releases"><img alt="Release" src="https://img.shields.io/github/v/release/Claudiusvs/Tulvin?style=flat-square&labelColor=0d1117&color=55d5ec"></a>
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-55d5ec?style=flat-square&labelColor=0d1117"></a>
</p>

<p align="center"><b>Every AI you use keeps its own memory. Tulvin gives them one to share.</b><br>
It gives Claude Code, the Claude apps and any MCP client one long-term memory and one picture of who you are, running on a machine you control.</p>

<p align="center"><a href="#how-it-fits-together">How it fits together</a> · <a href="#quickstart">Quickstart</a> · <a href="#the-engram">The engram</a> · <a href="docs/connectome.md">Docs</a> · <a href="https://github.com/Claudiusvs/Tulvin/releases">Releases</a></p>

## In practice

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/practice.png">
    <img src="docs/assets/practice.png" alt="An example: tell one AI, the others know. Three things you say once, on the left, run as nerve-cell traces across a gap into other AIs on the right, where they spike again. A finding told to Claude Code, 'Suppression quiets the hippocampus', lets Gemini CLI say 'Expect less hippocampal activity'. A preference told to Gemini CLI, 'Always report confidence intervals', has Claude on your phone say 'I've added the confidence intervals'. Who you are, written in Soma, 'I study memory control', has Claude Code say 'Then I'll skip the basics'." width="680">
  </picture>
</p>

<table>
<tr><td width="30%"><b>One memory, everywhere</b></td><td>Tell Claude Code something today; Claude on your phone can recall it tomorrow. Every tool reads and writes the same store.</td></tr>
<tr><td><b>Memory that behaves like memory</b></td><td>Six kinds of memory, not one vector list. What you use grows stronger, what you don't fades, and related events are consolidated overnight.</td></tr>
<tr><td><b>It knows who it works for</b></td><td>Your mission, goals and working style live in plain Markdown and load into every session, so you stop re-explaining yourself.</td></tr>
<tr><td><b>Nothing is overwritten</b></td><td>A revised memory becomes a new version; a contradicted fact is superseded, so you can ask what was believed at any date.</td></tr>
<tr><td><b>Yours, and local by default</b></td><td>Storage, embeddings and consolidation run on your machine with SQLite and Ollama. Apache-2.0.</td></tr>
</table>

## How it fits together

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/system.png">
    <img src="docs/assets/system.png" alt="One memory, every surface, drawn as a circuit. Your server sits in the middle as a chip: Connectome and Soma, memory and identity, on SQLite, Kùzu and Ollama. Live traces connect it to Claude Code, Claude desktop, Claude iOS and Claude web; ChatGPT and the Gemini app are coming. Optional add-ons below: Cortex for Zotero papers, Myelin for Anki review, Code graph for repositories, Gateway for notes, jobs and a proxy." width="680">
  </picture>
</p>

| | Today | |
|:---|:---|:---|
| **Claude Code** | All 72 memory tools, identity at session start, hooks, 11 agent roles, 31 skills | Live |
| **Claude apps** (desktop, iOS, web) | Memory and identity through the OAuth connector; skills and agents through the plugin; new memories wait for review | Live |
| **Any other MCP client**, such as Gemini CLI | The same endpoint, `load_identity` and `remember` | Works, unpackaged |
| **ChatGPT, Gemini app** | Ready-made host packs | Planned |

<details>
<summary><b>What's in the repository</b></summary>
<br>

- **Core:** [Connectome](packages/connectome), the memory engine · [Soma](packages/soma), the identity layer · Claude Code [hooks](packages/hooks/docs/hooks.md) · a station [scheduler](packages/harness) · [self-improvement loops](docs/self-improvement.md), off by default · 11 [agent roles](agents) · 31 [skills](docs/skills.md)
- **Packs:** Core plus four packs you add as needed: [Research & Academic](packs/research-academic), [Learning](packs/learning), [Engineering](packs/engineering) and [Autonomous](packs/autonomous). No pack depends on another without saying so ([how](CONTRIBUTING.md#packs)).
- **Add-ons, off by default:** [Cortex](packages/cortex/README.md) (`CORTEX_ENABLED`) brings a Zotero library into memory · Myelin (`MYELIN_ENABLED`) turns memories into Anki cards · Code graph (`CONNECTOME_CODE_ENABLED`) indexes repositories into the same graph · Gateway (`CONNECTOME_GATEWAY_*`) adds notes, findings, delegated jobs and a guarded MCP proxy
- **Next:** host packs for each platform, a public benchmark
</details>

## Quickstart

> [!NOTE]
> The first run downloads two local models, `bge-m3` and `qwen3:8b`, about 6 GB together. To skip the local language model, set `CONNECTOME_LLM_PROVIDER=claude` and `ANTHROPIC_API_KEY`.

**On Claude.ai or the Claude desktop app?** Type `/tulvin:setup` — the
interactive setup runs entirely in chat. No terminal needed for the identity
and workspace stages.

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

**Try it.** Tell Claude *"remember that suppressing a memory quiets the hippocampus, through prefrontal control"*. In a new session, ask *"what does memory suppression do to the hippocampus, and how?"*

Step-by-step guides: [Claude Code](docs/hosts/claude-code.md) · [Claude apps](docs/hosts/claude-apps.md) · [autonomous harness](docs/autonomous-harness.md) · [every setting](docs/configuration.md)

## The engram

Richard Semon named it in 1904: the physical trace an experience leaves in the brain. In 2012, Susumu Tonegawa's lab found engram cells, the neurons that hold one memory and bring it back. In Tulvin, **every memory is an engram**: one typed, versioned record that knows how strong it is, how sure it is, where it came from and what it is linked to. Recall it and it grows stronger; leave it and it fades.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dark/engram.png">
    <img src="docs/assets/engram.png" alt="Every memory is an engram, with a life of its own. One memory, 'Suppressing a memory quiets the hippocampus', as a record with all 21 of its fields, numbered and grouped, and a key that explains each on the same line. Content: the memory itself, searchable by meaning. Type: semantic, general. Strength 0.62, decay rate and floor, 4 retrievals. Certainty: confidence 0.90, source confidence 0.95, uncertainty 0.10. Importance: salience 0.70, priority normal, emotion neutral, identity relevance 0.20. Time: valid since 3 March 2026; created 3 March, last used 20 March. Origin: source Claude Code, session 41; version v2 with parent v1. Structure: 4 links, part of the episode 'the suppression study', a place on the memory map, tags. Review: due in 6 days; an eligibility trace. Below, two fates from today's strength of 0.62, which part at the first recall: recalled, it grows stronger every time; unused, it fades to its floor of 0.30." width="680">
  </picture>
</p>

Engrams come in six kinds, each with its own rules for being written, recalled and forgotten:

<table>
<tr><td width="22%"><b>Episodic</b></td><td>What happened, and when</td><td><i>"On Tuesday we piloted the Think/No-Think task in the scanner."</i></td></tr>
<tr><td><b>Semantic</b></td><td>What is true, and since when</td><td><i>"Suppressing a memory quiets the hippocampus."</i></td></tr>
<tr><td><b>Episodic groups</b></td><td>Episodes nested into events, periods and themes</td><td><i>"The memory suppression study, spring 2026."</i></td></tr>
<tr><td><b>Working</b></td><td>What matters in this session</td><td><i>The two fMRI contrasts you are comparing.</i></td></tr>
<tr><td><b>Implicit</b></td><td>How you like things done</td><td><i>"Report effect sizes with confidence intervals."</i></td></tr>
<tr><td><b>Prospective</b></td><td>What to do later, when a trigger appears</td><td><i>"When the scans are preprocessed, check them for head motion."</i></td></tr>
</table>

<details>
<summary><b>What happens to an engram</b>: twelve mechanisms, each modelled on memory research</summary>
<br>

| Mechanism | What it does | Modelled on |
|:---|:---|:---|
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

## Agents and skills

Plain Markdown for Claude Code, installed by the Quickstart. With Connectome connected, the memory-aware ones check what is already known before they start.

| Role | For |
|:---|:---|
| `orchestrator` | Holding context, delegating to the specialists, reviewing their work |
| `researcher` · `analyst` | Sourced answers; statistics and reproducible analysis |
| `architect` · `engineer` | Specifications and design; building and fixing |
| `writer` · `editor` · `reviewer` | Long-form drafts; line editing that keeps your voice; critical review |
| `communications` | Drafting messages, never sending them |
| `autonomous` | Scheduled work and a short daily brief |
| `tutor` | Teaching at your level and quizzing you, with subject specialists you choose |

**31 skills** cover memory (`recall`, `remember`, `identity-protocol`, `notes`, `flashcards`), research and writing (`research`, `cite`, `writing`, `revise`), the empirical research cycle from `ideate` to `submit`, structured reasoning (`thinking`, `stress-test`, and `committee-review` for theses), your own named team (`round-table`), separate themed [workspaces](docs/workspaces.md) (`workspace`), and handing work to the background harness and back (`handoff-to-background`, `background-report`). All of them: [docs/skills.md](docs/skills.md).

## Use it from the Claude apps

Claude on desktop, iOS and the web connects through a separate public listener: OAuth 2.1 with passkey sign-in. The local server's bearer token is never accepted from the internet.

1. **Give the server an HTTPS address**, for example `tailscale funnel --bg --https=443 http://127.0.0.1:8767`
2. **Enable it in `.env`:** `CONNECTOME_OAUTH_ENABLED=on`, `CONNECTOME_PUBLIC_URL=https://your-host.example.com`, `CONNECTOME_OAUTH_SUBJECTS=you:your-group`. With Docker, also set `CONNECTOME_PUBLIC_HOST: 0.0.0.0` and publish `127.0.0.1:8767:8767`.
3. **Enroll a passkey:** `bun packages/connectome/mcp/oauth/cli.ts enroll you`, then open the link it prints.
4. **Add the connector:** *Settings → Connectors → Add custom connector*, name `Tulvin`, URL `https://your-host.example.com/mcp`.

5. **Optional, the plugin:** add this repository as a marketplace under *Customize → Plugins → Add → Add marketplace* (`Claudiusvs/Tulvin`), turn on **Sync automatically**, and install `tulvin` (Core) plus any packs you want. Updates then arrive by themselves. Core brings its skills and agents into the apps, and a start-of-chat hook that reminds Claude to call `load_identity`. Hooks and agents run only in accounts with the unified Claude experience; elsewhere, put "call `load_identity` at the start of every chat" in your profile instructions.

Full guide: [docs/hosts/claude-apps.md](docs/hosts/claude-apps.md).

## Security

Connectome stores whatever your agents remember, so it starts closed. Full policy: [SECURITY.md](SECURITY.md).

- **Local by default.** The server binds to `127.0.0.1`; storage, embeddings and consolidation stay on your machine.
- **Passkeys, not passwords.** The public listener is opt-in and signs you in with Face ID, Touch ID or a security key.
- **A review queue for the apps.** Memories stored from the Claude apps wait in quarantine until you approve them (`connectome_quarantine_promote`).
- **One connector, admin kept local.** When the apps change a note, the earlier version is kept as a snapshot; purge, decay and other admin tools answer only on the local network, never over the internet.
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
    <img src="docs/assets/footer.png" alt="Tulvin" width="220">
  </picture>
</p>

<p align="center"><sub><a href="./LICENSE">Apache-2.0</a> · <a href="./NOTICE">NOTICE</a> · <a href="./SECURITY.md">Security</a> · <a href="./CHANGELOG.md">Changelog</a> · <a href="./docs/configuration.md">Configuration</a></sub></p>
