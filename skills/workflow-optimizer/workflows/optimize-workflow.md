---
workflow: optimize-workflow
purpose: Improve workflow efficiency through automation and tooling
triggers: ["optimize workflow", "improve process", "automate this", "make this faster", "speed up"]
model: sonnet
time_estimate: "10-15 minutes"
data_sources:
  - "PAI/analysis/pattern-analysis-*.json"
mcp_required: false
development_pipeline_optional: true
---

# Optimize Workflow - Efficiency Improvements

## Purpose
Generate concrete optimization recommendations with implementation instructions and ROI calculations.

## Core Workflow

### Step 1: Review Analysis Results
If analysis not yet complete, run analyze-workflow first.

Extract top optimization opportunities based on:
- Time waste magnitude
- Implementation difficulty
- ROI (return on investment)

### Step 2: Categorize Optimizations

## Optimization Categories

### Category 1: Command Aliases
**When:** Command sequence appears 5+ times

**Template:**
```bash
# Add to ~/.bashrc or ~/.zshrc
alias [shortname]='[full command sequence]'

# Example
alias testcommit='pytest && git add . && git commit'

# Usage
testcommit -m "Add feature"
```

**ROI Calculation:**
```
Setup time: 2 minutes (one-time)
Time saved: 10 seconds × 50 uses/week = 8.3 min/week
Break-even: Week 1
Annual savings: 7.2 hours
```

### Category 2: Automation Scripts
**When:** Complex multi-step process repeated regularly

**Template:**
```bash
#!/bin/bash
# [script-name].sh - [Purpose]

set -e  # Exit on error

echo "Step 1: [Description]..."
[command1] || exit 1

echo "Step 2: [Description]..."
[command2] || exit 1

echo "✅ Complete!"
```

**Example - Deployment Script:**
```bash
#!/bin/bash
# deploy.sh - Automated deployment to staging

echo "Running tests..."
pytest || exit 1

echo "Building project..."
npm run build || exit 1

echo "Deploying..."
rsync -av dist/ staging-server:/var/www/

echo "Running smoke tests..."
curl -f https://staging.example.com/health || exit 1

echo "✅ Deployment complete!"
```

**ROI:**
```
Setup time: 30 minutes
Time saved: 5 min × 10 uses/week = 50 min/week
Break-even: Week 1
Annual savings: 43 hours
```

### Category 3: Git Hooks
**When:** Repeated manual checks before commit/push

**Pre-commit Hook Template:**
```bash
#!/bin/sh
# .git/hooks/pre-commit

# Run tests
echo "Running tests..."
pytest || exit 1

# Check for secrets
echo "Checking for sensitive data..."
if grep -r "API_KEY\|PASSWORD\|SECRET" --exclude-dir=.git .; then
    echo "❌ Sensitive data detected!"
    exit 1
fi

# Lint code
echo "Linting..."
pylint src/ || exit 1

echo "✅ Pre-commit checks passed"
```

**Installation:**
```bash
chmod +x .git/hooks/pre-commit
```

**ROI:**
```
Setup time: 15 minutes
Errors prevented: ~5/week @ 10 min each = 50 min/week
Break-even: Immediate
Annual savings: 43 hours + reduced debugging
```

### Category 4: IDE Configuration
**When:** Manual formatting or repetitive editor actions

**VS Code Settings Template:**
```json
// .vscode/settings.json
{
  "editor.formatOnSave": true,
  "editor.codeActionsOnSave": {
    "source.organizeImports": true,
    "source.fixAll": true
  },
  "python.linting.enabled": true,
  "python.testing.pytestEnabled": true,
  "files.autoSave": "afterDelay",
  "files.autoSaveDelay": 1000,
  "git.confirmSync": false,
  "git.autofetch": true
}
```

**ROI:**
```
Setup time: 5 minutes
Time saved: Manual formatting 3 min/week
Annual savings: 2.6 hours
Quality improvement: Consistent code style
```

### Category 5: Environment Variables
**When:** Config files repeatedly modified

**Migration Pattern:**
```bash
# Before: Editing config.json 23 times
{
  "apiKey": "sk-...",
  "environment": "development"
}

# After: Use .env file
API_KEY=sk-...
ENVIRONMENT=development

# Load in application
import dotenv
dotenv.load_dotenv()
```

**ROI:**
```
Setup time: 20 minutes
Time saved: Config changes 5 min/week
Break-even: Week 4
Annual savings: 4.3 hours
Benefit: Separate config from code
```

### Category 6: Documentation Index
**When:** Repeated searches for same information

**Create searchable index:**
```bash
# Generate codebase index
grep -r "function\|class\|export" src/ > CODEBASE_INDEX.md

# Or use tree structure
tree src/ -I 'node_modules' > STRUCTURE.md
```

**ROI:**
```
Setup time: 10 minutes
Time saved: Search time 5 min/week
Break-even: Week 2
Annual savings: 4.3 hours
```

## Step 3: Prioritize Recommendations
Rank by impact score:

**Impact Score Formula:**
```
Score = (Time Saved per Week) / (Setup Time in Minutes) × 100
```

**Priority Levels:**
- **High (Score >200):** Implement immediately
- **Medium (Score 50-200):** Implement within week
- **Low (Score <50):** Consider for future

## Step 4: Generate Implementation Plan

**Template:**
```markdown
## 🎯 Workflow Optimization Plan

### Priority 1: [Optimization Name]
**Type:** [Alias/Script/Hook/Config]
**Time to implement:** [Minutes]
**Weekly savings:** [Minutes]
**Annual savings:** [Hours]

**Implementation:**
\`\`\`bash
[Exact commands to run]
\`\`\`

### Priority 2: [Next Optimization]
[Same structure]

### Summary
- Total setup time: [X] minutes
- Total weekly savings: [Y] minutes
- Break-even: Week [Z]
- Annual savings: [Hours] (equivalent to [Days] work days)
```

## Step 5: Provide Execution Commands
Give user exact commands to implement optimizations:

**For Aliases:**
```bash
# Add to shell config
echo "alias testcommit='pytest && git add . && git commit'" >> ~/.bashrc
source ~/.bashrc
```

**For Scripts:**
```bash
# Create script
cat > deploy.sh << 'EOF'
[script content]
EOF
chmod +x deploy.sh
```

**For Hooks:**
```bash
# Install pre-commit framework
pip install pre-commit
pre-commit install
```

## Output Format
Return actionable optimization plan with:
- Prioritized recommendations
- Exact implementation commands
- ROI calculations
- Expected time savings

## Next Steps
After implementation:
- Test each optimization
- Verify time savings
- Measure impact (→ measure-impact.md)
