---
workflow: measure-impact
purpose: Verify optimization improvements and quantify time savings
triggers: ["measure impact", "verify improvement", "check if working", "time saved", "roi check"]
model: sonnet
time_estimate: "5-10 minutes"
data_sources:
  - "PAI/analysis/pattern-analysis-*.json"
  - "PAI/analysis/roi-*.json"
mcp_required: false
---

# Measure Impact - Optimization Verification

## Purpose
Verify that implemented optimizations are delivering expected time savings and efficiency gains.

## Core Workflow

### Step 1: Identify Implemented Optimizations
Review what optimizations were implemented:
- Aliases created
- Scripts deployed
- Hooks installed
- Configurations updated

### Step 2: Define Measurement Criteria
For each optimization type, establish metrics:

**Aliases:**
- Usage frequency (commands using alias)
- Time saved per use
- Adoption rate

**Scripts:**
- Execution count
- Success rate
- Time saved vs manual process

**Hooks:**
- Trigger count
- Errors prevented
- Time saved on fixes

**Configurations:**
- Manual interventions reduced
- Consistency improvements

### Step 3: Collect Usage Data
Gather actual usage statistics:

**From Shell History:**
```bash
# Count alias usage
history | grep "testcommit" | wc -l

# Get date range for calculation
history | head -1  # First command
history | tail -1  # Last command
```

**From Git History:**
```bash
# Count hook executions (commits)
git log --since="1 week ago" --oneline | wc -l

# Check for prevented errors
git log --since="1 week ago" --grep="lint" --oneline
```

**From Pattern Analysis:**
```bash
# Compare current vs baseline analysis
cat PAI/analysis/pattern-analysis-[latest].json
cat PAI/analysis/pattern-analysis-[baseline].json
```

### Step 4: Calculate Actual Time Savings

**Formula:**
```
Actual Savings = (Usage Count) × (Time Saved per Use)
```

**Example - Alias Measurement:**
```
Baseline: Running `pytest && git add . && git commit` manually
- Time: 12 seconds per use
- Manual typing + execution

Optimized: Using `testcommit` alias
- Time: 3 seconds per use
- Just typing alias + arguments

Savings: 9 seconds per use

Measurement Period: 1 week
Usage count: 34 uses
Total savings: 34 × 9 sec = 306 seconds = 5.1 minutes/week
```

**Example - Script Measurement:**
```
Baseline: Manual deployment (6 steps)
- Test running: 2 min
- Build process: 3 min
- File upload: 1 min
- Health check: 0.5 min
- Total: 6.5 minutes

Optimized: Using deploy.sh script
- Script execution: 6.5 min (same)
- Human intervention: 0.5 min (just start script)
- Attention freed: 6 min

Measurement Period: 2 weeks
Deployments: 8 times
Attention saved: 8 × 6 min = 48 minutes
```

### Step 5: Compare Against Predictions
Create comparison table:

```markdown
## 📊 Optimization Impact Report

| Optimization | Predicted | Actual | Variance | Status |
|-------------|-----------|--------|----------|--------|
| testcommit alias | 8.3 min/week | 5.1 min/week | -39% | ⚠️ Lower usage |
| deploy.sh script | 50 min/week | 48 min/week | -4% | ✅ On target |
| pre-commit hook | 50 min/week | 62 min/week | +24% | ✅ Better than expected |

### Total Impact
- **Predicted weekly savings:** 108.3 minutes
- **Actual weekly savings:** 115.1 minutes
- **Variance:** +6% (better than predicted!)
```

### Step 6: Identify Adoption Issues
For underperforming optimizations, diagnose:

**Low Usage:**
- Not integrated into workflow
- Forgotten about
- Too complex to use

**Negative Impact:**
- Slows down process
- Causes errors
- Difficult to use

**Example Analysis:**
```
Issue: testcommit alias lower usage than predicted
Predicted: 50 uses/week
Actual: 34 uses/week

Diagnosis:
- Some commits still done manually
- Team members not aware of alias
- Force of habit

Solution:
- Add reminder to prompt
- Team documentation
- Practice using for 1 week
```

### Step 7: Calculate ROI Metrics

**Setup Time Recoup:**
```
Total setup time: 52 minutes
Weekly savings: 115.1 minutes
Recoup time: 52 / 115.1 = 0.45 weeks

✅ Break-even achieved in 3 days!
```

**Annual Projection:**
```
Weekly savings: 115.1 minutes
Annual savings: 115.1 × 52 = 5,985 minutes = 99.8 hours

Equivalent to: 12.5 work days per year!
```

**Quality Improvements:**
```
Errors prevented: 18 (pre-commit hooks)
Average debug time: 15 min per error
Time saved from debugging: 18 × 15 = 270 minutes = 4.5 hours

Total annual value: 99.8 + (4.5 × 12 months) = 153.8 hours
```

### Step 8: Generate Impact Report

**Template:**
```markdown
## 📈 Workflow Optimization Impact Report
**Period:** [Date range]
**Optimizations Measured:** [Count]

### Summary
- ✅ **Total time saved:** [X] hours this period
- ✅ **ROI:** Break-even achieved in [Y] days
- ✅ **Annual projection:** [Z] hours saved per year
- ✅ **Errors prevented:** [N] bugs caught by hooks

### Individual Optimization Performance

#### 1. [Optimization Name]
- **Type:** [Alias/Script/Hook]
- **Usage:** [Count] times
- **Time saved:** [Minutes/hours]
- **Status:** ✅ Exceeding expectations / ⚠️ Below target / ❌ Not working

**Notes:** [Observations, issues, improvements]

### Recommendations

#### Continue Using
- [Optimization 1] - High ROI, working well
- [Optimization 2] - Preventing errors effectively

#### Needs Improvement
- [Optimization 3] - Low adoption, needs training
- [Optimization 4] - Usage below target

#### Consider Retiring
- [Optimization 5] - Negative impact, reverting

### Next Period Goals
- Increase usage of [optimization] to [target]
- Add new optimization for [workflow]
- Train team on [tool]
```

## Output Format
Return comprehensive measurement report with:
- Actual usage statistics
- Time savings comparison (predicted vs actual)
- ROI validation
- Adoption analysis
- Recommendations for improvement

## Advanced Metrics

### Velocity Improvement
```
Velocity = Tasks completed / Time period

Before optimizations: 15 tasks/week
After optimizations: 18 tasks/week
Improvement: +20% velocity
```

### Quality Score
```
Quality = 1 - (Bugs found / Tasks completed)

Before: 1 - (8 bugs / 15 tasks) = 0.47
After: 1 - (2 bugs / 18 tasks) = 0.89
Improvement: +89% quality
```

### Cognitive Load Reduction
Track reduced context switching:
```
Manual process: 23 steps requiring attention
Automated: 3 steps requiring attention
Reduction: 87% fewer attention points
```

## Continuous Monitoring
Set up recurring measurements:
- Weekly: Quick usage check
- Monthly: Full impact report
- Quarterly: ROI validation and strategy review

## Next Steps
Based on measurement results:
- Refine underperforming optimizations
- Add new optimizations for identified patterns
- Scale successful patterns to other workflows
