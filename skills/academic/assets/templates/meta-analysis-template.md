# [Title]: A Meta-Analysis

## Abstract

**Background:** [Context and rationale - why is quantitative synthesis needed?]

**Objectives:** [Research questions addressed by meta-analysis - what effects are being pooled?]

**Methods:** [PRISMA protocol + meta-analysis specifics - search strategy, inclusion criteria, effect size metric, pooling model]

**Results:** [Key findings - k studies, n participants, pooled effect size with CI, heterogeneity statistics]

**Conclusions:** [Main implications with consideration of heterogeneity and publication bias]

**Keywords:** [5-7 keywords for indexing]

---

## Introduction

### Background
[Provide context for the meta-analysis topic. What is the intervention/exposure and outcome of interest? Why is quantitative synthesis needed?]

### Previous Reviews
[Summarize previous systematic reviews or meta-analyses on this topic. What did they find? What gaps remain?]

### Need for Current Meta-Analysis
[Why is this meta-analysis needed now? New studies published? Different inclusion criteria? Improved methods?]

### Objectives
[Clearly state meta-analysis objectives using PICO framework:
- Population: Who?
- Intervention/Exposure: What?
- Comparison: Compared to what?
- Outcome: What outcomes pooled?]

### Hypotheses
[If applicable, state directional predictions about pooled effects or moderators]

---

## Methods

### Protocol and Registration
[PROSPERO registration number if applicable, or statement that protocol was documented but not registered. Include link if registered.]

Example: "This meta-analysis was registered on PROSPERO (CRD42025XXXXX) and follows PRISMA 2020 and MOOSE reporting guidelines."

### Eligibility Criteria

**Inclusion:**
- Study design: [RCTs, observational studies, etc. - must report quantitative data]
- Population: [Age, diagnosis, characteristics]
- Intervention/Exposure: [Type, duration, format]
- Comparison: [Control condition, alternative intervention]
- Outcome: [Primary outcome(s) with quantitative data]
- Effect size availability: [Studies must report effect sizes OR sufficient data to calculate them (means, SDs, ns OR event counts)]
- Publication timeframe: [e.g., January 2010 to December 2024]
- Language: [e.g., English]

**Exclusion:**
- [Specific exclusions, e.g., qualitative studies, case reports, insufficient quantitative data, non-peer-reviewed]

### Information Sources
- **Databases:** [List all databases searched, e.g., Cortex (Zotero), Semantic Scholar, PubMed, PsycINFO, CINAHL]
- **Search dates:** [Date range, e.g., January 1, 2010 to December 31, 2024]
- **Other sources:** [Citation tracking, grey literature, contact with authors for unpublished data]

### Search Strategy

[Provide full Boolean search strategy used]

Example:
```
("cognitive behavioral therapy" OR "CBT" OR "cognitive therapy") 
AND 
("depression" OR "major depressive disorder" OR "MDD") 
AND 
("randomized controlled trial" OR "RCT" OR "efficacy")
AND
("outcome" OR "effect" OR "mean" OR "standard deviation")
```

### Selection Process

**Title/Abstract Screening:**
[Describe screening procedure - single vs dual reviewers, conflict resolution process]

**Full-Text Screening:**
[Describe full-text retrieval and assessment process, with focus on quantitative data availability]

**Inter-Rater Reliability:**
[If multiple reviewers, report Cohen's kappa or percent agreement]

### Data Collection Process

[Describe data extraction procedure - who extracted data, pilot testing, dual extraction, conflict resolution]

**Data Extraction Form:**
[List main variables extracted - see supplementary materials for full form]

### Data Items

[List all variables extracted from each study:]
- Study characteristics: [author, year, country, setting, design]
- Participant characteristics: [n per group, age, gender, diagnosis, inclusion/exclusion criteria]
- Intervention details: [type, duration, intensity, format, control condition]
- Outcome data:
  - **Effect sizes** (if reported): [Cohen's d, Hedges' g, odds ratios, risk ratios, correlation coefficients]
  - **Raw data for calculation**: [M1, SD1, n1, M2, SD2, n2 OR events/totals]
  - **Measurement tools and timepoints**
- Moderator variables: [study quality, publication year, intervention characteristics, sample characteristics]
- Funding sources and conflicts of interest

### Risk of Bias Assessment

[Specify quality assessment tool used]

**Tool:** [e.g., Cochrane RoB 2 for RCTs, ROBINS-I for observational studies]

**Domains assessed:**
- [List domains relevant to study designs included]

**Rating scale:** [Low risk / Some concerns / High risk]

### Effect Size Calculation

**Effect Size Metric:**
[Specify primary effect size metric and justify choice]

- **Standardized Mean Difference (SMD):** Hedges' g [if continuous outcomes on different scales]
- **Mean Difference (MD):** Raw mean difference [if continuous outcomes on same scale]
- **Odds Ratio (OR):** [if dichotomous outcomes]
- **Risk Ratio (RR):** [if dichotomous outcomes]
- **Correlation Coefficient (r):** [if examining associations]

**Calculation Procedures:**
[Describe how effect sizes calculated from raw data]

Example: "When studies reported means and standard deviations, Hedges' g was calculated using the formula: g = (M1 - M2) / SDpooled × correction factor. Standard errors were calculated from sample sizes and effect sizes."

**Multiple Outcomes:**
[How were multiple outcomes from same study handled?]

Example: "When studies reported multiple eligible outcomes, we selected the primary outcome specified by authors. If no primary outcome specified, we used the most clinically relevant outcome as determined by consensus."

**Multiple Timepoints:**
[How were multiple timepoints handled?]

Example: "When studies reported multiple timepoints, we extracted the longest follow-up data available."

### Meta-Analytic Methods

**Pooling Model:**
[Specify and justify choice]

- **Random-Effects Model:** [Default for most meta-analyses - assumes distribution of true effects]
  - Method: [Restricted maximum likelihood (REML), DerSimonian-Laird, etc.]
  - Rationale: "Random-effects model chosen to account for expected heterogeneity across studies in populations, interventions, and designs"

**Weighting:**
[Explain inverse variance weighting]

Example: "Studies were weighted by inverse variance, giving larger studies with smaller standard errors more weight in pooled estimates."

**Statistical Software:**
[Specify software and packages]

Example: "Analyses conducted in R version 4.3.1 using metafor package version 4.4-0 (Viechtbauer, 2010)."

### Heterogeneity Assessment

**Metrics:**
- **I² statistic:** Percentage of variance due to heterogeneity (not sampling error)
- **τ² (tau-squared):** Between-study variance
- **Cochran's Q test:** Significance test for heterogeneity (α = .10)

**Interpretation Criteria:**
- I² <25%: Low heterogeneity
- I² 25-75%: Moderate heterogeneity
- I² >75%: High heterogeneity

### Subgroup Analyses

[List planned subgroup analyses to explore heterogeneity]

**Moderators:**
- [Moderator 1, e.g., Study quality (low vs high risk of bias)]
- [Moderator 2, e.g., Intervention duration (<8 weeks vs ≥8 weeks)]
- [Moderator 3, e.g., Population type (clinical vs subclinical)]

**Criteria for Subgroup Analysis:**
- Minimum k ≥ 10 studies for meta-regression
- Minimum k ≥ 4 studies per subgroup for categorical moderators

**Test for Subgroup Differences:**
[Q-between statistic with p-value]

### Meta-Regression

[If k ≥ 10, planned meta-regression analyses]

**Continuous Moderators:**
- [e.g., Publication year, sample size, intervention duration in weeks, mean age]

**Model:**
[Describe meta-regression model - univariate or multivariate]

### Publication Bias Assessment

[If k ≥ 10, planned publication bias assessment]

**Methods:**
- **Funnel plot:** Visual assessment of asymmetry
- **Egger's regression test:** Quantitative test for funnel plot asymmetry (α = .10)
- **Trim-and-fill analysis:** Estimate adjusted effect size after imputing missing studies

**Interpretation:**
[Criteria for determining presence of publication bias]

### Sensitivity Analyses

[List planned sensitivity analyses]

**Analyses:**
1. **Leave-one-out analysis:** Remove each study iteratively to identify influential studies
2. **Risk of bias sensitivity:** Re-run including only low risk of bias studies
3. **Fixed vs random effects:** Compare results from both models
4. **Outlier removal:** Re-run excluding statistical outliers (if identified)

---

## Results

### Study Selection

[PRISMA flow diagram showing:]
- Records identified from databases
- Records screened (title/abstract)
- Records excluded (with reasons, particularly "insufficient quantitative data")
- Full texts assessed
- Studies excluded at full-text stage (with reasons)
- Studies included in systematic review
- Studies included in meta-analysis (highlight this as final count)

[Insert Figure 1: PRISMA Flow Diagram]

**Summary:** [Brief text summary]

Example: "The search identified 1,847 records, of which 156 were assessed at full-text level. Of these, 32 studies (n = 4,521 participants) reporting quantitative data on the primary outcome were included in the meta-analysis."

### Study Characteristics

[Table summarizing included studies with columns:]
- Author, Year
- Country
- Study Design
- Sample Size (n per group)
- Participant Characteristics (age, gender, diagnosis)
- Intervention (type, duration, intensity)
- Control Condition
- Outcome Measure
- Follow-up Duration
- Effect Size (extracted or calculated)
- Risk of Bias Rating

[Insert Table 1: Characteristics of Included Studies]

[Narrative summary of study characteristics]

Example: "The 32 included studies were published between 2010 and 2024, predominantly from North America (k = 18) and Europe (k = 10). Most studies were randomized controlled trials (k = 28), with sample sizes ranging from 42 to 387 participants (median = 108). Intervention duration ranged from 6 to 16 weeks (M = 10.3, SD = 2.8)."

### Risk of Bias

[Summarize quality assessment results]

[Insert Figure 2: Risk of Bias Summary - traffic light plot or stacked bar chart]

**Summary:** [Text summary]

Example: "Most studies were rated low risk of bias overall (k = 20, 62.5%). Common concerns included lack of blinding of participants and personnel (k = 12, 37.5%) due to nature of intervention, and selective outcome reporting (k = 7, 21.9%). No studies were rated high risk of bias on more than two domains."

### Meta-Analysis Results

#### Primary Outcome: [Outcome Name]

[Insert Figure 3: Forest Plot]

**Pooled Effect Size:**

- **k studies:** [number of studies]
- **n participants:** [total sample size]
- **Effect size:** [Metric] = [value], 95% CI [lower, upper]
- **Z-test:** Z = [value], p [= or < ] [value]
- **Interpretation:** [Small/medium/large effect based on conventions]

Example: "Meta-analysis of 32 RCTs (n = 4,521) showed that CBT significantly reduced depression symptoms compared to control conditions (Hedges' g = 0.62, 95% CI [0.48, 0.76], Z = 8.42, p < .001). This represents a medium-to-large effect."

**Heterogeneity:**

- **I²:** [value]% (95% CI [lower, upper])
- **τ²:** [value]
- **Cochran's Q:** Q([df]) = [value], p [= or < ] [value]
- **Interpretation:** [Low/moderate/high heterogeneity]

Example: "Heterogeneity was moderate (I² = 54%, 95% CI [38%, 67%], τ² = 0.08, Q(31) = 67.89, p < .001), suggesting variability in true effects across studies."

#### Secondary Outcomes (if applicable)

[Repeat meta-analysis results section for each secondary outcome]

### Subgroup Analyses

[If conducted, report comparisons across categorical moderators]

[Insert Table 2: Subgroup Analysis Results]

**Subgroup: [Moderator Name]**

[For each subgroup level:]
- **[Subgroup 1]:** k = [number], effect size = [value], 95% CI [lower, upper], I² = [value]%
- **[Subgroup 2]:** k = [number], effect size = [value], 95% CI [lower, upper], I² = [value]%

**Test for Subgroup Differences:**
Q-between([df]) = [value], p [= or < ] [value]

**Interpretation:** [Do subgroups differ significantly? What does this mean?]

Example: "Subgroup analysis by intervention duration revealed significantly larger effects for interventions ≥8 weeks (k = 22, g = 0.71, 95% CI [0.55, 0.87]) compared to interventions <8 weeks (k = 10, g = 0.42, 95% CI [0.21, 0.63]), Q-between(1) = 4.87, p = .027."

### Meta-Regression

[If conducted, report continuous moderator analyses]

[Insert Figure 4: Meta-Regression Scatter Plot with Regression Line]

**Moderator: [Continuous Moderator Name]**

- **Regression coefficient (β):** [value], SE = [value]
- **95% CI:** [lower, upper]
- **Test statistic:** Z = [value], p [= or < ] [value]
- **R²:** [value]% (variance explained by moderator)

**Interpretation:** [Does moderator significantly predict effect sizes? Direction and magnitude?]

Example: "Meta-regression indicated that publication year significantly moderated effect sizes (β = 0.03, SE = 0.01, Z = 2.45, p = .014, R² = 18%). More recent studies reported larger effects, with effect sizes increasing by approximately 0.03 SD per year."

### Publication Bias Assessment

[If k ≥ 10, report publication bias analyses]

[Insert Figure 5: Funnel Plot]

**Visual Inspection:**
[Describe funnel plot symmetry]

Example: "Visual inspection of the funnel plot revealed slight asymmetry, with a potential gap in the lower-right quadrant suggesting possible underrepresentation of small studies with small or null effects."

**Egger's Regression Test:**
- **Test statistic:** t([df]) = [value]
- **p-value:** [value]
- **Interpretation:** [Evidence for/against asymmetry]

Example: "Egger's regression test indicated significant funnel plot asymmetry, t(30) = 2.34, p = .026, suggesting possible publication bias."

**Trim-and-Fill Analysis:**
- **Imputed studies:** k = [number]
- **Adjusted effect size:** [Metric] = [value], 95% CI [lower, upper]
- **Change from original:** [Describe magnitude of change]

Example: "Trim-and-fill analysis imputed 5 missing studies on the right side of the funnel plot, resulting in an adjusted pooled effect of g = 0.54 (95% CI [0.39, 0.69]), compared to the original g = 0.62. This suggests the presence of publication bias, though the adjusted estimate remains statistically significant and represents a medium effect."

### Sensitivity Analyses

[Report all planned sensitivity analyses]

[Insert Table 3: Sensitivity Analysis Results]

#### Leave-One-Out Analysis

[Describe influence of individual studies]

Example: "Leave-one-out analysis revealed that no single study disproportionately influenced the pooled estimate. Removal of any individual study resulted in pooled effects ranging from g = 0.58 to g = 0.65, all remaining statistically significant (ps < .001)."

[Optional: Insert Figure 6: Leave-One-Out Forest Plot]

#### Risk of Bias Sensitivity

**Low Risk of Bias Studies Only:**
- **k studies:** [number]
- **Effect size:** [value], 95% CI [lower, upper]
- **Comparison to main analysis:** [Similar/different]

Example: "Sensitivity analysis including only studies rated low risk of bias (k = 20) yielded similar results (g = 0.59, 95% CI [0.42, 0.76]) to the main analysis (g = 0.62), suggesting findings are robust to study quality."

#### Fixed-Effect Model

**Comparison:**
- **Random-effects:** [value], 95% CI [lower, upper]
- **Fixed-effect:** [value], 95% CI [lower, upper]
- **Interpretation:** [How do results compare?]

Example: "Fixed-effect model produced similar point estimate (g = 0.61) but narrower confidence interval (95% CI [0.54, 0.68]) compared to random-effects model, as expected given moderate heterogeneity."

#### Outlier Removal

[If outliers identified]

Example: "Two studies were identified as statistical outliers (effect sizes >2 SDs from mean). Removal of these studies slightly reduced the pooled effect (g = 0.57, 95% CI [0.45, 0.69]) and heterogeneity (I² = 42%), with effect remaining statistically significant."

---

## Discussion

### Summary of Evidence

[Summarize main findings in plain language]

Example: "This meta-analysis of 32 RCTs (n = 4,521) found that CBT produces moderate-to-large reductions in depression symptoms compared to control conditions (g = 0.62). Effects were robust across sensitivity analyses and present even after adjusting for potential publication bias (adjusted g = 0.54)."

### Interpretation in Context

[Compare to previous meta-analyses, discuss consistency/inconsistency with prior evidence]

### Heterogeneity Interpretation

[What explains variability in effect sizes? What did moderator analyses reveal?]

Example: "Moderate heterogeneity (I² = 54%) suggests variability in true effects across studies. Subgroup analyses revealed that intervention duration significantly moderated effects, with longer interventions (≥8 weeks) showing larger benefits. Study quality, publication year, and sample characteristics did not significantly moderate effects."

### Publication Bias Interpretation

[What is the evidence for publication bias? How does it affect conclusions?]

Example: "Evidence of publication bias was detected (Egger's test p = .026, asymmetric funnel plot). Trim-and-fill analysis suggested the pooled effect may be modestly overestimated due to missing small studies with null results. However, the adjusted estimate (g = 0.54) remains statistically significant and clinically meaningful, suggesting CBT efficacy is not solely due to publication bias."

### Theoretical Implications

[What do findings mean for theory?]

### Clinical Implications

[What do findings mean for practice? Treatment recommendations?]

### Limitations

**Study-Level Limitations:**
[Limitations of included studies - common biases, design weaknesses, measurement issues]

**Review-Level Limitations:**
- **Search strategy:** [e.g., language restrictions, databases searched]
- **Inclusion criteria:** [e.g., study designs excluded, outcomes excluded]
- **Heterogeneity:** [e.g., high I² complicates interpretation of pooled estimate]
- **Publication bias:** [e.g., evidence of missing small studies]
- **Data availability:** [e.g., contacted authors for missing data, response rate]

**Impact of Limitations:**
[How do these limitations affect confidence in findings?]

### Future Research Directions

[Specific, actionable recommendations based on gaps identified]

- [Suggestion 1 with rationale]
- [Suggestion 2 with rationale]
- [Suggestion 3 with rationale]

### Conclusions

[Clear, concise take-home message considering heterogeneity and publication bias]

---

## References

[APA 7th edition reference list, alphabetical order]

---

## Tables

**Table 1.** Characteristics of Studies Included in Meta-Analysis

[Columns: Author/Year, Country, Design, Sample (n), Participants, Intervention, Control, Outcome, Follow-up, Effect Size (95% CI), Risk of Bias]

**Table 2.** Subgroup Analysis Results

[Columns: Subgroup, k, Effect Size (95% CI), I², Q-between, p]

**Table 3.** Sensitivity Analysis Results

[Columns: Analysis, k, Effect Size (95% CI), I², Comparison to Main Analysis]

---

## Figures

**Figure 1.** PRISMA Flow Diagram

[PRISMA 2020 flow diagram highlighting studies with quantitative data included in meta-analysis]

**Figure 2.** Risk of Bias Summary

[Traffic light plot or stacked bar chart showing risk of bias ratings]

**Figure 3.** Forest Plot - Primary Outcome

[Forest plot showing individual study effect sizes with 95% CIs, study weights, and pooled estimate (diamond). Include heterogeneity statistics.]

**Figure 4.** Meta-Regression: [Moderator] vs Effect Size

[Scatter plot with regression line, bubble sizes proportional to study weights]

**Figure 5.** Funnel Plot

[Funnel plot with pseudo 95% CI, individual studies plotted, imputed studies from trim-and-fill if applicable]

**Figure 6.** Leave-One-Out Sensitivity Analysis (optional)

[Forest plot showing pooled estimate with each study removed iteratively]

---

## Supplementary Materials

**Supplementary File S1:** PRISMA 2020 Checklist with page numbers

**Supplementary File S2:** Full search strategies for all databases

**Supplementary File S3:** Data extraction form template

**Supplementary File S4:** List of excluded studies with reasons

**Supplementary File S5:** Risk of bias ratings for individual studies with justifications

**Supplementary File S6:** Extracted effect sizes and raw data for all included studies

**Supplementary File S7:** R code for all meta-analytic analyses

---

## Author Contributions

[CRediT taxonomy recommended:]
- Conceptualization: [Initials]
- Data curation: [Initials]
- Formal analysis: [Initials]
- Investigation: [Initials]
- Methodology: [Initials]
- Project administration: [Initials]
- Software: [Initials]
- Validation: [Initials]
- Visualization: [Initials]
- Writing – original draft: [Initials]
- Writing – review & editing: [Initials]

## Conflict of Interest Statement

[Either "The authors declare no conflicts of interest" OR specify any conflicts]

## Funding Statement

[Grant numbers and funding sources OR "This research received no specific grant from any funding agency in the public, commercial, or not-for-profit sectors"]

## Data Availability Statement

[Where effect sizes, data extraction, and analysis code can be accessed]

Example: "Effect size data, data extraction forms, and R analysis code are available on the Open Science Framework: https://osf.io/xxxxx"

---

**Notes for academic skill:**
- Fill all bracketed placeholders [like this] with actual content
- Delete instructional text (e.g., "Insert Figure X")
- Ensure PRISMA 2020 checklist 100% complete for all applicable items
- Validate APA 7th edition citations before completion
- Generate PRISMA flow diagram emphasizing quantitative data availability
- Populate Table 1 from validator output (extracted effect sizes)
- Generate forest plot using analyst
- Include heterogeneity statistics (I², τ², Q) for ALL meta-analyses
- Conduct publication bias assessment if k ≥ 10 (funnel plot, Egger's test, trim-and-fill)
- Conduct sensitivity analyses (leave-one-out, risk of bias, fixed vs random)
- Report moderator analyses if k ≥ 10 (subgroup analysis for categorical, meta-regression for continuous)
- Provide R code or analysis scripts in supplementary materials for reproducibility
