---
name: writing
description: Professional academic and technical writing workflows with integrated editing and peer review. Orchestrates author, editor, and reviewer agents with Strunk & White's Elements of Style principles. USE WHEN user requests complete writing workflows, manuscript drafting with editing, or polishing existing text. Four workflows with optional/mandatory peer review - draft-and-edit (full workflow with optional peer-review), polish-existing (edit only), edit-research-manuscript (academic manuscript with IMRAD + APA + peer-review), manuscript-editing (full academic manuscript with compliance checking + peer-review).
---

# Writing Pipeline Skill (v1.1.0)

Orchestrate professional academic and technical writing workflows by integrating content creation (author) with line-level editing (editor), all grounded in Strunk & White's Elements of Style principles and the author's distinctive scholarly writing style.

## Common Triggers (Auto-Detection Active)

**AUTO-DETECTION**: The `detect-editing-request.ts` hook automatically detects editing requests with 85%+ confidence auto-invocation, 60%+ suggestion.

**Keywords:** edit, polish, refine, improve, clarity, concision, tighten, proofread, copy-edit, revise, rewrite, enhance, strengthen, sharpen, clean up

**Phrases:**
- "edit this text/draft/manuscript"
- "polish my writing"
- "make it clearer/more concise"
- "improve writing quality"
- "copy-edit this"
- "refine my text"
- "write and edit"
- "complete writing workflow"
- "publication-ready"

**Contexts:**
- After completing first draft (ready for editing)
- Before journal/conference submission (final polish)
- Manuscript preparation for review
- Converting notes to formal writing
- Academic paper refinement
- Grant proposal editing

**Use Case Examples:**
- "I just finished my first draft and need it edited for clarity"
- "Polish this abstract before I submit to the conference"
- "Make my methods section more concise and professional"
- "Edit my research manuscript following APA guidelines"
- "I need to write a complete paper with integrated editing"

## When to Activate This Skill

Activate when detecting:
- "Write and edit my manuscript"
- "Draft a paper and polish it"
- "Create a complete research document"
- "Polish this existing text"
- "Edit for clarity and style"
- "Complete academic writing workflow"
- "Manuscript with professional editing"

## Quick Start

**New to professional writing workflows?** Start here:

1. **Quickest Win** - Have existing draft needing polish → Use `polish-existing.md` (10-45 min)
2. **Common Scenario** - Need complete manuscript from scratch → Use `draft-and-edit.md` (60-120 min)
3. **Academic Users** - Creating publication-ready paper → Use `edit-research-manuscript.md` (30-60 min per section)
4. **First Time** - Read this SKILL.md file first (5 min), then choose workflow based on your needs

**Typical workflow:**
- User: "Edit this draft for clarity"
- Hook detects (90% confidence) → Auto-loads `polish-existing.md`
- editor applies Elements of Style
- Result: Polished text with before/after comparison

**See**: Workflow descriptions below for detailed information on each option.

## 🎯 Scholarly Writing Style Integration

**All writing workflows apply the author's distinctive scholarly writing style automatically.**

**Load scholarly style guide:**
`read ${PAI_DIR}/context/behavioral/scholarly-writing-style.md`

**Author's style characteristics maintained throughout all workflows:**
- Precise, elegant language with systematic communication
- Intellectual rigor combined with structured arguments
- Authoritative yet accessible tone reflecting scholarly principles
- Elimination of unnecessary words with carefully selected vocabulary
- Industry-standard terminology with grammatical precision
- Nuanced explanations honoring complexity

**How scholarly style is applied:**
1. **author**: Composes with style as default voice
2. **editor**: Validates style adherence alongside grammar/clarity
3. **All outputs**: Consistent authorial voice across papers, notes, and documentation

**Integration with Elements of Style:**
- Elements of Style (clarity, concision) + Scholarly Style (precision, elegance, rigor) = Complete authorial voice
- editor validates both: "Is this clear? Is this elegant? Does it sound like the author?"

**Result:** All writing reflects your unique scholarly voice—precise, elegant, intellectually rigorous.

## 📐 Section-by-Section Processing (MANDATORY)

**All writing workflows process one section/chapter at a time.**

**Load complete protocol:**
`read ${PAI_DIR}/context/behavioral/working-guidelines.md` (Section-by-Section Processing Protocol)

**Load writing-specific implementation:**
`read ${PAI_DIR}/context/behavioral/scholarly-writing-style.md` (Section VII)

**Hard requirement**: This is NON-NEGOTIABLE for all writing skill workflows.

### Standard Workflow for Multi-Section Documents

**When user provides document with multiple sections:**

1. **Identify total sections** - Count chapters/sections in document
2. **Ask which section first** - "Which section should I process first?"
3. **Process ONLY that section** - Apply workflow to that section only
4. **Deliver section-level output** - Clean edited section with statistics
5. **Wait for approval** - "Section X complete. Ready for Section Y?"
6. **Repeat** - Process sections sequentially, maintaining voice consistency

### Per-Section Deliverables

**For each section, writing workflows provide:**
- Clean edited/drafted section (final version)
- Section-specific statistics (word count, reduction %, improvements)
- Editorial/drafting notes for THIS section only
- Voice consistency notes (how this section maintains authorial voice)
- Cross-reference notes (dependencies on other sections, if any)
- Next section preview ("Ready to proceed to [Next Section]?")

### Voice Consistency Across Sections

**Critical when processing multiple sections sequentially:**

**Before starting new section:**
- Review previously completed sections
- Note characteristic vocabulary choices
- Identify recurring sentence structures and patterns
- Verify tone and scholarly confidence level

**During section processing:**
- Match vocabulary sophistication level from previous sections
- Replicate sentence complexity patterns
- Use same disciplinary terminology
- Maintain consistent balance of precision and accessibility

**After completing section:**
- Cross-check terminology consistency with previous sections
- Ensure editorial voice feels unified when reading sequentially
- Validate scholarly style principles applied uniformly

### Integration with Workflows

**All three workflows follow section-by-section protocol:**

- **draft-and-edit.md**: Drafts one section at a time (e.g., IMRAD sequence: Introduction → Methods → Results → Discussion)
- **polish-existing.md**: Edits one section at a time, maintains voice across sections
- **edit-research-manuscript.md**: Academic editing per section, preserves IMRAD structure

**See:** `~/.claude/context/behavioral/working-guidelines.md` (Section-by-Section Processing Protocol) for complete behavioral guidance

**See:** `~/.claude/context/behavioral/scholarly-writing-style.md` (Section VII) for voice consistency procedures

## Available Workflows

This skill uses four specialized workflows based on writing needs. All four exist on disk under `workflows/`:

- **`draft-and-edit.md`** — Complete writing workflow from blank page to polished text (author → editor → optional reviewer → final review).
- **`polish-existing.md`** — Edit-only refinement of already-drafted text (editor → before/after review).
- **`edit-research-manuscript.md`** — Academic manuscript editing with IMRAD preservation, APA enforcement, and peer review (the handoff target from the academic skill).
- **`manuscript-editing.md`** — Full academic manuscript with reporting-guideline compliance checking and peer-reviewed quality assurance (author → editor → reviewer → final compliance checks).

### 1. Draft-and-Edit (`workflows/draft-and-edit.md`)
**Use for:** Complete writing workflow from blank page to polished text
**Triggers:** "write and edit", "draft with editing", "complete workflow"
**Output:** Fully drafted and professionally edited manuscript

**Agent Sequence:**
1. **author** → Draft content with APA citations + Elements of Style + Scholarly Style
2. **editor** → Line-level editing with Strunk & White principles + Scholarly Style validation
3. **reviewer** (optional) → Pre-submission quality assurance for academic papers
4. **Final review** → Quality check and author approval

### 2. Polish Existing (`workflows/polish-existing.md`)
**Use for:** Editing and refining already-drafted text
**Triggers:** "polish this text", "edit for clarity", "improve this draft"
**Output:** Professionally edited text with tracked changes

**Agent Sequence:**
1. **editor** → Line-level editing with Elements of Style
2. **Review** → Show before/after with change explanations

### 3. Edit Research Manuscript (`workflows/edit-research-manuscript.md`)
**Use for:** Editing academic manuscripts with IMRAD structure, APA enforcement, and peer review
**Triggers:** "edit research manuscript", "IMRAD", "academic manuscript polish"
**Output:** Publication-ready manuscript preserving IMRAD structure and academic voice

**Agent Sequence:**
1. **editor** → IMRAD-aware line-level editing with APA enforcement
2. **reviewer** → Pre-submission quality assessment (vibe-check-gated for value)
3. **Final delivery** → APA validation and section-level statistics

### 4. Manuscript Editing (`workflows/manuscript-editing.md`)
**Use for:** Complete academic manuscript with full compliance checking and quality assurance
**Triggers:** "complete academic manuscript", "publication-ready paper", "manuscript with citations"
**Output:** Publication-ready manuscript with peer-reviewed quality assurance

**Agent Sequence:**
1. **author** → Draft with APA citations + Elements of Style
2. **editor** → Line-level editing and style enforcement
3. **reviewer** → Pre-submission quality assessment and compliance validation
4. **Final checks** → APA validation, style compliance, formatting check

## How It Works

1. **Detect Workflow Type** - Analyze request to determine workflow (draft-and-edit/polish/academic)
2. **Launch Agent Sequence** - Execute agents in optimal order with context sharing
3. **Track Changes** - Show before/after at each stage
4. **Quality Assurance** - Validate against style principles and standards
5. **Deliver Output** - Present polished, publication-ready text

## Workflow Auto-Selection (Internal Routing Logic)

**I automatically select workflows based on query confidence**:

### High Confidence (≥85%) - Silent Auto-Select

Pattern matching triggers immediate workflow loading:

| Pattern | Workflow | Confidence |
|---------|----------|------------|
| "edit this text/draft/manuscript" | `polish-existing.md` | 90% |
| "polish my draft/paper" | `polish-existing.md` | 90% |
| "edit research manuscript" + "IMRAD/academic" | `edit-research-manuscript.md` | 95% |
| "make it clearer/more concise" | `polish-existing.md` | 90% |
| "copy-edit this" | `polish-existing.md` | 92% |
| "write and edit" + "manuscript/paper" | `draft-and-edit.md` | 88% |

**User Experience**: I silently load workflow and proceed (user can interrupt if wrong)

### Medium Confidence (60-84%) - Announce and Proceed

Less certain patterns announced before executing:

| Pattern | Workflow | Confidence |
|---------|----------|------------|
| "improve my writing" | `polish-existing.md` | 65% |
| "refine this text" | `polish-existing.md` | 70% |
| "complete manuscript" (no "write") | `edit-research-manuscript.md` | 75% |
| "publication-ready" | `edit-research-manuscript.md` | 70% |
| "enhance clarity" | `polish-existing.md` | 65% |

**User Experience**: "I'll use the polish-existing.md workflow..." (user can interrupt)

### Low Confidence (<60%) - Ask User

Ambiguous queries require clarification:

| Pattern | Ambiguity | Options Presented |
|---------|-----------|-------------------|
| "help with writing" | Too broad | 1) Edit existing 2) Write and edit 3) Academic manuscript |
| "review this" (no context) | Review vs edit? | 1) Light polish 2) Heavy edit 3) Academic review |
| "work on manuscript" | Draft, edit, or both? | 1) Draft from scratch 2) Edit existing 3) Complete workflow |

**User Experience**: "Which workflow: 1) polish-existing (edit only) 2) draft-and-edit (complete) 3) edit-research-manuscript (academic)?"

## Quick Examples

**Example 1: Draft and Edit**
```
User: "I need to write a research paper on machine learning ethics and have it edited"
→ Loads: workflows/draft-and-edit.md
→ Phase 1: author (draft with APA + Elements of Style)
→ Phase 2: editor (line-level editing)
→ Returns: Drafted and professionally edited manuscript
```

**Example 2: Polish Existing**
```
User: "Can you edit this draft for clarity and style?"
→ Loads: workflows/polish-existing.md
→ Phase 1: editor (Elements of Style editing)
→ Returns: Edited text with tracked changes and explanations
```

**Example 3: Academic Manuscript**
```
User: "Create a complete research manuscript on climate change impacts"
→ Loads: workflows/edit-research-manuscript.md
→ Phase 1: author (draft with APA citations + style)
→ Phase 2: editor (line-level refinement)
→ Phase 3: reviewer (quality assurance + compliance validation)
→ Phase 4: Final checks (APA validation, style compliance)
→ Returns: Publication-ready manuscript with peer assessment
```

## Integration with PAI

### Agents Used
- **author** - Content creation, domain expertise, APA citations, Elements of Style
- **editor** - Line-level editing, grammar, Strunk & White principles
- **reviewer** - Pre-submission quality assurance, methodological rigor, compliance checking

### Style Guides Referenced
- **Elements of Style** (Strunk & White) - Clarity, concision, grammar
  - Apply Strunk & White's Elements of Style principles directly (no external file to load — the model knows them): omit needless words; use active voice; put statements in positive form; use definite, specific, concrete language; and apply the rules of usage and composition throughout.
- **APA 7th Edition** - Citations and formatting
  - Location: `~/.claude/skills/cite/`

### Hook Integration

**detect-editing-request.ts** (UserPromptSubmit hook):
- Auto-detects editing requests with confidence scoring
- 85%+ confidence: Silently loads appropriate workflow
- 60-84% confidence: Announces workflow and proceeds
- <60% confidence: Asks user for clarification
- Workflow selection logic: academic context → edit-research-manuscript, existing text → polish-existing, combined → draft-and-edit

**Integration with other hooks:**
- Works with the academic skill handoff for final polish

### Skill Integration Points

**academic skill** → writing skill handoff:
```
academic skill completes systematic-review/empirical-study
    ↓
Hands off to writing skill
    ↓
edit-research-manuscript.md for final polish
    ↓
Publication-ready manuscript
```

**research skill** → writing skill:
```
research skill synthesizes findings
    ↓
writing skill (draft-and-edit.md)
    ↓
Fully drafted and edited research document
```

**analyst** → writing skill:
```
analyst produces results
    ↓
writing skill creates methods/results sections
    ↓
APA-compliant statistical reporting
```

**cite skill** (automatic):
- Loaded automatically by author and editor
- Enforces APA 7th edition standards
- No manual invocation needed

### Progressive Disclosure

Following PAI's progressive disclosure pattern:
- **Tier 1 (Always On)**: SKILL.md (~200 tokens) - routing and quick reference
- **Tier 2 (On Demand)**: Workflows load when specific writing need identified (~1,500 tokens each)
- **Tier 3 (Templates)**: Templates in assets/ for reference (~500 tokens each)

Workflows contain detailed procedures, agent coordination steps, and quality checks.

### Workflow Coordination
- **Context sharing** - Agents receive full context from previous stages
- **Change tracking** - Show before/after at each editing pass
- **Quality gates** - Validation checkpoints between stages
- **Agent orchestration** - Task tool manages agent sequence and handoffs

### PAI Ecosystem Position

The writing skill occupies the **"polish and finalize"** position in PAI's academic workflow:

```
Literature Discovery (Cortex via Connectome / research)
    ↓
Research Synthesis (research skill)
    ↓
Analysis (analyst)
    ↓
Manuscript Drafting (academic skill)
    ↓
Final Polish (WRITING SKILL) ← You are here
    ↓
Publication Submission
```

**When to use:**
- After the academic skill completes (final polish)
- After analyst generates results (format for publication)
- When standalone editing needed (polish existing drafts)
- Complete writing workflows from scratch (draft-and-edit)

## Core Principles

1. **Clarity First** - Strunk & White's "Omit needless words"
2. **Active Voice** - Direct, forceful writing
3. **Concrete Language** - Specific, definite, concrete over vague, general, abstract
4. **Consistent Style** - Maintain voice and tone throughout
5. **Academic Rigor** - Proper citations, evidence-based claims
6. **Author Voice** - Preserve authentic voice while improving clarity

## When to Use Each Workflow

**Use draft-and-edit when:**
- Starting from scratch or rough outline
- Need both content creation and editing
- Want complete workflow management

**Use polish-existing when:**
- Have drafted text needing refinement
- Focus on editing, not content creation
- Want quick clarity and style improvements

**Use edit-research-manuscript when:**
- Editing academic manuscripts with IMRAD structure
- Need APA 7th edition enforcement
- Academic voice and tone preservation required
- Pre-submission manuscript polish

## Common Use Case Scenarios

### Scenario 1: Post-Draft Polish (Most Common)

**User situation**: Finished first draft of research paper, needs professional editing before submission

**User query**: "I just finished my first draft on machine learning bias. Can you edit it for clarity and make it more concise?"

**What happens:**
1. Hook detects (90% confidence) → Auto-loads `polish-existing.md`
2. editor applies Elements of Style (Strunk & White)
3. Returns edited text with before/after comparison
4. Shows specific improvements and word count reduction

**Time**: 15-30 minutes
**Workflow**: polish-existing.md

---

### Scenario 2: Complete Manuscript Workflow

**User situation**: Starting research paper from rough outline/notes, wants integrated editing

**User query**: "I need to write a complete research paper on climate change impacts and have it professionally edited"

**What happens:**
1. Hook detects "write" + "edited" → Auto-loads `draft-and-edit.md`
2. author drafts with APA citations + Elements of Style
3. editor does line-level polish
4. Returns fully drafted and edited manuscript

**Time**: 60-120 minutes
**Workflow**: draft-and-edit.md

---

### Scenario 3: Pre-Submission Academic Polish

**User situation**: Academic manuscript ready for journal submission, needs IMRAD-aware final polish

**User query**: "Edit my research manuscript following IMRAD structure and APA guidelines before I submit to Journal of Neuroscience"

**What happens:**
1. Hook detects "research manuscript" + "IMRAD" (95% confidence) → Auto-loads `edit-research-manuscript.md`
2. editor preserves IMRAD sections (Introduction, Methods, Results, Discussion)
3. Enforces APA 7th edition citations
4. Maintains academic voice and tone
5. Returns polished manuscript with section-specific improvements

**Time**: 30-60 minutes (per section)
**Workflow**: edit-research-manuscript.md

---

### Scenario 4: Grant Proposal Editing

**User situation**: Grant proposal draft needs clarity and persuasive polish

**User query**: "Polish my NIH grant proposal to make the aims clearer and more compelling"

**What happens:**
1. Hook detects "polish" + clarity (90% confidence) → Auto-loads `polish-existing.md`
2. editor focuses on clarity, concision, persuasive language
3. Preserves grant-specific formatting and structure
4. Returns edited proposal with tracked changes

**Time**: 20-45 minutes
**Workflow**: polish-existing.md

---

### Scenario 5: Methods Section Enhancement

**User situation**: Methods section from analyst needs formatting for publication

**User query**: "Format my statistical methods and results for an APA-style journal submission"

**What happens:**
1. Hook detects "APA" + "methods" (75% confidence) → Suggests `edit-research-manuscript.md`
2. editor applies APA statistical reporting standards
3. Formats tables, figures, and statistical notation
4. Returns APA-compliant methods/results sections

**Time**: 15-30 minutes
**Workflow**: edit-research-manuscript.md

---

### Scenario 6: Academic-Skill Handoff

**User situation**: Completed systematic review with the academic skill, needs final polish

**User query**: (Automatic handoff from the academic skill)

**What happens:**
1. academic skill completes synthesis → Hands off to writing skill
2. Auto-loads `edit-research-manuscript.md` (academic context)
3. Final polish with IMRAD preservation and APA enforcement
4. Returns publication-ready systematic review manuscript

**Time**: 30-90 minutes (full manuscript)
**Workflow**: edit-research-manuscript.md (auto-selected from academic context)

---

## Progressive Disclosure

This skill follows PAI's progressive disclosure pattern:
- **Tier 1 (Always On)**: This file (~200 tokens) - overview and routing
- **Tier 2 (On Demand)**: Workflows load when specific writing need identified

Workflows contain detailed procedures, agent coordination steps, and quality checks.

## Supplementary Resources

For detailed workflow instructions:
- Draft and Edit: `workflows/draft-and-edit.md`
- Polish Existing: `workflows/polish-existing.md`
- Edit Research Manuscript: `workflows/edit-research-manuscript.md`
- Manuscript Editing: `workflows/manuscript-editing.md`

For style guides:
- Elements of Style: apply Strunk & White's principles directly (the model knows them — no external file to load)
- APA Citations: `~/.claude/skills/cite/`
