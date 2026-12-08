# Pattern Analysis Output Specification

**Version**: 1.0
**Format**: JSON
**Location**: `PAI/analysis/pattern-analysis-[timestamp].json`
**Template**: `assets/templates/pattern-analysis-template.json`

---

## Schema Overview

The pattern analysis output follows this structure:

```json
{
  "version": "1.0",
  "session_id": "string",
  "timestamp": "ISO 8601 datetime",
  "analysis_period": { ... },
  "patterns": [ ... ],
  "recommendations": [ ... ],
  "summary": { ... }
}
```

---

## Field Definitions

### Root Level

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `version` | string | Yes | Schema version for compatibility tracking |
| `session_id` | string | Yes | Unique identifier for this analysis session |
| `timestamp` | string | Yes | ISO 8601 datetime when analysis was generated |
| `analysis_period` | object | Yes | Time range of data analyzed |
| `patterns` | array | Yes | List of inefficiency patterns found |
| `recommendations` | array | Yes | List of optimization recommendations |
| `summary` | object | Yes | Aggregate statistics |

### analysis_period Object

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `start` | string | Yes | ISO 8601 date of analysis period start |
| `end` | string | Yes | ISO 8601 date of analysis period end |
| `duration_days` | integer | Yes | Number of days analyzed |

**Example**:
```json
{
  "start": "2025-11-01",
  "end": "2025-11-13",
  "duration_days": 12
}
```

### patterns Array

Each pattern object describes an inefficiency pattern:

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `pattern_id` | string | Yes | Unique pattern identifier (e.g., "cmd-seq-001") |
| `category` | string | Yes | Pattern category (see Categories below) |
| `description` | string | Yes | Human-readable pattern description |
| `frequency` | string | Yes | How often pattern occurs (e.g., "47 times/week") |
| `time_wasted_per_occurrence` | string | Yes | Time cost per occurrence (e.g., "15 sec") |
| `total_time_wasted` | string | Yes | Total weekly impact (e.g., "12 min/week") |
| `severity` | string | Yes | Severity level: "low", "medium", "high", "critical" |
| `examples` | array[string] | Yes | 3-5 concrete examples from logs |

**Pattern Categories**:
- `command_sequence` - Repeated command chains
- `file_churn` - Same files edited repeatedly
- `tool_underutilization` - Manual work when tools exist
- `context_switching` - Frequent tool changes
- `deployment_waste` - Manual deployment steps
- `search_inefficiency` - Repeated searches

**Example**:
```json
{
  "pattern_id": "cmd-seq-001",
  "category": "command_sequence",
  "description": "git add . && git commit && git push repeated frequently",
  "frequency": "47 times/week",
  "time_wasted_per_occurrence": "15 sec",
  "total_time_wasted": "12 min/week",
  "severity": "medium",
  "examples": [
    "2025-11-12T14:23:15Z: git add . && git commit -m 'fix' && git push",
    "2025-11-12T16:45:32Z: git add . && git commit -m 'update' && git push",
    "2025-11-13T09:12:04Z: git add . && git commit -m 'refactor' && git push"
  ]
}
```

### recommendations Array

Each recommendation object describes an optimization:

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `recommendation_id` | string | Yes | Unique recommendation ID (e.g., "rec-001") |
| `pattern_addressed` | string | Yes | `pattern_id` this recommendation solves |
| `optimization_type` | string | Yes | Type of optimization (see Types below) |
| `description` | string | Yes | What this optimization does |
| `implementation_steps` | array[string] | Yes | Step-by-step implementation commands |
| `estimated_time_savings` | string | Yes | Predicted weekly savings (e.g., "10 min/week") |
| `roi_hours_per_year` | number | Yes | Annual ROI in hours |
| `difficulty` | string | Yes | Implementation difficulty: "easy", "medium", "hard" |
| `priority` | integer | Yes | Priority ranking (1=highest) |

**Optimization Types**:
- `command_alias` - Shell alias for command sequence
- `automation_script` - Script for complex process
- `git_hook` - Pre-commit/push automation
- `ide_config` - IDE settings or plugin
- `environment_variable` - Config via env var
- `documentation_index` - Searchable reference

**Example**:
```json
{
  "recommendation_id": "rec-001",
  "pattern_addressed": "cmd-seq-001",
  "optimization_type": "command_alias",
  "description": "Create alias 'gcp' for git add/commit/push sequence",
  "implementation_steps": [
    "echo \"alias gcp='git add . && git commit && git push'\" >> ~/.zshrc",
    "source ~/.zshrc",
    "Test: gcp (should work immediately)"
  ],
  "estimated_time_savings": "10 min/week",
  "roi_hours_per_year": 8.7,
  "difficulty": "easy",
  "priority": 1
}
```

### summary Object

Aggregate statistics for the analysis:

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `total_patterns_found` | integer | Yes | Number of patterns identified |
| `total_time_wasted_per_week` | string | Yes | Aggregate weekly time waste |
| `potential_time_savings` | string | Yes | Maximum possible weekly savings |
| `roi_hours_per_year` | number | Yes | Total annual ROI if all recommendations implemented |

**Example**:
```json
{
  "total_patterns_found": 5,
  "total_time_wasted_per_week": "28 min",
  "potential_time_savings": "24 min/week",
  "roi_hours_per_year": 20.8
}
```

---

## Version History

### Version 1.0 (2025-11-13)
- Initial schema
- 6 pattern categories
- 6 optimization types
- Required fields: version, session_id, timestamp, analysis_period, patterns, recommendations, summary

---

## Validation Rules

### Required Validations

1. **Version compatibility**: `version` field must match schema version
2. **Date format**: All dates in ISO 8601 format
3. **Time format**: All durations in standard units (sec, min, hours)
4. **Frequency format**: Pattern as "X times/period"
5. **Severity values**: Must be one of: low, medium, high, critical
6. **Difficulty values**: Must be one of: easy, medium, hard
7. **Priority values**: Must be positive integer (1=highest)

### Data Integrity

1. **Pattern-Recommendation Link**: Each `recommendation.pattern_addressed` must reference existing `pattern.pattern_id`
2. **ROI Calculation**: `roi_hours_per_year` = `estimated_time_savings` (min/week) × 52 ÷ 60
3. **Priority Consistency**: Higher `roi_hours_per_year` should correlate with lower `priority` number
4. **Example Timestamps**: All pattern examples must fall within `analysis_period`

---

## Cross-References

- **Template**: `assets/templates/pattern-analysis-template.json`
- **Generation**: `workflows/analyze-workflow.md` (Step 9)
- **Consumption**: `workflows/optimize-workflow.md` (Step 2)
- **Measurement**: `workflows/measure-impact.md` (Step 3)
