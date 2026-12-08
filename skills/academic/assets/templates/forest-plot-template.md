# Forest Plot Template for Meta-Analysis

Forest plots visualize effect sizes from individual studies and pooled estimates in meta-analyses.

**Use for**: Meta-analysis workflow to display study-level and overall effects

---

## ASCII Text Version (For Markdown Documents)

```
Study                                  Effect Size [95% CI]       Weight

Subgroup 1: [Category Name]
  Author 1 (Year)                      ●------                    4.2%
  Author 2 (Year)                         ●----                   5.8%
  Author 3 (Year)                           ●---                  6.1%
  Author 4 (Year)                      ●-------                   3.9%
Subtotal (Subgroup 1)                       ◆--                  20.0%
Heterogeneity: I² = 45%, p = .08

Subgroup 2: [Category Name]
  Author 5 (Year)                         ●-----                  5.2%
  Author 6 (Year)                            ●--                  7.4%
  Author 7 (Year)                          ●----                  6.3%
  Author 8 (Year)                         ●-----                  5.5%
Subtotal (Subgroup 2)                        ◆-                  24.4%
Heterogeneity: I² = 38%, p = .12

Overall Effect (All Studies)                  ◆                 100.0%
Heterogeneity: I² = 64%, p < .001
Test for overall effect: Z = 8.45, p < .001

        |         |         |         |         |         |
      -1.0      -0.5       0.0       0.5       1.0       1.5
            Favors Control        Favors Intervention
```

**Legend**:
- ● = Individual study effect size (point estimate)
- Horizontal lines = 95% confidence intervals
- ◆ = Pooled effect size (subtotal or overall)
- Size of symbol ∝ study weight (larger = more weight)

---

## Key Components to Include

### 1. Study Identification Column
- **Format**: Author(s) (Year)
- **Example**: Smith et al. (2019)
- **Alternative**: First author only if space limited

### 2. Effect Size and Confidence Interval
- **Numeric display**: 0.54 [0.28, 0.80]
- **Interpretation**: Effect size = 0.54, 95% CI spans 0.28 to 0.80
- **Format**: Use 2 decimal places for precision

### 3. Weight Column
- **Percentage of total**: Each study's contribution to pooled estimate
- **Sum to 100%** across all studies
- **Larger studies typically = higher weight** (more precise estimates)

### 4. Visual Representation
- **Point estimate**: Square or circle (size proportional to weight)
- **Confidence interval**: Horizontal line extending from point
- **Pooled estimate**: Diamond (width = CI, center = pooled effect)

### 5. Effect Size Scale (X-Axis)
- **Null effect**: Vertical line at 0 (or 1 for risk ratios)
- **Scale**: Choose range to display all CIs comfortably
- **Labels**: "Favors Control" (left) and "Favors Intervention" (right)

### 6. Heterogeneity Statistics
- **I² statistic**: Percentage of variation due to heterogeneity
- **p-value**: Test of heterogeneity (Q-statistic)
- **Display**: Below each subgroup and overall

### 7. Test for Overall Effect
- **Z-statistic**: Magnitude of overall effect
- **p-value**: Statistical significance
- **Display**: Below overall pooled estimate

---

## Example: Complete Forest Plot Data

```
Study                           Hedges' g [95% CI]         Weight

MBSR (8-week standardized program)
  Kabat-Zinn (2010)             0.54 [0.18, 0.90]           2.8%
  Davidson (2012)               0.72 [0.38, 1.06]           2.5%
  Hölzel (2014)                 0.61 [0.29, 0.93]           3.1%
  Zeidan (2015)                 0.68 [0.35, 1.01]           2.9%
  Tang (2017)                   0.59 [0.24, 0.94]           2.7%
  Gotink (2018)                 0.70 [0.38, 1.02]           3.0%
Subtotal (MBSR)                 0.64 [0.49, 0.79]          17.0%
Heterogeneity: I² = 58%, τ² = 0.012, p = .04

MBCT (8-week with cognitive therapy)
  Segal (2015)                  0.81 [0.47, 1.15]           2.4%
  Teasdale (2016)               0.68 [0.35, 1.01]           2.6%
  Kuyken (2017)                 0.74 [0.42, 1.06]           2.7%
  Strauss (2018)                0.65 [0.31, 0.99]           2.5%
  Williams (2019)               0.78 [0.45, 1.11]           2.6%
Subtotal (MBCT)                 0.71 [0.54, 0.88]          12.8%
Heterogeneity: I² = 62%, τ² = 0.018, p = .03

Brief Mindfulness (≤4 weeks)
  Zeidan (2019)                 0.42 [0.10, 0.74]           3.1%
  Johnson (2020)                0.38 [0.08, 0.68]           3.3%
  Lee (2020)                    0.35 [0.03, 0.67]           3.0%
  Brown (2021)                  0.40 [0.11, 0.69]           3.4%
Subtotal (Brief)                0.38 [0.22, 0.54]          12.8%
Heterogeneity: I² = 48%, τ² = 0.008, p = .11

Overall Effect (42 studies)     0.58 [0.47, 0.69]         100.0%
Heterogeneity: I² = 68%, τ² = 0.089, Q(41) = 127.34, p < .001
Test for overall effect: Z = 10.12, p < .001
Test for subgroup differences: Q(2) = 10.84, p = .004

          |         |         |         |         |         |
        -0.5       0.0       0.5       1.0       1.5       2.0
              Favors Control        Favors Mindfulness

Note: Effect sizes are Hedges' g (standardized mean difference, bias-corrected).
Positive values indicate anxiety reduction favoring mindfulness interventions.
MBSR = Mindfulness-Based Stress Reduction; MBCT = Mindfulness-Based Cognitive Therapy.
```

---

## Interpreting Forest Plots

### Reading Individual Studies
- **Point estimate**: Where the square/circle center is
- **Confidence interval**: Horizontal line width
- **CI crosses zero (or 1 for RR)**: Non-significant effect
- **CI doesn't cross zero**: Significant effect

### Reading Pooled Estimates
- **Diamond center**: Pooled effect size
- **Diamond width**: 95% confidence interval
- **Narrow diamond**: Precise estimate (low heterogeneity, large sample)
- **Wide diamond**: Imprecise estimate (high heterogeneity, small sample)

### Assessing Heterogeneity Visually
- **Overlapping CIs**: Low heterogeneity (consistent effects)
- **Non-overlapping CIs**: High heterogeneity (variable effects)
- **Studies on both sides of null**: Very high heterogeneity

### Comparing Subgroups
- **Non-overlapping pooled diamonds**: Significant subgroup difference
- **Overlapping pooled diamonds**: No significant subgroup difference
- **Confirm with test**: Q_between statistic and p-value

---

## Creating Forest Plots: Software Options

### Option 1: R (metafor package)
```r
library(metafor)

# Random-effects meta-analysis
res <- rma(yi, vi, data = dat, method = "DL")

# Create forest plot
forest(res,
       slab = paste(dat$author, dat$year, sep = ", "),
       xlim = c(-2, 3),
       at = c(-1, -0.5, 0, 0.5, 1, 1.5),
       xlab = "Hedges' g",
       mlab = "Overall Effect (RE Model)",
       header = c("Study", "Effect Size [95% CI]"))
```

### Option 2: Comprehensive Meta-Analysis (CMA) Software
- Commercial software ($995)
- Point-and-click interface
- Publication-quality plots
- URL: https://www.meta-analysis.com/

### Option 3: RevMan (Cochrane's Free Tool)
- Free for Cochrane reviews
- Limited customization
- URL: https://training.cochrane.org/online-learning/core-software/revman

### Option 4: academic Skill Automatic Generation
- **analyst agent** automatically generates forest plot data
- Output format: Markdown table + ASCII visualization
- Can be imported to R/CMA for final publication-quality figure

---

## Customization Options

### Sorting Studies
- **Chronological**: By publication year
- **Alphabetical**: By first author last name
- **By effect size**: Smallest to largest (shows heterogeneity pattern)
- **By weight**: Largest to smallest (highlights influential studies)
- **By subgroup**: Grouped by moderator variable (e.g., intervention type)

### Displaying Additional Information
- **Sample size**: Add column showing N per study
- **Study quality**: Add column with risk of bias judgment
- **Publication type**: Distinguish published vs. unpublished (grey literature)
- **Outliers**: Highlight studies >2 SDs from pooled estimate

### Alternate Effect Size Metrics
- **Standardized mean difference** (SMD, Hedges' g): Continuous outcomes
- **Risk ratio (RR)**: Dichotomous outcomes (scale 0 to infinity, null = 1)
- **Odds ratio (OR)**: Dichotomous outcomes (scale 0 to infinity, null = 1)
- **Correlation coefficient (r)**: Correlational studies

---

## Forest Plot for Different Effect Size Types

### Risk Ratio (RR) Example
```
Study                           RR [95% CI]            Weight

  Study 1                       ●---                    12.4%
  Study 2                          ●--                  15.8%
  Study 3                       ●----                   11.2%
  Study 4                         ●---                  14.6%

Overall Effect                     ◆-                  100.0%

        |         |         |         |         |
      0.5       0.75      1.0       1.25      1.5
        Favors Treatment     Favors Control
```

**Note**: Null line at 1.0 (not 0.0) for risk ratios and odds ratios.

---

## Common Forest Plot Mistakes

### ❌ Mistake 1: Wrong Null Line
**Problem**: Null line at 0 for risk ratios (should be 1.0)
**Solution**: SMD/correlations → null at 0; RR/OR → null at 1

### ❌ Mistake 2: Inconsistent Direction
**Problem**: Some studies report intervention vs. control, others control vs. intervention
**Solution**: Standardize direction (intervention - control) before plotting

### ❌ Mistake 3: Missing Heterogeneity Statistics
**Problem**: Showing only pooled estimate without I² or p-value
**Solution**: Always report I², τ², Q-statistic, and p-value

### ❌ Mistake 4: Overlapping Labels
**Problem**: Too many studies, labels overlap
**Solution**: Abbreviate labels, increase plot height, or split into multiple figures

### ❌ Mistake 5: No Scale Labels
**Problem**: X-axis shows numbers but no "Favors X" labels
**Solution**: Always label both sides of null line

---

## Integration with Manuscript

### Where to Place Forest Plot

**Location**: Results section, after describing overall pooled effect

**Example text**:

> Figure 2 presents the forest plot for all 42 studies. The overall pooled effect size was Hedges' g = 0.58 (95% CI [0.47, 0.69], p < .001), favoring mindfulness interventions for anxiety reduction. Substantial heterogeneity was observed (I² = 68%, τ² = 0.089, Q(41) = 127.34, p < .001). Subgroup analysis by intervention type revealed significant differences (Q_between(2) = 10.84, p = .004): MBCT showed the largest effects (g = 0.71, 95% CI [0.54, 0.88]), followed by MBSR (g = 0.64, [0.49, 0.79]) and brief mindfulness programs (g = 0.38, [0.22, 0.54]).

### Figure Caption

**Figure 2**. Forest plot showing effect sizes (Hedges' g) for mindfulness interventions on anxiety outcomes. Square sizes represent study weights. Diamonds represent pooled effects for subgroups and overall. Positive values favor mindfulness interventions. MBSR = Mindfulness-Based Stress Reduction; MBCT = Mindfulness-Based Cognitive Therapy.

---

## Advanced: Cumulative Meta-Analysis Forest Plot

Shows how pooled estimate changes as studies are added chronologically.

```
Study (Cumulative)              Cumulative g [95% CI]

  First study (2010)            0.54 [0.18, 0.90]
  + 2nd study (2011)            0.60 [0.35, 0.85]
  + 3rd study (2012)            0.63 [0.42, 0.84]
  + 4th study (2013)            0.61 [0.44, 0.78]
  + ... (38 more studies)       ...
  + Final study (2025)          0.58 [0.47, 0.69]

        |         |         |         |
      0.0       0.5       1.0       1.5
```

**Interpretation**: Shows when evidence became definitive (CI stops crossing null).

---

## Checklist: Forest Plot Complete?

- [ ] All studies labeled with author and year
- [ ] Effect sizes and 95% CIs displayed numerically
- [ ] Weights sum to 100%
- [ ] Visual representation (squares/diamonds) included
- [ ] Null line clearly marked (0 for SMD, 1 for RR/OR)
- [ ] X-axis labeled with scale and direction labels
- [ ] Heterogeneity statistics reported (I², p-value)
- [ ] Overall pooled effect displayed prominently
- [ ] Test for overall effect reported (Z, p-value)
- [ ] Subgroups clearly distinguished (if applicable)
- [ ] Figure caption provided
- [ ] Referenced in Results text

---

**Template version**: Standard meta-analysis forest plot
**Last updated**: 2025-11-13
**Maintained by**: academic skill
**Reference**: Lewis & Clarke (2001). Forest plots: trying to see the wood and the trees. *BMJ* 322:1479.
