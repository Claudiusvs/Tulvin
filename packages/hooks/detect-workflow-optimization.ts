#!/usr/bin/env bun
/**
 * detect-workflow-optimization — UserPromptSubmit hook
 *
 * Identifies workflow optimization opportunities and suggests the
 * workflow-optimizer skill for pattern discovery.
 *
 * No external dependencies — reads stdin, writes stdout.
 *
 * Registration (settings.json):
 *   "UserPromptSubmit": [{ "matcher": "", "hooks": [
 *     { "type": "command",
 *       "command": "bun /path/to/packages/hooks/detect-workflow-optimization.ts" }
 *   ]}]
 */

import { readFileSync } from 'node:fs';

const CONFIDENCE_THRESHOLD = 75;

const OPTIMIZATION_KEYWORDS = [
  'optimize', 'automate', 'speed up', 'faster', 'efficiency',
  'repetitive', 'tedious', 'manual', 'boring', 'streamline',
  'workflow', 'process', 'routine', 'time-consuming', 'slow', 'inefficient',
];

const OPTIMIZATION_PHRASES = [
  'this is repetitive', 'how can i work faster', 'same thing over and over',
  'too many manual steps', 'keep doing the same', 'always have to',
  'every time i', 'waste of time', 'so much time on', 'tired of doing',
  'better way to', 'improve my workflow', 'automate this',
  'make this easier', 'more efficient way',
];

const AMBIGUITY_KEYWORDS = [
  'explain', 'understand', 'help me', 'how do i', 'what is',
  'why', 'question', 'curious', 'wonder',
];

const CONFIDENCE_BOOSTERS = [
  'please optimize', 'i need to', 'can you find', 'show me patterns',
  'analyze my workflow', 'track what i do', 'identify patterns', 'repeated tasks',
];

function extractKeywords(prompt: string): string[] {
  const lower = prompt.toLowerCase();
  return OPTIMIZATION_KEYWORDS.filter(kw => lower.includes(kw));
}

function extractPhrases(prompt: string): string[] {
  const lower = prompt.toLowerCase();
  return OPTIMIZATION_PHRASES.filter(p => lower.includes(p));
}

function calculateConfidence(prompt: string, keywords: string[], phrases: string[]): number {
  const lower = prompt.toLowerCase();
  let confidence = 0;

  confidence += keywords.length * 10;
  confidence += phrases.length * 20;

  const ambiguityMatches = AMBIGUITY_KEYWORDS.filter(kw => lower.includes(kw)).length;
  confidence -= ambiguityMatches * 8;

  const boosterMatches = CONFIDENCE_BOOSTERS.filter(kw => lower.includes(kw)).length;
  confidence += boosterMatches * 15;

  if (prompt.length > 150) confidence += 5;
  if (prompt.length > 300) confidence += 5;

  const imperativeMoods = ['optimize', 'automate', 'find', 'show', 'analyze', 'track', 'identify', 'improve'];
  const firstWords = prompt.split(' ').slice(0, 3).join(' ').toLowerCase();
  if (imperativeMoods.some(mood => firstWords.includes(mood))) {
    confidence += 15;
  }

  return Math.min(Math.max(confidence, 0), 100);
}

function main(): void {
  try {
    let userPrompt = process.env.USER_MESSAGE || '';

    if (!userPrompt) {
      try {
        const stdin = readFileSync(0, 'utf-8');
        if (!stdin || stdin.trim() === '') return;
        const payload = JSON.parse(stdin);
        userPrompt = payload.prompt || payload.payload?.prompt || payload.userMessage || payload.user_prompt || '';
      } catch {
        return;
      }
    }

    if (!userPrompt) return;

    const keywords = extractKeywords(userPrompt);
    const phrases = extractPhrases(userPrompt);
    const confidence = calculateConfidence(userPrompt, keywords, phrases);

    if (confidence <= CONFIDENCE_THRESHOLD) return;

    const ambiguityMatches = AMBIGUITY_KEYWORDS.filter(kw => userPrompt.toLowerCase().includes(kw)).length;

    const parts: string[] = [];
    if (keywords.length > 0) {
      parts.push(`Found ${keywords.length} optimization keyword(s): ${keywords.slice(0, 3).join(', ')}${keywords.length > 3 ? ', ...' : ''}`);
    }
    if (phrases.length > 0) {
      parts.push(`Found ${phrases.length} optimization phrase(s): "${phrases.slice(0, 2).join('", "')}${phrases.length > 2 ? '", ...' : '"'}`);
    }
    if (userPrompt.length > 150) parts.push('Detailed description provided');
    if (ambiguityMatches > 0) parts.push(`${ambiguityMatches} ambiguity indicator(s) detected`);
    parts.push(`Overall confidence: ${confidence}%`);

    console.log(`
<workflow-optimization-detected>
Workflow Optimization Opportunity Detected (Confidence: ${confidence}%)

Analysis:
- Keywords Matched: ${keywords.slice(0, 5).join(', ')}${keywords.length > 5 ? `, and ${keywords.length - 5} more` : ''}
${phrases.length > 0 ? `- Phrases Matched: "${phrases.slice(0, 2).join('", "')}"${phrases.length > 2 ? `, and ${phrases.length - 2} more` : ''}` : ''}
- ${parts.join('; ')}

Recommendation:
This appears to be a workflow optimization request suitable for the workflow-optimizer skill.

Suggested Action:
  Skill: workflow-optimizer

Would you like me to invoke the workflow-optimizer skill?
</workflow-optimization-detected>
`);
  } catch {
    // Gracefully exit — never block the prompt
  }
}

main();
