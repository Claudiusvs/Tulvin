---
workflow: analyze-workflow
purpose: Identify bottlenecks and inefficiencies in work patterns
triggers: ["analyze workflow", "find bottlenecks", "identify inefficiencies", "what can be improved"]
model: sonnet
time_estimate: "5-10 minutes"
data_sources:
  - "PAI/analysis/pattern-analysis-*.json"
mcp_required: false
vibe_check_optional: true
---

# Analyze Workflow - Bottleneck Identification

## Purpose
Analyze work patterns from PAI event logs to identify bottlenecks, inefficiencies, and optimization opportunities.

## Core Workflow

### Step 1: Load Pattern Analysis Data
Read the most recent pattern analysis from `PAI/analysis/pattern-analysis-*.json`

Extract:
- Command sequences
- File edit patterns
- Tool usage statistics
- Time-based patterns

### Step 2: Identify Command Sequences
Look for repetitive command patterns that indicate inefficiency:

**Analyze for:**
- **Sequences appearing 3+ times** - Candidates for aliasing
- **Complex multi-step processes** - Candidates for scripting
- **Manual operations** - Candidates for automation

**Example pattern:**
```
pytest && git add . && git commit
```
Appears 47 times → Recommend alias `testcommit`

### Step 3: Analyze File Edit Patterns
Identify files with high churn indicating instability:

**Check for:**
- **Files edited 5+ times in short period** - Needs better planning
- **Large files with frequent changes** - Candidates for refactoring
- **Config files repeatedly modified** - Use environment variables instead

**Calculate churn rate:**
```
Churn = Number of edits / Time period
High churn (>5 edits/hour) = Instability indicator
```

### Step 4: Examine Tool Usage Efficiency
Find inefficiencies in tool usage:

**Patterns to detect:**
- **Excessive manual file operations** vs automation opportunities
- **Repeated searches for same information** - Create documentation index
- **Manual tasks using available tools** - Tool under-utilization

**Example:**
```
User searches for function "calculateTotal" 12 times
→ Recommend: Create codebase documentation index
```

### Step 5: Calculate Time Waste
Quantify time lost to inefficient patterns:

**Metrics:**
- **Time per repetitive operation** × **Frequency** = **Total waste**
- **Setup time for manual tasks** - **Potential automation savings**
- **Context switching costs** from fragmented workflows

**Template:**
```
Operation: pytest && git add . && git commit
Time cost: 10 seconds per use
Frequency: 47 uses/week
Total waste: 7.8 minutes/week
Annual waste: 6.8 hours
```

### Step 6: Generate Analysis Report
Create comprehensive analysis report:

```markdown
## 📊 Workflow Analysis Report

### Repetitive Command Sequences
1. **Pattern:** `pytest && git add . && git commit`
   - Frequency: 47 instances
   - Time waste: 7.8 min/week
   - Recommendation: Create alias `testcommit`

2. **Pattern:** `docker-compose up -d && docker-compose logs -f`
   - Frequency: 23 instances
   - Time waste: 3.8 min/week
   - Recommendation: Create alias `dockerup`

### High-Churn Files
1. **File:** `config.json`
   - Edits: 23 in last week
   - Issue: Manual configuration changes
   - Recommendation: Use environment variables

2. **File:** `src/utils/helpers.ts`
   - Edits: 18 in last week
   - Issue: Unstable module, needs refactoring
   - Recommendation: Split into smaller modules + add tests

### Tool Under-utilization
1. **Issue:** Manual file searches instead of using Grep
   - Occurrences: 34 instances
   - Time waste: 5 min/week
   - Recommendation: Use Grep tool consistently

### Total Identified Waste
- **Weekly:** 28 minutes
- **Monthly:** 2 hours
- **Yearly:** 24 hours (3 work days!)
```

### Step 7: Feed Anti-Patterns to vibe-check (Optional)

**Purpose**: Capture anti-patterns in vibe-check MCP for future pattern interrupts

**MCP Availability Check** (graceful degradation):
```python
# Try to use vibe-check MCP if available
try:
    # Feed each identified anti-pattern to vibe-check
    for pattern in anti_patterns:
        mcp__vibe-check__vibe_learn(
            mistake=pattern['description'],
            category=pattern['category'],  # e.g., "Complex Solution Bias", "Premature Implementation"
            solution=pattern['recommendation']
        )
    print("✅ Anti-patterns captured in vibe-check for future prevention")
except Exception as e:
    # Vibe-check MCP unavailable - continue without failure
    print(f"⚠️ vibe-check MCP unavailable - skipping anti-pattern feeding")
    print(f"   Note: Anti-patterns still captured in pattern-analysis JSON")
    print(f"   Core analysis functionality unaffected")
    # DO NOT fail workflow - vibe-check is optional enhancement
```

**Why Graceful Degradation**:
- vibe-check MCP is optional (enhances workflow but not required)
- Core analysis functionality must never fail due to external MCP
- Anti-patterns are already captured in JSON output
- User gets clear warning about degraded functionality
- Functionality restores automatically when MCP available

**Anti-Pattern Categories** (for vibe-check):
- `"Complex Solution Bias"` - Over-engineering simple problems
- `"Premature Implementation"` - Implementing before analyzing
- `"Feature Creep"` - Adding unnecessary features
- `"Misalignment"` - Solution doesn't match problem
- `"Overtooling"` - Using complex tools for simple tasks
- `"Other"` - Catchall for miscellaneous patterns

## Output Format
Return structured analysis with:
- Identified patterns
- Quantified waste
- Specific recommendations
- Priority ranking (high/medium/low impact)

## Next Steps
After analysis complete, user can:
- Request specific optimization (→ optimize-workflow.md)
- Implement recommended changes
- Measure impact (→ measure-impact.md)
