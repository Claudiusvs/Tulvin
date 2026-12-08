# Academic Manuscript Workflow

**Purpose**: Create complete, publication-ready academic manuscript with full compliance checking

**Use when**: Need complete academic manuscript from draft through final formatting

## Workflow Overview

This workflow orchestrates three phases:
1. **author** - Draft with APA citations + Elements of Style
2. **editor** - Line-level editing and style enforcement
3. **Final checks** - APA validation, reporting guidelines, formatting

**Complete academic pipeline** for publication submission.

## Prerequisites

**Before starting:**
- Research completed and data analyzed
- Target journal identified
- Reporting guidelines determined (CONSORT, PRISMA, STROBE, etc.)
- Reference manager configured (Zotero preferred)
- Co-authors and their contributions identified
- Data/code repository prepared (if required)

## Phase 1: Manuscript Drafting (author)

### Step 1.1: Load Standards

```
📚 Loading academic writing standards...
   ✓ APA 7th Edition Citations
   ✓ Elements of Style (Strunk & White)
   ✓ Reporting guidelines: [CONSORT/PRISMA/STROBE/etc.]
   ✓ Target journal requirements
```

**Actions:**
- Load `~/.claude/skills/cite/SKILL.md`
- Apply Strunk & White's Elements of Style principles directly (the model knows them — no external file to load): omit needless words, use active voice, put statements in positive form, use definite/specific/concrete language, and follow the rules of usage and composition.
- Review journal-specific requirements

### Step 1.2: Gather Requirements

**Clarify with user:**
- **Research question**: What is the primary research question?
- **Study design**: What type of study? (RCT, observational, meta-analysis, etc.)
- **Target journal**: Which journal for submission?
- **Word limit**: Maximum length?
- **Sections required**: Standard IMRaD or journal-specific?
- **Reporting guidelines**: Which apply? (CONSORT, PRISMA, STROBE, STARD, etc.)
- **Supplementary materials**: Needed?

### Step 1.3: Structure Manuscript

**Standard academic structure:**

1. **Title Page**
   - Title (<20 words, descriptive, no abbreviations)
   - Authors and affiliations
   - Corresponding author contact
   - Running head (if required)
   - Word count

2. **Abstract** (structured or unstructured, 150-300 words)
   - Background/Objective
   - Methods
   - Results
   - Conclusions
   - Keywords (3-6)

3. **Introduction**
   - Background and rationale
   - Literature review and gap identification
   - Research question/hypothesis
   - Study objectives

4. **Methods**
   - Study design
   - Participants (recruitment, eligibility, demographics)
   - Procedures/interventions
   - Measures/instruments
   - Statistical analysis plan
   - Ethical approval

5. **Results**
   - Participant flow
   - Baseline characteristics
   - Primary outcomes
   - Secondary outcomes
   - Adverse events (if applicable)
   - Statistical findings (APA format)

6. **Discussion**
   - Summary of key findings
   - Interpretation in context of literature
   - Strengths and limitations
   - Implications for practice/research
   - Conclusions

7. **Supplementary Sections**
   - Acknowledgments
   - Author contributions (CRediT taxonomy)
   - Conflicts of interest
   - Funding statement
   - Data availability statement

8. **References** (APA 7th edition)

### Step 1.4: Draft Content

**Launch author agent** (via the Agent tool, subagent_type: author):

```
Task: Draft complete academic manuscript

Context:
- Research question: [...]
- Study type: [...]
- Target journal: [...]
- Word limit: [...]
- Reporting guideline: [...]

Content to include:
- [List data, findings, references, etc.]

Instructions:
1. Follow journal-specific structure
2. Apply APA 7th citations throughout
3. Use Elements of Style principles:
   - Active voice for clarity
   - Omit needless words
   - Specific, concrete language
4. Include all required sections
5. Generate methods from analysis code (if provided)
6. Create APA-compliant statistical reporting
7. Check reporting guideline compliance

Outputs needed:
- Complete manuscript draft
- References section (APA 7th)
- Tables and figure captions
- Supplementary materials list
```

**author outputs:**
- Drafted manuscript (~3,000-8,000 words depending on journal)
- All sections complete
- APA citations applied throughout
- References section formatted
- Tables and figures captioned
- Reporting guideline items addressed

### Step 1.5: Review Draft

```
📝 Manuscript draft complete

Structure:
- Abstract: X words
- Introduction: Y words
- Methods: Z words
- Results: A words
- Discussion: B words
- Total: C words

Citations: D references cited
Tables: E tables
Figures: F figures

Reporting guideline: [X% complete]
Next: Line-level editing for style and clarity
```

**Get user approval** before proceeding to editing.

## Phase 2: Line-Level Editing (editor)

### Step 2.1: Professional Edit

**Launch editor agent** (via the Agent tool, subagent_type: editor):

```
Task: Edit academic manuscript for clarity and style

Input: Manuscript from author

Instructions:
1. Apply Strunk & White rigorously:
   - Rule 13: Omit needless words (academic writing often wordy)
   - Rule 10: Active voice (where appropriate for academic context)
   - Rule 11: Positive statements
   - Rule 12: Specific, concrete language
2. Preserve:
   - All citations (do not edit)
   - Technical terminology
   - Statistical reporting format
   - Author's academic voice
3. Improve:
   - Flow between sections
   - Clarity of arguments
   - Concision without losing nuance
   - Transition sentences
4. Track all changes

Show before/after for each section.
```

**editor outputs:**
- Edited manuscript with tracked changes
- Section-by-section before/after
- Word count changes
- Quality metrics
- Explanation of major edits

### Step 2.2: Review Edits

```
✏️ Editing complete

Statistics:
- Original: X words
- Edited: Y words (Z% reduction)
- Passive voice: Reduced from A% to B%
- Average sentence length: C → D words

Major improvements:
1. Tightened Introduction (reduced 15% while preserving content)
2. Clarified methods descriptions (improved replicability)
3. Strengthened Discussion conclusions (more direct assertions)

Ready for compliance checks.
```

## Phase 3: Compliance and Formatting

### Step 3.1: APA Citation Validation

**Checklist:**
- [ ] All in-text citations match References
- [ ] No orphaned references
- [ ] APA 7th format correct (author-date, et al. rules, etc.)
- [ ] DOIs included where available
- [ ] References alphabetized correctly
- [ ] Hanging indent formatting
- [ ] Journal abbreviations correct

**Run validation:**
```
📚 APA validation...
   ✓ Checked X in-text citations
   ✓ Verified Y references
   ⚠️ Issues found:
      - 2 missing DOIs (not available)
      - 1 formatting inconsistency (fixed)
   ✓ All citations validated
```

### Step 3.2: Reporting Guideline Compliance

**Check applicable guideline:**

**For CONSORT (RCTs):**
- [ ] All 25 checklist items addressed
- [ ] Flow diagram included
- [ ] Trial registration number cited
- [ ] Protocol available

**For PRISMA (Systematic Reviews):**
- [ ] All 27 checklist items addressed
- [ ] Flow diagram showing search results
- [ ] Search strategy detailed
- [ ] Risk of bias assessment

**For STROBE (Observational):**
- [ ] All 22 checklist items addressed
- [ ] Study design clearly stated
- [ ] Variables defined
- [ ] Statistical methods justified

**For STARD (Diagnostic):**
- [ ] All 30 checklist items addressed
- [ ] Flow of participants diagram
- [ ] Test accuracy reported
- [ ] Reference standard described

```
📋 Reporting guideline compliance...
   Guideline: CONSORT 2010

   Progress: 24/25 items addressed
   ⚠️ Missing:
      - Item 23b: Trial protocol access information

   Action: Add protocol repository link
```

### Step 3.3: Journal-Specific Formatting

**Verify compliance:**
- [ ] Word limit met
- [ ] Abstract format correct (structured/unstructured)
- [ ] Heading levels follow guidelines
- [ ] Table format matches journal style
- [ ] Figure resolution adequate (300+ DPI)
- [ ] Supplementary file naming correct
- [ ] Line numbers added (if required)
- [ ] Double-spacing applied (if required)

### Step 3.4: Supplementary Sections

**Verify all required:**
- [ ] **Acknowledgments**: Funding sources, technical support
- [ ] **Author Contributions**: Using CRediT taxonomy
  - Conceptualization
  - Methodology
  - Software
  - Validation
  - Formal analysis
  - Investigation
  - Resources
  - Data curation
  - Writing - original draft
  - Writing - review & editing
  - Visualization
  - Supervision
  - Project administration
  - Funding acquisition
- [ ] **Conflicts of Interest**: Disclosed for all authors
- [ ] **Funding Statement**: All sources listed
- [ ] **Data Availability**: Repository and access information
- [ ] **Ethics Statement**: IRB approval number

### Step 3.5: Final Quality Check

**Comprehensive review:**
- [ ] All content accurate
- [ ] No fabricated information
- [ ] Statistics correctly reported
- [ ] Figures and tables referenced
- [ ] Supplementary materials listed
- [ ] Contact information correct
- [ ] Keywords appropriate
- [ ] Running head within length limit

## Phase 4: Packaging for Submission

### Step 4.1: Compile Submission Package

**Prepare files:**

1. **Main manuscript** (Word/LaTeX/PDF as required)
2. **Cover letter** to editor
3. **Title page** (separate file if required)
4. **Figure files** (individual, high-resolution)
5. **Supplementary materials**
6. **CONSORT/PRISMA checklist** (if applicable)
7. **Conflict of interest forms**
8. **Copyright transfer agreement** (if required)

### Step 4.2: Create Cover Letter

**Template:**
```
Dear [Editor Name],

We submit for consideration our manuscript titled "[Full Title]" for publication in [Journal Name].

[Brief summary of findings and significance - 3-4 sentences]

This manuscript reports original research that has not been published previously and is not under consideration elsewhere. All authors have approved the manuscript and agree to its submission.

[Suggested reviewers or other journal-specific requirements]

We believe this work will interest [Journal] readers because [specific relevance to journal scope].

Thank you for considering our manuscript.

Sincerely,
[Corresponding Author]
```

### Step 4.3: Final Delivery

```
🎯 Manuscript ready for submission

Package contents:
1. Main manuscript (7,842 words)
   - All sections complete
   - APA citations validated
   - Reporting guidelines met
   - Journal formatting applied

2. Supplementary files:
   - Cover letter
   - CONSORT checklist and flow diagram
   - Supplementary Tables S1-S3
   - Supplementary Figures S1-S2
   - Analysis code repository link

3. Quality assurance:
   ✓ APA 7th edition compliance
   ✓ Elements of Style principles applied
   ✓ CONSORT 25/25 items addressed
   ✓ Word limit met (limit: 8,000, actual: 7,842)
   ✓ All author contributions documented

Ready for: [Journal Name] submission
```

## Success Criteria

**Manuscript is publication-ready when:**
- All required sections complete and well-written
- APA citations correct throughout
- Reporting guidelines fully addressed
- Elements of Style principles applied
- Journal formatting requirements met
- Supplementary materials prepared
- Ethical and transparency standards met
- User satisfied with quality

## Common Variations

### For Different Study Types

**Meta-Analysis Additions:**
- PRISMA flow diagram
- Risk of bias assessment
- Forest plots
- Sensitivity analyses
- Publication bias assessment

**Qualitative Research:**
- COREQ checklist (32 items)
- Reflexivity statement
- Coding process documentation
- Representative quotes

**Case Reports:**
- CARE checklist (13 items)
- Patient timeline
- Informed consent statement

### For Different Disciplines

**Medical/Clinical:**
- Clinical trial registration
- Patient consent forms
- Ethics committee approval
- ICMJE authorship criteria

**Social Sciences:**
- Preregistration (OSF, AsPredicted)
- Open materials/data
- Sample size justification
- Replication information

**Natural Sciences:**
- Data repository requirement
- Code availability
- Reproducibility statement
- Materials list

## Time Estimates

**Complete academic manuscript workflow:**
- Phase 1 (Drafting): 2-4 hours for 5,000-8,000 words
- Phase 2 (Editing): 1-2 hours for line-level edit
- Phase 3 (Compliance): 1-2 hours for all checks
- Phase 4 (Packaging): 30-60 minutes
- **Total**: ~5-9 hours for complete workflow

**Revision after peer review**: Add 2-3 hours for addressing reviewer comments.

## Tips for Best Results

1. **Have analysis complete before starting** - Don't draft until data finalized
2. **Choose journal early** - Affects structure and formatting from start
3. **Use reporting guidelines during design** - Easier to comply from beginning
4. **Keep references organized** - Use Zotero throughout research
5. **Draft supplementary materials early** - Don't leave to last minute
6. **Get co-author input before editing** - Major changes easier during draft
7. **Follow journal checklist** - Most journals provide author checklists

## Integration with PAI

**This workflow can follow:**
- `research` skill → synthesize-results
- `academic` skill → empirical-study OR systematic-review
- `analyst` agent → analysis complete

**This workflow outputs to:**
- Journal submission system
- Preprint server (bioRxiv, PsyArXiv, etc.)
- Institutional repository
- Peer review process

## Troubleshooting

**If manuscript too long:**
- Move content to supplementary materials
- Apply Rule 13 more aggressively (omit needless words)
- Combine methods subsections
- Trim literature review

**If reporting guideline compliance fails:**
- Review checklist item by item
- Add missing information to methods
- Create required diagrams (flow, timeline)
- Reference protocol/preregistration

**If journal formatting unclear:**
- Review author guidelines carefully
- Download recent article from journal as template
- Contact journal editorial office
- Use journal template if provided

**If co-author conflicts arise:**
- Use track changes for all edits
- Share draft early for feedback
- Clarify authorship contributions upfront
- Use CRediT taxonomy for transparency

## Quality Assurance Checklist

**Before submission, verify:**
- [ ] Research question clearly stated
- [ ] Methods replicable
- [ ] Results complete and accurate
- [ ] Discussion balanced (not overstated)
- [ ] Limitations honestly acknowledged
- [ ] Ethical standards met
- [ ] All authors approved
- [ ] No plagiarism or fabrication
- [ ] Data/code available as promised
- [ ] Conflicts declared
- [ ] Funding acknowledged

**Publication-ready = Yes to all items above.**
