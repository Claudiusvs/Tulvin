/**
 * Smoke test — every Engram type constructs cleanly via
 * createBaseEngram + a content shape, and validates without issues.
 *
 * Covers the 6 typed engrams + post-audit additions:
 *   - episodic_group (Conway 2005)
 *   - semantic.subtype (Renoult 2012/2016)
 *   - implicit.subtype habituation reserved for Squire's nonassociative-learning
 *   - working.binding_refs (Episodic Buffer; Baddeley 2000)
 *   - episodic.recollection_mode (Tulving 1985 remember/know)
 *   - decay_floor numeric (Bahrick 1984; replaces never_decay boolean)
 *   - content_confidence + source_confidence split (Johnson, Hashtroudi & Lindsay 1993)
 */

import {
  createBaseEngram,
  validateEngram,
  ENGRAM_TYPES,
  EPISODIC_GROUP_KINDS,
  SEMANTIC_SUBTYPES,
  IMPLICIT_SUBTYPES,
  MAX_ACTIVE_WORKING_PER_SESSION,
  type Engram,
  type EpisodicEngram,
  type EpisodicGroupEngram,
  type SemanticEngram,
  type ImplicitEngram,
  type WorkingEngram,
  type ProspectiveEngram,
  type SourceProvenance,
} from '../index';

const source: SourceProvenance = {
  kind: 'agent',
  ref: 'smoke-test',
  time: Date.now(),
  method: 'phase-1-validation',
};

const failures: string[] = [];

function expect(label: string, engram: Engram): void {
  const issues = validateEngram(engram);
  if (issues.length > 0) {
    failures.push(`${label}: ${issues.join('; ')}`);
  } else {
    console.log(`✓ ${label}`);
  }
}

// ─── Episodic ──────────────────────────────────────────────────────────────
const episodic: EpisodicEngram = {
  ...createBaseEngram('episodic', source),
  type: 'episodic',
  content: {
    event_time: Date.now(),
    description: 'Alice reviewed the textbook findings.',
    source: 'conversation:audit-session',
    recollection_mode: 'remember',
    parent_group_id: undefined,
  },
};
expect('Episodic with recollection_mode = remember', episodic);

// ─── EpisodicGroup ─────────────────────────────────────────────────────────
const episodicGroup: EpisodicGroupEngram = {
  ...createBaseEngram('episodic_group', source),
  type: 'episodic_group',
  content: {
    kind: 'general_event',
    title: 'Connectome textbook audit',
    description: 'Multi-session audit of the Connectome design against Baddeley + Gazzaniga.',
    member_engram_ids: [episodic.id],
    parent_group_id: undefined,
    time_range: { start: Date.now() - 7 * 24 * 60 * 60 * 1000 },
  },
};
expect('EpisodicGroup (general_event) aggregating one leaf', episodicGroup);

const lifeStory: EpisodicGroupEngram = {
  ...createBaseEngram('episodic_group', source),
  type: 'episodic_group',
  content: {
    kind: 'life_story',
    title: "Alice's life",
    description: 'The apex of the Conway hierarchy.',
    member_engram_ids: [],
    // life_story must NOT have a parent_group_id — validator should pass with omitted
  },
};
expect('EpisodicGroup (life_story apex) with no parent', lifeStory);

// Negative test: life_story with parent_group_id should fail validation.
const invalidLifeStory: EpisodicGroupEngram = {
  ...createBaseEngram('episodic_group', source),
  type: 'episodic_group',
  content: {
    kind: 'life_story',
    title: 'invalid',
    description: 'should reject because life_story is the apex',
    member_engram_ids: [],
    parent_group_id: 'some-other-group',
  },
};
{
  const issues = validateEngram(invalidLifeStory);
  if (issues.length === 0) {
    failures.push('Negative test: invalid life_story with parent_group_id should fail validation but did not');
  } else {
    console.log(`✓ Negative test: invalid life_story rejected (${issues.length} issue(s))`);
  }
}

// ─── Semantic ──────────────────────────────────────────────────────────────
const generalSemantic: SemanticEngram = {
  ...createBaseEngram('semantic', source),
  type: 'semantic',
  content: {
    subtype: 'general',
    subject: 'Paris',
    predicate: 'is_capital_of',
    object: 'France',
    valid_from: Date.now(),
    assertion_confidence: 1.0,
    sources: ['wikipedia:Paris'],
  },
};
expect('Semantic subtype=general', generalSemantic);

const personalSemantic: SemanticEngram = {
  ...createBaseEngram('semantic', source),
  type: 'semantic',
  content: {
    subtype: 'autobiographical_fact',
    subject: 'Alice',
    predicate: 'was_born_in',
    object: '1985',
    valid_from: 0,
    assertion_confidence: 1.0,
    sources: ['user:alice'],
  },
};
expect('Semantic subtype=autobiographical_fact', personalSemantic);

// ─── Implicit ──────────────────────────────────────────────────────────────
const implicitHabituation: ImplicitEngram = {
  ...createBaseEngram('implicit', source),
  type: 'implicit',
  content: {
    subtype: 'habituation',
    trigger_pattern: 'persistent-low-priority-discord-ping',
    action: 'suppress notification surface',
    learning_source: 'squire-1986',
    weight: 0.3,
  },
};
expect('Implicit subtype=habituation (Squire nonassociative)', implicitHabituation);

const implicitProcedural: ImplicitEngram = {
  ...createBaseEngram('implicit', source),
  type: 'implicit',
  content: {
    subtype: 'procedural',
    trigger_pattern: 'user-asks-for-research',
    action: 'route via research-pipeline',
    learning_source: 'session-feedback-2026-05',
    weight: 0.8,
  },
};
expect('Implicit subtype=procedural', implicitProcedural);

// ─── Working with Episodic-Buffer binding ──────────────────────────────────
const working: WorkingEngram = {
  ...createBaseEngram('working', source),
  type: 'working',
  content: {
    session_id: 'session-2026-01-14',
    content: 'Currently composing the audit report.',
    consolidation_score: 0.6,
    expires_at: Date.now() + 60 * 60 * 1000,
    binding_refs: [episodic.id, generalSemantic.id, implicitProcedural.id],
  },
};
expect('Working with multimodal binding_refs', working);

// ─── Prospective ───────────────────────────────────────────────────────────
const prospective: ProspectiveEngram = {
  ...createBaseEngram('prospective', source),
  type: 'prospective',
  content: {
    trigger_pattern: 'user mentions phase-2 readiness',
    trigger_kind: 'event',
    trigger_context: 'connectome implementation discussion',
    intended_action: 'remind Alice to review the storage-adapter PR before phase-2 cutover',
    completion_criteria: 'PR reviewed + merged',
    completion_status: 'pending',
  },
};
expect('Prospective event-triggered', prospective);

// ─── decay_floor + split confidence checks ─────────────────────────────────
const permastoreEpisodic: EpisodicEngram = {
  ...createBaseEngram('episodic', source, {
    decay_floor: 0.4,
    content_confidence: 0.95,
    source_confidence: 0.7,  // less confident in source attribution than content
  }),
  type: 'episodic',
  content: {
    event_time: Date.now(),
    description: 'Heard about the audit recommendations second-hand.',
    source: 'verbal-recollection',
    recollection_mode: 'know',
  },
};
expect('Episodic with decay_floor=0.4 + split confidence (content > source)', permastoreEpisodic);

// ─── Constants verification ────────────────────────────────────────────────
const constantsOk =
  ENGRAM_TYPES.length === 6 &&
  ENGRAM_TYPES.includes('episodic_group') &&
  EPISODIC_GROUP_KINDS.length === 4 &&
  SEMANTIC_SUBTYPES.length === 4 &&
  SEMANTIC_SUBTYPES.includes('autobiographical_fact') &&
  IMPLICIT_SUBTYPES.includes('habituation') &&
  MAX_ACTIVE_WORKING_PER_SESSION === 4;

if (constantsOk) {
  console.log('✓ Constants: 6 engram types, 4 group kinds, 4 semantic subtypes, Cowan capacity 4');
} else {
  failures.push('Constants check failed');
}

// ─── Final result ──────────────────────────────────────────────────────────
console.log('');
if (failures.length > 0) {
  console.error(`❌ ${failures.length} smoke-test failure(s):`);
  for (const f of failures) console.error(`   - ${f}`);
  process.exit(1);
}
console.log(`✅ Smoke test passed — all 6 engram types + post-audit additions construct + validate cleanly.`);
