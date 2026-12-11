# README Audit — feat/readme-111

Audited against the codebase, test suite output, and tool-annotations.ts on 2026-12-11.

---

## 1. Outdated facts

| Location | Current claim | Reality |
|---|---|---|
| Badges (line 8) | `tests-1426_passing` | Test sweep: **1607 pass / 1 fail** (hooks/proactive-warnings.test.ts). Badge must be updated. |
| Badges (line 9) | `MCP_tools-66_core_%C2%B7_96_with_plugins` | tool-annotations.ts lists 84 entries: **73 always-on core** (66 connectome_* + load_identity + remember + 3 quarantine + plugin_probe) + 11 gateway tools (off by default). Plugins add myelin(5) + code(8) + cortex(17) = 30, giving **103 with all plugins**. The badge is undercounting both sides. |
| Stats panel alt text (line 24) | "1,413 tests passing" | 1607 as above. |
| Intro panel alt text (line 22) | "the always-on harnesses follow" | The harness engine package (`packages/harness`) ships today; it is not "following." The always-on interactive harness is what has not shipped as a turn-key binary — the engine itself is here. |
| Capabilities panel alt text (line 28) | "Works while you sleep (coming)" | Ambiguous. The harness engine package is in the repo; the turn-key interactive harness binary is not. Should say "harness engine shipped; always-on interactive harness in progress." |
| Repo panel alt text (line 34) | "the harness engine, an autonomous scheduler … ; six Claude Code hooks" | Accurate as written, but "Next: the always-on interactive harness. Designed: a Claude Code plugin marketplace for one-command install. Planned: a reproducible head-to-head on LongMemEval" is now partially stale. The plugin marketplace was designed but its status is not reflected here. |
| Quickstart (line 59) | `bun run test` claims "1426 tests" | Should be 1607. |
| Remote connector section | References the `instructions` channel as reliable | Research confirms `instructions` is NOT injected for remote servers on claude.ai; it works on Claude Code (capped at 4,096 chars) and ChatGPT (uses first 512 chars). Section should be honest about this. |
| Remote connector section | No mention of write quarantine | The `tulvin` scope profile now quarantines all writes; Ops profile is off by default. This is undocumented. |
| Remote connector section | No mention of `CONNECTOME_IDENTITY_FRAMING` | Env var added in #111; not documented. |
| Remote connector section | No mention of dual-era MCP or SDK v2 | The spec moved to 2026-07-28; SDK v2 split into separate packages. |
| `CONNECTOME_OAUTH_SUBJECTS` example in .env.example | Contains a private group id string | This is in the existing code; a docs note should use a generic example. |

---

## 2. Missing topics

### High-priority gaps

| Topic | Why it matters |
|---|---|
| **Engram anatomy** | "engram" appears in the README but is never explained — not what the word means (Semon 1904; Tonegawa's engram cells), not what fields an engram carries. The schema (`sqlite.sql`) is rich with neuroscience citations. |
| **Memory lifecycle** | Encode → consolidate → retrieve → reconsolidate/forget cycle is not shown anywhere. File paths for each stage exist. |
| **Mechanisms panel gaps** | The mechanisms panel covers 8 mechanisms. The codebase also implements: Hebbian/LTP/LTD/STDP plasticity (`retrieval/plasticity.ts`), cell assemblies & hubs (`integration/cell_assembly.ts`), Conway Self-Memory System hierarchy (`engram/episodic_group.ts`), Bartlett schemas (`integration/schema_meta.ts`), automatization Semantic→Implicit (`transitions/automatization.ts`), cognitive map (`cognitive_map/`), community detection (`integration/community_detection.ts`), eligibility traces (`retrieval/eligibility.ts`). None are in the README. |
| **"Why the names" glossary** | The brain metaphor (Connectome, Engram, Soma, Cortex, Myelin, hippocampus) is unexplained. |
| **New architecture (#111)** | "One core, every surface" architecture with Tier A/B/C hosts is not described. |
| **Per-host setup guides** | No separate guides for Claude Code, Claude Desktop/iOS/Web, chat harness, ChatGPT, Gemini with accurate capability tables and known limits. |
| **Configuration reference** | No single place listing all env vars with defaults. |
| **Security section** | SECURITY.md exists but the README has no security summary section. |

---

## 3. Structure and navigation

- Nav bar (line 18) is flat: 8 anchors covering current sections. After this overhaul it needs new anchors for Engram, Memory Lifecycle, Architecture (hosts), Security, Configuration.
- Skills tables (lines 191–251) are very long. Collapsing into `<details>` or linking to `docs/skills.md` would shorten the page by ~50%.
- No CHANGELOG.md exists in the repo — should be created for significant milestones.
- No FAQ entry on how Tulvin compares to other memory systems (Claude memory, mem0, Letta, Zep).

---

## 4. Accessibility

All existing panels use the `<picture>` element correctly with both light and dark `srcset` variants and descriptive `alt` text. Alt text covers functionality well but some are very long (over 200 words). No `aria-*` attributes needed for image-only README, but all images should retain descriptive alts.

The `social-preview.png` has no corresponding `<picture>` element in the README (it's only used by GitHub's social preview meta tag, which is set in repo settings — fine as-is).

---

## 5. Design consistency

- All panels use the same 2024px-wide format with near-black navy background, serif headline, mono body, cyan accents. This is consistent.
- The dark/ variants need matching dimensions to light/ variants — currently same files, same dimensions.
- New panels must follow the same template to maintain series coherence.
- Font stack is not documented anywhere — the panels appear to use a serif (likely Georgia or similar system serif) for headlines and a monospace for body. For reproducibility, the render template should specify open fonts.

---

## 6. Actions taken in this PR

See the commit message for the full list. The audit findings drove all changes.
