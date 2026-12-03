/**
 * Round-trip tests for the 6 Engram types.
 *
 * Run with: bun test packages/connectome/__tests__/types.test.ts
 *
 * For each type, verifies:
 *   - construction via createBaseEngram + type-specific content
 *   - JSON serialize → deserialize preserves all fields exactly
 *   - validateEngram returns no issues
 *   - the right type guard returns true; the others return false
 *
 * Also verifies post-textbook-audit additions:
 *   - 6th type `episodic_group` (Conway 2005)
 *   - SemanticContent.subtype (Renoult 2012/2016)
 *   - EpisodicContent.recollection_mode (Tulving 1985)
 *   - EpisodicContent.parent_group_id (Conway upward link)
 *   - WorkingContent.binding_refs (Episodic Buffer; Baddeley 2000)
 *   - decay_floor numeric (Bahrick 1984; replaces never_decay boolean)
 *   - content_confidence + source_confidence split (Johnson, Hashtroudi & Lindsay 1993)
 *   - life_story apex must not have parent_group_id
 *   - Cowan WM capacity constant exported (4)
 */

import { describe, expect, test } from 'bun:test';
import {
  createBaseEngram,
  validateEngram,
  isEpisodic,
  isEpisodicGroup,
  isSemantic,
  isImplicit,
  isWorking,
  isProspective,
  ENGRAM_TYPES,
  EPISODIC_GROUP_KINDS,
  SEMANTIC_SUBTYPES,
  IMPLICIT_SUBTYPES,
  PRIORITIES,
  MAX_ACTIVE_WORKING_PER_SESSION,
  type Engram,
  type EngramType,
  type EpisodicEngram,
  type EpisodicGroupEngram,
  type SemanticEngram,
  type ImplicitEngram,
  type WorkingEngram,
  type ProspectiveEngram,
  type SourceProvenance,
} from '../types';

const source: SourceProvenance = {
  kind: 'agent',
  ref: 'phase-1-test',
  time: 1_700_000_000_000,
  method: 'bun-test',
};

function roundTrip<T extends Engram>(engram: T): T {
  const json = JSON.stringify(engram);
  const parsed = JSON.parse(json) as T;
  return parsed;
}

function assertOnlyTypeGuardMatches(engram: Engram, expectedType: EngramType): void {
  const guards: Record<EngramType, (e: Engram) => boolean> = {
    episodic: isEpisodic,
    episodic_group: isEpisodicGroup,
    semantic: isSemantic,
    implicit: isImplicit,
    working: isWorking,
    prospective: isProspective,
  };
  for (const t of ENGRAM_TYPES) {
    const matches = guards[t](engram);
    if (t === expectedType) {
      expect(matches).toBe(true);
    } else {
      expect(matches).toBe(false);
    }
  }
}

// ─── Constants ──────────────────────────────────────────────────────────────

describe('exported constants (post-textbook-audit)', () => {
  test('ENGRAM_TYPES has 6 entries including episodic_group', () => {
    expect(ENGRAM_TYPES.length).toBe(6);
    expect(ENGRAM_TYPES).toContain('episodic');
    expect(ENGRAM_TYPES).toContain('episodic_group');
    expect(ENGRAM_TYPES).toContain('semantic');
    expect(ENGRAM_TYPES).toContain('implicit');
    expect(ENGRAM_TYPES).toContain('working');
    expect(ENGRAM_TYPES).toContain('prospective');
  });

  test('EPISODIC_GROUP_KINDS has Conway 2005 four levels', () => {
    expect(EPISODIC_GROUP_KINDS).toEqual([
      'general_event',
      'lifetime_period',
      'theme',
      'life_story',
    ]);
  });

  test('SEMANTIC_SUBTYPES has Renoult 2012/2016 four categories', () => {
    expect(SEMANTIC_SUBTYPES).toEqual([
      'general',
      'conceptual_self',
      'autobiographical_fact',
      'repeated_personal_event',
    ]);
  });

  test('IMPLICIT_SUBTYPES has Squire nondeclarative four-fold', () => {
    expect(IMPLICIT_SUBTYPES).toEqual([
      'procedural',
      'priming',
      'conditioning',
      'habituation',
    ]);
  });

  test('PRIORITIES are critical | normal | low', () => {
    expect(PRIORITIES).toEqual(['critical', 'normal', 'low']);
  });

  test('MAX_ACTIVE_WORKING_PER_SESSION = 4 (Cowan 2001)', () => {
    expect(MAX_ACTIVE_WORKING_PER_SESSION).toBe(4);
  });
});

// ─── Episodic ──────────────────────────────────────────────────────────────

describe('EpisodicEngram (Tulving 1972)', () => {
  function makeEpisodic(): EpisodicEngram {
    return {
      ...createBaseEngram('episodic', source, {
        id: 'ep-1',
        created_at: 1_700_000_000_000,
        updated_at: 1_700_000_000_000,
        last_accessed: 1_700_000_000_000,
        emotional_valence: { polarity: 0.7, intensity: 0.4 },
      }),
      type: 'episodic',
      content: {
        event_time: 1_700_000_000_000,
        description: 'Audit recommendations approved.',
        source: 'conversation:2026-01-14',
        recollection_mode: 'remember',
      },
    };
  }

  test('round-trip preserves all fields exactly', () => {
    const original = makeEpisodic();
    const restored = roundTrip(original);
    expect(restored).toEqual(original);
    expect(restored.content.recollection_mode).toBe('remember');
  });

  test('validateEngram returns no issues', () => {
    expect(validateEngram(makeEpisodic())).toEqual([]);
  });

  test('only isEpisodic guard matches', () => {
    assertOnlyTypeGuardMatches(makeEpisodic(), 'episodic');
  });

  test('recollection_mode = "know" is also valid', () => {
    const e = makeEpisodic();
    e.content.recollection_mode = 'know';
    expect(validateEngram(e)).toEqual([]);
  });

  test('invalid recollection_mode is rejected', () => {
    const e = makeEpisodic();
    // @ts-expect-error — deliberately invalid for negative test
    e.content.recollection_mode = 'maybe';
    const issues = validateEngram(e);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.join('|')).toContain('recollection_mode');
  });
});

// ─── EpisodicGroup (Conway 2005) ───────────────────────────────────────────

describe('EpisodicGroupEngram (Conway 2005 Self-Memory System)', () => {
  function makeGroup(kind: 'general_event' | 'lifetime_period' | 'theme' | 'life_story' = 'general_event'): EpisodicGroupEngram {
    return {
      ...createBaseEngram('episodic_group', source, { id: `eg-${kind}` }),
      type: 'episodic_group',
      content: {
        kind,
        title: `${kind} title`,
        description: `${kind} description`,
        member_engram_ids: ['ep-1', 'ep-2'],
        time_range: { start: 1_700_000_000_000, end: 1_700_000_100_000 },
      },
    };
  }

  test('round-trip preserves Conway hierarchy fields', () => {
    const original = makeGroup('general_event');
    const restored = roundTrip(original);
    expect(restored).toEqual(original);
    expect(restored.content.member_engram_ids).toEqual(['ep-1', 'ep-2']);
    expect(restored.content.time_range?.start).toBe(1_700_000_000_000);
  });

  test('validateEngram passes for all 4 valid kinds', () => {
    for (const kind of EPISODIC_GROUP_KINDS) {
      const g = makeGroup(kind);
      // life_story must NOT have parent_group_id; clear it for that case
      if (kind === 'life_story') delete g.content.parent_group_id;
      expect(validateEngram(g)).toEqual([]);
    }
  });

  test('only isEpisodicGroup guard matches', () => {
    assertOnlyTypeGuardMatches(makeGroup(), 'episodic_group');
  });

  test('life_story with parent_group_id is rejected', () => {
    const g = makeGroup('life_story');
    g.content.parent_group_id = 'some-other-group';
    const issues = validateEngram(g);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.join('|')).toContain('life_story');
  });

  test('invalid kind is rejected', () => {
    const g = makeGroup();
    // @ts-expect-error — deliberately invalid for negative test
    g.content.kind = 'nonexistent_tier';
    const issues = validateEngram(g);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.join('|')).toContain('kind');
  });
});

// ─── Semantic ──────────────────────────────────────────────────────────────

describe('SemanticEngram (Tulving 1972 + Renoult 2012/2016)', () => {
  function makeSemantic(subtype: 'general' | 'conceptual_self' | 'autobiographical_fact' | 'repeated_personal_event' = 'general'): SemanticEngram {
    return {
      ...createBaseEngram('semantic', source, { id: `sem-${subtype}` }),
      type: 'semantic',
      content: {
        subtype,
        subject: 'Alice',
        predicate: 'has_subtype',
        object: subtype,
        valid_from: 1_700_000_000_000,
        assertion_confidence: 0.9,
        sources: ['source-a', 'source-b'],
      },
    };
  }

  test('round-trip preserves bi-temporal + subtype fields', () => {
    const original = makeSemantic('autobiographical_fact');
    original.content.valid_to = 1_800_000_000_000;
    original.content.expired_at = 1_800_000_000_000;
    original.content.valid_until = 1_900_000_000_000;
    const restored = roundTrip(original);
    expect(restored).toEqual(original);
  });

  test('validateEngram passes for all 4 Renoult subtypes', () => {
    for (const subtype of SEMANTIC_SUBTYPES) {
      expect(validateEngram(makeSemantic(subtype))).toEqual([]);
    }
  });

  test('only isSemantic guard matches', () => {
    assertOnlyTypeGuardMatches(makeSemantic(), 'semantic');
  });

  test('missing subtype is rejected', () => {
    const s = makeSemantic();
    // @ts-expect-error — deliberately invalid for negative test
    delete s.content.subtype;
    const issues = validateEngram(s);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.join('|')).toContain('subtype');
  });

  test('out-of-range assertion_confidence is rejected', () => {
    const s = makeSemantic();
    s.content.assertion_confidence = 1.5;
    const issues = validateEngram(s);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.join('|')).toContain('assertion_confidence');
  });
});

// ─── Implicit ──────────────────────────────────────────────────────────────

describe('ImplicitEngram (Squire 1986)', () => {
  function makeImplicit(subtype: 'procedural' | 'priming' | 'conditioning' | 'habituation' = 'procedural'): ImplicitEngram {
    return {
      ...createBaseEngram('implicit', source, { id: `imp-${subtype}` }),
      type: 'implicit',
      content: {
        subtype,
        trigger_pattern: `${subtype}-pattern`,
        action: `${subtype}-action`,
        learning_source: 'phase-1-test',
        weight: 0.5,
      },
    };
  }

  test('round-trip preserves Squire subtype fields', () => {
    const original = makeImplicit('habituation');
    const restored = roundTrip(original);
    expect(restored).toEqual(original);
  });

  test('validateEngram passes for all 4 Squire subtypes', () => {
    for (const subtype of IMPLICIT_SUBTYPES) {
      expect(validateEngram(makeImplicit(subtype))).toEqual([]);
    }
  });

  test('only isImplicit guard matches', () => {
    assertOnlyTypeGuardMatches(makeImplicit(), 'implicit');
  });

  test('non-Squire subtype is rejected', () => {
    const i = makeImplicit();
    // @ts-expect-error — deliberately invalid for negative test
    i.content.subtype = 'automatization';  // automatization is the transition mechanism, NOT an Implicit subtype
    const issues = validateEngram(i);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.join('|')).toContain('subtype');
  });
});

// ─── Working (Baddeley & Hitch 1974 + Cowan 2001 + Baddeley 2000) ─────────

describe('WorkingEngram (Baddeley & Hitch 1974 + Episodic Buffer)', () => {
  function makeWorking(): WorkingEngram {
    return {
      ...createBaseEngram('working', source, { id: 'wm-1' }),
      type: 'working',
      content: {
        session_id: 'session-1',
        content: 'transient working content',
        consolidation_score: 0.4,
        expires_at: 1_700_000_000_000 + 3600 * 1000,
        binding_refs: ['ep-1', 'sem-general', 'imp-procedural'],
      },
    };
  }

  test('round-trip preserves binding_refs (Episodic Buffer multimodal binding)', () => {
    const original = makeWorking();
    const restored = roundTrip(original);
    expect(restored).toEqual(original);
    expect(restored.content.binding_refs).toEqual(['ep-1', 'sem-general', 'imp-procedural']);
  });

  test('validateEngram passes', () => {
    expect(validateEngram(makeWorking())).toEqual([]);
  });

  test('only isWorking guard matches', () => {
    assertOnlyTypeGuardMatches(makeWorking(), 'working');
  });

  test('binding_refs may be omitted', () => {
    const w = makeWorking();
    delete w.content.binding_refs;
    expect(validateEngram(w)).toEqual([]);
  });

  test('binding_refs as non-array is rejected', () => {
    const w = makeWorking();
    // @ts-expect-error — deliberately invalid for negative test
    w.content.binding_refs = 'not-an-array';
    const issues = validateEngram(w);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.join('|')).toContain('binding_refs');
  });
});

// ─── Prospective ───────────────────────────────────────────────────────────

describe('ProspectiveEngram (Einstein & McDaniel)', () => {
  function makeProspective(): ProspectiveEngram {
    return {
      ...createBaseEngram('prospective', source, { id: 'pro-1' }),
      type: 'prospective',
      content: {
        trigger_pattern: 'user mentions deadline',
        trigger_kind: 'event',
        trigger_context: 'project planning',
        intended_action: 'remind Alice about dependency review',
        completion_criteria: 'dependency reviewed + signed off',
        completion_status: 'pending',
      },
    };
  }

  test('round-trip preserves trigger fields', () => {
    const original = makeProspective();
    const restored = roundTrip(original);
    expect(restored).toEqual(original);
  });

  test('validateEngram passes', () => {
    expect(validateEngram(makeProspective())).toEqual([]);
  });

  test('only isProspective guard matches', () => {
    assertOnlyTypeGuardMatches(makeProspective(), 'prospective');
  });

  test('temporal trigger kind also works', () => {
    const p = makeProspective();
    p.content.trigger_kind = 'temporal';
    p.content.trigger_time = 1_800_000_000_000;
    expect(validateEngram(p)).toEqual([]);
  });

  test('all 5 lifecycle states accepted', () => {
    const p = makeProspective();
    for (const status of ['pending', 'triggered', 'completed', 'expired', 'cancelled'] as const) {
      p.content.completion_status = status;
      expect(validateEngram(p)).toEqual([]);
    }
  });

  test('invalid completion_status rejected', () => {
    const p = makeProspective();
    // @ts-expect-error — deliberately invalid for negative test
    p.content.completion_status = 'snoozed';
    const issues = validateEngram(p);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.join('|')).toContain('completion_status');
  });
});

// ─── Common metadata (16 fields) round-trip ────────────────────────────────

describe('common metadata (16 fields) — post-textbook-audit', () => {
  test('createBaseEngram populates all required fields with sensible defaults', () => {
    const base = createBaseEngram('episodic', source);
    expect(base.id).toBeTruthy();
    expect(base.type).toBe('episodic');
    expect(typeof base.created_at).toBe('number');
    expect(typeof base.updated_at).toBe('number');
    expect(typeof base.last_accessed).toBe('number');
    expect(base.group_id).toBe('noesis-default');
    expect(base.activation_strength).toBe(1.0);
    expect(base.retrieval_count).toBe(0);
    expect(base.content_confidence).toBe(1.0);
    expect(base.source_confidence).toBe(1.0);
    expect(base.uncertainty).toBe(0.0);
    expect(base.priority).toBe('normal');
    expect(base.salience_score).toBe(0.5);
    expect(base.eligibility_trace).toBe(0.0);
    expect(base.source_provenance).toEqual(source);
  });

  test('split confidence (Johnson, Hashtroudi & Lindsay 1993) round-trips independently', () => {
    const e: EpisodicEngram = {
      ...createBaseEngram('episodic', source, {
        content_confidence: 0.95,
        source_confidence: 0.40,  // strong content, weak source attribution
      }),
      type: 'episodic',
      content: {
        event_time: 1_700_000_000_000,
        description: 'Heard the news second-hand.',
        source: 'verbal-recollection',
      },
    };
    const restored = roundTrip(e);
    expect(restored.content_confidence).toBe(0.95);
    expect(restored.source_confidence).toBe(0.40);
    expect(validateEngram(restored)).toEqual([]);
  });

  test('decay_floor (Bahrick 1984 permastore) round-trips and validates', () => {
    const e: EpisodicEngram = {
      ...createBaseEngram('episodic', source, { decay_floor: 0.4 }),
      type: 'episodic',
      content: { event_time: 1_700_000_000_000, description: 'x', source: 'y' },
    };
    const restored = roundTrip(e);
    expect(restored.decay_floor).toBe(0.4);
    expect(validateEngram(restored)).toEqual([]);
  });

  test('decay_floor out-of-range is rejected', () => {
    const e: EpisodicEngram = {
      ...createBaseEngram('episodic', source, { decay_floor: 1.5 }),
      type: 'episodic',
      content: { event_time: 1_700_000_000_000, description: 'x', source: 'y' },
    };
    const issues = validateEngram(e);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.join('|')).toContain('decay_floor');
  });

  test('content_confidence out-of-range is rejected', () => {
    const e: EpisodicEngram = {
      ...createBaseEngram('episodic', source, { content_confidence: -0.1 }),
      type: 'episodic',
      content: { event_time: 1_700_000_000_000, description: 'x', source: 'y' },
    };
    const issues = validateEngram(e);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.join('|')).toContain('content_confidence');
  });

  test('source_confidence out-of-range is rejected', () => {
    const e: EpisodicEngram = {
      ...createBaseEngram('episodic', source, { source_confidence: 1.5 }),
      type: 'episodic',
      content: { event_time: 1_700_000_000_000, description: 'x', source: 'y' },
    };
    const issues = validateEngram(e);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.join('|')).toContain('source_confidence');
  });

  test('all 16 common-metadata fields preserved through JSON round-trip', () => {
    const e: EpisodicEngram = {
      ...createBaseEngram('episodic', source, {
        id: 'all-fields',
        created_at: 1,
        updated_at: 2,
        last_accessed: 3,
        group_id: 'g',
        namespace: 'ns',
        tags: ['a', 'b'],
        metadata: { extra: 'value' },
        activation_strength: 0.7,
        decay_rate: 0.1,
        decay_floor: 0.2,
        retrieval_count: 5,
        content_confidence: 0.8,
        source_confidence: 0.6,
        feeling_of_knowing_score: 0.9,
        uncertainty: 0.3,
        priority: 'critical',
        salience_score: 0.95,
        identity_relevance_score: 0.7,
        emotional_valence: { polarity: -0.5, intensity: 0.8 },
        eligibility_trace: 0.4,
        parent_id: 'parent-x',
      }),
      type: 'episodic',
      content: { event_time: 4, description: 'd', source: 's' },
    };
    const restored = roundTrip(e);
    expect(restored).toEqual(e);
    expect(validateEngram(restored)).toEqual([]);
  });
});
