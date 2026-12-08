# Draft-and-Edit Workflow

**Purpose**: Complete writing workflow from blank page to polished, publication-ready text

**Use when**: Creating new content from scratch or rough outline with professional editing

## Workflow Overview

This workflow orchestrates agents in sequence:
1. **author** - Draft content with APA citations + Elements of Style principles
2. **editor** - Line-level editing with Strunk & White rigor
3. **reviewer** (optional for academic papers) - Pre-submission quality assessment

## Prerequisites

**Before starting:**
- Clarify topic, scope, and target audience
- Gather any source materials, data, or references
- Determine output format (manuscript, grant, report, etc.)
- Understand length requirements and deadline

## Phase 1: Drafting (author)

### Step 1.1: Load Style Guides

```
📚 Loading writing standards...
   ✓ Elements of Style (Strunk & White)
   ✓ APA 7th Edition Citations (if academic)
   ✓ Domain-specific guidelines (if applicable)
```

**Actions:**
- Apply Strunk & White's Elements of Style principles directly (the model knows them — no external file to load): omit needless words, use active voice, put statements in positive form, use definite/specific/concrete language, and follow the rules of usage and composition.
- If academic: Load `~/.claude/skills/cite/SKILL.md`
- If specialized: Load relevant reporting guidelines (CONSORT, PRISMA, etc.)

### Step 1.2: Understand Requirements

**Clarify with user:**
- What is the main argument or message?
- Who is the intended audience?
- What format and length are required?
- Are there specific sections required?
- What sources or data should be included?
- What is the desired tone (formal, accessible, technical)?

### Step 1.3: Draft Content

**Launch author agent** (via the Agent tool, subagent_type: author):

```
Task: Draft content following requirements

Context to provide:
- Topic and scope
- Target audience
- Length and format requirements
- Source materials
- Any structural requirements

Instructions:
1. Apply Elements of Style principles proactively:
   - Omit needless words
   - Use active voice
   - Put statements in positive form
   - Use definite, specific, concrete language
2. Include APA citations if academic
3. Structure clearly with topic sentences
4. Maintain consistent voice and tone
5. Write for clarity first, elegance second
```

**author outputs:**
- Drafted content meeting requirements
- APA citations applied (if academic)
- Elements of Style principles applied during drafting
- Structure and organization established

### Step 1.4: Review Draft

**Present draft to user:**
```
📝 Draft complete (X words)

Sections:
- [List sections with word counts]

Next: Line-level editing for clarity and style
```

**Get user approval to proceed** OR address any structural revisions first.

## Phase 2: Editing (editor)

### Step 2.1: Validate Editing Intensity

**Vibe-Check Quality Gate:**

See `../vibe-check-integration.md` for the rationale and the criteria this checkpoint weighs.

At this checkpoint, call the `mcp__vibe-check__vibe_check` MCP tool with the
draft, the document type, and the user's editing preferences. Ask it to judge
the appropriate editing intensity (light / medium / heavy) and whether the
draft needs structural revision before any line-level editing. Weigh the
verdict before proceeding.

**Decision Tree (based on the vibe-check verdict):**
- **If structural revision is flagged** → Fix structure before editing
- **If an intensity is recommended** → Use that intensity
- **If approved as-is** → Proceed with the determined intensity

### Step 2.1b: Load Elements of Style

```
📘 Loading editing standards...
   ✓ Elements of Style (Strunk & White)
   ✓ All 18 rules for rigorous application
   ✓ Editing intensity: {intensity_result["intensity"]}
```

**Actions:**
- Apply Strunk & White's Elements of Style principles directly (the model knows them — no external file to load): all 18 rules of usage, composition, and form, applied rigorously.
- Apply intensity level from vibe-check

### Step 2.2: Line-Level Edit

**Launch editor agent** (via the Agent tool, subagent_type: editor):

```
Task: Perform comprehensive line-level edit

Input: Draft from author

Instructions:
1. Apply all Strunk & White rules systematically:
   - Rule 13: Omit needless words
   - Rule 10: Use active voice
   - Rule 11: Positive form
   - Rule 12: Definite, specific, concrete
   - Rules 14-18: Sentence structure
2. Improve clarity and readability
3. Fix grammar and punctuation
4. Maintain author's voice
5. Track all changes with rationale

Show:
- Before/after for significant changes
- Word count reduction
- Specific improvements made
```

**editor outputs:**
- Edited text with tracked changes
- Explanation of major edits
- Word count comparison
- Quality metrics (passive voice %, avg sentence length, etc.)

### Step 2.3: Review Edits

**Present edited version:**

```
✏️ Editing complete

Statistics:
- Original: X words
- Edited: Y words (Z% reduction)
- Passive voice: Reduced from A% to B%
- Average sentence length: Reduced from C to D words

Major improvements:
1. [List key changes with before/after examples]
2. [...]

Ready for final review.
```

**Get user feedback:**
- Approve all changes?
- Revert specific edits?
- Additional revisions needed?

## Phase 3: Optional Peer Review (For Academic Papers)

### Step 3.1: Determine If Peer Review Needed

**Ask user:**
- Is this an academic research paper?
- Will this be submitted to a journal or conference?
- Would you like pre-submission quality assessment?

**If YES:** Proceed to Step 3.2. **If NO:** Skip to Phase 4 (Final Review).

### Step 3.2: Launch reviewer Agent

**Launch reviewer agent** (via the Agent tool, subagent_type: reviewer):

```
Task: Conduct pre-submission quality assessment

Input: Edited manuscript from editor

Instructions:
1. Assess methodological soundness:
   - Research design appropriateness
   - Statistical methods validity
   - Data handling and analysis rigor
2. Verify academic quality:
   - Literature review completeness
   - Argument strength and evidence support
   - Logical flow and coherence
3. Check compliance:
   - Journal guidelines adherence
   - Reporting standards (CONSORT, PRISMA, STROBE, STARD)
   - APA citation accuracy
4. Identify improvements:
   - Gaps in evidence or reasoning
   - Clarity issues in technical sections
   - Presentation recommendations
5. Provide constructive feedback:
   - Strengths of the manuscript
   - Areas for strengthening
   - Specific revision recommendations
   - Readiness assessment for submission
```

**reviewer outputs:**
- Quality assessment report
- Methodological feedback
- Compliance verification
- Revision recommendations
- Submission readiness rating

### Step 3.3: Review Assessment

**Present peer review feedback:**

```
🔍 Peer Review Assessment Complete

Overall Readiness: [High/Moderate/Low]

Strengths:
- [Key strengths identified]

Areas for Strengthening:
- [Specific recommendations]

Compliance Status:
- [Journal guidelines met: YES/PARTIAL/NO]
- [Reporting standards met: YES/PARTIAL/NO]

Recommendations:
1. [Priority revision 1]
2. [Priority revision 2]

Submission readiness: [Ready/Needs revisions/Not ready]
```

**Get user feedback:**
- Accept peer assessment?
- Make recommended revisions?
- Proceed to submission?

## Phase 4: Final Review

### Step 4.1: Quality Assurance

**Checklist:**
- [ ] Content accurate and complete
- [ ] Structure clear and logical
- [ ] Citations properly formatted (if academic)
- [ ] Elements of Style principles applied
- [ ] Grammar and punctuation correct
- [ ] Tone and voice consistent
- [ ] Length requirements met
- [ ] All user requirements addressed

### Step 4.2: Final Delivery

**Package output:**

```
🎯 Final deliverable ready

Components:
1. Polished manuscript (Y words)
2. Change log showing major edits
3. Quality metrics report
4. [Optional] References section (if academic)

Ready for: [submission/publication/distribution]
```

## Success Criteria

**This workflow succeeds when:**
- Content is clear, concise, and compelling
- All Elements of Style principles applied
- Citations properly formatted (if academic)
- Author's voice preserved
- User satisfied with output
- Ready for intended purpose (submission, publication, etc.)

## Common Variations

**For grant proposals:**
- Add funder-specific requirements check
- Include specific aims/innovation/approach sections
- Verify page limits and formatting

**For technical reports:**
- Include executive summary
- Add technical specifications section
- Verify industry-specific terminology

**For conference abstracts:**
- Strict word count enforcement
- Structured abstract format
- Keyword optimization

## Time Estimates

**Typical workflow duration:**
- Phase 1 (Drafting): 30-60 minutes for 3,000-word manuscript
- Phase 2 (Editing): 20-40 minutes for line-level edit
- Phase 3 (Review): 10-20 minutes for QA
- **Total**: ~60-120 minutes for complete workflow

**These are estimates** - actual time varies by complexity, length, and revision cycles.

## Tips for Best Results

1. **Provide clear requirements upfront** - Saves revision cycles
2. **Don't over-edit during drafting** - Let author focus on content
3. **Trust the editor** - Strunk & White principles are proven
4. **Review tracked changes carefully** - Understand reasoning behind edits
5. **Iterate if needed** - Quality over speed for important work

## Integration with Other Skills

**This workflow can follow:**
- `research` skill → synthesize-results → draft-and-edit
- `academic` skill → prepare-for-academic → draft-and-edit

**This workflow can precede:**
- Submission to journal (with final formatting)
- Grant application submission
- Conference presentation preparation

## Troubleshooting

**If draft quality is low:**
- Provide more specific requirements
- Share example writing in desired style
- Clarify audience and purpose

**If editing is too aggressive:**
- Request editor preserve more of original phrasing
- Specify which sections should not be heavily edited
- Ask for lighter touch on technical content

**If author voice is lost:**
- Provide samples of author's writing style
- Request more conservative edits
- Have author mimic style more closely
