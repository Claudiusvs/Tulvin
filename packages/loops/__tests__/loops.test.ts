/**
 * The self-improvement loops, end to end on temp folders.
 * Run: bun test packages/loops
 */
import { beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  countSequences,
  detectCorrection,
  groupMistakes,
  isoWeek,
  loopsConfig,
  loopsConfigFromEnv,
  parseToolCalls,
  pendingDecisions,
  recordPrompt,
  recordReply,
  recordToolEvent,
  resetRecorder,
  runConsolidateWeekly,
  runCurator,
  runMirror,
  runMistakeEscalation,
  runSkillAutogen,
  runSkillScoring,
  scoreSkills,
  writeRetros,
  type LoopsConfig,
} from '../index';
import { processTranscript } from '../session-end';

const now = new Date('2026-12-20T06:00:00Z');
let cfg: LoopsConfig;
beforeEach(() => {
  cfg = loopsConfig(mkdtempSync(join(tmpdir(), 'loops-')));
  resetRecorder();
});

function transcript(n: number, skills: Record<number, string> = {}, fails: number[] = [], userText = 'please do it'): string {
  const L = [JSON.stringify({ type: 'user', message: { content: userText } })];
  for (let i = 0; i < n; i++) {
    const skill = skills[i];
    L.push(JSON.stringify({ type: 'assistant', timestamp: '2026-12-19T10:00:00Z', message: { content: [{ type: 'text', text: 'working' }, { type: 'tool_use', id: `t${i}`, name: skill ? 'Skill' : ['Read', 'Grep', 'Edit'][i % 3], input: skill ? { skill } : {} }] } }));
    L.push(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t${i}`, is_error: fails.includes(i), content: 'x' }] } }));
  }
  return L.join('\n');
}

describe('config', () => {
  test('off without TULVIN_LOOPS_DIR; per-file overrides apply', () => {
    expect(loopsConfigFromEnv({})).toBeNull();
    const c = loopsConfigFromEnv({ TULVIN_LOOPS_DIR: '/l', TULVIN_LOOPS_MISTAKES_FILE: '/v/mistakes.md' })!;
    expect(c.retrosDir).toBe('/l/retros');
    expect(c.mistakesFile).toBe('/v/mistakes.md');
  });
});

describe('inputs', () => {
  test('a Claude Code transcript gives retros, skill use and corrections', () => {
    const t = join(cfg.root, 's.jsonl');
    writeFileSync(t, transcript(16, { 2: 'recall' }, [5], "No, that's wrong, use the other file"));
    const r = processTranscript(cfg, { session_id: 's', transcript_path: t }, 'claude-code', now);
    expect(r.retro).not.toBeNull();
    expect(r.skills).toBe(1);
    expect(r.corrections).toBe(1);
    expect(processTranscript(cfg, { session_id: 's', transcript_path: t }, 'claude-code', now)).toMatchObject({ skills: 0, corrections: 0 });
    expect(readdirSync(cfg.retrosDir).length).toBe(1);
  });

  test('connector events: skill use per call, a retro every 15 calls, repeats ignored', () => {
    const ev = (i: number, extra = {}) => ({ sessionKey: 'p:s', sessionId: 's', toolName: 'Read', toolUseId: `u${i}`, failed: false, surface: 'connector:claude', ...extra });
    expect(recordToolEvent(cfg, ev(0, { toolName: 'Skill', skill: 'cite' }), now).skillLogged).toBe(1);
    expect(recordToolEvent(cfg, ev(0, { toolName: 'Skill', skill: 'cite' }), now).skillLogged).toBe(0);
    let retro: string | null = null;
    for (let i = 1; i < 15; i++) retro = recordToolEvent(cfg, ev(i), now).retroPath;
    expect(retro).not.toBeNull();
    expect(readFileSync(retro!, 'utf-8')).toContain('connector:claude');
    expect(JSON.parse(readFileSync(cfg.skillLog, 'utf-8').trim()).surface).toBe('connector:claude');
  });

  test('a correcting prompt is staged once per session, with the last reply as context', () => {
    recordReply('p:s', 'I edited config.yaml');
    expect(recordPrompt(cfg, 'p:s', 's', "Wait, that's wrong — I said the other file", 'connector:claude', now)).toBe(true);
    expect(recordPrompt(cfg, 'p:s', 's', "No that's not right either", 'connector:claude', now)).toBe(false);
    expect(recordPrompt(cfg, 'p:s', 's', 'thanks, looks good', 'connector:claude', now)).toBe(false);
    const ledger = readFileSync(cfg.mistakesFile, 'utf-8');
    expect(ledger).toContain('## 2026-12-20 · Auto-captured correction: thats-wrong');
    expect(ledger).toContain('I edited config.yaml');
    expect(detectCorrection('didn’t we already do this?')).toBeNull(); // curly apostrophe is not matched
    expect(detectCorrection("didn't we already do this?")?.signature).toBe('didnt-we-already');
  });
});

describe('jobs', () => {
  test('scoring: tiers, the table, and a repair proposal below 60', () => {
    const lines = [...Array(6)].map((_, i) => JSON.stringify({ type: 'skill_invocation', skill: 'flaky', timestamp: `2026-12-1${i}T00:00:00Z`, outcome: i < 2 ? 'success' : 'failure', session_id: 's', tool_use_id: `f${i}`, surface: 'x' }));
    lines.push(JSON.stringify({ type: 'skill_invocation', skill: 'solid', timestamp: '2026-12-19T00:00:00Z', outcome: 'success', session_id: 's', tool_use_id: 'g', surface: 'x' }));
    writeFileSync(cfg.skillLog, lines.join('\n') + '\n');
    const { scores, repairs } = runSkillScoring(cfg, now);
    expect(scores.find((s) => s.skill === 'flaky')).toMatchObject({ score: 33, status: 'degraded', tier: 'C' });
    expect(scores.find((s) => s.skill === 'solid')?.status).toBe('new');
    expect(repairs.length).toBe(1);
    expect(readFileSync(cfg.scoresFile, 'utf-8')).toContain('| flaky | 33 | degraded |');
    expect(runSkillScoring(cfg, now).repairs).toEqual([]);
    expect(scoreSkills([])).toEqual([]);
  });

  test('autogen: a sequence repeated in 5 batches becomes a pending proposal, once', () => {
    const calls = parseToolCalls(transcript(15)).map((c, i) => ({ ...c, name: ['A', 'B', 'C'][i % 3] }));
    for (let i = 0; i < 5; i++) writeRetros(cfg.retrosDir, calls, `s${i}`, now);
    expect(countSequences([readFileSync(join(cfg.retrosDir, readdirSync(cfg.retrosDir)[0]), 'utf-8')]).get('A → B → C')).toBe(1);
    // A→B→C, B→C→A and C→A→B each repeat in all five batches.
    expect(runSkillAutogen(cfg, now).length).toBe(3);
    expect(runSkillAutogen(cfg, now).length).toBe(0);
    expect(pendingDecisions(cfg).map((p) => p.kind)).toEqual(['new-skill', 'new-skill', 'new-skill']);
  });

  test('escalation: watched at 2, promoted at 5; approved proposals leave the gate', () => {
    const entry = (d: string) => `## 2026-12-${d} · Auto-captured correction: thats-wrong\n\nx\n\n`;
    writeFileSync(cfg.mistakesFile, ['10', '11', '12', '13', '14'].map(entry).join('') + '## 2026-12-15 · Wrong folder twice\n\n## 2026-12-16 · Wrong folder twice\n');
    const g = groupMistakes(readFileSync(cfg.mistakesFile, 'utf-8'));
    expect(g.map((x) => [x.signature, x.tier])).toEqual([['thats-wrong', 'promoted'], ['wrong-folder-twice', 'watched']]);
    const { promoted } = runMistakeEscalation(cfg, now);
    expect(promoted.length).toBe(1);
    expect(readFileSync(cfg.watchedFile, 'utf-8')).toContain('wrong-folder-twice');
    writeFileSync(promoted[0], readFileSync(promoted[0], 'utf-8').replace('status: pending', 'status: approved'));
    expect(pendingDecisions(cfg)).toEqual([]);
  });

  test('consolidation: injected synthesis, once per week, fallback on failure', async () => {
    mkdirSync(cfg.retrosDir, { recursive: true });
    writeFileSync(join(cfg.retrosDir, 'r.md'), '# r');
    const fresh = new Date();
    expect(await runConsolidateWeekly(cfg, async () => '### Good week\n\nLearned things.', fresh)).toBe('synthesized');
    expect(await runConsolidateWeekly(cfg, async () => 'again', fresh)).toBe('exists');
    expect(readFileSync(cfg.timelineFile, 'utf-8')).toContain(`## ${isoWeek(fresh)}`);
    const other = loopsConfig(mkdtempSync(join(tmpdir(), 'loops-')));
    mkdirSync(other.retrosDir, { recursive: true });
    writeFileSync(join(other.retrosDir, 'r.md'), '# r');
    expect(await runConsolidateWeekly(other, async () => { throw new Error('down'); }, fresh)).toBe('fallback');
    expect(isoWeek(new Date('2026-12-20T00:00:00Z'))).toBe('2026-W51');
  });

  test('mirror and report', () => {
    const soma = join(cfg.root, 'soma');
    mkdirSync(soma);
    writeFileSync(join(soma, 'GOALS.md'), '# Goals\n\n- Finish the draft\n');
    runMirror({ ...cfg, somaDir: soma }, now);
    expect(readFileSync(cfg.mirrorFile, 'utf-8')).toContain('- Finish the draft');
    const r = readFileSync(runCurator(cfg, now), 'utf-8');
    expect(r).toContain('No retrospectives were written this week');
    expect(r).toContain('Principal mirror last generated: 2026-12-20');
  });
});
