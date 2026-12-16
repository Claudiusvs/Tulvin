/**
 * triage.test.ts — live-state gate, triage parsing and band hysteresis.
 *
 * Run with: bun test packages/interactive/__tests__/triage.test.ts
 */

import { describe, test, expect } from 'bun:test';

import { looksLikeLiveStateQuestion } from '../triage-gate.js';
import { parseTriage, triageMessage, buildTriageInstructions } from '../triage.js';
import { nextBand } from '../bands.js';
import { DEFAULT_ROSTER } from '../roster.js';

const seat = DEFAULT_ROSTER.seats[0]!;

describe('looksLikeLiveStateQuestion', () => {
  for (const msg of [
    'still running?', 'is it done yet?', 'did the build finish?', "what's the status?",
    'any update on the deploy?', 'how far along is it?', 'how much longer?',
    "how's the import coming along?", 'did you send the email?', 'finished yet?',
    'are you actually working on it or just saying so?',
  ]) {
    test(`escalates: "${msg}"`, () => expect(looksLikeLiveStateQuestion(msg)).toBe(true));
  }
  for (const msg of ['hi', 'how are you?', "how's it going?", 'tell me a joke', 'what do you think of tea?', '']) {
    test(`passes: "${msg}"`, () => expect(looksLikeLiveStateQuestion(msg)).toBe(false));
  }
});

describe('parseTriage', () => {
  test('trivial with an answer', () => {
    expect(parseTriage('CLASSIFICATION: TRIVIAL\nBAND:\nANSWER: Hello!', 'hi'))
      .toEqual({ classification: 'TRIVIAL', answer: 'Hello!' });
  });
  test('route with a band', () => {
    expect(parseTriage('CLASSIFICATION: ROUTE\nBAND: deep\nANSWER:', 'summarise my notes'))
      .toEqual({ classification: 'ROUTE', band: 'deep' });
  });
  test('unparseable output escalates', () => {
    expect(parseTriage('sure!', 'hi')).toMatchObject({ classification: 'ROUTE', reason: 'no-classification' });
  });
  test('empty trivial answer escalates', () => {
    expect(parseTriage('CLASSIFICATION: TRIVIAL\nANSWER:   ', 'hi')).toMatchObject({ classification: 'ROUTE', reason: 'empty-answer' });
  });
  test('gate overrides a TRIVIAL classification', () => {
    expect(parseTriage('CLASSIFICATION: TRIVIAL\nANSWER: 95% done', 'is it done yet?'))
      .toMatchObject({ classification: 'ROUTE', reason: 'live-state-gate' });
  });
});

describe('triageMessage', () => {
  test('live-state questions skip the classifier', async () => {
    let called = false;
    const r = await triageMessage(async () => { called = true; return ''; }, seat, 'still deploying?');
    expect(called).toBe(false);
    expect(r.reason).toBe('live-state-gate');
  });
  test('classifier errors escalate', async () => {
    const r = await triageMessage(async () => { throw new Error('down'); }, seat, 'hi');
    expect(r.classification).toBe('ROUTE');
    expect(r.reason).toContain('down');
  });
  test('passes recent conversation to the classifier', async () => {
    let user = '';
    await triageMessage(async (_s, u) => { user = u; return 'CLASSIFICATION: ROUTE'; }, seat, 'and then?',
      [{ role: 'user', text: 'tell me about X' }]);
    expect(user).toContain('user: tell me about X');
    expect(user).toContain('and then?');
  });
  test('instructions use the seat name and voice', () => {
    const s = buildTriageInstructions({ ...seat, name: 'Ada', voice: 'dry' });
    expect(s).toContain('You are Ada');
    expect(s).toContain('Voice: dry');
  });
});

describe('nextBand', () => {
  test('upgrades switch at once', () => {
    expect(nextBand({ current: 'fast', pending: null }, 'deep')).toEqual({ state: { current: 'deep', pending: null }, switched: true });
  });
  test('downgrades need two in a row', () => {
    const first = nextBand({ current: 'deep', pending: null }, 'fast');
    expect(first).toEqual({ state: { current: 'deep', pending: 'fast' }, switched: false });
    expect(nextBand(first.state, 'fast')).toEqual({ state: { current: 'fast', pending: null }, switched: true });
  });
  test('same band or no recommendation clears pending', () => {
    expect(nextBand({ current: 'standard', pending: 'fast' }, 'standard').state.pending).toBeNull();
    expect(nextBand({ current: 'standard', pending: 'fast' }, undefined).switched).toBe(false);
  });
});
