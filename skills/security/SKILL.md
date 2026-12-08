---
name: security
description: Security assessment and intelligence — network reconnaissance, web app security testing, prompt injection testing, security news monitoring, and annual report analysis. USE WHEN recon, reconnaissance, port scan, subdomain, DNS, WHOIS, ASN, netblock, CIDR, mass scan, path discovery, endpoint discovery, corporate structure, bounty programs, IP recon, domain recon, passive recon, web assessment, OWASP, pentest, threat model, vulnerability analysis, ffuf, Playwright, Gemini analysis, prompt injection, jailbreak, LLM security, guardrail bypass, direct injection, indirect injection, multi-stage attack, security news, sec updates, breaches, tldrsec, security research, annual reports, threat landscape, security trends, vendor reports, fetch report, list sources.
---

# security

Tulvin-native security assessment skill — ported from PAI Security
Pack 2026-05-24 (#038 minimum-viable, under #028 Phase 2). Sub-skills:
AnnualReports, PromptInjection, Recon, SECUpdates, WebAssessment.

## Status

**Minimum-viable port done.** Full tree copy + symlink swap. The
6.1 MB pack is the second-largest after Media; preserved as-is.

## Provenance + cleanup follow-ups

Sourced from `PAI-fork/Packs/Security/src/` (Daniel Miessler).
Tulvin-adapted: lowercase-kebab top-level skill name.

**Important follow-up work (deferred):**

1. **WebAssessment/Workflows/ nest unwind** — this subdir in the
   PAI source contains Tulvin-authored skills (openspec,
   research, agent-observability, development-pipeline,
   algorithm, etc.) that historically got placed inside the PAI
   pack structure. The Tulvin-side copy now duplicates them
   here at `tulvin/skills/security/WebAssessment/Workflows/<tulvin-skill>/`.
   Each duplicate should be deleted in a follow-up; the real
   skill lives at `tulvin/skills/<name>/`.
2. **`~/.claude/skills/algorithm` symlink still points into PAI
   fork** at `PAI-fork/Packs/Security/src/WebAssessment/Workflows/algorithm`.
   This stays pointing at PAI until algorithm is extracted to
   `tulvin/skills/algorithm/` (separate work; #028 Phase 7).
3. **SKILLCUSTOMIZATIONS/Security overlay** (the one nested
   FfufGuide.md) — port into the relevant sub-skill at execution
   time; not done in this commit.
4. **Recon, PromptInjection, WebAssessment** are the highest-value
   sub-skills per Phase 0 audit (3 invocations in last 7d).
   AnnualReports + SECUpdates are lower-value; could be DELETEd
   if the user confirms no use.

## Workflow Routing

| Request Pattern | Route To |
|---|---|
| Recon, reconnaissance, port scan, subdomain, DNS, WHOIS, ASN | `Recon/SKILL.md` |
| Web assessment, OWASP, pentest, ffuf, app security, threat modeling | `WebAssessment/SKILL.md` |
| Prompt injection, jailbreak, LLM security, guardrail bypass | `PromptInjection/SKILL.md` |
| Security news, sec updates, breaches, tldrsec, security research | `SECUpdates/SKILL.md` |
| Annual reports, security trends, threat landscape, vendor reports | `AnnualReports/SKILL.md` |
