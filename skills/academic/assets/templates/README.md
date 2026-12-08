# Academic-Pipeline Templates

Publication-ready templates for all research types and reporting guidelines.

---

## Overview

This directory contains 8 comprehensive manuscript templates covering systematic reviews, meta-analyses, empirical studies, and literature syntheses. All templates follow discipline-specific reporting guidelines (PRISMA, CONSORT, STROBE) and IMRAD structure.

---

## Template Categories

### Reporting Guideline Templates

**1. PRISMA Flow Diagram** (`prisma-flow-template.md`)
- **Use for:** Systematic reviews and meta-analyses
- **Guideline:** PRISMA 2020
- **Purpose:** Document literature screening process
- **Components:**
  - Identification (database searches, registers, other sources)
  - Screening (duplicates removed, records screened, excluded)
  - Included (studies included in review/meta-analysis)
  - Reasons for exclusions at each stage
- **Output:** Complete PRISMA flow diagram with counts

**2. CONSORT Flowchart** (`consort-flowchart-template.md`)
- **Use for:** Randomized controlled trials (RCTs)
- **Guideline:** CONSORT 2010
- **Purpose:** Document participant flow through trial
- **Components:**
  - Enrollment (assessed for eligibility, excluded, randomized)
  - Allocation (intervention groups, received allocated intervention)
  - Follow-up (lost to follow-up, discontinued intervention)
  - Analysis (analyzed, excluded from analysis)
- **Output:** CONSORT-compliant participant flowchart

**3. Forest Plot Structure** (`forest-plot-template.md`)
- **Use for:** Meta-analyses
- **Guideline:** Cochrane/PRISMA meta-analysis extension
- **Purpose:** Visualize effect sizes across studies
- **Components:**
  - Study-level effect sizes with 95% CIs
  - Pooled effect size (fixed-effect or random-effects model)
  - Heterogeneity statistics (I², τ², Q-test)
  - Subgroup analyses
- **Output:** ASCII/markdown forest plot structure

### Complete Manuscript Templates

**4. Systematic Review Manuscript** (`systematic-review-template.md`)
- **Use for:** PRISMA-compliant systematic reviews
- **Guideline:** PRISMA 2020 (27-item checklist)
- **Structure:**
  - Title & Abstract (structured)
  - Introduction (rationale, objectives, PICO)
  - Methods (search strategy, eligibility criteria, screening, data extraction, quality assessment)
  - Results (study selection, study characteristics, synthesis)
  - Discussion (summary, limitations, conclusions)
  - References
  - Appendices (PRISMA checklist, search strings, quality assessment forms)
- **Length:** 5,000-8,000 words

**5. Meta-Analysis Manuscript** (`meta-analysis-template.md`)
- **Use for:** Quantitative synthesis with effect size pooling
- **Guideline:** PRISMA + meta-analysis extension
- **Structure:**
  - Title & Abstract (structured)
  - Introduction (background, objectives, hypotheses)
  - Methods (search strategy, eligibility, effect size extraction, meta-analytic model, heterogeneity assessment, publication bias)
  - Results (search results, study characteristics, pooled effect sizes, heterogeneity, subgroup analyses, sensitivity analyses)
  - Discussion (interpretation, limitations, clinical implications)
  - References
  - Appendices (forest plots, funnel plots, quality assessment)
- **Length:** 6,000-10,000 words

**6. Empirical Study Manuscript** (`empirical-study-template.md`)
- **Use for:** Original research with data collection
- **Guideline:** CONSORT (RCTs) or STROBE (observational)
- **Structure:**
  - Title & Abstract (structured)
  - Introduction (background, gaps, hypotheses)
  - Methods (design, participants, measures, procedure, statistical analysis plan)
  - Results (participant characteristics, descriptive statistics, hypothesis tests, effect sizes, supplementary analyses)
  - Discussion (findings interpretation, theoretical implications, limitations, future directions)
  - References
  - Appendices (supplementary tables, additional analyses, materials)
- **Length:** 5,000-7,000 words

**7. Literature Synthesis Manuscript** (`literature-synthesis-template.md`)
- **Use for:** Narrative reviews, theoretical papers
- **Guideline:** None formal (disciplinary conventions)
- **Structure:**
  - Title & Abstract
  - Introduction (scope, significance, organization)
  - Thematic sections (3-5 major themes, each with subsections)
  - Synthesis & integration (cross-cutting themes, theoretical framework)
  - Conclusions & future directions
  - References
- **Length:** 8,000-12,000 words

### General Format Template

**8. Manuscript Structure (IMRAD)** (`manuscript-structure-template.md`)
- **Use for:** Any empirical research paper
- **Format:** Introduction, Methods, Results, And Discussion
- **Structure:**
  - Title page (title, authors, affiliations, keywords)
  - Abstract (background, methods, results, conclusions)
  - Introduction (context, gap, objectives, hypotheses)
  - Methods (design, participants, materials, procedure, analysis)
  - Results (organized by hypothesis/research question)
  - Discussion (interpretation, comparison to literature, limitations, implications)
  - References (APA 7th edition)
  - Tables & Figures (numbered, captioned)
  - Appendices (supplementary materials)
- **Length:** Varies by journal (typically 5,000-8,000 words)

---

## How to Use These Templates

### Step 1: Select Template Based on Research Type

| Research Type | Primary Template | Supporting Templates |
|---------------|------------------|---------------------|
| Systematic Review | `systematic-review-template.md` | `prisma-flow-template.md` |
| Meta-Analysis | `meta-analysis-template.md` | `prisma-flow-template.md`, `forest-plot-template.md` |
| Empirical Study (RCT) | `empirical-study-template.md` | `consort-flowchart-template.md` |
| Empirical Study (observational) | `empirical-study-template.md` | (STROBE checklist external) |
| Literature Synthesis | `literature-synthesis-template.md` | - |
| Any empirical paper | `manuscript-structure-template.md` | - |

### Step 2: Customize Template

**Replace placeholders:**
- `[project-name]` → Your study title
- `[topic]` → Research topic/domain
- `[intervention]` → Intervention being studied
- `[outcome]` → Primary outcome measure
- `[population]` → Study population
- `[date]` → Search date or data collection period

**Fill sections:**
- Each template has `[TODO: ...]` markers indicating what to write
- Follow section-specific guidance in comments
- Maintain structure for reporting guideline compliance

### Step 3: Validate Completeness

**Use reporting checklists:**
- Systematic Review → PRISMA 2020 27-item checklist (in template appendix)
- Meta-Analysis → PRISMA + 9 meta-analysis extension items
- RCT → CONSORT 2010 25-item checklist
- Observational study → STROBE 22-item checklist

**Ensure:**
- All MUST items completed (100%)
- All SHOULD items addressed (≥95%)
- Templates provide structure, not content - customize fully

---

## Template Features

### APA 7th Edition Compliance

All templates follow APA 7th edition standards:
- In-text citations: (Author, Year) or Author (Year)
- References: Hanging indent, DOI/URL when available
- Headings: Level 1-5 hierarchy
- Tables & Figures: Numbered consecutively, clear captions

**See:** `~/.claude/skills/cite/SKILL.md` for complete citation guide

### Reporting Guideline Integration

Templates include:
- Checklists embedded in appendices
- Section headers matching guideline requirements
- Prompts for all required reporting items
- Cross-references to guideline items

### Journal-Agnostic Design

Templates are designed for:
- Broad disciplinary use (psychology, medicine, social sciences, etc.)
- Easy adaptation to journal-specific requirements
- Standard IMRAD or thematic structure accepted by most journals

**Journal-specific formatting:**
- Copy template content to journal's submission template
- Adjust citation style if needed (most use APA 7th)
- Add journal-specific sections (e.g., data availability, author contributions)

---

## Examples of Template Usage

### Example 1: Systematic Review

```
1. Start with: systematic-review-template.md
2. Fill in: Search strategy section from research skill outputs
3. Complete: PRISMA flow diagram using prisma-flow-template.md
4. Write: Synthesis section based on extracted data
5. Validate: PRISMA 2020 checklist (27/27 items)
6. Result: Publication-ready systematic review manuscript
```

### Example 2: Meta-Analysis

```
1. Start with: meta-analysis-template.md
2. Extract: Effect sizes from included studies
3. Create: Forest plot using forest-plot-template.md
4. Calculate: Pooled effect sizes and heterogeneity (I², τ²)
5. Complete: PRISMA flow using prisma-flow-template.md
6. Validate: PRISMA + meta-analysis extension (36/36 items)
7. Result: Complete meta-analysis with forest plots
```

### Example 3: Randomized Trial

```
1. Start with: empirical-study-template.md
2. Select: CONSORT reporting guideline
3. Create: Participant flow using consort-flowchart-template.md
4. Write: Methods section following CONSORT items
5. Report: Results with effect sizes and 95% CIs
6. Validate: CONSORT 2010 checklist (25/25 items)
7. Result: CONSORT-compliant RCT manuscript
```

---

## Quality Assurance

### Pre-Submission Checks

Before submitting manuscript based on templates:

1. **Reporting guideline compliance:**
   - ✅ All required items completed
   - ✅ Checklist completed and included (if journal requires)
   - ✅ Flow diagrams/figures match template structure

2. **APA 7th edition compliance:**
   - ✅ All in-text citations formatted correctly
   - ✅ Reference list complete and formatted
   - ✅ Tables and figures follow APA guidelines

3. **Content completeness:**
   - ✅ All `[TODO]` markers removed or completed
   - ✅ All placeholders replaced with actual content
   - ✅ Appendices included if required

4. **Word count:**
   - ✅ Meets journal requirements (typically 5,000-10,000 words)
   - ✅ Abstract within limit (150-250 words)
   - ✅ Title concise (<20 words)

### Common Template Mistakes

❌ **Don't just fill placeholders** - Templates provide structure, not content
❌ **Don't skip reporting items** - All MUST items are required for publication
❌ **Don't omit checklists** - Many journals require completed checklists
❌ **Don't forget data availability** - Most journals now require this section
❌ **Don't ignore word limits** - Templates may exceed journal limits; edit accordingly

✅ **Do customize fully** - Make templates your own
✅ **Do validate against checklists** - Use reporting guidelines as quality checks
✅ **Do cite appropriately** - Every claim needs citation
✅ **Do include limitations** - Transparency builds credibility
✅ **Do get feedback** - Review with colleagues before submission

---

## Integration with Academic-Pipeline Workflows

Templates integrate seamlessly with academic workflows:

| Workflow | Template Used | Auto-Generated Sections |
|----------|---------------|------------------------|
| `systematic-review.md` | `systematic-review-template.md` | Search strategy, PRISMA flow, quality assessment |
| `meta-analysis.md` | `meta-analysis-template.md` | Effect size tables, forest plots, heterogeneity stats |
| `empirical-study.md` | `empirical-study-template.md` | Statistical results, effect sizes, participant flow |
| `literature-synthesis.md` | `literature-synthesis-template.md` | Thematic organization, synthesis sections |

**Workflow outputs automatically populate templates:**
- research skill → Literature corpus, search strategy
- methodologist → Methods section, study design
- analyst → Results tables, statistical reporting
- author → Complete manuscript in template format

---

## Version History

- **v1.0.0 (2025-11-12)**: Initial template collection (Phase 6)
  - 8 templates covering all research types
  - PRISMA, CONSORT, STROBE compliance
  - APA 7th edition formatting
  - IMRAD structure

---

## See Also

- **SKILL.md**: Academic-pipeline skill overview and routing
- **workflows/**: Step-by-step procedures for each research type
- **examples/**: Worked examples showing template usage
- **README.md**: Comprehensive 5,700-line reference guide

---

**Maintained By**: Academic-pipeline skill
**Last Updated**: 2025-11-13
**Template Count**: 8 publication-ready formats
