#!/usr/bin/env bun
/**
 * Soma interview — stage 2 of the Tulvin genesis (onboarding) flow.
 *
 * Asks ~10 questions and writes the user's identity files to `~/.tulvin/soma/`
 * (or $TULVIN_SOMA_DIR). Files are NEVER committed to the repository.
 *
 * Resumable: progress is tracked in ~/.tulvin/onboarding.json so the interview
 * can be interrupted and restarted. The soma stage records which questions were
 * answered; already-answered questions are skipped on a re-run (unless --restart).
 *
 * Modes:
 *   quick  — 5 core questions: mission, purpose, goals, beliefs, strategies.
 *            Takes ~5 minutes. Remaining questions are listed for later.
 *   deep   — all 10 questions. Takes ~15–20 minutes.
 *            Default mode.
 *
 * Usage:
 *   bun packages/soma/interview.ts
 *   bun packages/soma/interview.ts --mode quick
 *   bun packages/soma/interview.ts --mode deep
 *   bun packages/soma/interview.ts --dir /path/to/soma
 *   bun packages/soma/interview.ts --overwrite   # replace existing files
 *   bun packages/soma/interview.ts --restart     # clear saved progress
 *   bun packages/soma/interview.ts --non-interactive  # read answers from stdin
 *
 * Writes:
 *   ~/.tulvin/soma/MISSION.md, GOALS.md, BELIEFS.md, STRATEGIES.md, NARRATIVES.md
 *   ~/.tulvin/onboarding.json  — stage progress (created / updated)
 *   ~/.tulvin/workspace.json   — schema v0 principal section (created / updated)
 */

import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import * as readline from 'node:readline';

// ── config ──────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const overwrite = args.includes('--overwrite');
const restart = args.includes('--restart');
const nonInteractive = args.includes('--non-interactive');

const dirIndex = args.indexOf('--dir');
const somaDir =
  dirIndex !== -1
    ? args[dirIndex + 1]
    : (process.env.TULVIN_SOMA_DIR ??
       process.env.CONNECTOME_IDENTITY_SOMA_DIR ??
       join(homedir(), '.tulvin', 'soma'));

const modeIndex = args.indexOf('--mode');
const mode: 'quick' | 'deep' =
  modeIndex !== -1 && args[modeIndex + 1] === 'quick' ? 'quick' : 'deep';

if (!somaDir) {
  console.error('No soma directory specified. Set TULVIN_SOMA_DIR or pass --dir <path>.');
  process.exit(1);
}

const tulvinHome = join(homedir(), '.tulvin');
const onboardingPath = join(tulvinHome, 'onboarding.json');
const workspacePath = join(tulvinHome, 'workspace.json');

// ── onboarding state ──────────────────────────────────────────────────────────

/**
 * ~/.tulvin/onboarding.json — tracks which genesis stages are complete.
 * This file is the single source of truth for resuming a staged install.
 */
export interface OnboardingState {
  /** Schema version. */
  v: 0;
  /** ISO-8601 timestamp of the first run. */
  startedAt: string;
  /** ISO-8601 timestamp of the last update. */
  updatedAt: string;
  /** Mode chosen: quick or deep. */
  mode: 'quick' | 'deep';
  /** Stage completion map: stage name → boolean. */
  stages: {
    install?: boolean;
    soma?: boolean;
    workspaces?: boolean;
    harnesses?: boolean;
    personas?: boolean;
    surfaces?: boolean;
    seed_memory?: boolean;
    verify?: boolean;
  };
  /** Per-stage detail. */
  soma?: {
    answeredQuestions: string[];
    somaDir: string;
    completedAt?: string;
  };
}

function loadOnboarding(): OnboardingState {
  if (existsSync(onboardingPath)) {
    try {
      return JSON.parse(readFileSync(onboardingPath, 'utf-8')) as OnboardingState;
    } catch {}
  }
  return {
    v: 0,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    mode,
    stages: {},
  };
}

function saveOnboarding(state: OnboardingState): void {
  mkdirSync(tulvinHome, { recursive: true, mode: 0o700 });
  state.updatedAt = new Date().toISOString();
  writeFileSync(onboardingPath, JSON.stringify(state, null, 2), { encoding: 'utf-8', mode: 0o600 });
}

// ── workspace manifest ────────────────────────────────────────────────────────

/**
 * ~/.tulvin/workspace.json — schema v0.
 *
 * The workspace manifest is the single source from which harness configs,
 * persona files, and per-platform packs are produced. It is built up stage
 * by stage during the genesis interview and can be edited and re-run.
 *
 * Schema v0 covers only the principal section (stage 2).
 * Later stages add workspaces[], harnesses, personas[], surfaces, seed_memory.
 */
export interface WorkspaceManifestV0 {
  /** Schema version — increment on breaking changes. */
  schemaVersion: 0;
  /** ISO-8601 timestamp of the last update. */
  updatedAt: string;

  /** Stage 2: who the principal is. */
  principal?: {
    /** Display name used by all agents. */
    name: string;
    /** Path to the Soma directory. */
    somaDir: string;
  };

  /**
   * Stage 1: install configuration.
   * Written by INSTALL.md / scripts/install.sh (not by the interview).
   */
  install?: {
    /** Where the server runs: local | docker | vps. */
    runtime: 'local' | 'docker' | 'vps';
    /** MCP server URL (private, token-protected). */
    mcpUrl?: string;
    /** Public OAuth listener URL. null if not exposed publicly. */
    publicUrl?: string | null;
    /** Whether the server is exposed to the public internet. */
    publicExposure: boolean;
  };

  /**
   * Stage 3: workspaces.
   * Minimal stub — filled in by the workspaces stage.
   */
  workspaces?: Array<{
    id: string;
    name: string;
    purpose?: string;
    theme?: 'neutral' | 'heroic' | 'custom';
  }>;

  /**
   * Stage 4: harnesses.
   * Minimal stub — filled in by the harnesses stage.
   */
  harnesses?: {
    interactive?: { name?: string };
    autonomous?: { name?: string; scheduleTimezone?: string };
  };

  /**
   * Stage 5: personas / Round Table.
   * Minimal stub — filled in by the personas stage.
   */
  personas?: Array<{
    id: string;
    name: string;
    role?: string;
  }>;

  /**
   * Stage 6: surfaces and privacy.
   * Minimal stub — filled in by the surfaces stage.
   */
  surfaces?: {
    claudeCode?: boolean;
    claudeApps?: boolean;
    chatgpt?: boolean;
    gemini?: boolean;
    quarantineWritesFromChat?: boolean;
  };
}

function loadWorkspaceManifest(): WorkspaceManifestV0 {
  if (existsSync(workspacePath)) {
    try {
      return JSON.parse(readFileSync(workspacePath, 'utf-8')) as WorkspaceManifestV0;
    } catch {}
  }
  return { schemaVersion: 0, updatedAt: new Date().toISOString() };
}

function saveWorkspaceManifest(manifest: WorkspaceManifestV0): void {
  mkdirSync(tulvinHome, { recursive: true, mode: 0o700 });
  manifest.updatedAt = new Date().toISOString();
  writeFileSync(workspacePath, JSON.stringify(manifest, null, 2), { encoding: 'utf-8', mode: 0o600 });
}

// ── prompts ──────────────────────────────────────────────────────────────────

/**
 * Each entry maps to one Soma file section.
 * quick-mode includes only the first 5.
 */
const QUESTIONS: Array<{
  id: string;
  file: string;
  section: string;
  prompt: string;
  hint: string;
  quickMode: boolean;
  transform?: (answer: string) => string;
}> = [
  {
    id: 'name',
    file: 'MISSION.md',
    section: 'Your name',
    prompt: 'What name should the AI use when addressing you?',
    hint: 'e.g. Alex — this appears in every session context.',
    quickMode: true,
    transform: (a) => a.trim(),
  },
  {
    id: 'purpose',
    file: 'MISSION.md',
    section: 'The unifying purpose',
    prompt: 'In one or two sentences, why does this system exist for you?',
    hint: 'What problem do you need a persistent AI memory and assistant to solve?',
    quickMode: true,
  },
  {
    id: 'five_years',
    file: 'MISSION.md',
    section: 'What success looks like in five years',
    prompt: 'What would success look like for you in five years?',
    hint: 'Be concrete — the AI uses this as a north star when prioritising tasks.',
    quickMode: false,
  },
  {
    id: 'hard_limits',
    file: 'MISSION.md',
    section: 'What this system must never do',
    prompt: 'List any hard limits this system must respect — things it must never do or say.',
    hint: 'e.g. "Never commit code without my review", "Never access financial accounts".',
    quickMode: false,
  },
  {
    id: 'current_goals',
    file: 'GOALS.md',
    section: 'Current goals',
    prompt: 'What are your top 1–3 goals right now?',
    hint: 'These appear in every session. Keep them short and actionable.',
    quickMode: true,
  },
  {
    id: 'beliefs',
    file: 'BELIEFS.md',
    section: 'Core beliefs',
    prompt: 'List 2–4 beliefs that guide how you work and what matters to you.',
    hint: 'e.g. "Written first principles beat verbal habits", "Sleep before heroics".',
    quickMode: true,
  },
  {
    id: 'strategies',
    file: 'STRATEGIES.md',
    section: 'Working strategies',
    prompt: 'Describe 2–3 strategies or heuristics you want the AI to apply consistently.',
    hint: 'e.g. "Lead with the question, not the solution", "Always cite the source".',
    quickMode: true,
  },
  {
    id: 'context',
    file: 'NARRATIVES.md',
    section: 'Current context',
    prompt: "What's the current context — projects, deadlines, big decisions?",
    hint: "Updated often. Write what's on your plate right now.",
    quickMode: false,
  },
  {
    id: 'working_style',
    file: 'STRATEGIES.md',
    section: 'Working style',
    prompt: 'How do you prefer to work with the AI?',
    hint:
      'e.g. "Think out loud before answering", "No bullet lists unless I ask", "Be concise".',
    quickMode: false,
  },
  {
    id: 'ai_persona',
    file: 'NARRATIVES.md',
    section: 'Preferred AI persona',
    prompt: 'What persona or character do you want the AI to adopt? (or leave blank for default)',
    hint:
      'e.g. "a sharp, direct analyst" or "a calm, methodical assistant", or blank to keep the default assistant voice.',
    quickMode: false,
  },
];

// ── helpers ──────────────────────────────────────────────────────────────────

function buildFiles(
  answers: Record<string, string>,
): Array<{ name: string; frontmatterCategory: string; sections: Array<{ heading: string; body: string }> }> {
  const files: Record<
    string,
    { name: string; frontmatterCategory: string; sections: Array<{ heading: string; body: string }> }
  > = {
    'MISSION.md': { name: 'MISSION.md', frontmatterCategory: 'mission', sections: [] },
    'GOALS.md': { name: 'GOALS.md', frontmatterCategory: 'goals', sections: [] },
    'BELIEFS.md': { name: 'BELIEFS.md', frontmatterCategory: 'beliefs', sections: [] },
    'STRATEGIES.md': { name: 'STRATEGIES.md', frontmatterCategory: 'strategies', sections: [] },
    'NARRATIVES.md': { name: 'NARRATIVES.md', frontmatterCategory: 'narratives', sections: [] },
  };
  for (const q of QUESTIONS) {
    const a = answers[q.id];
    if (a && a.trim()) {
      files[q.file].sections.push({ heading: q.section, body: a.trim() });
    }
  }
  return Object.values(files);
}

function renderFile(f: { name: string; frontmatterCategory: string; sections: Array<{ heading: string; body: string }> }): string {
  if (f.sections.length === 0) return '';
  const today = new Date().toISOString().slice(0, 10);
  const title = f.frontmatterCategory.charAt(0).toUpperCase() + f.frontmatterCategory.slice(1);
  let out = `---\ncategory: ${f.frontmatterCategory}\nlast_updated: ${today}\n---\n\n# ${title}\n\n`;
  for (const s of f.sections) {
    out += `## ${s.heading}\n\n${s.body}\n\n`;
  }
  return out.trimEnd() + '\n';
}

// ── interview loop ────────────────────────────────────────────────────────────

async function askQuestion(
  rl: readline.Interface,
  q: { prompt: string; hint: string },
): Promise<string> {
  return new Promise((resolve) => {
    console.log(`\n${q.prompt}`);
    if (q.hint) console.log(`  (${q.hint})`);
    rl.question('> ', resolve);
  });
}

async function main() {
  // Load or reset progress
  let state = restart ? {
    v: 0 as const,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    mode,
    stages: {},
  } : loadOnboarding();

  // Update mode in state if explicitly passed
  if (args.includes('--mode')) state.mode = mode;

  const somaState = state.soma ?? { answeredQuestions: [], somaDir };
  const alreadyAnswered = new Set(somaState.answeredQuestions);

  // Filter questions for this run
  const questionsForMode = mode === 'quick'
    ? QUESTIONS.filter((q) => q.quickMode)
    : QUESTIONS;

  const questionsToAsk = questionsForMode.filter((q) => !alreadyAnswered.has(q.id) || overwrite);

  // Check for existing files
  if (!nonInteractive && questionsToAsk.length > 0) {
    mkdirSync(somaDir, { recursive: true, mode: 0o700 });
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: nonInteractive ? undefined : process.stdout,
    terminal: !nonInteractive,
  });

  if (!nonInteractive) {
    console.log('\n── Tulvin Genesis: Stage 2 — Principal Identity ──────────────────────');
    console.log(`Mode: ${mode}  |  Writing to: ${somaDir}`);
    if (questionsToAsk.length === 0) {
      console.log('\nAll questions already answered. Use --restart to start over.');
      rl.close();
      process.exit(0);
    }
    console.log(`\n${questionsToAsk.length} question(s) remaining (press Enter to skip any).\n`);
  }

  const answers: Record<string, string> = {};

  for (const q of questionsToAsk) {
    let ans: string;
    if (nonInteractive) {
      ans = await new Promise<string>((resolve) => rl.once('line', resolve));
    } else {
      ans = await askQuestion(rl, q);
    }
    if (q.transform) ans = q.transform(ans);
    answers[q.id] = ans;

    // Track answered questions in onboarding state
    if (!somaState.answeredQuestions.includes(q.id)) {
      somaState.answeredQuestions.push(q.id);
    }
    state.soma = { ...somaState, somaDir };
    saveOnboarding(state);
  }

  rl.close();

  // Build and write Soma files
  mkdirSync(somaDir, { recursive: true, mode: 0o700 });
  const files = buildFiles(answers);
  let written = 0;
  for (const f of files) {
    const content = renderFile(f);
    if (!content) continue;
    const dest = join(somaDir, f.name);
    // Merge with existing: append new sections rather than overwriting
    if (existsSync(dest) && !overwrite) {
      // Simple append strategy: add new sections at the end
      const existing = readFileSync(dest, 'utf-8');
      const newContent = existing.trimEnd() + '\n\n' + f.sections
        .filter(s => !existing.includes(`## ${s.heading}`))
        .map(s => `## ${s.heading}\n\n${s.body}`)
        .join('\n\n');
      writeFileSync(dest, newContent + '\n', { encoding: 'utf-8', mode: 0o600 });
    } else {
      writeFileSync(dest, content, { encoding: 'utf-8', mode: 0o600 });
    }
    console.log(`  wrote: ${dest}`);
    written++;
  }

  // Update workspace manifest with principal info
  const manifest = loadWorkspaceManifest();
  const name = answers.name ?? manifest.principal?.name ?? '';
  if (name) {
    manifest.principal = { name, somaDir };
    saveWorkspaceManifest(manifest);
    console.log(`  updated: ${workspacePath} (principal.name, principal.somaDir)`);
  }

  // Mark soma stage complete if all questions for the mode are answered
  const allAnswered = questionsForMode.every((q) =>
    somaState.answeredQuestions.includes(q.id),
  );
  if (allAnswered) {
    state.stages.soma = true;
    state.soma = { ...somaState, somaDir, completedAt: new Date().toISOString() };
  }
  saveOnboarding(state);

  if (written === 0 && !nonInteractive) {
    console.log('\nNo new answers — no files updated.');
    process.exit(0);
  }

  if (!nonInteractive) {
    const remaining = QUESTIONS.filter((q) => !somaState.answeredQuestions.includes(q.id));
    if (remaining.length > 0 && mode === 'quick') {
      console.log(`\n${remaining.length} question(s) skipped in quick mode. Run again with --mode deep to continue.`);
    }
    console.log(`\nSoma written to ${somaDir} (${written} file(s)).`);
    console.log(`Progress saved to ${onboardingPath}`);
    if (!state.stages.soma) {
      console.log('\nSoma stage not yet complete — run again to answer remaining questions.');
    }
    console.log('\nNext: wire the session-start hook with:');
    console.log('  bun run soma:wire\n');
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
