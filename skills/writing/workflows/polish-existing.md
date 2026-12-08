# Polish Existing Text Workflow

**Purpose**: Edit and refine already-drafted text for clarity, style, and impact

**Use when**: Have drafted text that needs professional editing but not content creation

## Workflow Overview

This workflow uses **editor** agent to perform comprehensive line-level editing following Strunk & White's Elements of Style.

**No content creation** - Only editing existing text.

## Prerequisites

**Before starting:**
- Have drafted text ready
- Understand target audience and purpose
- Know any style requirements or constraints
- Identify sections that need heavy vs. light editing

## Phase 1: Preparation

### Step 1.1: Assess Text

**Gather information:**
- What type of text is this? (academic, technical, business, creative)
- Who is the target audience?
- What is the primary purpose? (inform, persuade, instruct, etc.)
- Are there specific style guidelines to follow?
- Which sections need most attention?
- Any content that should NOT be changed? (quotes, technical specs, etc.)

### Step 1.2: Set Editing Parameters

**Determine editing level:**
- **Light edit** - Grammar, punctuation, minor clarity improvements
- **Medium edit** - Above plus concision, word choice, sentence structure
- **Heavy edit** - Above plus reorganization, flow, comprehensive rewriting

**Identify constraints:**
- Preserve author's voice? (Yes/No, how much?)
- Word count target? (reduce, maintain, expand)
- Technical terminology preservation?
- Citation format requirements?

## Phase 2: Editing (editor)

### Step 2.1: Load Elements of Style

```
📘 Loading editing standards...
   ✓ Elements of Style (Strunk & White)
   ✓ All 18 rules for rigorous application
```

**Actions:**
- Apply Strunk & White's Elements of Style principles directly (the model knows them — no external file to load): all 18 rules of usage, composition, and form, applied rigorously.

### Step 2.2: Perform Edit

**Launch editor agent** (via the Agent tool, subagent_type: editor):

```
Task: Edit existing text for clarity and style

Input: User-provided text

Editing level: [Light/Medium/Heavy]

Instructions:
1. Apply Strunk & White systematically:
   - Rule 13: Omit needless words
   - Rule 10: Use active voice (where appropriate)
   - Rule 11: Statements in positive form
   - Rule 12: Definite, specific, concrete language
   - Rules 1-7: Grammar and punctuation
   - Rules 14-18: Sentence structure and emphasis

2. Specific focus areas:
   [List from user requirements]

3. Preserve:
   [List what should NOT change]

4. Track all changes with rationale

Show:
- Before/after for each paragraph
- Specific improvements made
- Reasoning for significant changes
```

**editor outputs:**
- Edited text with tracked changes
- Before/after comparisons for each section
- Explanation of editing decisions
- Quality metrics (word count, passive voice %, sentence length, etc.)

### Step 2.3: Review Edits by Section

**Present section-by-section:**

```
✏️ Section 1: Introduction (edited)

Original (127 words):
[Original paragraph]

Edited (94 words, -26%):
[Edited paragraph]

Key changes:
- Converted 2 passive constructions to active (Rule 10)
- Removed "the fact that" (3 instances) (Rule 13)
- Tightened opening sentence (Rule 13)
- Improved specificity: "increased significantly" → "increased 40%" (Rule 12)

---

[Repeat for each section]
```

### Step 2.4: Provide Summary

**Overall statistics:**

```
📊 Editing Summary

Statistics:
- Original word count: X words
- Edited word count: Y words (Z% change)
- Passive voice: Reduced from A% to B%
- Average sentence length: C words → D words
- Readability: [Flesch-Kincaid or similar metric]

Elements of Style applications:
- Rule 10 (Active voice): E corrections
- Rule 11 (Positive form): F corrections
- Rule 13 (Omit needless words): G corrections
- Rule 12 (Specific language): H corrections
- Rules 14-18 (Structure): I corrections

Major improvements:
1. [Key improvement 1 with example]
2. [Key improvement 2 with example]
3. [...]
```

## Phase 3: Review and Refinement

### Step 3.1: User Review

**Get feedback:**
- Overall satisfaction with edits?
- Specific changes to revert?
- Sections needing more/less editing?
- Voice and tone preserved appropriately?
- Any additional focus areas?

### Step 3.2: Refinement (if needed)

**If user requests changes:**

```
🔄 Refining edits based on feedback

User requests:
1. [Request 1]
2. [Request 2]
3. [...]

Implementing...
```

**Re-run editor with adjusted parameters:**
- Lighter/heavier touch as requested
- Preserve specific phrasing
- Additional focus on specific issues
- Maintain more of original voice

### Step 3.3: Final Delivery

**Package output:**

```
🎯 Polished text ready

Deliverables:
1. Final edited version (Y words)
2. Track-changes version showing all edits
3. Before/after comparison document
4. Edit log with reasoning for major changes
5. Quality metrics report

Improvements achieved:
- Clarity: [specific improvement]
- Concision: Z% word reduction
- Readability: [metric improvement]
- Style: Strunk & White principles applied throughout
```

## Success Criteria

**This workflow succeeds when:**
- Text is clearer and more concise
- Elements of Style principles applied throughout
- Author's voice preserved (or enhanced)
- Grammar and punctuation correct
- User satisfied with polish level
- Ready for intended use

## Common Use Cases

### Academic Paper Polish
**Before submission:**
- Tighten arguments
- Improve flow between sections
- Ensure clarity for peer reviewers
- Verify consistent terminology

### Grant Proposal Refinement
**After initial draft:**
- Strengthen impact statements
- Improve clarity of methods
- Reduce word count to meet limits
- Enhance persuasive language (while maintaining objectivity)

### Technical Documentation
**For readability:**
- Clarify complex procedures
- Improve consistency
- Simplify without losing precision
- Better organize information

### Business Communications
**For professionalism:**
- Tighten language
- Improve clarity
- Enhance persuasiveness
- Ensure consistent tone

## Editing Intensity Guide

**Light Edit (Grammar + Basic Clarity)**
- Fix grammar and punctuation only
- Correct obvious errors
- Minimal restructuring
- ~5-10% word reduction
- Preserve original phrasing
- **Time**: ~10-15 minutes per 1,000 words

**Medium Edit (Standard Professional Edit)**
- Grammar + clarity + concision
- Apply all Strunk & White rules
- Moderate sentence restructuring
- ~15-25% word reduction
- Balance preservation with improvement
- **Time**: ~20-30 minutes per 1,000 words

**Heavy Edit (Comprehensive Rewrite)**
- All above + flow + organization
- Aggressive application of principles
- Significant restructuring
- ~25-40% word reduction
- Prioritize clarity over preservation
- **Time**: ~30-45 minutes per 1,000 words

## Tips for Best Results

1. **Be specific about editing level** - Saves back-and-forth
2. **Identify "do not touch" sections upfront** - Technical specs, quotes, etc.
3. **Provide context about audience** - Helps maintain appropriate tone
4. **Review systematically** - Section by section, not all at once
5. **Accept most edits** - Strunk & White principles are proven
6. **Query uncertain changes** - Better to ask than guess

## Integration with Other Workflows

**Polish-existing can follow:**
- `draft-and-edit` workflow (additional polish pass)
- User's independent drafting
- AI-generated initial drafts
- Collaborative writing sessions
- Translated text needing native polish

**Polish-existing can precede:**
- Final formatting for submission
- Distribution to stakeholders
- Publication preparation
- Presentation creation from written text

## Troubleshooting

**If edits are too aggressive:**
- Specify lighter editing level
- Identify sections to preserve more strictly
- Request "preserve author voice" emphasis
- Ask for conservative approach to technical content

**If edits miss key issues:**
- Provide specific examples of problems
- Request additional pass on specific sections
- Clarify audience expectations
- Point out style inconsistencies missed

**If word count reduction insufficient:**
- Request heavy edit instead of medium
- Identify specific wordy sections
- Ask for aggressive Rule 13 application
- Remove redundant sections before editing

**If technical accuracy compromised:**
- Identify technical terminology to preserve
- Request technical content review before editing
- Provide glossary of domain-specific terms
- Ask for "accuracy over elegance" approach

## Quality Metrics

**Track improvement:**
- Word count reduction (target: 15-30% for medium edit)
- Passive voice percentage (target: <10%)
- Average sentence length (target: 15-20 words)
- Readability scores (Flesch-Kincaid, Gunning-Fog)
- User satisfaction (subjective but important)

**Before/after examples essential** - Shows value of editing clearly.
