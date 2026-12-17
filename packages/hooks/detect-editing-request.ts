#!/usr/bin/env bun
/**
 * detect-editing-request — UserPromptSubmit hook
 *
 * Detects when the user is requesting text editing / polishing and suggests
 * or auto-invokes the writing skill.
 *
 * No external dependencies — reads stdin, writes stdout.
 *
 * Registration (settings.json):
 *   "UserPromptSubmit": [{ "matcher": "", "hooks": [
 *     { "type": "command",
 *       "command": "bun /path/to/packages/hooks/detect-editing-request.ts" }
 *   ]}]
 */

import { readFileSync } from 'node:fs';

interface HookInput {
  session_id: string;
  prompt: string;
  transcript_path: string;
  hook_event_name: string;
  cwd?: string;
}

function readStdin(): HookInput | null {
  try {
    const input = readFileSync(0, 'utf-8');
    if (!input || input.trim() === '') return null;
    return JSON.parse(input);
  } catch {
    return null;
  }
}

function calculateEditingConfidence(prompt: string): number {
  const lowerPrompt = prompt.toLowerCase();
  let confidence = 0.0;

  const highConfidencePatterns = [
    /\bedit (this|my) (text|draft|manuscript|paper|document)\b/i,
    /\bpolish (this|my) (text|draft|manuscript|paper|document)\b/i,
    /\bmake (this|it) (clearer|more concise|better|professional)\b/i,
    /\bimprove (this|my) writing\b/i,
    /\bcopy.?edit (this|my)\b/i,
    /\brefine (this|my) (text|draft|manuscript)\b/i,
  ];

  for (const pattern of highConfidencePatterns) {
    if (pattern.test(lowerPrompt)) {
      confidence = Math.max(confidence, 0.90);
      break;
    }
  }

  const mediumHighPatterns = [
    /\bedit\b.*\b(for clarity|for style|professionally)\b/i,
    /\bpolish\b.*\b(before|for) submission\b/i,
    /\breview and edit\b/i,
    /\bproofreading|proof.?read\b/i,
    /\belements of style\b/i,
  ];

  for (const pattern of mediumHighPatterns) {
    if (pattern.test(lowerPrompt)) {
      confidence = Math.max(confidence, 0.80);
    }
  }

  const mediumPatterns = [
    /\bimprove\b.*\b(text|writing|draft)\b/i,
    /\btighten (up )?(this|my)\b/i,
    /\bclarity|concision|concise\b/i,
    /\bgrammar|punctuation\b/i,
    /\bwriting quality\b/i,
  ];

  for (const pattern of mediumPatterns) {
    if (pattern.test(lowerPrompt)) {
      confidence = Math.max(confidence, 0.65);
    }
  }

  if (lowerPrompt.includes('manuscript') || lowerPrompt.includes('academic paper')) {
    confidence += 0.05;
  }
  if (lowerPrompt.includes('draft') && (lowerPrompt.includes('review') || lowerPrompt.includes('improve'))) {
    confidence += 0.10;
  }
  if (lowerPrompt.includes('write') && !lowerPrompt.includes('edit')) {
    if (!lowerPrompt.includes('and edit') && !lowerPrompt.includes('then edit')) {
      confidence -= 0.15;
    }
  }
  if (lowerPrompt.includes('research') || lowerPrompt.includes('literature review')) {
    confidence -= 0.20;
  }

  return Math.max(0, Math.min(1, confidence));
}

function suggestWorkflow(prompt: string): string {
  const lowerPrompt = prompt.toLowerCase();

  if (lowerPrompt.includes('research manuscript') ||
      lowerPrompt.includes('academic paper') ||
      lowerPrompt.includes('imrad') ||
      (lowerPrompt.includes('manuscript') && lowerPrompt.includes('academic'))) {
    return 'edit-research-manuscript';
  }
  if ((lowerPrompt.includes('this ') || lowerPrompt.includes('my ')) &&
      (lowerPrompt.includes('text') || lowerPrompt.includes('draft') ||
       lowerPrompt.includes('document') || lowerPrompt.includes('paper'))) {
    return 'polish-existing';
  }
  if ((lowerPrompt.includes('write') || lowerPrompt.includes('draft')) &&
      (lowerPrompt.includes('edit') || lowerPrompt.includes('polish'))) {
    return 'draft-and-edit';
  }
  return 'polish-existing';
}

function getIntentDescription(workflow: string): string {
  switch (workflow) {
    case 'edit-research-manuscript':
      return 'Academic manuscript editing with IMRAD structure preservation';
    case 'polish-existing':
      return 'Edit and refine existing text for clarity and style';
    case 'draft-and-edit':
      return 'Complete writing workflow from drafting through editing';
    default:
      return 'Text editing and polishing';
  }
}

async function main(): Promise<void> {
  const input = readStdin();
  if (!input || input.hook_event_name !== 'UserPromptSubmit') return;

  const { prompt } = input;
  const confidence = calculateEditingConfidence(prompt);

  const AUTO_INVOKE_THRESHOLD = 0.85;
  const SUGGEST_THRESHOLD     = 0.60;

  if (confidence >= AUTO_INVOKE_THRESHOLD) {
    const workflow = suggestWorkflow(prompt);
    console.log('<editing-request-detected>');
    console.log('Writing Skill Auto-Invocation\n');
    console.log(`Confidence: ${(confidence * 100).toFixed(0)}% — High confidence editing request\n`);
    console.log(`Detected Intent: ${getIntentDescription(workflow)}\n`);
    console.log(`Workflow: ${workflow}\n`);
    console.log('Action: Loading writing skill...\n');
    console.log(`Workflow: packs/research-academic/skills/writing/workflows/${workflow}.md`);
    console.log('</editing-request-detected>');
  } else if (confidence >= SUGGEST_THRESHOLD) {
    const workflow = suggestWorkflow(prompt);
    console.log('<editing-request-suggestion>');
    console.log('Writing Skill Suggestion\n');
    console.log(`Confidence: ${(confidence * 100).toFixed(0)}% — This might be an editing request\n`);
    console.log(`Detected Intent: ${getIntentDescription(workflow)}\n`);
    console.log(`Suggested Workflow: ${workflow}\n`);
    console.log('Options:');
    console.log('- Say "use writing skill" to invoke');
    console.log("- Continue with your request normally");
    console.log('- Clarify your intent if this suggestion is incorrect\n');
    console.log('</editing-request-suggestion>');
  }
}

main().catch(() => process.exit(0));
