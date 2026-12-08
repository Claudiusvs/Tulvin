# PRISMA 2020 Flow Diagram Template

This template follows the PRISMA 2020 guidelines for reporting systematic reviews and meta-analyses.

## ASCII Text Version (For Markdown Documents)

```
                    ┌─────────────────────────────────────────┐
                    │   IDENTIFICATION                        │
                    └─────────────────────────────────────────┘
                                    │
        ┌───────────────────────────┼───────────────────────────┐
        │                           │                           │
┌───────▼────────┐         ┌────────▼────────┐        ┌────────▼────────┐
│  Records from  │         │  Records from   │        │  Records from   │
│  Database 1    │         │  Database 2     │        │  other sources  │
│  (n = ___)     │         │  (n = ___)      │        │  (n = ___)      │
└───────┬────────┘         └────────┬────────┘        └────────┬────────┘
        │                           │                           │
        └───────────────────────────┼───────────────────────────┘
                                    │
                        ┌───────────▼────────────┐
                        │  Records removed       │
                        │  before screening:     │
                        │  - Duplicates (n=___)  │
                        │  - Other (n=___)       │
                        └───────────┬────────────┘
                                    │
                    ┌───────────────▼────────────────┐
                    │   SCREENING                    │
                    │                                │
                    │   Records screened             │
                    │   (n = ___)                    │
                    └───────────┬────────────────────┘
                                │
                    ┌───────────▼────────────────┐
                    │   Records excluded         │
                    │   (n = ___)                │
                    │                            │
                    │   Exclusion reasons:       │
                    │   - Reason 1 (n = ___)     │
                    │   - Reason 2 (n = ___)     │
                    │   - Reason 3 (n = ___)     │
                    └────────────────────────────┘
                                │
                    ┌───────────▼────────────────┐
                    │   Reports sought           │
                    │   for retrieval            │
                    │   (n = ___)                │
                    └───────────┬────────────────┘
                                │
                    ┌───────────▼────────────────┐
                    │   Reports not retrieved    │
                    │   (n = ___)                │
                    └────────────────────────────┘
                                │
                    ┌───────────▼────────────────┐
                    │   Reports assessed         │
                    │   for eligibility          │
                    │   (n = ___)                │
                    └───────────┬────────────────┘
                                │
                    ┌───────────▼────────────────┐
                    │   Reports excluded         │
                    │   (n = ___)                │
                    │                            │
                    │   Exclusion reasons:       │
                    │   - Reason 1 (n = ___)     │
                    │   - Reason 2 (n = ___)     │
                    │   - Reason 3 (n = ___)     │
                    └────────────────────────────┘
                                │
                    ┌───────────▼────────────────┐
                    │   INCLUDED                 │
                    │                            │
                    │   Studies included in      │
                    │   review (n = ___)         │
                    │                            │
                    │   Reports of included      │
                    │   studies (n = ___)        │
                    └────────────────────────────┘
```

---

## Instructions for Use

### 1. Replace All `___` with Actual Numbers

Example:
- `Records from Database 1 (n = ___)` → `Records from Database 1 (n = 1,234)`
- `Duplicates (n=___)` → `Duplicates (n=345)`

### 2. Customize Database Sources

Replace "Database 1", "Database 2" with actual sources:
- Cortex (Zotero) local library
- Semantic Scholar
- PubMed
- Web of Science
- Cochrane Library
- etc.

### 3. Specify Exclusion Reasons

Common exclusion reasons (screening phase):
- Wrong publication type (not RCT, not empirical study, etc.)
- Wrong population (age, diagnosis, etc.)
- Wrong intervention (not the intervention of interest)
- Wrong outcome (outcome not measured)
- Wrong language (non-English, if excluding)
- Conference abstract only (no full text)

Common exclusion reasons (eligibility phase):
- Insufficient data for effect size calculation
- Duplicate publication (same data as another included study)
- High risk of bias (if excluding poor-quality studies)
- Wrong control group
- Intervention co-administered with other treatments (confounded)

### 4. Adjust Flow Stages for Your Review Type

**For reviews without full-text retrieval stage** (all records retrieved):
- Remove "Reports sought for retrieval" and "Reports not retrieved" boxes
- Connect "Records screened" directly to "Reports assessed for eligibility"

**For reviews with only database searching** (no other sources):
- Remove "Records from other sources" box
- Combine database records into single box

**For meta-analyses**:
- Add final box: "Studies included in meta-analysis (n = ___)"
- Note if some studies included in qualitative synthesis but not meta-analysis

---

## Example: Filled-In PRISMA Flow Diagram

```
                    ┌─────────────────────────────────────────┐
                    │   IDENTIFICATION                        │
                    └─────────────────────────────────────────┘
                                    │
        ┌───────────────────────────┼───────────────────────────┐
        │                           │                           │
┌───────▼────────┐         ┌────────▼────────┐        ┌────────▼────────┐
│  Records from  │         │  Records from   │        │  Records from   │
│  Cortex(Zot)  │         │  Semantic       │        │  manual search  │
│  (n = 1,245)   │         │  Scholar        │        │  (n = 12)       │
└───────┬────────┘         │  (n = 892)      │        └────────┬────────┘
        │                  └────────┬────────┘                 │
        └───────────────────────────┼───────────────────────────┘
                                    │
                        ┌───────────▼────────────┐
                        │  Records removed       │
                        │  before screening:     │
                        │  - Duplicates (n=567)  │
                        │  - Marked as ineligible│
                        │    by automation (n=0) │
                        └───────────┬────────────┘
                                    │
                    ┌───────────────▼────────────────┐
                    │   SCREENING                    │
                    │                                │
                    │   Records screened             │
                    │   (n = 1,582)                  │
                    └───────────┬────────────────────┘
                                │
                    ┌───────────▼────────────────┐
                    │   Records excluded         │
                    │   (n = 1,498)              │
                    │                            │
                    │   Exclusion reasons:       │
                    │   - Not RCT (n = 678)      │
                    │   - Wrong population       │
                    │     (n = 412)              │
                    │   - Wrong intervention     │
                    │     (n = 298)              │
                    │   - Wrong outcome (n=110)  │
                    └────────────────────────────┘
                                │
                    ┌───────────▼────────────────┐
                    │   Reports sought           │
                    │   for retrieval            │
                    │   (n = 84)                 │
                    └───────────┬────────────────┘
                                │
                    ┌───────────▼────────────────┐
                    │   Reports not retrieved    │
                    │   (n = 6)                  │
                    └────────────────────────────┘
                                │
                    ┌───────────▼────────────────┐
                    │   Reports assessed         │
                    │   for eligibility          │
                    │   (n = 78)                 │
                    └───────────┬────────────────┘
                                │
                    ┌───────────▼────────────────┐
                    │   Reports excluded         │
                    │   (n = 36)                 │
                    │                            │
                    │   Exclusion reasons:       │
                    │   - Insufficient data      │
                    │     (n = 18)               │
                    │   - Duplicate publication  │
                    │     (n = 12)               │
                    │   - High risk of bias      │
                    │     (n = 6)                │
                    └────────────────────────────┘
                                │
                    ┌───────────▼────────────────┐
                    │   INCLUDED                 │
                    │                            │
                    │   Studies included in      │
                    │   qualitative synthesis    │
                    │   (n = 42)                 │
                    │                            │
                    │   Studies included in      │
                    │   meta-analysis (n = 38)   │
                    └────────────────────────────┘
```

---

## Integration with Manuscript

### Where to Place PRISMA Flow Diagram

**Location in manuscript**: Methods section → Study Selection subsection

**Example text referencing diagram**:

> The study selection process is summarized in Figure 1. Our search identified 2,149 records (Cortex/Zotero: 1,245; Semantic Scholar: 892; manual search: 12). After removing 567 duplicates, we screened 1,582 records by title and abstract, excluding 1,498 that did not meet inclusion criteria. We retrieved 84 reports for full-text review, of which 6 could not be obtained. We assessed 78 reports for eligibility, excluding 36 (18 with insufficient data for effect size calculation, 12 duplicate publications, and 6 with high risk of bias). A total of 42 studies met inclusion criteria for qualitative synthesis, and 38 provided sufficient data for meta-analysis.

### Figure Caption

**Figure 1**. PRISMA 2020 flow diagram showing study selection process. RCT = randomized controlled trial.

---

## Digital Tools for Creating Flow Diagrams

### Option 1: PRISMA Flow Diagram Generator (Online)
- URL: http://prisma.thetacollaborative.ca/
- Free web-based tool
- Exports to PNG, DOCX, PDF

### Option 2: Microsoft Word/PowerPoint
- Use SmartArt → Process → Basic Flowchart
- Manually add boxes and arrows
- Time-consuming but highly customizable

### Option 3: R Package (prismadiagramR)
```r
install.packages("PRISMAstatement")
library(PRISMAstatement)

prisma(found = 2149,
       found_other = 12,
       no_dupes = 1582,
       screened = 1582,
       screen_exclusions = 1498,
       full_text = 78,
       full_text_exclusions = 36,
       qualitative = 42,
       quantitative = 38)
```

### Option 4: academic Skill Automatic Generation
- academic skill **automatically generates** PRISMA flow diagrams from handoff packages
- No manual data entry required
- Numbers populated from research skill output

---

## PRISMA 2020 Updates from PRISMA 2009

Key changes:
1. **"Studies" instead of "articles"** (recognizes multiple reports per study)
2. **Registry searches** included (not just databases)
3. **Automation tools** acknowledged (AI-assisted screening)
4. **Detailed exclusion reasons** required at eligibility stage
5. **Pre-print and grey literature** explicitly mentioned

---

## Common Mistakes to Avoid

### ❌ Mistake 1: Numbers Don't Add Up
**Problem**: Records screened ≠ Records after duplicates removed
**Solution**: Double-check all numbers. Use spreadsheet to track.

### ❌ Mistake 2: Vague Exclusion Reasons
**Problem**: "Did not meet inclusion criteria" (too vague)
**Solution**: Specify exact reasons (wrong population, wrong intervention, etc.)

### ❌ Mistake 3: Missing "Reports Not Retrieved"
**Problem**: Assuming all records can be retrieved
**Solution**: Report paywalled articles, missing full texts

### ❌ Mistake 4: Inconsistent Terminology
**Problem**: Mixing "studies", "articles", "records", "reports"
**Solution**: Use PRISMA 2020 terminology:
  - **Records** = individual citations retrieved
  - **Reports** = full-text documents
  - **Studies** = unique research projects (may have multiple reports)

---

## Checklist: PRISMA Flow Diagram Complete?

- [ ] All boxes have numbers (no `___` placeholders)
- [ ] Numbers add up correctly (check arithmetic)
- [ ] Database sources specified (not generic "Database 1")
- [ ] Exclusion reasons detailed and specific
- [ ] Duplicates removed count reported
- [ ] Records not retrieved count reported (if applicable)
- [ ] Distinction between qualitative synthesis and meta-analysis (if applicable)
- [ ] Figure caption provided
- [ ] Referenced in Methods text

---

**Template version**: PRISMA 2020
**Last updated**: 2025-11-13
**Maintained by**: academic skill
