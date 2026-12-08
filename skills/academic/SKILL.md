---
name: academic
description: Automated academic research workflow orchestration. Integrates with the research skill for literature discovery, then sequences methodologist, validator, analyst, and author agents based on research type. USE WHEN user requests systematic reviews, empirical studies, meta-analyses, or complete research workflows.
---

# Academic Skill (v1.0.0)

> **Routing note (2026-06-10 audit):** the `hooks/detect-academic-request.ts`
> auto-routing hook that earlier drafts of this file described was **never
> implemented**. Routing to this skill is **description-based** — Claude matches
> academic-research requests against this skill's `description` and invokes it.
> There is no hook, no confidence scoring, and no "32 test cases" of detection
> logic. Wherever this file mentions a "hook", a "confidence threshold", or
> "auto-routing", read it as Claude's own description-based judgement.

Automate complete academic research workflows by orchestrating multiple specialized agents in optimal sequence for systematic reviews, empirical studies, meta-analyses, and literature syntheses.

## 🚀 Quick Start

**New to the academic skill?** Get started in 3 steps:

### 1. Choose Your Research Type

| Research Type | Best For | Time Est. | Key Output |
|---------------|----------|-----------|------------|
| **Systematic Review** | Comprehensive literature synthesis | 8-15 hrs | PRISMA-compliant review |
| **Meta-Analysis** | Quantitative effect size pooling | 18-27 hrs | Forest plots + heterogeneity |
| **Empirical Study** | Original data analysis | 10-15 hrs | Complete research paper |
| **Literature Synthesis** | Narrative/theoretical review | 4-7 hrs | Thematic analysis |

**First-time recommendation:** Start with **Literature Synthesis** (simplest, 4-7 hours)

### 2. Verify Prerequisites

```bash
# Quick infrastructure check
claude mcp list | grep -E "connectome|obsidian"

# Expected:
# ✅ connectome - Connected (Connectome MCP — hosts cortex_* tools for literature)
# ✅ obsidian - Connected (optional)
```

**Critical requirements:**
- ✅ cortex (Connectome MCP) library populated (for literature discovery)
- 🔶 Obsidian MCP connected (OPTIONAL - document storage)

**If checks fail:** See [MCP Server Requirements](#-mcp-server-requirements) below

### 3. Auto-Invoke or Manual Start

**Option A: Description-based invoke (Recommended)**
- Say: **"Conduct a systematic review on [topic]"**
- Claude matches the request against this skill's description and invokes it
- See [Common Usecases](#common-usecases-that-trigger-this-skill) for more trigger phrases

**Option B: Manual invoke**
```
Skill: academic
```
Then select workflow when prompted.

**Next steps:** See specific workflow file for step-by-step procedures:
- `workflows/systematic-review.md` - PRISMA reviews
- `workflows/empirical-study.md` - Original research
- `workflows/meta-analysis.md` - Quantitative synthesis
- `workflows/literature-synthesis.md` - Narrative reviews

**Comprehensive reference:** `README.md` (5,700-line complete guide)

## 📚 APA Citations (MANDATORY FOR ALL WORKFLOWS)

**Every academic workflow MUST use APA 7th edition citations.**

Load at start of ANY academic workflow:

`read ${PAI_DIR}/skills/cite/SKILL.md`

**Hard requirement:** No academic output without proper citations.

**Workflows affected:**
- `systematic-review.md` → Citations in every section
- `empirical-study.md` → Introduction and Discussion citations
- `meta-analysis.md` → All included studies cited
- `literature-synthesis.md` → Every source cited

**Integration checkpoints:**
1. **During writing:** Apply citations as you write
2. **Before completion:** Generate complete References section
3. **Final check:** Validate APA compliance

**See:** `${PAI_DIR}/skills/cite/SKILL.md` for complete citation standards

## 📐 Section-by-Section Processing (MANDATORY FOR ALL WRITING PHASES)

**All manuscript writing in the academic skill processes one section/chapter at a time.**

**Load complete protocol:**
`read ${PAI_DIR}/context/behavioral/working-guidelines.md` (Section-by-Section Processing Protocol)

**Load writing-specific implementation:**
`read ${PAI_DIR}/context/behavioral/scholarly-writing-style.md` (Section VII)

**Hard requirement**: This is NON-NEGOTIABLE for all writing phases within academic workflows.

### When Section-by-Section Processing Applies

**Writing Phases (author invocation):**
- Systematic review manuscript writing (Phase 4)
- Empirical study manuscript writing (Phase 4)
- Meta-analysis manuscript writing (Phase 4)
- Literature synthesis manuscript writing (Phase 4)

**Standard Sequence by Research Type:**

**Systematic Reviews (IMRAD + PRISMA):**
```
Sequence: Introduction → Methods → Results → Discussion → Conclusion
Process one section at a time in this order.
Wait for user approval between sections.
```

**Empirical Studies (IMRAD + Reporting Guideline):**
```
Sequence: Introduction → Methods → Results → Discussion → Conclusion
Process one section at a time.
Maintain voice consistency across sections.
```

**Meta-Analyses (IMRAD + PRISMA-MA):**
```
Sequence: Introduction → Methods → Results (with forest plots) → Discussion → Conclusion
Process one section at a time.
Ensure statistical reporting consistency.
```

**Literature Syntheses (Thematic Structure):**
```
Sequence: Introduction → Theme 1 → Theme 2 → ... → Theme N → Conclusion
Process one section at a time.
Maintain theoretical consistency.
```

### Per-Section Deliverables (Academic Writing)

**For each section, provide:**
- Clean drafted section (final version ready for review)
- Section-specific statistics (word count, citations count)
- APA 7th edition compliance check for THIS section only
- Scholarly style validation for THIS section only
- Voice consistency notes (how this section maintains authorial voice)
- Cross-reference notes (dependencies on other sections, if any)
- Next section preview ("Ready to proceed to [Next Section]?")

### Integration with Academic Workflows

**All four workflows follow section-by-section protocol during Phase 4 (manuscript writing):**

- `systematic-review.md` → Phase 4 processes IMRAD sections sequentially
- `empirical-study.md` → Phase 4 processes IMRAD sections sequentially
- `meta-analysis.md` → Phase 4 processes IMRAD sections sequentially
- `literature-synthesis.md` → Phase 4 processes thematic sections sequentially

**Critical:** Even when the academic skill orchestrates multiple agents (research → methodology → analysis → **writing**), the **writing phase** ALWAYS processes one section at a time.

### Voice Consistency Across Academic Sections

**Before starting new section:**
- Review previously written sections
- Note characteristic scholarly vocabulary
- Identify recurring sentence structures (complexity patterns)
- Verify academic tone and confidence level

**During section writing:**
- Match vocabulary sophistication from previous sections
- Replicate sentence complexity patterns
- Use same disciplinary terminology
- Maintain same depth of nuance and explanation

**After completing section:**
- Cross-check terminology consistency (especially technical terms)
- Verify transitions align with overall argument flow
- Ensure scholarly voice feels unified when reading sequentially
- Validate APA citations and Elements of Style applied uniformly

**See:** `${PAI_DIR}/context/behavioral/working-guidelines.md` (Section-by-Section Processing Protocol) for complete behavioral guidance

**See:** `${PAI_DIR}/context/behavioral/scholarly-writing-style.md` (Section VII) for voice consistency procedures

## 🔌 MCP Server Requirements

Inter-agent context sharing runs through the **vault** — each workflow
writes intermediate outputs to a shared project folder
(`3-resources/research-{timestamp}/`) that the next agent reads.

**RECOMMENDED (workflow degrades without these):**

1. **cortex (Connectome MCP)** — Local Zotero library via cortex_search_async_* (preferred)
   - **Purpose**: Search and retrieve papers from local library (7,390+ papers)
   - **Used by**: systematic-review, meta-analysis, literature-synthesis (NOT empirical-study)
   - **Enables**: PRIMARY literature source (always check local library first)
   - **Fallback**: Semantic Scholar via ToolUniverse MCP if cortex unavailable
   - **Validation**: Workflows check connectivity before literature search

**OPTIONAL (graceful degradation if unavailable):**

2. **Obsidian MCP** - Literature notes and manuscript organization
   - **Purpose**: Store documents in Obsidian vault (research-brain)
   - **Used by**: All workflows (via notes integration)
   - **Enables**: Permanent note creation, semantic search integration
   - **Fallback**: Store documents locally in project folder if unavailable
   - **Alternative**: Manual transfer to Obsidian vault later

**Quick MCP Status Check:**

```bash
# Verify MCP servers
claude mcp list | grep -E "connectome|obsidian"

# Expected output:
# ✅ connectome - Connected (Connectome MCP — hosts cortex_* tools)
# ✅ obsidian - Connected (optional)
```

**If MCP servers unavailable:**
1. connectome missing → **DEGRADED** - Will use Semantic Scholar (slower, less relevant)
2. Obsidian missing → **OK** - Store documents locally instead

**See:** `workflows/mcp-validation.md` for complete validation code and troubleshooting guide

## When to Activate This Skill

Activate when detecting:
- "Conduct a systematic review on..."
- "Run an empirical study for..."
- "Perform a meta-analysis of..."
- "Synthesize literature on..."
- "Complete research workflow for..."
- "Full academic pipeline for..."

## Common Usecases That Trigger This Skill

Claude matches your prompt against this skill's `description` (routing is
description-based — there is no detection hook). The buckets below are a rough
guide to how confidently a given phrasing reads as an academic-research request;
they are illustrative, not the output of any scoring engine.

### STRONG MATCH (clearly an academic-research request)

**These phrases read unambiguously as academic-skill work:**

**Systematic Reviews:**
- "Conduct a systematic review on [topic]"
- "Run a PRISMA-compliant review of [field]"
- "Systematic literature review of [intervention] for [condition]"
- "I need a comprehensive review following PRISMA guidelines on [topic]"

**Meta-Analyses:**
- "Perform a meta-analysis of [intervention] effectiveness"
- "Meta-analyze the effect of [variable] on [outcome]"
- "Quantitative synthesis with forest plots for [topic]"
- "Calculate pooled effect sizes for [studies on topic]"

**Empirical Studies:**
- "Design and analyze an empirical study on [topic]"
- "Run a CONSORT-compliant trial for [intervention]"
- "Complete empirical research paper with STROBE reporting"
- "Analyze my [dataset type] data following reporting guidelines"

**Literature Syntheses:**
- "Create a publication-ready manuscript on [topic]"
- "Complete research workflow from literature search to manuscript"
- "Synthesize existing research on [topic] into narrative review"

### AMBIGUOUS MATCH (ask for clarification before proceeding)

**These phrases are worth a clarifying question:**

- "I need to write a research paper on [topic]" → Full academic skill vs just author?
- "Review the literature on [topic]" → Systematic review vs simple search?
- "Analyze data from my study" → Full pipeline vs just analyst?
- "Can you help with a systematic review?" → Vague - which workflow?
- "Literature review on [topic]" → Narrative synthesis vs systematic review?

**Clarification response:**
```
ℹ️ This might be an academic research workflow request.

Do you want:
1. Complete research workflow (literature → methodology → analysis → manuscript)
2. Just find papers (research skill)
3. Just analyze data (analyst)
4. Just write manuscript (author)
```

### NOT A MATCH (handled elsewhere)

**These are handled by other skills/tools:**

- "Find papers about [topic]" → Use `research` skill
- "What is a systematic review?" → General question (educational)
- "Explain meta-analysis to me" → Methodology explanation
- "Help me understand PRISMA" → Reporting guideline guidance
- "Show me how to cite papers" → Use `cite` skill
- "Calculate effect sizes" → Use `analyst` directly

**Why not matched:** Informational queries (explain/what/how) don't indicate intention to CONDUCT research, just to LEARN about it.

### Manual Invocation

**If description-based routing doesn't pick this skill but you want it:**
```
Skill: academic
```
Then select your workflow manually.

> Routing is description-based. There is no `detect-academic-request.ts` hook
> (it was never implemented) and no scored "detection logic" — Claude reads this
> skill's description and decides.

## How to Invoke

### Option 1: Description-based routing (Recommended)
**Trigger phrases**: "conduct systematic review", "meta-analyze", "empirical study", "PRISMA review"
**What happens**: Claude matches the request against this skill's description and invokes it (no hook involved)

### Option 2: Manual Invocation
```
Skill: academic
```
Then select workflow based on research type:
- `systematic-review.md` - PRISMA-compliant literature reviews
- `empirical-study.md` - Original research with data analysis
- `meta-analysis.md` - Quantitative synthesis with effect size pooling
- `literature-synthesis.md` - Narrative/theoretical reviews

### Option 3: Via research Skill Handoff
1. Use `Skill: research` (finds papers)
2. research returns papers with abstracts
3. Hand off to academic workflows

## Decision Tree: When to Use What

### Use the academic skill when:
✅ Need COMPLETE workflow (literature discovery → methodology → analysis → manuscript)
✅ Publication-ready output required
✅ Reporting guidelines compliance needed (PRISMA/CONSORT/STROBE)

### Use research skill ALONE when:
✅ Just need to FIND papers
✅ Quick literature review (no formal study)
✅ Background research only

### Use analyst directly when:
✅ Already have data, just need statistics
✅ No manuscript writing required

### Use author directly when:
✅ Have all data/analysis, just need writing help
✅ No methodology design needed

### Use the writing skill when:
✅ Manuscript complete but needs final polish
✅ Want Elements of Style refinement
✅ Preparing for journal submission

## Workflow Auto-Selection Logic

When the academic skill runs, it selects the appropriate workflow based on how clearly the request maps to a research type:

### Strong match - Silent Auto-Select

**Pattern matching triggers immediate workflow loading:**

| Pattern | Workflow | Confidence | Execution |
|---------|----------|------------|-----------|
| "systematic review" + "PRISMA" | `systematic-review.md` | 95% | Silent |
| "meta-analysis" + ("effect size" OR "forest plot") | `meta-analysis.md` | 90% | Silent |
| "empirical study" + ("CONSORT" OR "STROBE" OR "RCT") | `empirical-study.md` | 90% | Silent |
| "publication-ready manuscript" + research keywords | Infer from context | 85% | Silent |
| "PRISMA review" (exact match) | `systematic-review.md` | 95% | Silent |
| "meta-analyze" + outcome variable | `meta-analysis.md` | 88% | Silent |

**User Experience**: I silently load the workflow and proceed (you can interrupt if wrong)

**Example:**
```
User: "Conduct a PRISMA-compliant systematic review on CBT for anxiety"
→ [Silent auto-select: systematic-review.md, 95% confidence]
→ Proceeds directly to Step 0 (MCP validation)
```

### Medium Confidence (50-84%) - Announce and Proceed

**Less certain patterns announced before executing:**

| Pattern | Workflow | Confidence | Execution |
|---------|----------|------------|-----------|
| "systematic review" (no PRISMA mention) | `systematic-review.md` | 75% | Announce |
| "meta-analysis" (no effect size keywords) | `meta-analysis.md` | 70% | Announce |
| "research paper" + general context | Infer from goals | 60% | Announce |
| "complete research workflow" (vague) | Ask for type | 55% | Announce |
| "literature review" (ambiguous: systematic vs narrative) | Ask to clarify | 50% | Announce |

**User Experience**: "I'll use the systematic-review.md workflow..." (you can interrupt)

**Example:**
```
User: "I want to write a research paper on machine learning in healthcare"
→ [Announce: "I'll use the empirical-study.md workflow (70% confidence)"]
→ User can interrupt: "Actually, I want a systematic review"
→ Otherwise, proceeds after brief pause
```

### Low Confidence (<50%) - Present Options

**Ambiguous queries require clarification:**

| Pattern | Ambiguity | Options Presented |
|---------|-----------|-------------------|
| "help with research" (too broad) | Type unclear | 1) Systematic Review 2) Meta-Analysis 3) Empirical Study 4) Literature Synthesis |
| "write a paper" (no research context) | Workflow vs single agent | 1) Full pipeline vs 2) Just author |
| "analyze studies" (vague) | Meta-analysis vs narrative synthesis | 1) Quantitative (meta) vs 2) Narrative (synthesis) |
| "review literature" (ambiguous scope) | Systematic vs simple search | 1) PRISMA systematic review vs 2) Simple literature search (research skill) |

**User Experience**: "Which research type: 1) Systematic Review (PRISMA) 2) Meta-Analysis 3) Empirical Study 4) Literature Synthesis?"

**Example:**
```
User: "Help me with a literature review"
→ [Present options]
→ "Which type of literature review:
   1) Systematic Review (PRISMA-compliant, 8-15 hrs)
   2) Meta-Analysis (quantitative synthesis, 18-27 hrs)
   3) Literature Synthesis (narrative review, 4-7 hrs)
   4) Just find papers (research skill, 30-60 min)"
→ User selects option
→ Load selected workflow
```

### Override Manual Selection

**If auto-selection is wrong, manually specify:**
```
Skill: academic
Workflow: workflows/meta-analysis.md
```

> Workflow selection above is heuristic judgement applied once the skill is
> running — not a hook. There is no `detect-academic-request.ts` and no scored
> "pattern matching" engine.

## Available Workflows

This skill uses four specialized workflows based on research type:

### 1. Systematic Review (`workflows/systematic-review.md`)
**Use for:** PRISMA-compliant systematic literature reviews
**Triggers:** "systematic review", "PRISMA review", "comprehensive literature review"
**Output:** Publication-ready systematic review manuscript with PRISMA checklist

**Agent Sequence:**
1. **research skill** → Literature discovery (via cortex + semantic-scholar researchers)
2. **methodologist** → Define PRISMA methodology
3. **author** → Synthesize and write review sections

**Integration:** Uses `research` skill for literature discovery, then `prepare-for-academic` workflow to format findings

### 2. Empirical Study (`workflows/empirical-study.md`)
**Use for:** Original research with data collection and analysis
**Triggers:** "empirical study", "run study", "collect and analyze data"
**Output:** Complete empirical research paper with methods, results, discussion

**Agent Sequence:**
1. **methodologist** → Design study methodology
2. **validator** → Validate and clean data
3. **analyst** → Statistical analysis
4. **author** → Write complete manuscript

### 3. Meta-Analysis (`workflows/meta-analysis.md`)
**Use for:** Quantitative synthesis of multiple studies
**Triggers:** "meta-analysis", "quantitative synthesis", "aggregate effect sizes"
**Output:** Meta-analysis paper with forest plots and effect size estimates

**Agent Sequence:**
1. **research skill** → Systematic search for studies (via cortex + semantic-scholar researchers)
2. **methodologist** → Define meta-analytic approach
3. **analyst** → Calculate effect sizes and heterogeneity
4. **author** → Write meta-analysis manuscript

**Integration:** Uses `research` skill for systematic search, then `prepare-for-academic` workflow to extract quantitative data

### 4. Literature Synthesis (`workflows/literature-synthesis.md`)
**Use for:** Narrative reviews and theoretical papers
**Triggers:** "literature synthesis", "narrative review", "theoretical paper"
**Output:** Comprehensive narrative review or theoretical framework paper

**Agent Sequence:**
1. **research skill** → Targeted literature search (via cortex + semantic-scholar researchers)
2. **author** → Synthesize themes and theoretical contributions

**Integration:** Uses `research` skill for targeted search, then `prepare-for-academic` workflow to structure findings

## How It Works

1. **Detect Research Type** - Analyze request to determine workflow (systematic/empirical/meta/synthesis)
2. **Launch Agent Sequence** - Execute agents in optimal order with context sharing
3. **Share Context** - Store intermediate outputs in a shared vault project folder (`3-resources/research-{timestamp}/`)
4. **Aggregate Outputs** - Collect and synthesize all agent outputs
5. **Deliver Manuscript** - Present publication-ready research paper

## Quick Examples

**Example 1: Systematic Review**
```
User: "Conduct a systematic review on cognitive interventions for aging"
→ Loads: workflows/systematic-review.md
→ Phase 1: research skill (cortex + semantic-scholar researchers)
→ Phase 2: prepare-for-academic workflow
→ Phase 3: methodologist → author
→ Returns: PRISMA-compliant systematic review manuscript
```

**Example 2: Empirical Study**
```
User: "Run an empirical study analyzing fMRI data for working memory"
→ Loads: workflows/empirical-study.md
→ Agents: methodologist → validator
          → analyst → author
→ Returns: Complete empirical research paper
```

**Example 3: Meta-Analysis**
```
User: "Perform a meta-analysis of CBT effectiveness for depression"
→ Loads: workflows/meta-analysis.md
→ Phase 1: research skill (cortex + semantic-scholar researchers)
→ Phase 2: prepare-for-academic workflow (extract effect sizes)
→ Phase 3: methodologist → analyst
          → author
→ Returns: Meta-analysis with forest plots and effect sizes
```

## Integration with PAI

### Research Skill Integration (Literature Discovery)

**For workflows requiring literature search (systematic reviews, meta-analyses, literature syntheses):**

The academic skill **integrates with the research skill** for literature discovery:

1. **research skill** executes first:
   - Uses `cortex-researcher` (PRIMARY: local Zotero library via Connectome, 7,390+ papers)
   - Escalates to ToolUniverse (Semantic Scholar) if needed (SECONDARY: 200M+ papers), then PubMed / bioRxiv via ToolUniverse execute_tool
   - Follows academic hierarchy with quality gates
   - Returns: Papers, findings, cross-validation data

2. **prepare-for-academic workflow** formats outputs:
   - Transforms research findings into manuscript-ready structure
   - Prepares PRISMA flow data (for systematic reviews)
   - Extracts quantitative data (for meta-analyses)
   - Formats citations in APA 7th edition

3. **academic workflows** then use:
   - **methodologist** - Methodology design
   - **validator** - Data quality validation (empirical studies)
   - **analyst** - Statistical analysis
   - **author** - Manuscript writing

**Key Point**: academic does NOT have its own literature discovery agent. It relies on the **research skill** for this phase, which orchestrates specialized researcher agents (cortex, semantic-scholar, etc.).

### Context Sharing & Documentation

- **Vault Storage**: Research context stored in a shared project folder (`3-resources/research-{timestamp}/`)
- **Agent Coordination**: Agents share findings by reading/writing that folder
- **Obsidian Integration**: Optionally create literature notes in Obsidian vault

## Supplementary Resources

**Workflows** (step-by-step procedures):
- Systematic Review: `workflows/systematic-review.md`
- Empirical Study: `workflows/empirical-study.md`
- Meta-Analysis: `workflows/meta-analysis.md`
- Literature Synthesis: `workflows/literature-synthesis.md`

**Templates** (publication-ready formats):
→ `assets/templates/` - 8 manuscript templates covering all research types
- `prisma-flow-template.md` - PRISMA 2020 flow diagram
- `consort-flowchart-template.md` - CONSORT trial flowchart
- `forest-plot-template.md` - Meta-analysis forest plot structure
- `manuscript-structure-template.md` - IMRAD format template
- `systematic-review-template.md` - Complete SR manuscript
- `meta-analysis-template.md` - Complete meta-analysis manuscript
- `empirical-study-template.md` - Complete empirical paper
- `literature-synthesis-template.md` - Narrative review template

**See:** `assets/templates/README.md` for detailed template descriptions

**Token Policy**: No artificial limits - designed for comprehensive research workflows. Progressive disclosure (Tier 1→2→3) optimizes loading while maintaining full access to all resources. User on Max 20x plan = unlimited token usage for deep research.

---

## 📊 Methodology Consistency via Institutional Memory

**Before designing study methodology, check past methodological decisions.**

### Methodology Consistency Check

When `methodologist` agent is invoked:

1. **Query past methodology:**
   - `Skill: recall` with query: "past [research-type] methodology decisions"
   - Example: "past fMRI study methodologies"
   - Example: "past longitudinal behavioral study designs"

2. **Check for:**
   - Statistical approaches used in similar studies
   - Sample size calculations and power analysis patterns
   - Data collection procedures and instruments
   - Analysis pipelines and preprocessing steps

3. **Maintain consistency:**
   - Use same methodology unless there's scientific reason to change
   - Document any methodological variations with rationale
   - Reference past studies when reusing approaches
   - Build on proven protocols rather than reinventing

**When to vary methodology:**
- New research question requires different approach
- Methodological improvements have emerged
- Past approach had documented limitations
- Explicitly testing alternative methodology

**Cross-reference:** the `recall` skill (Connectome)

