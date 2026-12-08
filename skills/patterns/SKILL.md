---
name: patterns
description: |
  Identify patterns and solutions across projects to apply proven approaches. Find similar implementations, extract reusable patterns, and create standardized templates.

  USE WHEN user asks: "How did I handle this before?", "Have I solved this already?", "What patterns do I use?", "Create reusable templates"
---

# Cross-Project Learning (v1.0.0) Skill

Apply lessons learned across all past projects by finding similar solutions, extracting proven patterns, and standardizing approaches.

## Available Workflows

### 1. find-similar-solutions
**Purpose**: Search across past projects for solutions to current problems

**Activate when**:
- "How did I handle this before?"
- "Have I solved this already?"
- "What approach did I use for..."
- "Similar problems from past projects"

**What it does**:
- Identify current problem dimensions
- Search the recall skill (Connectome), Git repos, session logs for similar solutions
- Analyze each solution (approach, success, lessons learned)
- Compare approaches across projects
- Generate specific recommendation with implementation plan

### 2. extract-patterns
**Purpose**: Extract reusable patterns and best practices from successful implementations

**Activate when**:
- "What patterns do I use frequently?"
- "Extract reusable code patterns"
- "What works best for me?"
- "Identify my standard patterns"

**What it does**:
- Scan all projects for pattern instances
- Analyze frequency, success rate, evolution
- Rank patterns by value (frequency × success × time savings)
- Document each pattern thoroughly
- Identify anti-patterns and pitfalls

### 3. standardize-approach
**Purpose**: Create standardized templates, shared libraries, and configuration presets

**Activate when**:
- "Create reusable templates"
- "Standardize my approach"
- "Build shared library"
- "Make this pattern reusable"

**What it does**:
- Select high-value patterns to standardize
- Extract common vs variable elements
- Create shared libraries/packages
- Build project templates
- Generate configuration presets
- Create scaffolding CLI tools

## Quick Reference

**Need a solution now** → `find-similar-solutions`
**Understand your patterns** → `extract-patterns`
**Make patterns reusable** → `standardize-approach`

**Complete workflow**: Extract → Standardize → Reuse in future projects

## Integration with PAI

- **recall skill**: Query Connectome for cross-project solutions and patterns
- **Git repositories**: Search actual code implementations
- **Session logs**: Find previous discussions and decisions
- **Pattern library**: Build reusable assets from proven approaches
