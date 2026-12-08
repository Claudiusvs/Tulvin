# Workflow Optimization Strategies Catalog

**Version**: 1.0
**Purpose**: Comprehensive reference of optimization techniques with examples and anti-patterns

---

## 1. Command Aliases

**When to use**: Repeated command sequences appearing 5+ times/week

**ROI potential**: 10-50 hours/year

### Examples

#### Example 1: Git Commit-Push Sequence
**Pattern**: `git add . && git commit -m "message" && git push`
**Frequency**: 47 times/week
**Time per occurrence**: 15 sec
**Solution**:
```bash
# Add to ~/.zshrc or ~/.bashrc
alias gcp='git add . && git commit && git push'
alias gcpm='git add . && git commit -m'  # With inline message
```
**ROI**: 10.4 hours/year

#### Example 2: Directory Navigation
**Pattern**: `cd ~/projects/important-project && ls -la`
**Frequency**: 30 times/week
**Solution**:
```bash
alias proj='cd ~/projects/important-project && ls -la'
alias projt='cd ~/projects/important-project && npm test'
```
**ROI**: 6.5 hours/year

#### Example 3: Docker Operations
**Pattern**: `docker-compose down && docker-compose up -d`
**Frequency**: 20 times/week
**Solution**:
```bash
alias dcr='docker-compose down && docker-compose up -d'
alias dcl='docker-compose logs -f'
alias dcs='docker-compose ps'
```
**ROI**: 8.7 hours/year

### Best Practices
- ✅ Use short, memorable alias names (2-4 characters)
- ✅ Group related aliases (dc* for docker-compose)
- ✅ Document aliases in ~/.aliases file
- ✅ Share team aliases via dotfiles repo

### Anti-Patterns
- ❌ Overly complex aliases (use scripts instead)
- ❌ Aliases that override standard commands
- ❌ Undocumented aliases (you'll forget them)

---

## 2. Automation Scripts

**When to use**: Complex multi-step processes with conditional logic

**ROI potential**: 30-100 hours/year

### Examples

#### Example 1: Deployment Script
**Pattern**: 8-step manual deployment taking 8 min
**Frequency**: 15 times/month
**Solution**:
```bash
#!/bin/bash
# deploy.sh - Automated deployment with checks

set -e  # Exit on error

echo "🚀 Starting deployment..."

# Pre-deployment checks
if ! git diff-index --quiet HEAD --; then
  echo "❌ Uncommitted changes detected"
  exit 1
fi

# Run tests
npm test || { echo "❌ Tests failed"; exit 1; }

# Build
npm run build || { echo "❌ Build failed"; exit 1; }

# Deploy
rsync -avz dist/ user@server:/var/www/app/

# Verify
curl -f https://app.example.com/health || { echo "⚠️ Health check failed"; exit 1; }

echo "✅ Deployment complete"
```
**ROI**: 43 hours/year (8 min → 90 sec)

#### Example 2: Test Runner with Watch
**Pattern**: Manually running tests with specific flags
**Frequency**: 50 times/week
**Solution**:
```bash
#!/bin/bash
# test.sh - Smart test runner

case "${1:-all}" in
  watch)
    npm test -- --watch --coverage
    ;;
  unit)
    npm test -- --testPathPattern=unit
    ;;
  integration)
    npm test -- --testPathPattern=integration
    ;;
  changed)
    npm test -- --onlyChanged
    ;;
  all|*)
    npm test -- --coverage --verbose
    ;;
esac
```
**ROI**: 34 hours/year

#### Example 3: Database Reset Script
**Pattern**: Manual database reset for development
**Frequency**: 12 times/week
**Solution**:
```bash
#!/bin/bash
# db-reset.sh - Reset development database

echo "⚠️  This will delete all data. Continue? (y/N)"
read -r response

if [[ "$response" =~ ^[Yy]$ ]]; then
  npm run db:drop
  npm run db:create
  npm run db:migrate
  npm run db:seed
  echo "✅ Database reset complete"
else
  echo "❌ Aborted"
fi
```
**ROI**: 16 hours/year

### Best Practices
- ✅ Use `set -e` to exit on errors
- ✅ Add pre-flight checks (uncommitted changes, tests)
- ✅ Provide feedback (echo progress messages)
- ✅ Include rollback logic for critical operations
- ✅ Make scripts idempotent (safe to run multiple times)

### Anti-Patterns
- ❌ No error handling
- ❌ Hardcoded paths/credentials
- ❌ No confirmation for destructive operations
- ❌ Silent failures

---

## 3. Git Hooks

**When to use**: Pre-commit/pre-push checks needed

**ROI potential**: 15-60 hours/year

### Examples

#### Example 1: Pre-Commit Formatter
**Pattern**: Manually formatting code before commits
**Frequency**: 40 times/week
**Solution**:
```bash
#!/bin/bash
# .git/hooks/pre-commit

FILES=$(git diff --cached --name-only --diff-filter=ACMR | grep '\\.ts$')

if [ -n "$FILES" ]; then
  echo "🔧 Formatting TypeScript files..."
  npx prettier --write $FILES
  git add $FILES
fi

exit 0
```
**ROI**: 28 hours/year

#### Example 2: Pre-Push Test Gate
**Pattern**: Pushing broken code, discovering in CI
**Frequency**: 8 times/week (reverts waste 10 min each)
**Solution**:
```bash
#!/bin/bash
# .git/hooks/pre-push

echo "🧪 Running tests before push..."
npm test || {
  echo "❌ Tests failed. Push aborted."
  exit 1
}

echo "✅ Tests passed. Pushing..."
exit 0
```
**ROI**: 52 hours/year (prevents rework)

#### Example 3: Commit Message Linter
**Pattern**: Non-standard commit messages cause CI failures
**Frequency**: 6 times/week
**Solution**:
```bash
#!/bin/bash
# .git/hooks/commit-msg

COMMIT_MSG=$(cat "$1")

if ! echo "$COMMIT_MSG" | grep -qE "^(feat|fix|docs|refactor|test|chore)(\(.+\))?: .{10,}"; then
  echo "❌ Invalid commit message format"
  echo "Expected: type(scope): description"
  echo "Example: feat(auth): add JWT token validation"
  exit 1
fi

exit 0
```
**ROI**: 12 hours/year

### Best Practices
- ✅ Keep hooks fast (<5 sec for pre-commit)
- ✅ Make hooks bypassable (`--no-verify` flag)
- ✅ Share hooks via repo (e.g., husky, pre-commit)
- ✅ Provide clear error messages

### Anti-Patterns
- ❌ Slow hooks that block workflow
- ❌ Hooks that can't be bypassed in emergencies
- ❌ Hooks that fail silently
- ❌ Duplicating CI checks in hooks (run different, faster checks)

---

## 4. IDE Configurations

**When to use**: Manual formatting, linting, or navigation

**ROI potential**: 20-80 hours/year

### Examples

#### Example 1: Auto-Format on Save
**Pattern**: Manually running formatter 50 times/day
**Solution** (VS Code settings.json):
```json
{
  "editor.formatOnSave": true,
  "editor.defaultFormatter": "esbenp.prettier-vscode",
  "[typescript]": {
    "editor.defaultFormatter": "esbenp.prettier-vscode"
  }
}
```
**ROI**: 78 hours/year

#### Example 2: Integrated Terminal
**Pattern**: Switching between IDE and external terminal 23 times/hour
**Solution** (VS Code):
```json
{
  "terminal.integrated.shell.osx": "/bin/zsh",
  "terminal.integrated.fontSize": 13,
  "terminal.integrated.splitCwd": "workspaceRoot"
}
```
**ROI**: 45 hours/year

#### Example 3: Auto-Import
**Pattern**: Manually typing imports 30 times/day
**Solution** (VS Code):
```json
{
  "typescript.suggest.autoImports": true,
  "javascript.suggest.autoImports": true,
  "editor.codeActionsOnSave": {
    "source.organizeImports": true
  }
}
```
**ROI**: 62 hours/year

### Best Practices
- ✅ Share IDE settings via .vscode/settings.json
- ✅ Use workspace settings for project-specific config
- ✅ Document custom keybindings
- ✅ Sync settings across machines (Settings Sync)

### Anti-Patterns
- ❌ Over-configuring (analysis paralysis)
- ❌ Not sharing team settings
- ❌ Conflicting editor configs (EditorConfig + IDE settings)

---

## 5. Environment Variables

**When to use**: Repeated config file edits

**ROI potential**: 5-20 hours/year

### Examples

#### Example 1: API Configuration
**Pattern**: Editing .env file 14 times/week
**Solution**:
```bash
# ~/.zshrc
export API_BASE_URL="https://api.staging.example.com"
export API_TIMEOUT=30000
export LOG_LEVEL="debug"

# Project-specific overrides
alias prod-env='export API_BASE_URL="https://api.example.com" LOG_LEVEL="error"'
alias dev-env='export API_BASE_URL="http://localhost:3000" LOG_LEVEL="debug"'
```
**ROI**: 12 hours/year

#### Example 2: Path Management
**Pattern**: Manually specifying paths in commands
**Solution**:
```bash
# ~/.zshrc
export PROJECT_ROOT="$HOME/projects/main-app"
export DATA_DIR="$PROJECT_ROOT/data"
export LOG_DIR="$PROJECT_ROOT/logs"

alias cdp='cd $PROJECT_ROOT'
alias logs='tail -f $LOG_DIR/app.log'
```
**ROI**: 8 hours/year

### Best Practices
- ✅ Use .envrc with direnv for project-specific vars
- ✅ Document env vars in README
- ✅ Never commit secrets to .env files
- ✅ Use different env vars for dev/staging/prod

### Anti-Patterns
- ❌ Hardcoding credentials in env vars
- ❌ Not documenting required env vars
- ❌ Conflicting global vs project env vars

---

## 6. Documentation Indexes

**When to use**: Repeated searches for same information

**ROI potential**: 5-15 hours/year

### Examples

#### Example 1: Command Cheat Sheet
**Pattern**: Googling same commands 12 times/week
**Solution**:
```bash
# ~/cheatsheets/docker.md
# Docker Quick Reference

## Common Operations
- Start:  docker-compose up -d
- Stop:   docker-compose down
- Logs:   docker-compose logs -f [service]
- Shell:  docker-compose exec [service] sh
- Rebuild: docker-compose up -d --build

## Troubleshooting
- Clear cache: docker system prune -a
- Reset volumes: docker-compose down -v
- Check health: docker-compose ps
```
**Alias**:
```bash
alias docker-help='cat ~/cheatsheets/docker.md | less'
```
**ROI**: 10 hours/year

#### Example 2: Project README
**Pattern**: Asking team members same setup questions
**Solution**: Comprehensive README.md with:
- Prerequisites
- Installation steps
- Common commands
- Troubleshooting
- Contact info

**ROI**: 15 hours/year (team-wide)

### Best Practices
- ✅ Keep cheat sheets concise (1 page max)
- ✅ Use Markdown for easy updates
- ✅ Version control documentation
- ✅ Link to official docs for details

### Anti-Patterns
- ❌ Outdated documentation
- ❌ Copy-pasting entire man pages
- ❌ No examples (only theory)

---

## ROI Calculation Formula

```
Weekly Time Saved × 52 weeks ÷ 60 min/hour = Annual ROI (hours/year)
```

**Example**:
- Pattern frequency: 47 times/week
- Time per occurrence: 15 sec
- Weekly waste: 47 × 15 sec = 11.75 min
- With optimization: 47 × 2 sec = 1.57 min
- **Weekly savings**: 10.18 min
- **Annual ROI**: 10.18 × 52 ÷ 60 = **8.8 hours/year**

---

## Decision Matrix

| Weekly Frequency | Time per Occurrence | Optimization Type | Priority |
|------------------|---------------------|-------------------|----------|
| 50+ | Any | Alias or IDE config | High |
| 20-50 | >30 sec | Alias or Script | High |
| 10-20 | >1 min | Script | Medium |
| 5-10 | >2 min | Script | Medium |
| <5 | >10 min | Script (if complex) | Low |

---

## Anti-Pattern Summary

**Top 5 Mistakes to Avoid**:

1. **Over-Engineering**: Spending 10 hours to save 30 min/year
2. **Under-Documenting**: Creating optimizations you forget about
3. **Partial Adoption**: Building tools you don't use
4. **Ignoring Maintenance**: Scripts break and aren't fixed
5. **Not Measuring**: Assuming optimizations work without verification

---

## Version History

### Version 1.0 (2025-11-13)
- Initial catalog with 6 optimization categories
- 15+ concrete examples with ROI calculations
- Best practices and anti-patterns for each category
