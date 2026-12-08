# Academic Manuscript Structure Template

Comprehensive template showing standard structure for different manuscript types.

**Use for**: All academic workflows as structural guide

---

## Universal Manuscript Elements (All Types)

### Title Page
```markdown
# [Manuscript Title: Clear, Descriptive, <20 Words]

## Authors
[First Author]¹*, [Second Author]², [Third Author]¹

¹ [Department], [Institution], [City], [Country]
² [Department], [Institution], [City], [Country]

* Corresponding author: [email@institution.edu]

## Author Contributions
[First Author]: Conceptualization, Methodology, Writing - Original Draft
[Second Author]: Data Analysis, Writing - Review & Editing
[Third Author]: Supervision, Funding Acquisition

## Conflict of Interest Statement
The authors declare no conflicts of interest.

## Funding Statement
This research was supported by [Grant Name, Grant Number, Funding Agency].

## Data Availability Statement
Data and code are available at [URL/repository].

## Word Count
Abstract: ___ words
Main text: ___ words
```

### Abstract (250 words max)
```markdown
## Abstract

**Background/Objective**: [1-2 sentences: rationale and research question]

**Method**: [2-3 sentences: study design, sample, measures, analysis]

**Results**: [3-4 sentences: key findings with statistics]

**Conclusions**: [1-2 sentences: interpretation and implications]

**Keywords**: [5-7 keywords, comma-separated]
```

---

## Manuscript Type 1: Systematic Review

### Structure
1. Introduction (1,500-2,000 words)
2. Methods (2,000-2,500 words)
3. Results (2,500-3,500 words)
4. Discussion (2,000-2,500 words)
5. References

### Template

````markdown
# [Title]: A Systematic Review

## Abstract
[See abstract template above]

## Introduction

### Background and Rationale (3-4 paragraphs)
[Paragraph 1]: Context and significance of the topic.
- Epidemiology, prevalence, public health impact
- Why this topic matters clinically/theoretically

[Paragraph 2]: Current state of knowledge.
- What is already known
- Existing treatments/interventions/theories

[Paragraph 3]: Gaps in the literature.
- What remains unclear or contested
- Why systematic synthesis is needed

[Paragraph 4]: Objectives of this review.
- Specific research questions (PICO format recommended)
- Scope and boundaries

## Methods

### Protocol and Registration
We conducted this systematic review following PRISMA 2020 guidelines (Page et al., 2021). [If registered: The protocol was registered with PROSPERO (registration number: CRD___). If not registered: The protocol was not prospectively registered.]

### Eligibility Criteria
**Population**: [Describe target population with inclusion/exclusion criteria]
**Intervention**: [Describe intervention(s) of interest]
**Comparison**: [Describe comparison/control conditions]
**Outcome**: [Describe primary and secondary outcomes]
**Study Design**: [e.g., Randomized controlled trials only]

### Information Sources
We searched [list databases] from [start date] to [end date]. Databases included:
1. Cortex (Zotero) local library (7,390+ papers, searched [date])
2. Semantic Scholar (200M+ papers, via ToolUniverse, searched [date])
3. [Other sources: reference lists, contacted authors, etc.]

### Search Strategy
Search terms: "[list terms]" OR "[synonyms]" AND "[outcome terms]" AND "[design filters]"

[Example: ("cognitive behavioral therapy" OR "CBT") AND ("depression" OR "major depressive disorder") AND ("randomized controlled trial" OR "RCT")]

Full search strategies for each database are provided in Supplementary File S1.

### Selection Process
Two reviewers independently screened titles and abstracts against eligibility criteria. We retrieved full texts for potentially eligible studies. Disagreements were resolved by consensus or third-reviewer arbitration. The selection process is summarized in a PRISMA flow diagram (Figure 1).

### Data Collection Process
Two reviewers independently extracted data using a standardized form (Supplementary File S2). Extracted data included: [list key variables]. Disagreements were resolved by discussion.

### Data Items
We extracted the following variables:
- Study characteristics: First author, year, country, design
- Participant characteristics: Sample size, age, gender, diagnosis
- Intervention characteristics: Type, duration, format, comparison
- Outcome measures: Instruments used, assessment timepoints
- Results: Means, SDs, effect sizes, statistical significance

### Risk of Bias Assessment
We assessed risk of bias using [tool name, e.g., Cochrane Risk of Bias 2 tool for RCTs]. Two reviewers independently rated each study across [number] domains: [list domains]. Overall judgments were classified as low risk, some concerns, or high risk. Results are presented in Supplementary Table S1.

### Synthesis Methods
We conducted [narrative synthesis / meta-analysis]. [If meta-analysis: Effect sizes were calculated as [type, e.g., Hedges' g] and pooled using a random-effects model. Heterogeneity was assessed using I² and τ². Forest plots display effect sizes and confidence intervals.] [If narrative: We synthesized findings thematically, organized by [structure, e.g., outcome type, intervention type].]

## Results

### Study Selection
[Reference PRISMA flow diagram]. Our search identified [n] records. After removing [n] duplicates, we screened [n] records, excluding [n] that did not meet inclusion criteria. We retrieved [n] full-text reports, of which [n] met inclusion criteria. [Final n] studies were included in qualitative synthesis [and [n] in meta-analysis, if applicable].

### Study Characteristics
Included studies: [k] studies, total N = [participants]. Publication years: [range]. Sample sizes: [range, median]. [Summarize key characteristics: populations, interventions, comparisons, outcomes].

[Table 1: Study Characteristics]

### Risk of Bias
[Summarize overall quality]. [Percentage] of studies had low risk of bias, [percentage] had some concerns, and [percentage] had high risk. Common concerns included [list issues, e.g., lack of blinding, high attrition].

[Figure 2: Risk of Bias Summary]

### Results of Individual Studies
[Organize by outcome or intervention type]

#### [Outcome/Intervention 1]
[Summarize findings from studies addressing this outcome/intervention. Include sample sizes, effect directions, statistical significance.]

#### [Outcome/Intervention 2]
[Repeat for additional outcomes/interventions]

### Synthesis of Results
[If meta-analysis: Pooled effect size = [value], 95% CI [lower, upper], p = [value]. Heterogeneity: I² = [value]%, τ² = [value], Q([df]) = [value], p = [value].]

[If narrative: Common themes across studies included [list themes]. Patterns suggest [interpretation].]

[Figure 3: Forest Plot] (if meta-analysis)

## Discussion

### Summary of Evidence
This systematic review of [k] studies (N = [total]) examined [topic]. Key findings: [1-2 sentences per major finding].

### Interpretation
[Compare to prior reviews/meta-analyses]
[Discuss consistency or inconsistency across studies]
[Propose mechanisms or explanations for findings]
[Address clinical or practical significance]

### Limitations
**Study-level limitations**: [Issues in individual studies: small samples, methodological weaknesses]
**Review-level limitations**: [Issues with review itself: language restrictions, search limitations, heterogeneity]

### Implications
**Clinical/Practical**: [How should practitioners use these findings?]
**Policy**: [What policy changes are supported?]
**Research**: [What future studies are needed? Specific gaps to address?]

### Conclusions
[Restate key findings]
[Final take-home message]

## References
[APA 7th edition format, alphabetical order]

## Supplementary Materials
- Supplementary File S1: Complete search strategies
- Supplementary File S2: Data extraction form
- Supplementary Table S1: Risk of bias assessments
- Supplementary Figure S1: Funnel plot (if meta-analysis with publication bias assessment)
````

---

## Manuscript Type 2: Empirical Study (RCT or Observational)

### Structure (IMRAD Format)
1. Introduction (1,000-1,500 words)
2. Method (2,000-3,000 words)
3. Results (2,000-2,500 words)
4. Discussion (1,500-2,000 words)
5. References

### Template

````markdown
# [Title]: [Study Design, e.g., A Randomized Controlled Trial]

## Abstract
[See abstract template above]

## Introduction

### Background (2-3 paragraphs)
[Paragraph 1]: The problem and its significance.
[Paragraph 2]: Relevant theory and prior research.
[Paragraph 3]: Gaps and study rationale.

### Current Study
The present study examined [specific hypotheses or research questions].

**Hypotheses**:
- H1: [First hypothesis]
- H2: [Second hypothesis]

## Method

### Participants
[Sample size with power justification]
[Recruitment method and setting]
[Inclusion/exclusion criteria]
[Demographic characteristics: age, gender, race/ethnicity, etc.]
[Attrition and final analyzed sample]

### Procedure
[Describe study flow: recruitment → enrollment → intervention/measurement → follow-up]
[IRB approval statement]
[Compensation/incentives]
[Timeline (e.g., data collection dates)]

### Measures

#### [Measure 1: Primary Outcome]
[Full name and citation]
[Number of items, response scale]
[What it assesses]
[Psychometric properties: reliability (α), validity]
[Scoring and interpretation]

#### [Measure 2: Secondary Outcome]
[Repeat format]

#### [Additional measures: demographics, covariates, manipulation checks]

### Intervention (if applicable)
[Describe intervention in detail: content, duration, format, delivery, fidelity monitoring]

### Data Analysis
[Software used: e.g., R version 4.3.2]
[Missing data handling: e.g., listwise deletion, multiple imputation]
[Primary analysis: e.g., hierarchical regression, ANOVA, t-test]
[Covariates included]
[Effect size measures: e.g., Cohen's d, partial η²]
[Alpha level: typically .05, two-tailed]
[Assumptions tested: normality, homoscedasticity, etc.]

## Results

### Preliminary Analyses
[Descriptive statistics: Table 1]
[Data screening: outliers, missing data patterns]
[Assumption checks: results of normality tests, etc.]
[Randomization check (if RCT): no differences between groups at baseline]

### Primary Analyses

#### [Hypothesis 1 Test]
[Report statistical test with all relevant statistics: test statistic, df, p-value, effect size, confidence interval]
[Example: Independent samples t-test revealed significant difference, t(198) = 3.42, p < .001, d = 0.48, 95% CI [0.21, 0.75].]
[Interpretation: brief statement of what this means]

#### [Hypothesis 2 Test]
[Repeat format]

### Secondary Analyses
[Additional analyses: moderation, mediation, exploratory tests]

## Discussion

### Summary of Findings
[Restate key results in plain language, no statistics]

### Interpretation and Theoretical Implications
[How do findings fit with or challenge existing theories?]
[What mechanisms might explain the results?]
[Compare to prior studies: consistent or inconsistent?]

### Practical Implications
[How can practitioners or policymakers use these findings?]
[Real-world applications]

### Limitations
[Sample characteristics: generalizability concerns]
[Measurement issues: self-report bias, etc.]
[Design limitations: cross-sectional vs. longitudinal, lack of control group, etc.]
[Unmeasured confounds]

### Future Directions
[Specific suggestions for follow-up research]
[Methodological improvements needed]
[Unanswered questions]

### Conclusions
[Final summary and take-home message]

## References
[APA 7th edition]

## Tables and Figures
- Table 1: Descriptive statistics and correlations
- Table 2: Regression results (if applicable)
- Figure 1: CONSORT flow diagram (if RCT)
- Figure 2: Results visualization (bar chart, scatterplot, etc.)
````

---

## Manuscript Type 3: Meta-Analysis

### Structure
1. Introduction (1,200-1,500 words)
2. Methods (2,500-3,000 words)
3. Results (3,000-4,000 words)
4. Discussion (2,000-2,500 words)
5. References

### Template

````markdown
# [Title]: A Meta-Analysis

## Abstract
[See abstract template above]

## Introduction
[Similar to systematic review, but emphasize quantitative synthesis rationale]

### Objectives
This meta-analysis aimed to:
1. Estimate the overall effect of [intervention/exposure] on [outcome]
2. Test moderators: [list potential moderators]
3. Assess publication bias

## Method

### [Follow systematic review template for: Protocol, Eligibility, Search, Selection, Data Extraction, Risk of Bias]

### Effect Size Calculation
We calculated [effect size type: e.g., Hedges' g, risk ratio, correlation] for each study.

[Formula or method for calculation]

When studies reported insufficient statistics, we converted [t-values, F-values, etc.] to effect sizes using standard formulas (Borenstein et al., 2009).

### Meta-Analytic Procedure
We used random-effects models (DerSimonian & Laird, 1986) to pool effect sizes, assuming heterogeneity in true effects across studies. Analyses conducted in R (version 4.3.2) with metafor package (Viechtbauer, 2010).

**Heterogeneity**: Assessed using Q-statistic (significance test), I² (percentage of variance due to heterogeneity), and τ² (between-study variance). I² interpretation: 25% = low, 50% = moderate, 75% = high (Higgins et al., 2003).

**Moderator analyses**: Mixed-effects models tested categorical moderators (e.g., intervention type). Meta-regression tested continuous moderators (e.g., intervention duration).

**Publication bias**: Assessed using funnel plot visual inspection, Egger's regression test, trim-and-fill analysis, and p-curve analysis.

**Sensitivity analyses**: (1) Excluding high risk of bias studies, (2) excluding outliers (>2 SDs from mean), (3) leave-one-out analysis.

## Results

### [Study Selection and Characteristics: Follow systematic review template]

### Overall Effect Size
Random-effects model: [effect size] = [value], 95% CI [lower, upper], Z = [value], p = [value].

[Interpretation]: [Describe magnitude using Cohen's guidelines or clinical benchmarks]

Prediction interval: 95% PI [lower, upper]. [Interpretation: range of true effects expected in future studies]

[Figure: Forest plot]

### Heterogeneity
Significant heterogeneity observed: Q([df]) = [value], p = [value]. I² = [value]% (substantial/moderate/low heterogeneity). τ² = [value] (between-study variance).

### Moderator Analyses

#### Categorical Moderators
[Subgroup analysis results]

**[Moderator 1, e.g., Intervention Type]**:
- Subgroup A: [effect size], 95% CI [lower, upper], k = [studies], p = [value]
- Subgroup B: [effect size], 95% CI [lower, upper], k = [studies], p = [value]
- Test for subgroup differences: Q_between([df]) = [value], p = [value]

[Interpretation]

#### Continuous Moderators
[Meta-regression results]

**[Moderator 2, e.g., Intervention Duration]**:
- β = [slope], SE = [value], p = [value], R² = [% variance explained]
- [Interpretation: e.g., Each additional week associated with [value] increase in effect size]

[Figure: Meta-regression scatterplot]

### Publication Bias

**Funnel plot**: Visual inspection revealed [symmetry/asymmetry].

**Egger's test**: Intercept = [value], SE = [value], t([df]) = [value], p = [value]. [Interpretation: significant asymmetry suggests publication bias]

**Trim-and-fill**: [n] studies imputed. Adjusted effect size: [value], 95% CI [lower, upper]. [Interpretation: effect remains significant after bias correction]

**P-curve**: [Significant right-skew / flat / left-skew], p = [value]. [Interpretation: evidential value present/absent despite publication bias]

[Figure: Funnel plot with trim-and-fill]

### Sensitivity Analyses

**Excluding high risk studies** (k = [remaining studies]): [effect size] = [value], 95% CI [lower, upper], p = [value]. [Conclusion: results robust/not robust]

**Excluding outliers** (k = [remaining studies]): [effect size] = [value], 95% CI [lower, upper], p = [value]. [Conclusion: results robust/not robust]

**Leave-one-out**: Range of pooled effects: [min] to [max]. [Conclusion: no single study unduly influences overall effect]

## Discussion
[Follow systematic review discussion template, with additional emphasis on:]
- Clinical significance of pooled effect size (e.g., NNT, comparison to other treatments)
- Implications of heterogeneity and moderators
- Impact of publication bias correction
- Robustness of findings to sensitivity analyses

## References
[APA 7th edition]
````

---

## Manuscript Type 4: Literature Review (Narrative)

### Structure
1. Introduction (1,000-1,500 words)
2. Thematic Sections (4,000-6,000 words total, divided into 3-5 major themes)
3. Discussion/Conclusions (1,500-2,000 words)
4. References

### Template

````markdown
# [Title]: A Narrative Review

## Abstract
[See abstract template above, adapted for narrative review]

## Introduction

### Background and Significance
[Why this topic matters]

### Scope and Organization
This narrative review synthesizes [describe scope]. We organize the review into [number] sections: [list themes]. Our goal is [conceptual integration / identify patterns / highlight gaps / etc.].

### Literature Search Strategy
We searched [databases/sources] using terms [list]. Inclusion criteria: [describe, but less rigid than systematic review]. This is a narrative (not systematic) review; search was not exhaustive.

## [Theme 1: Descriptive Heading]

### [Subtheme 1.1]
[Synthesize studies addressing this subtheme]
[Identify patterns, contradictions, methodological issues]
[Cite liberally, integrating multiple studies per paragraph]

### [Subtheme 1.2]
[Repeat]

## [Theme 2: Descriptive Heading]
[Repeat structure]

## [Theme 3: Descriptive Heading]
[Repeat structure]

## Discussion

### Summary of Key Themes
[Recap major findings across themes]

### Cross-Cutting Patterns
[Identify patterns spanning multiple themes]
[What unifies or contradicts across domains?]

### Theoretical Implications
[How do findings inform theory?]
[Propose new frameworks or revisions]

### Methodological Considerations
[Common methodological strengths/weaknesses across literature]
[Recommendations for future research design]

### Gaps and Future Directions
[What is missing from the literature?]
[Specific research questions for future studies]

### Practical Implications
[Applications for practitioners, policymakers]

### Conclusions
[Final synthesis and take-home message]

## References
[APA 7th edition]
````

---

## APA 7th Edition Formatting Reminders

### In-Text Citations
- **Single author**: (Smith, 2020)
- **Two authors**: (Smith & Jones, 2020)
- **Three or more authors**: (Smith et al., 2020)
- **Multiple works**: (Smith, 2018, 2020; Jones et al., 2019)
- **Quotation**: (Smith, 2020, p. 23)

### Reference List
- **Journal article**: Author, A. A., Author, B. B., & Author, C. C. (Year). Title of article. *Title of Journal, volume*(issue), page-page. https://doi.org/xxxxx
- **Book**: Author, A. A. (Year). *Title of book*. Publisher.
- **Chapter**: Author, A. A. (Year). Title of chapter. In E. E. Editor (Ed.), *Title of book* (pp. page-page). Publisher.

### Statistics Reporting
- Italicize statistics: *M*, *SD*, *t*, *F*, *p*, *r*, *d*, β, *n*, *N*, *df*
- Report exact p-values: p = .042 (not p < .05)
- Include effect sizes and confidence intervals
- Example: *t*(98) = 3.45, *p* = .001, *d* = 0.68, 95% CI [0.29, 1.07]

---

## Checklist: Manuscript Complete?

### Content
- [ ] Abstract within word limit (typically 250 words)
- [ ] All sections present (Introduction, Method, Results, Discussion)
- [ ] All hypotheses/research questions answered
- [ ] All tables and figures referenced in text
- [ ] All in-text citations in reference list
- [ ] Supplementary materials prepared (if applicable)

### Formatting
- [ ] APA 7th edition citations throughout
- [ ] Statistics italicized
- [ ] Effect sizes and CIs reported
- [ ] Tables and figures publication-quality
- [ ] Figure captions complete
- [ ] Word count within journal limits

### Quality
- [ ] Writing clear and concise
- [ ] No jargon without definition
- [ ] Transitions smooth between sections
- [ ] Limitations acknowledged
- [ ] Implications discussed

---

**Template version**: Standard academic manuscript structures
**Last updated**: 2025-11-13
**Maintained by**: academic skill
**Reference**: APA Publication Manual (7th ed., 2020)
