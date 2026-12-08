---
name: workflow-optimizer
description: |
  Analyzes workflow patterns and suggests optimizations based on usage data.

  ACTIVATE when user:
  - Asks about workflow improvements
  - Mentions repetitive tasks
  - Requests efficiency suggestions
  - Says "optimize", "automate", "speed up"
  - Complains about tedious work
---

# Workflow Optimizer (v1.0.0) Skill

Analyze work patterns from PAI event logs and suggest concrete optimizations to save time and reduce errors.

## Vibe-Check Quality Gate

**IMPORTANT:** This skill implements 1 vibe-check checkpoint before applying optimizations. See `workflow-optimizer-vibe-check.md` for complete implementation details.

**Checkpoint 1: Optimization Impact Validation**
- Triggered before implementing workflow changes
- Validates ROI justifies complexity
- Ensures sufficient data for decisions
- Prevents disruption of working workflows

## Quick Start

**New to workflow optimization?** Start here:

1. **Understand**: This skill analyzes your work patterns from PAI event logs to find bottlenecks and suggest time-saving optimizations
2. **Wait**: Run after 1 week of normal work to build a baseline (PAI needs history to analyze patterns)
3. **First analysis**: Say "analyze my workflow for inefficiencies" to see where time is wasted
4. **Review results**: Check analysis report in `PAI/analysis/pattern-analysis-[timestamp].json`
5. **Optimize**: Say "optimize my workflow" for concrete recommendations with ROI estimates
6. **Measure**: Say "measure impact" after implementing to verify actual savings

**Prerequisites:**
- PAI event logging enabled (automatically tracks tool usage)
- At least 1 week of work history for meaningful analysis
- Event log directory: `PAI/analysis/`

**See**: `references/quickstart.md` for complete first-time user guide (10 min read)

## Common Use Cases

**Real-world scenarios showing intelligent routing:**

### Finding Repetitive Command Sequences
**User says:** "I keep running the same git commands over and over"
→ **Auto-routes to:** `analyze-workflow.md` (90% confidence, silent)
→ **Result:** Analysis identifies `git add . && git commit && git push` sequence repeated 47 times/week
→ **Outcome:** 12 min/week saved with single alias → 10.4 hours/year ROI

### Optimizing Deployment Process
**User says:** "My deployment takes forever, can you automate it?"
→ **Auto-routes to:** `optimize-workflow.md` (88% confidence, silent)
→ **Result:** Creates deployment script with environment checks, tests, and rollback
→ **Outcome:** Deployment time: 8 min → 90 sec (6.5 min saved) → 43 hours/year ROI

### Reducing Context Switching
**User says:** "I'm constantly switching between terminal and IDE"
→ **Auto-routes to:** `analyze-workflow.md` (85% confidence, silent)
→ **Result:** Analysis shows 23 tool switches/hour causing 4 min/hour overhead
→ **Outcome:** IDE terminal integration suggested → 18 min/day saved → 78 hours/year ROI

### Measuring Optimization Impact
**User says:** "Did those aliases actually save time or am I imagining it?"
→ **Auto-routes to:** `measure-impact.md` (92% confidence, silent)
→ **Result:** Impact report comparing last 2 weeks vs baseline
→ **Outcome:** Predicted 12 min/week vs actual 14 min/week (17% better than expected)

### Streamlining Test Workflow
**User says:** "Running tests is so tedious - I have to remember all these flags"
→ **Auto-routes to:** `optimize-workflow.md` (80% confidence, announces)
→ **Result:** Creates test runner script with sensible defaults and watch mode
→ **Outcome:** Test invocation: 4 steps → 1 command → 8 min/day saved → 34 hours/year ROI

### Identifying Hidden Bottlenecks
**User says:** "My workflow feels slow but I don't know why"
→ **Auto-routes to:** `analyze-workflow.md` (75% confidence, announces)
→ **Result:** Analysis reveals npm install running unnecessarily 14 times/day
→ **Outcome:** Cache configuration suggested → 28 min/day saved → 122 hours/year ROI

### Ambiguous Requests
**User says:** "Make my workflow better" (too vague)
→ **Low confidence (<50%):** Asks user to clarify
→ **Presents options:** 1) Analyze first (find problems), 2) Optimize known issue, 3) Measure existing changes
→ **Result:** User selects appropriate workflow with guidance

## When to Activate This Skill

Activate when detecting:
- "How can I work more efficiently?"
- "This is repetitive/tedious"
- "Automate this"
- "Speed up my workflow"
- "What can be optimized?"
- "Save time on..."
- "Reduce manual work"
- "Streamline..."
- "Make this faster"

## Available Workflows

This skill uses three specialized workflows based on your request:

### 1. Analyze Workflow (`workflows/analyze-workflow.md`)
**Use for:** Identifying bottlenecks and inefficiencies
**Triggers:** "analyze workflow", "find bottlenecks", "identify inefficiencies"
**Output:** Analysis report with quantified waste and optimization opportunities

### 2. Optimize Workflow (`workflows/optimize-workflow.md`)
**Use for:** Generating concrete optimization recommendations
**Triggers:** "optimize workflow", "improve process", "automate this", "make faster"
**Output:** Prioritized optimization plan with implementation commands and ROI

### 3. Measure Impact (`workflows/measure-impact.md`)
**Use for:** Verifying optimization effectiveness
**Triggers:** "measure impact", "verify improvement", "check if working", "time saved"
**Output:** Impact report comparing predicted vs actual savings

## How It Works

1. **Analyze** work patterns from `PAI/analysis/pattern-analysis-*.json`
2. **Identify** opportunities: command sequences, file churn, tool under-utilization
3. **Optimize** by creating aliases, scripts, hooks, or configurations
4. **Measure** actual time savings and ROI

## Quick Examples

**Example 1: Analyze current workflow**
```
User: "Analyze my workflow for inefficiencies"
→ Loads: workflows/analyze-workflow.md
→ Returns: Report showing 28 min/week waste across 3 categories
```

**Example 2: Get optimization recommendations**
```
User: "How can I automate my deployment process?"
→ Loads: workflows/optimize-workflow.md
→ Returns: Deployment script with 43 hours/year ROI
```

**Example 3: Verify improvements**
```
User: "Measure if my optimizations are working"
→ Loads: workflows/measure-impact.md
→ Returns: Impact report showing actual vs predicted savings
```

## Optimization Categories

The skill can recommend:
- **Command Aliases** - For sequences appearing 5+ times
- **Automation Scripts** - For complex multi-step processes
- **Git Hooks** - For pre-commit/push checks
- **IDE Configurations** - For auto-formatting and tools
- **Environment Variables** - Replace repeated config edits
- **Documentation Indexes** - Reduce repeated searches

## Workflow Auto-Selection (Internal Routing Logic)

**I automatically select workflows based on query confidence**:

### High Confidence (≥85%) - Silent Auto-Select
Pattern matching triggers immediate workflow loading:

| Pattern | Workflow | Confidence | Result |
|---------|----------|------------|--------|
| "analyze.*workflow\|find.*bottleneck\|identify.*inefficienc" | `analyze-workflow.md` | 90% | Pattern analysis report |
| "optimize.*workflow\|automate\|make.*faster\|speed up" | `optimize-workflow.md` | 88% | Optimization recommendations |
| "measure.*impact\|verify.*improvement\|time.*saved" | `measure-impact.md` | 92% | ROI impact report |
| "repetitive\|tedious" + "workflow\|process" | `analyze-workflow.md` | 85% | Identify repetitions |

**User Experience**: I silently load workflow and proceed (user can interrupt if wrong)

### Medium Confidence (50-84%) - Announce and Proceed
Less certain patterns announced before executing:

| Pattern | Workflow | Confidence | Announcement |
|---------|----------|------------|--------------|
| "workflow" + "help\|better" | `analyze-workflow.md` | 65% | "I'll analyze your workflow..." |
| "deployment\|build" + "automate" | `optimize-workflow.md` | 70% | "I'll generate optimization plan..." |
| "check.*if.*working\|did.*help" | `measure-impact.md` | 60% | "I'll measure the impact..." |

**User Experience**: "I'll use the analyze-workflow.md workflow..." (user can interrupt)

### Low Confidence (<50%) - Ask User
Ambiguous queries require clarification:

| Pattern | Ambiguity | Options Presented |
|---------|-----------|-------------------|
| "make better" (too vague) | Analyze vs Optimize vs Measure | 1) Analyze first 2) Optimize known issue 3) Measure changes |
| "workflow" only | No clear intent | 1) Find bottlenecks 2) Get recommendations 3) Verify improvements |
| "help" (too broad) | Methodology vs Execution | Explain workflow optimization vs Execute analysis |

**User Experience**: "Which workflow: 1) Analyze bottlenecks 2) Optimize process 3) Measure impact?"

## Supplementary Resources

For detailed workflow instructions:
- Analyze: `workflows/analyze-workflow.md`
- Optimize: `workflows/optimize-workflow.md`
- Measure: `workflows/measure-impact.md`
