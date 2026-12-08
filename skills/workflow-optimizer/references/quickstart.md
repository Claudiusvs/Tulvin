# Workflow Optimizer Quick Start Guide

**Reading time**: 10 minutes
**Completion time**: <5 minutes for first analysis

---

## What is workflow-optimizer?

workflow-optimizer analyzes your work patterns from PAI event logs to find bottlenecks, repetitive tasks, and time-wasting patterns. It suggests concrete optimizations with quantified ROI.

**Value proposition**: Save 10-120 hours per year by automating repetitive tasks and optimizing workflows.

---

## Prerequisites

Before using workflow-optimizer, ensure:

1. **PAI event logging is enabled** (automatically tracks tool usage)
   - Check: `ls PAI/analysis/` should show event log files
   - If empty: Run PAI for 1 week to build baseline

2. **At least 1 week of work history** for meaningful analysis
   - Minimum: 5 days of normal work
   - Recommended: 2+ weeks for accurate patterns

3. **Basic command-line familiarity** for implementing optimizations
   - Ability to create aliases, scripts, or hooks
   - Git basic knowledge helpful but not required

---

## Your First Analysis (3 steps)

### Step 1: Run Analysis (2 minutes)

Say to Pai:
```
"Analyze my workflow for inefficiencies"
```

**What happens**:
- workflow-optimizer loads `analyze-workflow.md`
- Scans PAI event logs from `PAI/analysis/`
- Identifies patterns: command sequences, file churn, tool switching
- Generates report with time waste quantification

**Output**: `PAI/analysis/pattern-analysis-[timestamp].json`

### Step 2: Review Results (2 minutes)

Open the generated JSON file and look for:

- **patterns[]**: List of inefficiency patterns found
  - `frequency`: How often the pattern occurs
  - `time_wasted_per_occurrence`: Cost per occurrence
  - `total_time_wasted`: Total weekly impact
  - `examples[]`: Concrete instances from your logs

- **summary.total_time_wasted_per_week**: Your total weekly waste
- **summary.potential_time_savings**: How much you could save

**Example**:
```json
{
  "patterns": [
    {
      "description": "git add . && git commit repeated 47 times/week",
      "time_wasted_per_occurrence": "15 sec",
      "total_time_wasted": "12 min/week",
      "severity": "medium"
    }
  ],
  "summary": {
    "total_time_wasted_per_week": "28 min",
    "potential_time_savings": "24 min/week"
  }
}
```

### Step 3: Get Recommendations (<1 minute)

Say to Pai:
```
"Optimize my workflow"
```

**What happens**:
- workflow-optimizer loads `optimize-workflow.md`
- Reads your pattern analysis
- Generates concrete optimization recommendations
- Includes implementation commands and ROI estimates

**Output**: `PAI/analysis/optimization-plan-[timestamp].md`

---

## Understanding Your Results

### Pattern Categories

workflow-optimizer finds 6 types of inefficiencies:

1. **Command Sequences** - Repeated command chains
   - Example: `git add . && git commit && git push` → Alias
   - ROI: 10-50 hours/year

2. **File Churn** - Same files edited repeatedly
   - Example: Editing config files 20 times/week → Template
   - ROI: 5-20 hours/year

3. **Tool Under-Utilization** - Manual work when tools exist
   - Example: Manual formatting → pre-commit hook
   - ROI: 15-60 hours/year

4. **Context Switching** - Frequent tool changes
   - Example: Terminal ↔ IDE switching → Integrated terminal
   - ROI: 20-80 hours/year

5. **Deployment Waste** - Manual deployment steps
   - Example: 8-step deployment → 1-click script
   - ROI: 30-100 hours/year

6. **Search Inefficiency** - Repeated searches
   - Example: Looking up same commands → Cheat sheet
   - ROI: 5-15 hours/year

### ROI Calculation

workflow-optimizer calculates ROI as:

```
Weekly Time Saved × 52 weeks = Annual ROI (hours/year)
```

**Example**:
- Pattern: git commands repeated 47 times/week
- Time per occurrence: 15 seconds
- Weekly waste: 12 minutes
- With alias: 2 minutes/week
- **Savings**: 10 min/week × 52 = **8.7 hours/year**

---

## Common Mistakes

### ❌ Mistake 1: Running analysis too early
**Problem**: <1 week of logs = insufficient data
**Solution**: Wait 1-2 weeks before first analysis

### ❌ Mistake 2: Ignoring low-frequency high-impact patterns
**Problem**: Focusing only on daily patterns
**Solution**: Check weekly/monthly patterns too (deployments, releases)

### ❌ Mistake 3: Not measuring impact
**Problem**: Implementing without validation
**Solution**: Run `measure-impact.md` after 1-2 weeks to verify savings

### ❌ Mistake 4: Over-optimizing
**Problem**: Spending 2 hours to save 5 min/year
**Solution**: Focus on ROI >10 hours/year first

### ❌ Mistake 5: Partial adoption
**Problem**: Creating alias but not using it
**Solution**: Track adoption rate in `measure-impact.md` report

---

## Next Steps

After your first analysis:

1. **Implement high-ROI optimizations** (>20 hours/year first)
2. **Wait 1-2 weeks** for usage patterns to stabilize
3. **Measure impact** with `measure-impact.md` workflow
4. **Iterate**: Re-analyze to find new patterns

### Advanced Usage

Once comfortable with basics:

- **Workflow-specific analysis**: Analyze deployment, testing, or development separately
- **Team optimization**: Share aliases/scripts with team
- **Continuous improvement**: Run quarterly analyses to find new patterns

---

## Troubleshooting

### "No patterns found"
- **Cause**: Insufficient event log data
- **Fix**: Work for 1+ week, re-run analysis

### "Patterns look wrong"
- **Cause**: Logs include anomalous work (e.g., onboarding week)
- **Fix**: Exclude first/last days, focus on typical work weeks

### "ROI seems too high"
- **Cause**: Frequency may be inflated
- **Fix**: Manually verify frequency in event logs

### "Can't implement recommendation"
- **Cause**: Recommendation assumes tool/knowledge you lack
- **Fix**: Focus on simple optimizations first (aliases, scripts)

---

## Resources

- **Templates**: `assets/templates/` - Standard output formats
- **Workflows**: `workflows/` - Detailed workflow instructions
- **Pattern Analysis Spec**: `references/pattern-analysis-spec.md` - Output format reference
- **Optimization Strategies**: `references/optimization-strategies.md` - Comprehensive catalog

---

**Estimated time to value**: <15 minutes from first analysis to implemented optimization
**Typical ROI**: 20-80 hours saved per year for active CLI users
**Best results**: Run quarterly to catch new inefficiency patterns
