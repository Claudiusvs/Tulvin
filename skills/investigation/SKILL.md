---
name: investigation
description: OSINT and people-finding — structured investigations, company intel, due diligence, and ethical people search across public records and social media. USE WHEN OSINT, due diligence, company intel, background check, find person, locate, people search, reconnect, public records, reverse lookup, social media search, verify identity, domain lookup, entity lookup, organization lookup, company lookup, threat intel.
---

# investigation

Tulvin-native OSINT + investigation skill — ported from PAI
Investigation Pack 2026-05-24 (#035, under #028 Phase 2).

Sub-skills preserved: OSINT, PrivateInvestigator.

## Provenance

Sourced from `PAI-fork/Packs/Investigation/src/` (Daniel Miessler).
Tulvin-adapted: lowercase-kebab top-level name; sub-skill dirs
preserved in source PascalCase (per CreateSkill flat-structure
discipline — sub-skills as Workflows-like organization).

One soft cross-skill reference exists in
`OSINT/EntityTools.md` to `~/.claude/skills/Utilities/Parser/Workflows/ExtractBrowserExtension.md`.
That's a doc pointer (not a runtime call); leaves Utilities pack
unchanged. Will be re-pathed when Utilities is converted to its
per-sub-skill Tulvin form (Phase 2 Pack 1 work).

## Workflow Routing

| Request Pattern | Route To |
|---|---|
| OSINT, due diligence, company intel, background check, entity intel, threat intel | `OSINT/SKILL.md` |
| Find person, locate, people search, reconnect, public records, reverse lookup | `PrivateInvestigator/SKILL.md` |
