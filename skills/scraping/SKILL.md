---
name: scraping
description: Web scraping via progressive escalation (Firecrawl default + Bright Data proxy fallback) and social media platform actors (Apify; Reddit added). USE WHEN scraping, Bright Data, proxy, crawl, scrape URL, Firecrawl, Twitter scraping, Instagram scraping, LinkedIn scraping, TikTok scraping, YouTube scraping, Facebook scraping, Google Maps, Amazon scraping, Reddit scraping, Apify, bot detection, CAPTCHA, spider, four tier scrape, site blocking.
---

# scraping

Tulvin-native consolidated scraping orchestrator — ported from PAI
Scraping Pack 2026-05-24 (#036, under #028 Phase 2).

## Workflow Routing

| Request Pattern | Route To |
|---|---|
| Firecrawl, scrape URL (default), structured extraction, monitor | (TODO — Firecrawl MCP provider; see ops/providers.md) |
| Bright Data, proxy, crawl, progressive scraping, Chrome headers (escalation) | `BrightData/SKILL.md` |
| Twitter, Instagram, LinkedIn, TikTok, YouTube, Facebook, Google Maps, Amazon, Reddit scraping, Apify | `Apify/SKILL.md` |

## Provenance

Sourced from `PAI-fork/Packs/Scraping/src/` (Daniel Miessler).
Tulvin-adapted: lowercase-kebab name; trigger phrases expanded
(Firecrawl + Reddit added per #028 design.md "Scraping
consolidation"); deprecated SKILLCUSTOMIZATIONS refs stripped.

## Phase 2 follow-up work (not in this commit)

Per #028 design.md "Scraping consolidation" section, the full
consolidated orchestrator pattern requires:

1. **Firecrawl MCP as default backend** — folded in via
   `ops/providers.md`; the orchestrator dispatches to Firecrawl
   first for general structured extraction.
2. **Reddit added to Apify actor list** — per the new addition
   ratified 2026-05-23. The Apify sub-skill needs an
   `apify-reddit-actor.md` workflow added.
3. **CLI-first browser tier folded in** (from Utilities/Browser
   cherry-pick per #028 Phase 2): `playwright-cli` → `bunx
   playwright` → `BrowserAgent` → headed Chrome decision tree.

These follow-ups extend the consolidation; the symlink swap below
delivers the minimum-viable port (Tulvin owns the orchestrator).

## Cross-PAI doc references in sub-skills (soft, won't break runtime)

Some sub-skill SKILL.mds reference `~/.claude/PAI/CONSTITUTION.md`,
`~/.claude/PAI/DOCUMENTATION/FileBasedMCPs.md`,
`~/.claude/PAI/SkillSystem.md`, and `~/.claude/skills/social/` —
all of which don't exist locally per the dep audit (PR #15).
These are doc pointers, not runtime calls; address during the
Phase 7 docs refresh sweep by either pruning or repointing at
Tulvin equivalents.
