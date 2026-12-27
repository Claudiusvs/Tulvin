# Changelog

All notable changes to Tulvin are documented here.
Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

---

## [Unreleased]

### Changed
- **reasoning skills: one set, wired into memory, roles and tools.** `first-principles` becomes a mode of `thinking`; `red-team` is renamed `stress-test`; `content-analysis` becomes the `notes` skill's long-content workflow. `thinking` and `stress-test` gain context profiles (decision, research, engineering, learning, writing) that set who argues or attacks, what counts as evidence and where the result goes; both recall earlier decisions and refuted objections first and save decisions, untested assumptions (as reminders) and weaknesses afterwards. Council voices and attackers are roles, not stock characters. Every agent role gains a short "Reasoning skills" section, `ideate`, `diagnose`, `harden`, `manuscript-pipeline` and `flashcards` point to the new names, and the `round-table` skill writes a `capabilities` overlay that maps the roles to the user's seats.

### Added
- **skills: `capabilities`** (Core). The lookup table the other skills use to resolve a role (methodology, citation-check, peer-review…) or a capability (recall, save-decision, literature, code-graph, independent voices, long runs…) to the agent or tool that exists on the current surface (claude.ai chat, Claude Code, interactive or autonomous harness), with a stated fallback. A user's own Round Table and tools are added by a skill overlay, so the skills never change when a seat is renamed.
- **skills: `committee-review`** (Research & Academic). Reviews a thesis or manuscript like an examining committee, in rounds: a configured panel (`panel-template.yaml`) and six lenses sweep the text, findings pass a mechanical gate (quotes and numbers checked at source), a scope gate and a refuter, planted canary errors make a round void when missed, every fix gets a check that would have fired on the old text, and a ledger keeps confirmed and refuted findings so nothing is raised twice. Stops after two clean rounds, the second by the committee. `harden` offers it as Step 4.

### Removed
- **skills: `global-economics`, `workflow-optimizer` and `patterns` leave public Tulvin**, with the `detect-workflow-optimization` hook that pointed to `workflow-optimizer`. `global-economics` was an adaptation of a third-party pack whose code was never published here, so it could not run; the other two read event logs from a layout Tulvin does not have. Public Tulvin keeps only work that is its own (see CONTRIBUTING, "What belongs in Tulvin"). The `writing` skill loses its leftover references to that layout, and NOTICE its entry for the removed skill.

### Added
- **notes: AI note drafts for a Zettelkasten vault** (`packages/notes`). A SessionEnd hook queues a session (`enqueueSession`); the `note-drafts` station (`registerNoteDraftsStation`, every 15 minutes, model call injected) writes at most three one-idea fleeting drafts to `zettelkasten/_inbox/`, with tags, provenance and candidate links that each give a reason, and moves drafts left for 30 days to `4-archives/zettelkasten-inbox/`. Names in the prompt and frontmatter come from a `DraftProfile`.
- **hooks: chat parity** (`packages/hooks/chat-parity.ts`). Runs an instance's own start-of-session and per-prompt hooks for Claude app chats through `hookExtras`, records chat turns through `onChatTurn`, and finds idle chats for a harness to run session-end hooks on (`pendingChats`, `markChatDone`, `skippedForChats`). Configured by `CHAT_HOOKS_CONFIG`.

### Changed
- **hook tools: room for an instance's own hooks.** `createIdentityToolProvider` takes two new options. `hookExtras` adds an instance's start-of-session text (first prompt) or per-prompt text to `hook_context`, after the identity and before the related memories, within the character cap and `CONNECTOME_HOOK_EXTRAS_TIMEOUT_MS`. `onChatTurn` receives each prompt (from `hook_context`) and reply (from `hook_capture`), so an instance can keep the conversation and run its session-end work on it in the Claude apps. Both hook tools accept an optional `cwd`, and the plugin's hooks now pass it. A new `part` input (`core`, `extras`, default all) lets the plugin carry the extras in a second `hook_context` hook, because Claude caps each hook's text at 10,000 characters and the identity alone can fill most of one.
- **vault writes after open-web tools: staged, not blocked.** The taint a proxied `returnsTaint` tool sets was never read by the vault tools, so it guarded nothing. Now `vault_write`/`vault_move` check it (30 minutes per client and subject). With the new `CONNECTOME_VAULT_STAGING`, a tainted `vault_write` stages the write outside the vault; `promoteStaged()` in `mcp/vault-staging.ts` promotes new notes whose path is still free, has no dot folder and no hidden characters, and holds every replacement of an existing note. Moves are refused while tainted.
- **gateway proxy: a scope of its own, and real sessions.** Proxied tools (`<upstream>__<tool>`) now need the new `tools` scope, or the scope their upstream or tool names in `CONNECTOME_PROXY_CONFIG`; before, every proxied tool fell to `admin`, which the public listener never grants, so the proxy could not serve app connectors. The proxy now talks to upstreams through the SDK client, so servers that need `initialize` and a session id work, and a restarted upstream is re-opened once. Upstream content passes through as it is, tool names are made safe for Claude, the upstream's argument schema is shown in the description, and `include` / `exclude` / per-upstream `scope`, `returnsTaint` and `annotations` are new config keys.
- **connector: one connector, no write prompts.** The separate `/ops/mcp` endpoint (`CONNECTOME_OAUTH_OPS_ENABLED`, profile `tulvin-ops`) and the server-side YES prompt are removed. A new scope, `vault:write`, lets the one connector run `vault_write` and `vault_move` at once: an overwrite first copies the old version to `CONNECTOME_VAULT_SNAPSHOTS`, a move never replaces a file, a tainted session cannot write, and every write stays in the ops audit log. `admin` (purge, prune, decay, backfills, `ops_run`) is never granted over the public listener, even when listed in `CONNECTOME_OAUTH_SCOPES`. Irreversible tools keep `destructiveHint: true`, so the app's own per-tool approvals guard them.

### Fixed
- **connectome: the similarity-edge bootstrap no longer freezes the server.** It gave control back only after each chunk of 200 seeds. One seed's nearest-neighbour search scans the whole vector table, close to a second on a store of 300k+ memories, so the server answered nothing for minutes at a time: the start call itself timed out, and so did every call after it. It now also yields after any seed that ends more than 50 ms after the last yield.
- **connectome: older extraction tables gain new columns on start.** `CREATE NODE TABLE` is refused when the table exists, so a `Person` or `Method` table made before `role` or `paradigm` was added kept refusing those facts ("Cannot find property role for n"). The generated DDL now adds each missing column; existing rows are kept.
- **connectome: extracted facts and links now save when a table name is already taken.** A graph that holds an imported academic `Paper` table (keyed on `item_key`) refused every extracted Paper with "Cannot find property id". At startup `resolveEntityTables` now moves any extraction kind whose table is taken by an incompatible table to `Extracted<Kind>` (logged as `connectome.extraction_table_remapped`); the other table is not touched. Two link bugs fixed with it: edges kept the model's own node ids after the ids were canonicalized, and every edge was written between the first declared endpoint kinds only, so most links matched no node and were counted without being written. Edges now follow their nodes' canonical ids and real kinds, a link whose pair of kinds is not declared or whose endpoint is missing is reported as an error, and each rel table lists all its pairs (an older table gains the missing ones on start).

### Added
- **loops: self-improvement loops** (`packages/loops`, off until `TULVIN_LOOPS_DIR` is set) — skill-use logging, retrospectives every 15 tool calls and correction capture, from Claude Code (`session-end.ts` on `SessionEnd`) and from the Claude apps (new connector tool `hook_tool_event`, plugin `PostToolUse`/`PostToolUseFailure` hooks; `hook_context` and `hook_capture` feed corrections). The harness runs six jobs on them: skill scoring with repair proposals, mistake escalation, skill proposals from repeated tool sequences, a weekly summary through `HARNESS_LLM_COMMAND`, a mirror of Soma against observed behaviour, and a weekly report of what awaits approval. Proposals wait for the user's yes. Guide: `docs/self-improvement.md`.
- **agents: `tutor` role** (eleventh role) — assesses the learner's level with about three questions, teaches at that level, quizzes, synthesizes and consolidates into notes and flashcards; orchestrates user-chosen subject specialists. `templates/round-table/specialist.md` (domain, scope, what it does not do, trusted sources) plus two marked examples in `templates/round-table/examples/`; the `round-table` skill can add a tutor seat with specialists, written to the user's own folders.
- **harness: generic autonomous harness** — `packages/harness/serve.ts` runs starter stations from `HARNESS_*` settings: `findings-flush`, `memory-health` (now configurable, with slow and recovery findings), `inbox-poll`, `daily-brief` (`briefs/brief-YYYY-MM-DD.md`) and `weekly-report` (git activity, findings, inbox and task health). A file-based handoff inbox (`inbox.ts`, statuses `queued → in_progress → done | failed`, `cancelled`) with `inbox-cli.ts`, and two skills, `handoff-to-background` and `background-report`. Every request outcome becomes a finding. `docker-compose.yml` gains a `harness` service behind the `autonomous` profile; guide in `docs/autonomous-harness.md`. `FindingStoreHandle.write()` now returns the file name.
- **docs: README v2** — the seahorse leads: an animated hero (signals travel along its circuit lines) in light and dark, with a still for reduced motion. New figures, designed as Claude Design boards in `docs/panels/src/boards/` and exported per theme with `bun run docs:figures`: *Every memory is an engram* (one memory, its fields and its two fates) and *One memory, every surface* (the server as a chip, every host on a trace), an *In practice* example figure, a seahorse footer and a seahorse social preview (`docs/assets/social-preview.png`). Opening rewritten around the problem; feature table, an example exchange and a Soma section added; mechanisms and the names move into collapsible sections. The crystal hero is retired.
- **docs: README rebuilt for first-time readers** — outcome-first opening, Quickstart within the first screen and a half, one honest host-status table, and a core / add-ons / host-packs map. Panels redrawn in the Tulvin design system (Newsreader, IBM Plex Mono, `#00000c`) at GitHub's 1012 px column, rendered at 2×, so their text is legible on GitHub; the footer uses the seahorse mark. The memory deep-dive moved to `docs/connectome.md`; `docs/skills.md` lists every skill. Issue templates added. Every panel, the hero included, now has a light and a dark variant on a transparent background, so it sits directly on GitHub's page in either theme; the hero is rebuilt as live type beside the crystal (about 0.7 MB per theme, was 1.6 MB).
- **CITATION.cff** at repo root (generic authorship; title: "Tulvin: A Self-Hosted AI Memory System").
- **docs: README simplification pass** — ≤8 screens, 7 panels (hero + 6 PNGs), neuroscience content moved to Markdown `<details>`, `what-is-here` panel replacing `capabilities`, status labels (live / planned / off by default) on every feature claim. Removes extra panels: engram, memory-lifecycle, glossary, make-it-yours, engineering.

- **docs: README overhaul (#111 parity work)**
  - Engram anatomy section: what an engram is (Semon 1904; Tonegawa), and every field in the schema explained with its neuroscience citation.
  - Memory lifecycle section: encode → consolidate → retrieve → reconsolidate/forget with file paths.
  - Mechanisms panel expanded to 14 mechanisms: adds Hebbian/LTP/LTD/STDP plasticity, cell assemblies and hubs, Conway Self-Memory System, Bartlett schemas, automatization, cognitive map, community detection, eligibility traces.
  - "One core, every surface" architecture panel with Tier A/B/C host table.
  - "Why the names" glossary panel: Connectome, Engram, Soma, Cortex, Myelin, hippocampus.
  - Per-host setup guides in `docs/hosts/`: Claude Code, Claude apps (Desktop/iOS/Web), chat harness, ChatGPT, Gemini — with accurate capability tables and known limits.
  - `docs/configuration.md`: complete env-var reference with defaults, effects, and default-off markers.
  - Security section in README (linked to expanded SECURITY.md).
  - Doorbell instruction texts for each host.
  - FAQ entry: how Tulvin differs from Claude memory, mem0, Letta and Zep.
  - Panel HTML template (`docs/panels/src/panel-template.html`) and render script (`docs/panels/src/render.ts`) for reproducible panel generation.

### Removed
- **skills: `security`, `ffuf`, `scraping`, `investigation` and `fabric` leave public Tulvin.** They sit outside Tulvin's purpose (memory and identity on every surface); three of them (`security`, `scraping`, `investigation`) routed to about forty workflow and tool files that were never published, so they could not run; and offensive-security, people-finding and bot-evasion guidance does not belong in a general-purpose public framework. `fabric` overlapped `content-analysis` and cloned a third-party repository into the skills folder on first use. Thirty-three skills remain. Their NOTICE entries go with them.

### Changed
- Test count badge updated: **1,607** (was 1,426).
- MCP tool count badge updated: **73 core · 103 with all plugins** (was 66 · 96).
- README badge count reduced from 8 to 4 (CI, tests, MCP tools, license).
- README panel count reduced from 14 to 7 (removed engram, memory-lifecycle, glossary, stats, repo, make-it-yours, engineering panels; content kept as Markdown text).
- Remote connector section shortened; full OAuth setup detail moved to `docs/hosts/claude-apps.md`.
- Intro and capabilities panels updated: harness engine described as shipping today; "coming" language qualified; LongMemEval benchmark labelled as planned.
- Skills tables collapsed into `<details>` to shorten the main page.
- SECURITY.md expanded: write quarantine, server-side confirmation, no token passthrough, SSRF guard, memory poisoning mitigations, sandboxed delegate worker.

### Planned
- **Demo GIF** (to be recorded by the author): a 30–60 second screen capture showing recall across two sessions — tell Claude a fact in session 1, ask for it by context in session 2. Place at `docs/assets/demo.gif` and add above the Quickstart section. No synthetic GIF has been generated.

---

## Remote connector (#110)

### Added
- **OAuth 2.1 public listener** (`packages/connectome/mcp/oauth/`): separate port, never accepts the static bearer token from the internet.
- **Passkey sign-in** (WebAuthn): Face ID, Touch ID, security key. No passwords.
- **Scopes**: `identity:read`, `memory:read`, `memory:write`, `admin`. Two connector profiles: `tulvin` (standard, writes quarantined) and `tulvin-ops` (all scopes, no quarantine, off by default).
- **Write quarantine**: all writes from the standard connector land in a pending queue; `connectome_quarantine_*` tools for review and promotion.
- **Tool annotations**: every tool carries `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint`. Irreversible tools carry `_meta["anthropic/requiresUserInteraction"]: true`.
- **`load_identity` tool**: serves Soma content and identity resources over MCP without a session-start hook; supports `CONNECTOME_IDENTITY_FRAMING` (`directive` or `factual`).
- **`remember` tool**: single episodic write, tagged with the calling client, for surfaces where the session-start hook does not run.
- **Audit log**: JSON-lines file of every token issued and every tool call, configurable via `CONNECTOME_OAUTH_AUDIT_LOG`.
- **CLI for passkey management**: `enroll`, `grants`, `revoke`, `passkeys`, `remove-passkey`.
- **`plugin_probe` tool**: lets a client verify the connection and check which optional profiles are active.

---

## Memory engine v1 (initial release)

### Added
- Six memory types: episodic, episodic_group, semantic, implicit, working, prospective.
- Hybrid recall: keyword + vector + graph + decay + rerank.
- Forgetting curves (Ebbinghaus), spaced review (SM-2 / FSRS / Leitner), retrieval-induced forgetting (Anderson et al. 1994), pattern separation, consolidation, reconsolidation.
- Hebbian plasticity, LTP, LTD, STDP (retrieval/plasticity.ts).
- Cell assemblies and hub detection (integration/cell_assembly.ts).
- Conway Self-Memory System hierarchy (engram/episodic_group.ts).
- Bartlett schema-meta single-layer validation (integration/schema_meta.ts).
- Automatization Semantic → Implicit (transitions/automatization.ts).
- Cognitive map with UMAP loci and place-field analogue (cognitive_map/).
- Community detection, Leiden/Louvain (integration/community_detection.ts).
- Eligibility traces and temporal-difference feedback (retrieval/eligibility.ts).
- Cognitive map scheduler (integration/cognitive_map_scheduler.ts).
- 1,607 tests; Recall@K / nDCG / MRR evaluation suite.
- Docker image, Bun 1.3 source build, `bun run test` target.
- Plugins: Cortex (Zotero), Myelin (Anki), code graph (TS/JS/Python/R).
- Harness engine: interval, daily, weekly stations with catch-up, retry, circuit breaker.
- Six Claude Code hooks: session capture, tool-output cap, risk warnings, skill suggestions.
- Ten agent roles, 33 skills.
- Soma identity templates.
