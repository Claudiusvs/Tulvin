#!/usr/bin/env bun
/**
 * suggest-research-skill — UserPromptSubmit hook
 *
 * Detects research intent in user queries and suggests using the research-pipeline
 * skill for intelligent multi-source orchestration.
 *
 * No external dependencies — reads stdin, writes stdout.
 *
 * Registration (settings.json):
 *   "UserPromptSubmit": [{ "matcher": "", "hooks": [
 *     { "type": "command",
 *       "command": "bun /path/to/packages/hooks/suggest-research-skill.ts" }
 *   ]}]
 */

import { readFileSync } from 'node:fs';

let userPrompt = '';
try {
  const stdin = readFileSync(0, 'utf-8');
  if (!stdin || stdin.trim() === '') process.exit(0);
  const payload = JSON.parse(stdin);
  userPrompt = payload.user_prompt || payload.prompt || '';
} catch {
  process.exit(0);
}

if (!userPrompt || userPrompt.length < 10) process.exit(0);

// ── Research intent detection ──────────────────────────────────────────────────

const researchPatterns = [
  /\b(do|conduct|perform)\s+(research|investigation)\b/i,
  /\bresearch\s+(on|about|into)\b/i,
  /\bfind\s+(information|papers|studies|sources)\s+(about|on)\b/i,
  /\b(look\s+up|look\s+into)\s+/i,
  /\binvestigate\s+/i,
  /\banalyze\s+(trends|developments|landscape|literature)\b/i,
  /\bcomprehensive\s+(research|review|survey|analysis)\b/i,
  /\bsystematic\s+(review|search)\b/i,
  /\bwhat\s+does\s+research\s+say\b/i,
  /\bacademic\s+(and|plus|\+)\s+(current|recent|latest)\b/i,
  /\bresearch\s+(and|plus|\+)\s+(current|news|trends)\b/i,
  /\b(compare|cross-reference|validate)\s+sources\b/i,
  /\bmultiple\s+(sources|perspectives|viewpoints)\b/i,
];

const singleSourcePatterns = [
  /\bsearch\s+my\s+(library|zotero)\b/i,
  /\bfind\s+in\s+(cortex|connectome|zotero)\b/i,
  /\buse\s+perplexity\s+to\b/i,
  /\bask\s+claude\s+(about|to)\b/i,
];

const isResearchQuery  = researchPatterns.some(p => p.test(userPrompt));
const isSingleSource   = singleSourcePatterns.some(p => p.test(userPrompt));

if (!isResearchQuery || isSingleSource) process.exit(0);

// ── Classify query characteristics ────────────────────────────────────────────

const hasAcademicIntent = /\b(papers|studies|published|literature|meta-analysis|systematic\s+review|empirical|findings|evidence)\b/i.test(userPrompt);
const hasCurrentIntent  = /\b(latest|current|recent|today|this\s+(week|month|year)|breaking|news)\b/i.test(userPrompt);
const isComprehensive   = /\b(comprehensive|extensive|thorough|complete|all\s+aspects|everything|survey)\b/i.test(userPrompt);

let suggestedPattern  = 'standard research';
let expectedBackends  = 'Cortex (Connectome), web search, LLM synthesis';

if (isComprehensive) {
  suggestedPattern = 'comprehensive (all backends)';
  expectedBackends = 'Cortex (Connectome), ToolUniverse (Semantic Scholar), web search, LLM synthesis';
} else if (hasAcademicIntent && !hasCurrentIntent) {
  suggestedPattern = 'academic-first (sequential gated)';
  expectedBackends = 'Cortex (Connectome) → Semantic Scholar → PubMed/bioRxiv → web (gated)';
} else if (hasCurrentIntent && !hasAcademicIntent) {
  suggestedPattern = 'web-focused';
  expectedBackends = 'web search, LLM synthesis';
} else if (hasAcademicIntent && hasCurrentIntent) {
  suggestedPattern = 'hybrid (academic + current)';
  expectedBackends = 'Cortex (Connectome), web search, LLM synthesis';
}

// ── Output suggestion ──────────────────────────────────────────────────────────

console.log(`
<research-skill-suggestion>
Research Request Detected

This appears to be a multi-source research request that would benefit from intelligent orchestration.

Recommended Approach: Use Skill: research-pipeline

Why use the research-pipeline skill?
- Intelligent backend selection (${suggestedPattern})
- Automatic quality gates (stop when sufficient results found)
- Cross-validation and deduplication
- Parallel execution (faster than sequential)
- Academic hierarchy: Cortex/Connectome → Semantic Scholar → PubMed/bioRxiv → web

Expected backends: ${expectedBackends}

To invoke: Skill: research-pipeline
</research-skill-suggestion>
`);

process.exit(0);
