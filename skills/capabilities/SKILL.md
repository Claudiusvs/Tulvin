---
name: capabilities
description: >-
  The lookup table other Tulvin skills use to turn a role ("the methodology
  specialist", "a citation check", "save the decision") into the agent, skill
  or tool that exists on the current surface, with a fallback when it does
  not. Read it when a skill names a role or capability, before delegating to
  an agent or calling a tool on a surface you are unsure of (claude.ai chat,
  Claude Code, the interactive harness, the autonomous harness), or when you
  are about to say a tool is unavailable. USE WHEN a Tulvin skill says
  "resolve via capabilities", or when choosing which agent should argue,
  attack or check something.
---

# capabilities

Tulvin's skills name **roles** and **capabilities**, never a particular
agent, persona or tool. This table resolves them. A user's own Round Table
or tools are added by an overlay on this skill (the `round-table` skill and
the personal-plugin build write one), so the skills themselves never change
when someone renames a seat or connects a new tool.

## How to resolve

1. Find the role or capability below.
2. Use the first entry that exists **on this surface** (see Surfaces).
3. If none exists, use the fallback, and say in one line what you used
   instead. Never pretend a tool ran.
4. A user overlay (at the end of this file, if present) wins over the
   defaults.

## Roles (who)

| Role | Does | Default agent | Fallback |
|---|---|---|---|
| orchestrator | routes work, holds the thread, decides who does what | `orchestrator` | do it inline |
| evidence | finds and weighs sources, separates known from inferred | `researcher` | `research` skill inline |
| methodology | study design, confounds, validity, preregistration | `analyst` | inline, marked "unreviewed by a methodologist" |
| statistics | models, effect sizes, power, multiple comparisons | `analyst` | inline, same mark |
| data-quality | exclusions, artefacts, preprocessing output | `analyst` | inline, same mark |
| citation-check | does each source exist, say what is claimed, still stand | `cite` skill (verify mode) | `researcher` |
| peer-review | independent verdict on finished work | `reviewer` | `stress-test` inline |
| line-editing | clarity, concision, consistency | `editor` | inline |
| drafting | voice-sensitive prose | `writer` | inline |
| integrity | own voice, originality, over-quotation | `editor` | inline |
| architecture | specification, design alternatives, risks | `architect` | inline |
| implementation | code, debugging, operations | `engineer` | inline |
| tutor | teach, quiz, check understanding | `tutor` | inline |
| communications | messages to other people, drafts only | `communications` | inline |
| background | long or overnight runs without a person | `autonomous` (Autonomous pack) | run now, in parts |
| filing | turn results into notes and links | `notes` skill | save as a draft note |

A role may resolve to several agents (a panel); `stress-test` and
`committee-review` take every entry the overlay lists.

## Capabilities (with what)

| Capability | First choice | Then | Fallback |
|---|---|---|---|
| recall | Connectome `connectome_retrieve` / `recall` skill | `vault_search` | say memory was not checked |
| save-decision | `remember` (semantic, kind decision) | `vault_write` a decision note | put it in the answer, flagged unsaved |
| reminder | Connectome prospective memory | a dated line in the answer | — |
| uncertainty | `connectome_surface_uncertainty` | recall on the topic | skip, say so |
| learned-procedure | Connectome implicit memory (`connectome_implicit_find_by_trigger`) | — | skip |
| working-set | `connectome_working_add` / workspace | a numbered list in the answer | — |
| vault | `vault_read` / `vault_write` / `vault_move` | local files under the vault path | answer only |
| findings | `findings_list` / a findings note | — | answer only |
| literature | Cortex (`cortex_search_async_start`, full text) | paper search, PubMed, bioRxiv, Consensus, Elicit, Scholar Gateway (whichever is connected) | web search, marked lower confidence |
| counter-evidence | Cortex `cortex_explore_graph` | literature, searched for the opposite claim | web search |
| citation-verification | `cite` (verify) | literature lookup of each DOI | list as unverified |
| library-docs | Context7 | official docs by web | training knowledge, marked possibly stale |
| code-graph | `code_search` / `code_neighbors` / `code_path` | Grep and Read | — |
| data | a data connector (e.g. economics, ToolUniverse) | web search for the official release | say no data was fetched |
| spaced-review | Connectome review (`connectome_review_enrol`) or Anki via Myelin | `flashcards` file export | list the cards in the answer |
| independent-voices | Agent tool, one subagent per voice | sequential voices in one answer | — |
| long-run | `alfred_start` (delegate) or `background` role | split into rounds the person can resume | — |
| quick-sanity | vibe-check | `stress-test` quick pass | — |

## Surfaces (where)

| Surface | Has | Lacks |
|---|---|---|
| claude.ai chat (web, desktop, phone) | connector tools (Connectome, vault, Cortex, proxied tools, delegate), plugin agents and skills, the user's other connectors | shell, local files, long runs in the chat itself |
| Claude Code (local or server) | everything installed: shell, files, MCP servers, Agent tool | the user's claude.ai-only connectors |
| interactive harness (e.g. chat bot on the server) | server MCPs, memory, vault | the user's claude.ai connectors |
| autonomous harness | server tools, no person | anything that needs a decision: queue it as a finding |

In chats, connector tools are often deferred: load them with ToolSearch
before concluding they are missing.

## Rules

- **Say what you substituted.** "No methodologist available; I reviewed the
  design myself" is honest; silence is not.
- **Evidence follows the profile.** Research claims need sources; engineering
  claims need a test or a doc; decisions need the person's own stated goals.
- **Nothing outward without the person.** Messages, merges, deletions and
  submissions stay drafts whatever the role.
