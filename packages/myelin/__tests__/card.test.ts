/**
 * Pure unit tests for Myelin's card-shape primitives.
 *
 * Run with: bun test packages/myelin/__tests__/card.test.ts
 */

import { describe, expect, test } from 'bun:test';
import { createBaseEngram } from '@connectome';
import { cardFieldsFromEngram, deckForEngram, decksUnder, allDecks, parseTopicDecks, resolveDeck } from '../card';
import type { Engram, SourceProvenance } from '@connectome';

const PROV: SourceProvenance = { kind: 'document', ref: 't', time: 0, method: 't' };

function semantic(id: string, subject: string, predicate: string, object: string, source?: string): Engram {
  return {
    ...createBaseEngram('semantic', PROV, { id, metadata: source ? { source } : {} }),
    type: 'semantic',
    content: {
      subtype: 'general',
      subject,
      predicate,
      object,
      valid_from: 0,
      assertion_confidence: 0.8,
      sources: [id],
    },
  };
}

describe('deckForEngram', () => {
  const decks = decksUnder();

  test('vault engram → Connectome::Notes', () => {
    expect(deckForEngram(semantic('v1', 'a', 'b', 'c', 'vault'))).toBe('Connectome::Notes');
  });

  test('papers engram → Connectome::Papers', () => {
    expect(deckForEngram(semantic('p1', 'a', 'b', 'c', 'papers'))).toBe(decks.papers);
  });

  test('engram without a source defaults to the notes deck', () => {
    expect(deckForEngram(semantic('n1', 'a', 'b', 'c'))).toBe(decks.notes);
  });

  test('a custom parent deck renames all three decks', () => {
    const custom = decksUnder('Study');
    expect(allDecks(custom)).toEqual(['Study::Notes', 'Study::Papers', 'Study::Suggested']);
    expect(deckForEngram(semantic('v2', 'a', 'b', 'c', 'vault'), custom)).toBe('Study::Notes');
  });

  test('a blank parent falls back to the default', () => {
    expect(decksUnder('  ')).toEqual(decks);
  });

  test('a topic tag routes to its topic deck, ahead of the papers source', () => {
    const topical = decksUnder('Workspace', { neuroscience: 'Neuroscience', Vocab: 'Vocabulary' });
    const tagged = (tags: string[], source?: string) => ({ ...semantic('t', 'a', 'b', 'c', source), tags });
    expect(deckForEngram(tagged(['misc', 'Neuroscience']), topical)).toBe('Workspace::Neuroscience');
    expect(deckForEngram(tagged(['#vocab']), topical)).toBe('Workspace::Vocabulary');
    expect(deckForEngram(tagged(['neuroscience'], 'papers'), topical)).toBe('Workspace::Neuroscience');
    expect(deckForEngram(tagged(['other'], 'papers'), topical)).toBe('Workspace::Papers');
    expect(deckForEngram(tagged([]), topical)).toBe('Workspace::Notes');
  });

  test('allDecks lists topic decks between Papers and Suggested', () => {
    const topical = decksUnder('Workspace', { vocab: 'Vocabulary', neuro: 'Neuroscience', neuroscience: 'Neuroscience' });
    expect(allDecks(topical)).toEqual([
      'Workspace::Notes', 'Workspace::Papers', 'Workspace::Neuroscience', 'Workspace::Vocabulary', 'Workspace::Suggested',
    ]);
  });
});

describe('parseTopicDecks', () => {
  test('reads tag=deck pairs and skips malformed entries', () => {
    expect(parseTopicDecks(' neuroscience=Neuroscience, #Vocab = Vocabulary ,broken,=x, y= ')).toEqual({
      neuroscience: 'Neuroscience',
      vocab: 'Vocabulary',
    });
    expect(parseTopicDecks(undefined)).toEqual({});
  });
});

describe('resolveDeck', () => {
  const d = decksUnder('Workspace');
  test('bare names go under the parent; full names under it are kept', () => {
    expect(resolveDeck('Vocabulary', d)).toBe('Workspace::Vocabulary');
    expect(resolveDeck('Workspace::Neuroscience::Memory', d)).toBe('Workspace::Neuroscience::Memory');
    expect(resolveDeck('Other::X', d)).toBe('Workspace::Other::X');
    expect(resolveDeck('  ', d)).toBe('Workspace::Notes');
  });
});

describe('cardFieldsFromEngram', () => {
  test('explicit front + back are used verbatim', () => {
    const e = semantic('e1', 'water', 'boils at', '100 °C');
    expect(cardFieldsFromEngram(e, 'Q?', 'A.')).toEqual({ Front: 'Q?', Back: 'A.' });
  });

  test('semantic triple → deterministic question/answer', () => {
    const e = semantic('e2', 'Mount Example', 'has height', '1234 m');
    const f = cardFieldsFromEngram(e);
    expect(f.Front).toBe('Mount Example — has height?');
    expect(f.Back).toBe('1234 m');
  });

  test('only one of front/back provided still uses the deterministic fallback', () => {
    const e = semantic('e3', 'A', 'B', 'C');
    // Only `front` provided → both fields fall through to the deterministic branch
    const onlyFront = cardFieldsFromEngram(e, 'custom-front');
    expect(onlyFront.Front).toBe('custom-front'); // semantic branch honors front override
    expect(onlyFront.Back).toBe('C');
  });

  test('engram without semantic-triple shape falls back to JSON snippet', () => {
    const e = {
      ...createBaseEngram('episodic', PROV, { id: 'ep1' }),
      type: 'episodic',
      content: { event_time: 0, description: 'something happened', source: 'test' },
    } as unknown as Engram;
    const f = cardFieldsFromEngram(e);
    expect(f.Front).toContain('ep1');
    expect(f.Back.length).toBeGreaterThan(0);
  });
});
