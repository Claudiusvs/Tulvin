# Workflow-Optimizer Skill Vibe-Check Integration

**Status**: ACTIVE (v1.0.0)
**Checkpoints**: 1 quality gate before applying optimizations
**Purpose**: Validate optimization appropriateness and prevent over-engineering

---

## Overview

The workflow-optimizer skill implements 1 vibe-check quality gate to prevent:
- Over-automation of simple tasks
- Complex optimizations with minimal ROI
- Disruption of working workflows
- Premature optimization without data

---

## Checkpoint Specification

### Checkpoint 1: Optimization Impact Validation
**Location**: Before recommending or implementing workflow optimizations
**When**: After analyzing patterns, before applying changes
**Purpose**: Ensure optimizations provide real value

**Validation Questions**:
- Does the optimization provide meaningful time savings?
- Is the complexity justified by the ROI?
- Are we disrupting a working workflow?
- Do we have sufficient data to optimize?

**Implementation**:
```python
def validate_optimization_impact(optimization_type, metrics, complexity_score):
    """Validate optimization impact before implementation"""

    # Analyze optimization characteristics
    optimization_category = categorize_optimization(optimization_type)
    time_savings = metrics.get("time_saved_minutes_week", 0)
    frequency = metrics.get("frequency_per_week", 0)
    current_time = metrics.get("current_time_minutes", 0)

    # Calculate ROI metrics
    annual_hours_saved = (time_savings * 52) / 60
    implementation_time = estimate_implementation_time(
        optimization_category,
        complexity_score
    )

    payback_weeks = implementation_time / max(0.1, time_savings) if time_savings > 0 else float('inf')

    # Data sufficiency check
    data_points = metrics.get("data_points", 0)
    confidence_score = calculate_confidence(
        data_points,
        frequency,
        optimization_category
    )

    # Disruption assessment
    workflow_stability = metrics.get("workflow_stability", 1.0)
    user_familiarity = metrics.get("user_familiarity", 0.5)
    disruption_risk = calculate_disruption_risk(
        optimization_category,
        workflow_stability,
        user_familiarity
    )

    # Complexity vs benefit analysis
    complexity_justified = (
        annual_hours_saved > 10 or
        (annual_hours_saved > 5 and complexity_score < 0.5) or
        (annual_hours_saved > 2 and complexity_score < 0.3)
    )

    # Trigger conditions
    trigger_conditions = [
        annual_hours_saved < 2 and complexity_score > 0.3,
        payback_weeks > 12,
        confidence_score < 0.5,
        disruption_risk > 0.6,
        data_points < 10 and optimization_category != "alias",
        not complexity_justified,
    ]

    if any(trigger_conditions):
        checkpoint_result = mcp__vibe_check__vibe_check({
            "goal": "Ensure optimization provides real value",
            "plan": f"Optimization: {optimization_type}\n"
                   f"Category: {optimization_category}\n"
                   f"Time savings: {time_savings} min/week\n"
                   f"Annual ROI: {annual_hours_saved:.1f} hours\n"
                   f"Complexity: {complexity_score:.2f}\n"
                   f"Confidence: {confidence_score:.2f}\n"
                   f"Payback: {payback_weeks:.1f} weeks\n"
                   f"Disruption risk: {disruption_risk:.2f}",
            "progress": f"Evaluating {optimization_type} optimization",
            "uncertainties": [
                f"ROI of {annual_hours_saved:.1f} hours/year - worth it?",
                f"Payback period {payback_weeks:.1f} weeks - too long?",
                f"Confidence {confidence_score:.2f} - enough data?",
                f"Complexity {complexity_score:.2f} - over-engineering?",
                "Will this disrupt existing muscle memory?",
                "Is there a simpler solution?"
            ],
            "sessionId": session_id
        })

        # Log checkpoint
        os.makedirs(".workflow-optimizer-context", exist_ok=True)
        with open(".workflow-optimizer-context/vibe_checks.log", "a") as f:
            f.write(json.dumps({
                "timestamp": datetime.now().isoformat(),
                "checkpoint": "optimization-impact",
                "optimization_type": optimization_type,
                "annual_hours_saved": annual_hours_saved,
                "complexity_score": complexity_score,
                "confidence_score": confidence_score,
                "triggered": True,
                "vibe_response": checkpoint_result
            }) + "\n")

        # Process vibe-check feedback
        if annual_hours_saved < 2:
            print(f"""
⚠️ Vibe-check: Low optimization impact

Annual time savings: {annual_hours_saved:.1f} hours
Complexity: {complexity_score:.0%}

For optimizations under 2 hours/year:
1. Only implement if complexity <30%
2. Consider simpler alternatives
3. Bundle with other optimizations
4. Skip if disrupts workflow

Focus on high-impact optimizations first.
""")
            return {"status": "skip_low_impact"}

        if payback_weeks > 12:
            print(f"""
⚠️ Long payback period

Payback time: {payback_weeks:.1f} weeks
Implementation time: {implementation_time:.1f} minutes

Consider:
1. Simpler implementation approach
2. Phased rollout
3. Whether workflow will persist
4. Opportunity cost of time

Quick wins build momentum.
""")
            return {"status": "simplify_approach"}

        if confidence_score < 0.5:
            data_needed = calculate_data_needed(
                data_points,
                optimization_category
            )
            print(f"""
⚠️ Insufficient data for optimization

Current data points: {data_points}
Confidence: {confidence_score:.0%}
Needed: {data_needed} more observations

Recommendations:
1. Collect more usage data (1-2 weeks)
2. Track specific workflow patterns
3. Verify frequency estimates
4. Consider pilot testing first

Data-driven optimization reduces risk.
""")
            return {"status": "need_more_data", "data_needed": data_needed}

        if disruption_risk > 0.6:
            mitigation_strategies = suggest_mitigation(
                optimization_category,
                workflow_stability,
                user_familiarity
            )
            print(f"""
⚠️ High workflow disruption risk

Disruption risk: {disruption_risk:.0%}
Stability: {workflow_stability:.0%}
Familiarity: {user_familiarity:.0%}

Mitigation strategies:
{chr(10).join(f'- {strategy}' for strategy in mitigation_strategies)}

Preserve muscle memory when possible.
""")
            return {"status": "mitigate_disruption", "strategies": mitigation_strategies}

        if not complexity_justified:
            print(f"""
⚠️ Complexity not justified by benefits

Complexity: {complexity_score:.0%}
Annual savings: {annual_hours_saved:.1f} hours

For complex optimizations:
1. Require >10 hours/year savings
2. Or simplify implementation
3. Or combine with other benefits
4. Document thoroughly

Simple solutions scale better.
""")
            return {"status": "reduce_complexity"}

    return {"status": "proceed", "impact_validated": True}

# Helper functions
def categorize_optimization(optimization_type):
    """Categorize the type of optimization"""

    categories = {
        "alias": ["alias", "shortcut", "abbreviation"],
        "script": ["script", "automation", "batch"],
        "hook": ["hook", "trigger", "event"],
        "ide": ["ide", "editor", "configuration"],
        "environment": ["env", "variable", "path"],
        "documentation": ["docs", "index", "reference"],
        "process": ["workflow", "process", "pipeline"]
    }

    for category, keywords in categories.items():
        if any(kw in optimization_type.lower() for kw in keywords):
            return category

    return "general"

def estimate_implementation_time(category, complexity):
    """Estimate time to implement optimization in minutes"""

    base_times = {
        "alias": 2,
        "script": 15,
        "hook": 30,
        "ide": 10,
        "environment": 5,
        "documentation": 20,
        "process": 45,
        "general": 20
    }

    base = base_times.get(category, 20)
    return base * (1 + complexity * 2)

def calculate_confidence(data_points, frequency, category):
    """Calculate confidence in optimization recommendation"""

    # Minimum data points by category
    min_points = {
        "alias": 5,
        "script": 10,
        "hook": 15,
        "ide": 10,
        "environment": 5,
        "documentation": 10,
        "process": 20
    }

    required = min_points.get(category, 10)
    data_confidence = min(1.0, data_points / required)

    # Frequency confidence
    freq_confidence = min(1.0, frequency / 10)  # 10 uses/week = confident

    return (data_confidence * 0.7 + freq_confidence * 0.3)

def calculate_disruption_risk(category, stability, familiarity):
    """Calculate risk of disrupting existing workflow"""

    # Base disruption by category
    base_disruption = {
        "alias": 0.2,  # Low - additive
        "script": 0.3,  # Medium - changes process
        "hook": 0.5,   # High - automatic changes
        "ide": 0.4,    # Medium - UI changes
        "environment": 0.3,  # Medium - global impact
        "documentation": 0.1,  # Low - reference only
        "process": 0.6,  # High - fundamental change
        "general": 0.4
    }

    risk = base_disruption.get(category, 0.4)

    # Adjust for workflow stability
    if stability < 0.5:
        risk *= 0.7  # Unstable workflows easier to change

    # Adjust for user familiarity
    if familiarity > 0.7:
        risk *= 1.3  # High familiarity = more disruption

    return min(1.0, risk)

def calculate_data_needed(current_points, category):
    """Calculate additional data points needed"""

    min_points = {
        "alias": 5,
        "script": 10,
        "hook": 15,
        "ide": 10,
        "environment": 5,
        "documentation": 10,
        "process": 20
    }

    required = min_points.get(category, 10)
    return max(0, required - current_points)

def suggest_mitigation(category, stability, familiarity):
    """Suggest mitigation strategies for disruption"""

    strategies = []

    if category in ["hook", "process"]:
        strategies.append("Implement with opt-in flag first")
        strategies.append("Provide rollback instructions")

    if familiarity > 0.7:
        strategies.append("Create muscle-memory transition guide")
        strategies.append("Keep old method available temporarily")

    if stability > 0.7:
        strategies.append("Document current workflow first")
        strategies.append("Test with small subset")

    strategies.append("Create before/after comparison")
    strategies.append("Provide training materials")

    return strategies[:4]  # Top 4 strategies
```

---

## State Management

### Directory Structure
```
.workflow-optimizer-context/
├── session_{id}/
│   ├── optimization_proposals.json
│   ├── impact_metrics.json
│   ├── confidence_scores.json
│   └── vibe_checks.log
├── patterns/
│   ├── successful_optimizations.json
│   ├── low_impact_skipped.json
│   └── disruption_mitigations.json
└── config.json
```

### Learning Integration

```python
def capture_optimization_learning(checkpoint_name, result, outcome):
    """Learn from optimization patterns"""

    if outcome == "over_optimization":
        vibe_learn(
            mistake="Created complex script for 30-second weekly task",
            solution="Used simple alias instead, same benefit",
            category="Overtooling",
            sessionId=session_id
        )
    elif outcome == "insufficient_data":
        vibe_learn(
            mistake="Optimized based on 3 data points, pattern was anomaly",
            solution="Waited for 2 weeks of data before optimizing",
            category="Premature Implementation",
            sessionId=session_id
        )
    elif outcome == "workflow_disruption":
        vibe_learn(
            mistake="Changed git workflow, broke team muscle memory",
            solution="Implemented opt-in with transition period",
            category="Other",
            sessionId=session_id
        )
    elif outcome == "successful_optimization":
        vibe_learn(
            mistake="",  # Success pattern
            solution=f"Optimization saved {result['hours_saved']:.1f} hours/year with {result['complexity']:.0%} complexity",
            category="Success",
            sessionId=session_id
        )
```

---

## Configuration

### Optimization Thresholds
```json
{
  "impact_thresholds": {
    "min_annual_hours": 2,
    "max_payback_weeks": 12,
    "min_confidence": 0.5,
    "max_disruption_risk": 0.6,
    "min_data_points_default": 10
  },
  "complexity_limits": {
    "max_for_small_impact": 0.3,
    "max_for_medium_impact": 0.5,
    "max_for_large_impact": 0.8
  },
  "roi_targets": {
    "simple_optimization": 5,
    "medium_optimization": 10,
    "complex_optimization": 20
  }
}
```

---

## Metrics & Monitoring

Track checkpoint effectiveness:

- **Optimization Success**: 85% provide expected ROI
- **Payback Achievement**: 90% within predicted timeframe
- **Disruption Rate**: <10% cause workflow issues
- **Data Sufficiency**: 95% based on adequate data
- **Complexity Balance**: 80% appropriate complexity

---

## Testing

### Unit Tests (1 test for single checkpoint)
1. High-impact optimization with good data (20 hours/year, 20 data points - pass)
2. Low-impact complex optimization (1 hour/year, 70% complexity - trigger vibe-check)

### Integration Tests
- Complete optimization workflow with checkpoint
- ROI calculation accuracy
- Confidence score calculation
- Disruption risk assessment

---

## Rollback Procedure

If checkpoint causes issues:

1. **Immediate**: Comment out vibe-check call in workflow-optimizer workflows
2. **Complete**: Rename workflow-optimizer-vibe-check.md to .backup
3. **Clean**: Remove .workflow-optimizer-context/ directory

Emergency disable:
```bash
echo '{"disabled": true}' > .workflow-optimizer-context/config.json
```

---

## Dependencies

- vibe-check MCP server running
- Session ID from PAI session initialization
- Pattern analysis data from PAI event logs
- ROI calculation functions
- State directory write permissions