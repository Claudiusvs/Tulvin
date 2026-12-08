# CONSORT 2010 Flow Diagram Template

This template follows the CONSORT 2010 guidelines for reporting randomized controlled trials (RCTs).

**Use for**: Empirical study workflow when reporting RCT results

---

## ASCII Text Version (For Markdown Documents)

```
                        ENROLLMENT
                             │
                  ┌──────────▼──────────┐
                  │  Assessed for       │
                  │  eligibility        │
                  │  (n = ___)          │
                  └──────────┬──────────┘
                             │
                  ┌──────────▼──────────┐
                  │  Excluded (n = ___)  │
                  │                     │
                  │  Reasons:           │
                  │  • Not meeting      │
                  │    criteria (n=___) │
                  │  • Declined to      │
                  │    participate      │
                  │    (n=___)          │
                  │  • Other (n=___)    │
                  └─────────────────────┘
                             │
                  ┌──────────▼──────────┐
                  │  Randomized         │
                  │  (n = ___)          │
                  └──────────┬──────────┘
                             │
            ┌────────────────┴────────────────┐
            │                                 │
    ┌───────▼────────┐               ┌───────▼────────┐
    │  ALLOCATION    │               │  ALLOCATION    │
    │                │               │                │
    │  Allocated to  │               │  Allocated to  │
    │  intervention  │               │  control       │
    │  (n = ___)     │               │  (n = ___)     │
    │                │               │                │
    │  Received      │               │  Received      │
    │  allocated     │               │  allocated     │
    │  intervention  │               │  intervention  │
    │  (n = ___)     │               │  (n = ___)     │
    │                │               │                │
    │  Did not       │               │  Did not       │
    │  receive       │               │  receive       │
    │  allocated     │               │  allocated     │
    │  intervention  │               │  intervention  │
    │  (n = ___)     │               │  (n = ___)     │
    │  Reasons: ___  │               │  Reasons: ___  │
    └───────┬────────┘               └───────┬────────┘
            │                                 │
    ┌───────▼────────┐               ┌───────▼────────┐
    │  FOLLOW-UP     │               │  FOLLOW-UP     │
    │                │               │                │
    │  Lost to       │               │  Lost to       │
    │  follow-up     │               │  follow-up     │
    │  (n = ___)     │               │  (n = ___)     │
    │  Reasons: ___  │               │  Reasons: ___  │
    │                │               │                │
    │  Discontinued  │               │  Discontinued  │
    │  intervention  │               │  intervention  │
    │  (n = ___)     │               │  (n = ___)     │
    │  Reasons: ___  │               │  Reasons: ___  │
    └───────┬────────┘               └───────┬────────┘
            │                                 │
    ┌───────▼────────┐               ┌───────▼────────┐
    │  ANALYSIS      │               │  ANALYSIS      │
    │                │               │                │
    │  Analyzed      │               │  Analyzed      │
    │  (n = ___)     │               │  (n = ___)     │
    │                │               │                │
    │  Excluded from │               │  Excluded from │
    │  analysis      │               │  analysis      │
    │  (n = ___)     │               │  (n = ___)     │
    │  Reasons: ___  │               │  Reasons: ___  │
    └────────────────┘               └────────────────┘
```

---

## Instructions for Use

### 1. Replace All `___` with Actual Numbers

Example:
- `Assessed for eligibility (n = ___)` → `Assessed for eligibility (n = 450)`
- `Randomized (n = ___)` → `Randomized (n = 380)`

### 2. Specify Exclusion and Attrition Reasons

**Enrollment exclusions**:
- Did not meet inclusion criteria (specify which)
- Declined to participate
- Other reasons (e.g., scheduling conflicts, travel distance)

**Allocation deviations**:
- Changed mind before starting
- Ineligible after randomization
- Logistical barriers (can't attend sessions)

**Follow-up losses**:
- Lost contact (moved, no response)
- Withdrew consent
- Adverse events
- Death (if applicable)

**Analysis exclusions**:
- Missing outcome data
- Protocol violations
- Incorrect enrollment (discovered post-hoc)

### 3. Ensure Numbers Add Up

**Check arithmetic**:
- Assessed - Excluded = Randomized
- Randomized = Allocated to intervention + Allocated to control
- Allocated - Did not receive = Received intervention
- Received - Lost to follow-up - Discontinued = Analyzed (if intention-to-treat)

### 4. Adapt for Your Study Design

**Parallel groups (two arms)**: Use template as-is

**Multiple arms (3+ groups)**:
- Add additional allocation columns
- Example: Intervention A, Intervention B, Control

**Cluster randomized trials**:
- Add row: "Clusters randomized (n = ___)"
- Add row: "Participants enrolled per cluster (mean = ___)"

**Crossover trials**:
- Modify to show two periods
- Track carryover effects and washout

---

## Example: Filled-In CONSORT Flow Diagram

```
                        ENROLLMENT
                             │
                  ┌──────────▼──────────┐
                  │  Assessed for       │
                  │  eligibility        │
                  │  (n = 450)          │
                  └──────────┬──────────┘
                             │
                  ┌──────────▼──────────┐
                  │  Excluded (n = 70)   │
                  │                     │
                  │  Reasons:           │
                  │  • Not meeting      │
                  │    criteria (n=42)  │
                  │  • Declined to      │
                  │    participate      │
                  │    (n=22)           │
                  │  • Other (n=6)      │
                  └─────────────────────┘
                             │
                  ┌──────────▼──────────┐
                  │  Randomized         │
                  │  (n = 380)          │
                  └──────────┬──────────┘
                             │
            ┌────────────────┴────────────────┐
            │                                 │
    ┌───────▼────────┐               ┌───────▼────────┐
    │  ALLOCATION    │               │  ALLOCATION    │
    │                │               │                │
    │  Allocated to  │               │  Allocated to  │
    │  CBT           │               │  waitlist      │
    │  (n = 190)     │               │  control       │
    │                │               │  (n = 190)     │
    │  Received      │               │                │
    │  allocated     │               │  Received      │
    │  intervention  │               │  allocated     │
    │  (n = 182)     │               │  intervention  │
    │                │               │  (n = 190)     │
    │  Did not       │               │                │
    │  receive       │               │  Did not       │
    │  allocated     │               │  receive       │
    │  intervention  │               │  allocated     │
    │  (n = 8)       │               │  intervention  │
    │  Reasons:      │               │  (n = 0)       │
    │  • Scheduling  │               │                │
    │    conflicts   │               │                │
    │    (n=5)       │               │                │
    │  • Withdrew    │               │                │
    │    consent     │               │                │
    │    (n=3)       │               │                │
    └───────┬────────┘               └───────┬────────┘
            │                                 │
    ┌───────▼────────┐               ┌───────▼────────┐
    │  FOLLOW-UP     │               │  FOLLOW-UP     │
    │                │               │                │
    │  Lost to       │               │  Lost to       │
    │  follow-up     │               │  follow-up     │
    │  (n = 12)      │               │  (n = 8)       │
    │  Reasons:      │               │  Reasons:      │
    │  • Moved (n=7) │               │  • Moved (n=5) │
    │  • No contact  │               │  • No contact  │
    │    (n=5)       │               │    (n=3)       │
    │                │               │                │
    │  Discontinued  │               │  Discontinued  │
    │  intervention  │               │  intervention  │
    │  (n = 6)       │               │  (n = 0)       │
    │  Reasons:      │               │                │
    │  • Adverse     │               │                │
    │    events      │               │                │
    │    (n=2)       │               │                │
    │  • Lack of     │               │                │
    │    improvement │               │                │
    │    (n=4)       │               │                │
    └───────┬────────┘               └───────┬────────┘
            │                                 │
    ┌───────▼────────┐               ┌───────▼────────┐
    │  ANALYSIS      │               │  ANALYSIS      │
    │                │               │                │
    │  Analyzed      │               │  Analyzed      │
    │  (n = 182)     │               │  (n = 190)     │
    │  (ITT)         │               │  (ITT)         │
    │                │               │                │
    │  Excluded from │               │  Excluded from │
    │  analysis      │               │  analysis      │
    │  (n = 0)       │               │  (n = 0)       │
    └────────────────┘               └────────────────┘
```

**ITT = Intention-to-treat** (all randomized participants analyzed in assigned groups)

---

## Integration with Manuscript

### Where to Place CONSORT Flow Diagram

**Location in manuscript**: Methods section → Participants subsection OR Results section → Participant Flow subsection

**Example text referencing diagram**:

> Figure 1 summarizes participant flow through the trial. We assessed 450 individuals for eligibility, of whom 70 were excluded (42 did not meet criteria, 22 declined participation, 6 other reasons). We randomized 380 participants to CBT (n = 190) or waitlist control (n = 190). Eight participants allocated to CBT did not receive the intervention (5 scheduling conflicts, 3 withdrew consent). During follow-up, 12 CBT participants were lost to follow-up (7 moved, 5 no contact) and 6 discontinued intervention (2 adverse events, 4 lack of improvement). In the control group, 8 participants were lost to follow-up (5 moved, 3 no contact). Intention-to-treat analysis included all 380 randomized participants (CBT: n = 182 with outcome data; control: n = 190 with outcome data). No participants were excluded from analysis.

### Figure Caption

**Figure 1**. CONSORT flow diagram showing participant enrollment, allocation, follow-up, and analysis. CBT = cognitive-behavioral therapy; ITT = intention-to-treat analysis.

---

## Common Reporting Scenarios

### Scenario 1: Intention-to-Treat (ITT) Analysis
- **Analyzed (n)** = All randomized participants
- **Excluded from analysis (n)** = 0
- Missing data handled via imputation (specify method in text)

### Scenario 2: Per-Protocol Analysis
- **Analyzed (n)** = Only participants who completed intervention
- **Excluded from analysis (n)** = Non-compliant participants
- Report reasons for exclusions

### Scenario 3: Both ITT and Per-Protocol
- Primary analysis: ITT (in main flowchart)
- Sensitivity analysis: Per-protocol (mention in text, optional separate flowchart)

### Scenario 4: Multiple Follow-Up Timepoints
- Show only primary outcome timepoint in flowchart
- Mention other timepoints in text
- Alternative: Create separate flowcharts for each timepoint (supplementary materials)

---

## CONSORT 2010 Checklist Integration

The flow diagram addresses **CONSORT Item 13** (Participant flow).

**Item 13a**: For each group, number of participants randomly assigned, receiving intended treatment, and analyzed for primary outcome.

**Item 13b**: For each group, losses and exclusions after randomization, with reasons.

Ensure your flowchart provides this information clearly.

---

## Digital Tools for Creating CONSORT Flowcharts

### Option 1: CONSORT Flow Diagram Tool (Online)
- URL: http://www.consort-statement.org/consort-2010
- Free template in Word format
- Edit boxes and numbers manually

### Option 2: Microsoft PowerPoint/Visio
- Use SmartArt → Hierarchy
- Manually format parallel arms
- Highly customizable

### Option 3: R Package (consort)
```r
install.packages("consort")
library(consort)

# Define trial data
trial_data <- data.frame(
  Assessed = 450,
  Excluded = 70,
  Randomized = 380,
  # ... (define all numbers)
)

# Generate flowchart
consort_plot(trial_data)
```

### Option 4: academic Skill Automatic Generation
- academic skill (empirical-study workflow) **automatically generates** CONSORT flowcharts
- Extracts numbers from participant tracking data
- No manual entry required

---

## Common Mistakes to Avoid

### ❌ Mistake 1: Confusing Allocation with Analysis
**Problem**: Reporting "allocated" numbers in "analyzed" box
**Solution**: Track attrition carefully. Analyzed ≠ Allocated if losses occurred.

### ❌ Mistake 2: Not Reporting Reasons
**Problem**: "Excluded (n = 70)" without specifying why
**Solution**: CONSORT requires explicit reasons for all exclusions and losses

### ❌ Mistake 3: Missing "Did Not Receive Intervention"
**Problem**: Assuming all allocated participants received intervention
**Solution**: Report non-starters (allocated but never began treatment)

### ❌ Mistake 4: Inconsistent ITT vs. Per-Protocol
**Problem**: Claiming ITT but excluding participants from analysis
**Solution**: ITT = analyze ALL randomized participants in assigned groups, regardless of compliance

---

## Checklist: CONSORT Flowchart Complete?

- [ ] Assessed for eligibility (n) reported
- [ ] Exclusion reasons detailed
- [ ] Randomized (n) reported
- [ ] Allocation numbers for each arm reported
- [ ] "Received intervention" vs. "Did not receive" distinguished
- [ ] Reasons for not receiving intervention specified
- [ ] Lost to follow-up (n) for each arm reported
- [ ] Reasons for loss to follow-up specified
- [ ] Discontinued intervention (n) reported with reasons
- [ ] Analyzed (n) for each arm reported
- [ ] Exclusions from analysis (n) reported with reasons
- [ ] Analysis approach specified (ITT or per-protocol)
- [ ] All numbers add up correctly (arithmetic check)
- [ ] Figure caption provided
- [ ] Referenced in Results text

---

**Template version**: CONSORT 2010
**Last updated**: 2025-11-13
**Maintained by**: academic skill
**Reference**: Schulz KF et al. (2010). CONSORT 2010 Statement. *BMJ* 340:c332.
