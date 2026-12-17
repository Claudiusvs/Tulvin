# Edit Research Manuscript Workflow

**Purpose**: Polish academic skill manuscript outputs for publication with professional editing and academic style standards

**Use when**: Received IMRAD-structured manuscript from the academic skill that needs line-level editing and academic refinement

## Workflow Overview

This workflow uses **editor** agent to perform comprehensive line-level editing on academic manuscripts, specifically designed for:
- IMRAD structure (Introduction, Methods, Results, And Discussion)
- Academic citations and reference formatting
- Domain-specific terminology preservation
- Research reporting guidelines compliance
- Elements of Style principles applied to academic context

**No content creation** - Only editing existing manuscript text.

## Prerequisites

**Before starting:**
- Have manuscript from the academic skill ready
- Understand target journal or publication venue
- Know submission formatting requirements
- Identify critical sections requiring specialized attention
- Clarify any discipline-specific style preferences

## Phase 1: Preparation

### Step 1.1: Assess Manuscript

**Gather information:**
- What field/discipline is this in? (biology, psychology, engineering, etc.)
- What is the target journal or publication venue?
- Are there specific reporting guidelines? (CONSORT, PRISMA, etc.)
- Who is the audience? (specialists, broad academic, practitioners)
- Which sections need most attention? (results clarity, methods detail, etc.)
- Any sections requiring specialized terminology preservation?

### Step 1.2: Set Academic Editing Parameters

**Determine editing level:**
- **Light edit** - Grammar, punctuation, citation formatting, clarity
- **Medium edit** - Above plus academic voice, flow, argument strength, consistency
- **Heavy edit** - Above plus reorganization, section restructuring, flow optimization

**Identify constraints:**
- Preserve academic voice and terminology
- Maintain IMRAD structure integrity
- Citation format requirements (APA, Chicago, IEEE, etc.)
- Word/page count limits
- Table and figure preservation
- Inline code or technical content protection

## Phase 2: Editing (editor)

### Step 2.1: Load Elements of Style for Academic Writing

```
📘 Loading editing standards...
   ✓ Elements of Style (Strunk & White)
   ✓ Academic writing principles
   ✓ Citation and reference standards
   ✓ IMRAD structure requirements
```

**Actions:**
- Apply Strunk & White's Elements of Style principles directly (the model knows them — no external file to load), adapted to academic context: omit needless words, prefer active voice where the field allows, keep statements specific and concrete, and apply the rules of usage and composition.
- Apply academic-specific editing standards
- Preserve technical terminology and citations

### Step 2.2: Section-Specific Preparation

**By IMRAD section:**

**Introduction:**
- Clarity of research question
- Flow from general to specific
- Proper background context
- Avoid overcitations while maintaining rigor

**Methods:**
- Precision and specificity (no unnecessary editing)
- Clarity for reproducibility
- Consistent terminology throughout
- Preserve technical accuracy

**Results:**
- Clarity of data presentation
- Proper description of findings
- Table/figure integration
- Avoid interpretation (save for Discussion)

**Discussion:**
- Connection to hypothesis
- Significance explanation
- Limitations clarity
- Logical flow and argument strength

### Step 2.3: Perform Edit

**Launch editor agent** (via the Agent tool, subagent_type: editor):

```
Task: Edit academic research manuscript for clarity and style

Input: Academic-pipeline manuscript

Structure: IMRAD (Introduction, Methods, Results, Discussion)

Editing level: [Light/Medium/Heavy]

Instructions:
1. Apply academic editing principles:
   - Rule 13: Omit needless words (especially important in Methods/Results)
   - Rule 10: Use active voice (balance with passive for Methods)
   - Rule 12: Definite, specific, concrete language
   - Rules 1-7: Grammar and academic punctuation
   - Sentence structure: Clear, logical flow within sections

2. Academic-specific focus:
   - Ensure proper academic register and tone
   - Verify consistency of terminology throughout
   - Check citation formatting for completeness
   - Confirm IMRAD structure integrity
   - Validate table/figure integration

3. Section-specific approach:
   - Introduction: Strengthen argument flow, avoid redundancy
   - Methods: Prioritize precision over elegance, ensure reproducibility
   - Results: Clarity of findings presentation
   - Discussion: Logic, significance, implications clarity

4. Preserve:
   - Technical terminology and domain-specific language
   - Citation information (author, year, formatting)
   - Inline code, equations, chemical formulas
   - Table and figure data
   - All citations and references

5. Track all changes with academic rationale

Show:
- Before/after for each section
- Specific improvements made
- Reasoning for significant changes
- Terminology consistency notes
- Citation formatting confirmation
```

**editor outputs:**
- Edited manuscript with tracked changes
- Before/after comparisons for each IMRAD section
- Explanation of editing decisions with academic rationale
- Citation formatting verification
- Quality metrics (word count, passive voice %, section coherence, etc.)

### Step 2.4: Review Edits by Section

**Present section-by-section with IMRAD focus:**

```
✏️ Introduction (edited)

Original (X words):
[Original introduction]

Edited (Y words, ±Z%):
[Edited introduction]

Key changes:
- Improved transition from background to research question
- Tightened redundant citations
- Clarified hypothesis statement
- Flow improvement: [specific example]

---

✏️ Methods (edited)

Original (X words):
[Original methods]

Edited (Y words, ±Z%):
[Edited methods]

Key changes:
- Enhanced reproducibility through specificity
- Maintained technical precision (no over-editing)
- Improved clarity of procedure steps
- Consistent terminology: [examples]

---

[Repeat for Results and Discussion]
```

### Step 2.5: Provide Academic Summary

**Overall statistics:**

```
📊 Manuscript Editing Summary

Structure Verification:
- IMRAD integrity: ✓ Maintained
- Introduction-to-question flow: ✓ Improved
- Methods clarity: ✓ Enhanced (reproducibility)
- Results presentation: ✓ Clearer
- Discussion logic: ✓ Strengthened
- Citation formatting: ✓ Verified

Word Count:
- Original: X words
- Edited: Y words (±Z% change)
- Target journal typical length: [reference if applicable]

Writing Quality Metrics:
- Passive voice: Reduced from A% to B%
- Average sentence length: C words → D words
- Readability: [Academic level assessment]

Elements of Style Applications:
- Rule 13 (Omit needless): E corrections
- Rule 10 (Active voice): F corrections (appropriate for academic context)
- Rule 12 (Specific language): G corrections
- Rules 14-18 (Structure): H corrections

Citation Verification:
- Total citations checked: I
- Formatting corrections: J
- Missing information identified: K

Major improvements:
1. [Key improvement with example from academic context]
2. [Key improvement with example]
3. [...]
```

## Phase 3: Peer Review Assessment

### Step 3.1: Validate Peer Review Value

**Vibe-Check Quality Gate:**

See `../vibe-check-integration.md` for the rationale and the criteria this checkpoint weighs.

At this checkpoint, call the `mcp__vibe-check__vibe_check` MCP tool with the
edited manuscript, its metadata (document type, completeness), and the
submission timeline. Ask it to judge whether a peer-review pass adds enough
value to be worth running, given completeness and deadline pressure. Weigh the
verdict before proceeding.

**Decision Tree (based on the vibe-check verdict):**
- **If value is low** → Skip peer review
- **If deadline is imminent (< 1 day)** → Skip for time constraints
- **If the manuscript is incomplete** → Address completeness first
- **Otherwise** → Proceed with focused peer review

### Step 3.2: Launch reviewer Agent

**If peer review valuable, launch reviewer agent** (via the Agent tool, subagent_type: reviewer) **for quality assurance:**

```
Task: Conduct pre-submission quality assessment of edited research manuscript

Input: Edited manuscript from editor with full IMRAD structure

Instructions:
1. Assess methodological soundness:
   - Research design appropriateness and rigor
   - Statistical methods validity
   - Data handling and analysis precision
   - Reproducibility of methods
2. Verify academic quality:
   - Literature review completeness (gaps identified?)
   - Argument strength throughout manuscript
   - Evidence support for claims
   - Logical flow and coherence
   - Appropriate use of citations
3. Check reporting compliance:
   - Journal guidelines adherence
   - Discipline-specific reporting standards
   - CONSORT (if RCT), PRISMA (if systematic review), STROBE (if observational)
   - STARD (if diagnostic accuracy), or other relevant guidelines
   - APA citation accuracy and formatting
4. Identify improvements:
   - Methodological clarity gaps
   - Evidence presentation weaknesses
   - Analytical rigor concerns
   - Discussion-to-results alignment
   - Interpretation appropriateness
5. Provide constructive feedback:
   - Manuscript strengths
   - Areas for strengthening
   - Specific technical recommendations
   - Submission readiness assessment
   - Competitive quality rating (for target journal)
```

**reviewer outputs:**
- Quality assessment report
- Methodological feedback and recommendations
- Reporting compliance verification
- Specific revision suggestions
- Submission readiness rating
- Journal competitiveness assessment

### Step 3.2: Review Assessment Results

**Present peer review findings:**

```
🔍 Research Manuscript Quality Assessment

Overall Readiness for [Target Journal]: [High/Moderate/Low]

Manuscript Strengths:
- [Methodological strength 1]
- [Significant contribution 1]
- [Well-executed aspect 1]

Areas for Potential Strengthening:
- [Methodological consideration 1]
- [Evidence gap 1]
- [Clarity improvement suggestion 1]

Compliance Status:
- Journal Guidelines: ✓ [Met/Partially met/Not met]
- Reporting Standards ([CONSORT/PRISMA/STROBE/other]): ✓ [Status]
- APA Citation Format: ✓ [Status]

Key Technical Recommendations:
1. [Priority recommendation 1 with rationale]
2. [Priority recommendation 2 with rationale]

Competitive Assessment:
- Quality tier for target journal: [Tier assessment]
- Major revision likelihood: [High/Moderate/Low]
- Acceptance potential: [Assessment with reasoning]

Submission Readiness: [Ready to submit/Ready with minor revisions/Needs major revisions/Not ready]
```

**Get user decision:**
- Accept peer assessment?
- Implement recommended revisions?
- Consider alternative journal venues?
- Proceed to submission?

## Phase 4: Review, Refinement, and Final Delivery

### Step 4.1: User Review

**Get feedback:**
- Overall satisfaction with edits?
- Specific sections to revert or adjust?
- Academic voice preserved appropriately?
- Terminology consistency acceptable?
- Ready for submission or needs refinement?
- Any journal-specific requirements to address?

### Step 4.2: Refinement (if needed)

**If user requests changes:**

```
🔄 Refining manuscript edits based on feedback

User requests:
1. [Request 1]
2. [Request 2]
3. [...]

Implementing targeted adjustments...
```

**Re-run editor with adjusted parameters:**
- Lighter/heavier touch as requested
- Preserve specific academic phrasing
- Additional focus on specific IMRAD sections
- Maintain discipline-specific conventions

### Step 4.3: Final Delivery

**Package output for publication:**

```
🎯 Research manuscript ready for publication

Deliverables:
1. Final edited manuscript (Y words)
2. Track-changes version showing all edits
3. Before/after comparison document
4. Editing summary with academic rationale
5. Quality metrics and verification report
6. Submission checklist (optional)

Improvements achieved:
- Clarity: [specific section improvement]
- Academic rigor: [terminology/citation improvement]
- Flow: [structural improvement]
- Word efficiency: Z% reduction
- Publication readiness: [assessment]

Next steps:
- Journal submission formatting
- Final author review
- Co-author coordination
- Supplementary materials preparation
```

## Convergence Criteria

**This workflow succeeds when:**
- Manuscript clarity improved, especially in results/discussion
- Academic register and terminology preserved/enhanced
- IMRAD structure maintained with improved flow
- Citations formatted consistently
- Grammar and punctuation correct throughout
- Passive voice appropriate for academic style
- Word count optimized without sacrificing rigor
- Author satisfied with academic polish
- Ready for journal submission or distribution

## Success Indicators

- **Clarity**: All sections understood on first read
- **Rigor**: Technical accuracy preserved throughout
- **Flow**: Logical progression within each section
- **Consistency**: Terminology and voice uniform
- **Compliance**: Meets journal/venue requirements
- **Quality**: Professional academic presentation

## Common Academic Editing Scenarios

### Manuscript from Empirical Study
**Focus:**
- Methods clarity for reproducibility
- Results presentation without interpretation
- Discussion logic and significance
- Proper passive voice balance

### Systematic Review Manuscript
**Focus:**
- Literature organization and flow
- Consistency across studies discussed
- Table/figure integration
- Clear synthesis in discussion

### Meta-Analysis Manuscript
**Focus:**
- Statistical reporting clarity
- Methods reproducibility
- Results precision and specificity
- Discussion of implications

### Theoretical/Conceptual Manuscript
**Focus:**
- Argument development and flow
- Concept clarity and consistency
- Literature integration
- Implications and conclusions

## Editing Intensity for Academic Manuscripts

**Light Edit (Grammar + Academic Clarity)**
- Fix grammar, punctuation, academic register
- Correct obvious errors
- Verify citation formatting
- Minimal structural changes
- ~5-10% word reduction
- Preserve original argument structure
- **Time**: ~15-20 minutes per 1,000 words

**Medium Edit (Professional Academic Polish)**
- Grammar + clarity + academic voice + flow
- Apply all Strunk & White principles
- Moderate sentence restructuring per section
- ~15-25% word reduction
- Improve argument clarity without changing conclusions
- **Time**: ~25-35 minutes per 1,000 words

**Heavy Edit (Comprehensive Academic Restructuring)**
- All above + section reorganization + argument strengthening
- Aggressive editing while preserving rigor
- Significant flow improvement
- ~25-35% word reduction
- Prioritize clarity and impact of findings
- **Time**: ~35-50 minutes per 1,000 words

## Tips for Academic Manuscript Success

1. **Specify target journal** - Helps tailor editing to venue standards
2. **Identify reporting guidelines** - CONSORT, PRISMA, etc. if applicable
3. **Clarify academic discipline** - Ensures terminology preserved correctly
4. **Point out critical sections** - Methods precision, findings clarity, etc.
5. **Review by IMRAD** - Section-by-section validation preferred
6. **Accept most edits** - Elements of Style principles improve academic papers
7. **Verify citations** - Ensure formatting matches journal requirements

## Integration with Other Skills

**Edit-research-manuscript follows:**
- `academic` skill (systematic reviews, empirical studies, meta-analyses)
- `draft-and-edit` workflow (for additional academic polish)
- Independent manuscript drafting

**Edit-research-manuscript precedes:**
- Journal submission
- Conference presentation preparation
- Dissertation/thesis finalization
- Publication distribution

## Troubleshooting

**If edits compromise technical accuracy:**
- Identify specific technical sections requiring preservation
- Request lighter editing with "preserve precision" emphasis
- Provide discipline-specific glossary
- Ensure editor aware of field conventions

**If academic voice lost:**
- Specify "preserve scholarly tone" requirement
- Request conservative editing with fewer rewrites
- Identify author's preferred phrasing patterns
- Emphasize "enhance, don't replace" principle

**If citations incorrect after editing:**
- Request citation verification pass
- Provide citation format specification
- Ensure reference database accuracy
- Review bibliography completeness

**If IMRAD structure disrupted:**
- Confirm section boundaries clearly
- Request light-to-medium editing level
- Specify "structure preservation" priority
- Review section transitions carefully

## Quality Verification Checklist

**Content integrity:**
- [ ] No changes to research findings or conclusions
- [ ] Citations complete and formatted
- [ ] Technical terminology preserved
- [ ] Tables and figures intact
- [ ] Inline equations and code protected

**Academic standards:**
- [ ] Appropriate register and voice
- [ ] IMRAD structure maintained
- [ ] Methods reproducible
- [ ] Results objectively presented
- [ ] Discussion properly reasoned

**Writing quality:**
- [ ] Grammar and punctuation correct
- [ ] Clear, logical flow
- [ ] Appropriate word choice
- [ ] Sentence variety and structure
- [ ] Consistency throughout

**Publication readiness:**
- [ ] Word count appropriate
- [ ] Formatting clean
- [ ] References complete
- [ ] Ready for intended venue
- [ ] Meets submission requirements
