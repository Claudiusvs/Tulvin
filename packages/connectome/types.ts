/**
 * Connectome Engram type definitions.
 *
 * Operationalizes 6 cognitive-science-grounded memory types with rich
 * metadata supporting plasticity, decay, consolidation, metamemory,
 * source provenance, emotional valence, spaced repetition, predictive
 * coding, eligibility-trace feedback, and reconsolidation.
 *
 * Post-textbook-audit (Baddeley/Eysenck/Anderson 2020 + Gazzaniga 2019):
 *   - Sixth type `episodic_group` operationalizes Conway 2005 Self-Memory
 *     System hierarchy (general events / lifetime periods / themes / life-story).
 *   - SemanticContent gains `subtype` per Renoult, Davidson, Palombo,
 *     Moscovitch & Levine (2012, 2016) Personal Semantics taxonomy.
 *   - `habituation` reserved strictly for Implicit subtype (Squire's
 *     nonassociative-learning sense). The Sem→Implicit transition mechanism
 *     is renamed `automatization` (controlled→automatic; Schneider & Shiffrin
 *     1977; Logan instance theory).
 *   - `recollection_mode` added to EpisodicContent (Tulving's remember/know).
 *   - `confidence` split into `content_confidence` + `source_confidence`
 *     (Johnson, Hashtroudi & Lindsay 1993).
 *   - `binding_refs` added to WorkingContent for Episodic Buffer multimodal
 *     binding (Baddeley 2000).
 *   - `MAX_ACTIVE_WORKING_PER_SESSION` constant exported (Cowan 2001).
 *   - `never_decay` replaced by `decay_floor` (Bahrick 1984 permastore).
 */

// ─── Discriminators ─────────────────────────────────────────────────────────

/**
 * The six Engram types — Tulving's typology + Baddeley + Einstein & McDaniel
 * + Conway 2005 Self-Memory System hierarchy.
 */
export type EngramType =
  | 'episodic'         // Tulving 1972; time-tagged events; autonoetic recall
  | 'episodic_group'   // Conway 2005; aggregations above the leaf-episodic level
  | 'semantic'         // Tulving 1972; decontextualized facts; noetic recall
  | 'implicit'         // Squire's nondeclarative; Tulving's anoetic; learned patterns
  | 'working'          // Baddeley & Hitch 1974; session-scoped buffer
  | 'prospective';     // Einstein & McDaniel; future intentions

export const ENGRAM_TYPES: readonly EngramType[] = [
  'episodic',
  'episodic_group',
  'semantic',
  'implicit',
  'working',
  'prospective',
] as const;

/** Constraint behavior is modeled as a priority flag, not a separate type. */
export type Priority = 'critical' | 'normal' | 'low';
export const PRIORITIES: readonly Priority[] = ['critical', 'normal', 'low'] as const;

/** Squire's nondeclarative taxonomy applied as Implicit Engram subtypes. */
export type ImplicitSubtype =
  | 'procedural'
  | 'priming'
  | 'conditioning'
  | 'habituation';

export const IMPLICIT_SUBTYPES: readonly ImplicitSubtype[] = [
  'procedural',
  'priming',
  'conditioning',
  'habituation',
] as const;

/**
 * Conway 2005 Self-Memory System aggregation levels above the leaf-episodic.
 * `general_event` aggregates leaf episodics (e.g. "the promotion process");
 * `lifetime_period` aggregates general events (e.g. "when at university X");
 * `theme` aggregates lifetime periods (e.g. "work theme", "relationship theme");
 * `life_story` is the apex — coherent overall narrative.
 */
export type EpisodicGroupKind =
  | 'general_event'
  | 'lifetime_period'
  | 'theme'
  | 'life_story';

export const EPISODIC_GROUP_KINDS: readonly EpisodicGroupKind[] = [
  'general_event',
  'lifetime_period',
  'theme',
  'life_story',
] as const;

/**
 * Renoult, Davidson, Palombo, Moscovitch & Levine (2012, 2016) Personal
 * Semantics taxonomy — four kinds of fact:
 *   - `general`               — general world knowledge (Paris is the capital of France)
 *   - `conceptual_self`       — trait knowledge about oneself (I am introverted)
 *   - `autobiographical_fact` — concrete personal facts (I was born in 1985)
 *   - `repeated_personal_event` — recurring personal patterns (I call my mother every Sunday)
 *
 * Categories 2-4 sit between Tulving's classical episodic/semantic distinction
 * and constitute "personal semantic memory" — most of what TELOS-style identity
 * files actually contain.
 */
export type SemanticSubtype =
  | 'general'
  | 'conceptual_self'
  | 'autobiographical_fact'
  | 'repeated_personal_event';

export const SEMANTIC_SUBTYPES: readonly SemanticSubtype[] = [
  'general',
  'conceptual_self',
  'autobiographical_fact',
  'repeated_personal_event',
] as const;

/**
 * Tulving's remember/know distinction (Tulving 1985; Gardiner 1988).
 * `remember` = autonoetic recollection with sensory-perceptual re-experiencing;
 * `know`     = noetic familiarity without re-experiencing.
 * Records the dominant phenomenological mode at last retrieval.
 */
export type RecollectionMode = 'remember' | 'know';

/** Prospective Engram lifecycle states (Einstein & McDaniel). */
export type ProspectiveStatus =
  | 'pending'
  | 'triggered'
  | 'completed'
  | 'expired'
  | 'cancelled';

/** Prospective trigger kinds. */
export type TriggerKind = 'temporal' | 'event';

/** Source provenance kinds (Johnson, Hashtroudi, Lindsay 1993). */
export type ProvenanceKind =
  | 'user'
  | 'agent'
  | 'document'
  | 'inferred'
  | 'consolidation';

/** Spaced-repetition algorithm choice (Ebbinghaus + SuperMemo / FSRS lineage). */
export type ReviewAlgorithm = 'sm2' | 'fsrs' | 'leitner';

/** Review difficulty ratings (Anki-style). */
export type ReviewDifficulty = 'again' | 'hard' | 'good' | 'easy';

/** Card presentation modes for spaced-repetition. */
export type CardKind = 'cloze' | 'qa' | 'recall';

// ─── Constants ──────────────────────────────────────────────────────────────

/**
 * Cowan (2001) revised working-memory capacity: ~4 ± 1 chunks.
 * Enforced per session by the storage layer. When exceeded,
 * lowest-activation Working engrams are evicted (or promoted via
 * consolidation if criteria met).
 */
export const MAX_ACTIVE_WORKING_PER_SESSION = 4 as const;

// ─── Sub-structures ─────────────────────────────────────────────────────────

/**
 * Where + how an engram was acquired. Source memory (Johnson et al. 1993).
 * Critical for multi-agent trust + correction tracking.
 */
export interface SourceProvenance {
  kind: ProvenanceKind;
  ref: string;        // identifier of the source (URL / agent name / user id / etc.)
  time: number;       // Unix ms when acquired
  method: string;     // how acquired (e.g., 'conversation', 'document-ingest', 'hook')
}

/**
 * Mood-congruent retrieval (Bower 1981).
 * Primarily attached to episodic engrams; semantic + implicit can use it too.
 */
export interface EmotionalValence {
  polarity: number;   // -1.0 (negative) to +1.0 (positive)
  intensity: number;  // 0.0 (neutral) to 1.0 (strongly felt)
}

/**
 * Spaced-repetition state per engram (Ebbinghaus + SM-2 / FSRS).
 * When enabled, the engram is part of a learning schedule.
 * A learning-mode UI is out of scope; this struct holds the state such a
 * UI reads and updates via connectome.review.*
 */
export interface ReviewState {
  enabled: boolean;
  algorithm: ReviewAlgorithm;
  ease_factor: number;          // SM-2: typically 1.3-2.5
  interval_days: number;        // current interval
  next_due: number;             // Unix ms when next review is due
  last_reviewed: number;        // Unix ms last review
  review_count: number;
  lapse_count: number;
  last_difficulty: ReviewDifficulty | null;
  card_kind?: CardKind;
  prompt?: string;              // for QA / recall cards
  expected_answer?: string;     // for QA cards
}

// ─── Common engram base ─────────────────────────────────────────────────────

/**
 * Fields present on every engram regardless of type.
 *
 * Plasticity (Hebb 1949; Bliss & Lømo 1973):
 *   - activation_strength: updated on retrieval (LTP-analogue)
 *   - decay_rate: per-engram override of per-type default
 *   - decay_floor: Bahrick 1984 permastore — minimum activation reachable
 *     even after extensive disuse; 0 = full decay possible; 1 = never decays
 *     below current strength
 *   - retrieval_count: how many times retrieved
 *
 * Metamemory (Nelson & Narens 1990; Johnson, Hashtroudi & Lindsay 1993):
 *   - content_confidence: subjective confidence the asserted content is correct
 *   - source_confidence: subjective confidence the source attribution is correct
 *     (source-monitoring is a *separable* metamemory operation; eyewitness
 *     research shows source errors dominate trace-mutation errors — Ch 12)
 *   - feeling_of_knowing_score: metamemory awareness
 *   - uncertainty: Friston-pragmatic (free-energy reduction target)
 *
 * Source memory (Johnson et al. 1993):
 *   - source_provenance: where this engram came from
 *
 * Constraint pattern:
 *   - priority: critical / normal / low
 *
 * Salience + identity (Singer & Salovey self-defining memories):
 *   - salience_score: importance / pinning weight
 *   - identity_relevance_score: how identity-relevant this engram is
 *
 * Affective (Bower 1981):
 *   - emotional_valence: optional mood tag
 *
 * Spaced-repetition (Ebbinghaus + Bjork):
 *   - review_state: optional learning schedule state
 *
 * Feedback (Sutton & Barto):
 *   - eligibility_trace: temporal-difference trace for memory ↔ outcome adjustments
 */
export interface EngramBase {
  // Identity
  id: string;
  type: EngramType;

  // Temporal
  created_at: number;
  updated_at: number;
  last_accessed: number;

  // Scoping
  group_id: string;        // per-deployment scoping; default 'noesis-default'
  namespace?: string;      // per-persona scoping

  // Classification
  tags?: string[];
  metadata?: Record<string, unknown>;

  // Plasticity + decay
  activation_strength: number;
  decay_rate?: number;
  decay_floor?: number;    // Bahrick permastore floor (0..1); default 0
  retrieval_count: number;

  // Metamemory (split per Johnson, Hashtroudi & Lindsay 1993)
  content_confidence: number;
  source_confidence: number;
  feeling_of_knowing_score?: number;
  uncertainty: number;

  // Source provenance
  source_provenance: SourceProvenance;

  // Constraint / priority
  priority: Priority;

  // Salience + identity
  salience_score: number;
  identity_relevance_score?: number;

  // Emotional (optional; primarily Episodic)
  emotional_valence?: EmotionalValence;

  // Spaced repetition (optional)
  review_state?: ReviewState;

  // Eligibility trace (autonomy-feedback loop)
  eligibility_trace: number;

  // Pattern separation lineage (parent if this engram links to a similar existing one)
  parent_id?: string;
}

// ─── Type-specific content shapes ───────────────────────────────────────────

/** Episodic Engram content — Tulving 1972; specific event at specific time. */
export interface EpisodicContent {
  event_time: number;        // when the event happened (may differ from created_at)
  description: string;       // narrative of the event
  source: string;            // e.g., 'conversation:session-abc', 'hook:session-stage'
  conversation_ref?: string; // optional reference to verbatim conversation
  /** Tulving remember/know phenomenology — dominant mode at last retrieval. */
  recollection_mode?: RecollectionMode;
  /** Upward link into Conway hierarchy: the EpisodicGroup engram that aggregates this leaf. */
  parent_group_id?: string;
}

/**
 * Episodic-group Engram content — Conway 2005 Self-Memory System.
 * Aggregates leaf episodics (or lower-tier groups) into autobiographical
 * structure. Five hierarchy levels in Conway's model: leaf episodic → general
 * event → lifetime period → theme → life story. EpisodicGroup represents the
 * upper four; leaf episodics use the regular `episodic` type.
 */
export interface EpisodicGroupContent {
  kind: EpisodicGroupKind;
  title: string;
  description: string;
  /** Children — episodic IDs for general_event; group IDs for higher tiers. */
  member_engram_ids: string[];
  /** Upward link to enclosing group (null for life_story apex). */
  parent_group_id?: string;
  /** Time span for lifetime_period / general_event; omit for theme / life_story. */
  time_range?: { start: number; end?: number };
}

/** Semantic Engram content — Tulving 1972; fact with bi-temporal supersession. */
export interface SemanticContent {
  /**
   * Personal Semantics taxonomy (Renoult et al. 2012, 2016):
   * `general`               — Paris is the capital of France
   * `conceptual_self`       — I am introverted
   * `autobiographical_fact` — I was born in 1985
   * `repeated_personal_event` — I call my mother every Sunday
   */
  subtype: SemanticSubtype;
  subject: string;
  predicate: string;
  object: string;
  valid_from: number;        // when this fact became true
  valid_to?: number;         // when this fact stopped being true (null = still valid)
  expired_at?: number;       // when superseded (distinct from valid_to)
  valid_until?: number;      // auto-expiration time (Mem0 pattern)
  /** Override of base content_confidence specifically for Semantic assertions. */
  assertion_confidence: number; // 0.0-1.0
  sources: string[];         // citation refs
  embedding?: number[];      // 1024-dim bge-m3 vector; lazy-computed
}

/** Implicit Engram content — Squire's nondeclarative; learned patterns. */
export interface ImplicitContent {
  subtype: ImplicitSubtype;     // procedural / priming / conditioning / habituation
  trigger_pattern: string;      // context match expression
  action: string;               // what to do when triggered
  learning_source: string;      // which mistake/feedback led to this
  weight: number;               // relative importance among triggered implicits
}

/**
 * Working Engram content — Baddeley & Hitch 1974 + Baddeley 2000 Episodic
 * Buffer. The Episodic Buffer's defining function is *multimodal binding* —
 * integrating phonological + visuospatial + semantic content into a unified
 * representation. `binding_refs` operationalizes this: the IDs of other
 * engrams currently bound into this WM slot.
 *
 * Capacity is bounded per session by `MAX_ACTIVE_WORKING_PER_SESSION`
 * (Cowan 2001 ~4 chunks); enforced by the storage layer.
 */
export interface WorkingContent {
  session_id: string;             // which session created it
  content: string;                // the actual transient content
  consolidation_score: number;    // tracks progress toward LTM promotion
  expires_at: number;             // auto-cleanup time
  /** Episodic Buffer binding — IDs of engrams composed into this WM slot. */
  binding_refs?: string[];
}

/** Prospective Engram content — Einstein & McDaniel; future intention with trigger. */
export interface ProspectiveContent {
  trigger_pattern: string;
  trigger_kind: TriggerKind;
  trigger_time?: number;          // for temporal triggers
  trigger_context?: string;       // for event-based triggers
  intended_action: string;
  completion_criteria: string;
  completion_status: ProspectiveStatus;
}

// ─── Typed engram unions ────────────────────────────────────────────────────

export interface EpisodicEngram extends EngramBase {
  type: 'episodic';
  content: EpisodicContent;
}

export interface EpisodicGroupEngram extends EngramBase {
  type: 'episodic_group';
  content: EpisodicGroupContent;
}

export interface SemanticEngram extends EngramBase {
  type: 'semantic';
  content: SemanticContent;
}

export interface ImplicitEngram extends EngramBase {
  type: 'implicit';
  content: ImplicitContent;
}

export interface WorkingEngram extends EngramBase {
  type: 'working';
  content: WorkingContent;
}

export interface ProspectiveEngram extends EngramBase {
  type: 'prospective';
  content: ProspectiveContent;
}

/** Discriminated union over all 6 Engram types. */
export type Engram =
  | EpisodicEngram
  | EpisodicGroupEngram
  | SemanticEngram
  | ImplicitEngram
  | WorkingEngram
  | ProspectiveEngram;

// ─── Factory helpers ────────────────────────────────────────────────────────

/**
 * Bahrick (1984) permastore floor for *semantic* engrams.
 *
 * Well-formed general knowledge does not decay to zero — it asymptotes to a
 * residual "permastore" level that remains accessible after decades of disuse.
 * Semantic engrams are created (via this factory) with `decay_floor` defaulted
 * to this value when the caller does not specify one.
 *
 * It is deliberately set *above* the Ebbinghaus forgetting-gate threshold
 * (`DEFAULT_FORGETTING_THRESHOLD = 0.10` in retrieval/forgetting), so
 * `retrievalProbability = max(decay_floor, exp(-λΔt))` never falls below the
 * gate cutoff for a semantic engram. Net effect: semantic knowledge cannot be
 * silently gated out by the time-only forgetting curve, even after the corpus
 * ages past the ~100-day crossover.
 *
 * NOTE — write-path only. This default applies to engrams *constructed* through
 * `createBaseEngram`. It does NOT retroactively set a floor on rows already in
 * SQLite: `hydrateEngram` reads `decay_floor` straight from the row and leaves
 * pre-existing NULLs as `undefined`. Backfilling the floor on the historical
 * corpus is a separate, explicit one-time migration (see the backfill runbook)
 * so the change is observable and reversible.
 */
export const SEMANTIC_DEFAULT_DECAY_FLOOR = 0.15;

/**
 * Default values for the common engram base. Used by factory functions
 * to create new engrams with sane defaults that the storage layer + the
 * downstream mechanisms (consolidation / decay / etc.) can operate on.
 *
 * Type-aware default: `semantic` engrams created without an explicit
 * `decay_floor` receive `SEMANTIC_DEFAULT_DECAY_FLOOR` (Bahrick permastore).
 * All other types keep `decay_floor` undefined (full decay possible) unless
 * the caller supplies one.
 */
export function createBaseEngram(
  type: EngramType,
  source: SourceProvenance,
  options: Partial<EngramBase> = {},
): EngramBase {
  const now = Date.now();
  return {
    id: options.id ?? crypto.randomUUID(),
    type,
    created_at: options.created_at ?? now,
    updated_at: options.updated_at ?? now,
    last_accessed: options.last_accessed ?? now,
    group_id: options.group_id ?? 'noesis-default',
    namespace: options.namespace,
    tags: options.tags,
    metadata: options.metadata,
    activation_strength: options.activation_strength ?? 1.0,
    decay_rate: options.decay_rate,
    // Bahrick permastore: semantic knowledge asymptotes above zero. Default the
    // floor for `semantic` engrams (write path only) so the time-only
    // forgetting gate cannot silently drop well-formed knowledge as it ages.
    // Any explicitly-supplied floor (incl. 0) is honoured as-is.
    decay_floor:
      options.decay_floor ??
      (type === 'semantic' ? SEMANTIC_DEFAULT_DECAY_FLOOR : undefined),
    retrieval_count: options.retrieval_count ?? 0,
    content_confidence: options.content_confidence ?? 1.0,
    source_confidence: options.source_confidence ?? 1.0,
    feeling_of_knowing_score: options.feeling_of_knowing_score,
    uncertainty: options.uncertainty ?? 0.0,
    source_provenance: source,
    priority: options.priority ?? 'normal',
    salience_score: options.salience_score ?? 0.5,
    identity_relevance_score: options.identity_relevance_score,
    emotional_valence: options.emotional_valence,
    review_state: options.review_state,
    eligibility_trace: options.eligibility_trace ?? 0.0,
    parent_id: options.parent_id,
  };
}

// ─── Type guards ────────────────────────────────────────────────────────────

export function isEpisodic(engram: Engram): engram is EpisodicEngram {
  return engram.type === 'episodic';
}

export function isEpisodicGroup(engram: Engram): engram is EpisodicGroupEngram {
  return engram.type === 'episodic_group';
}

export function isSemantic(engram: Engram): engram is SemanticEngram {
  return engram.type === 'semantic';
}

export function isImplicit(engram: Engram): engram is ImplicitEngram {
  return engram.type === 'implicit';
}

export function isWorking(engram: Engram): engram is WorkingEngram {
  return engram.type === 'working';
}

export function isProspective(engram: Engram): engram is ProspectiveEngram {
  return engram.type === 'prospective';
}

// ─── Validation helpers ─────────────────────────────────────────────────────

/**
 * Validate an engram's structural correctness without executing storage.
 * Returns an array of issue strings (empty = valid).
 *
 * Note: per-session WM-capacity enforcement (Cowan's 4-chunk ceiling) lives
 * in the storage layer, not here, since validateEngram operates on
 * a single engram in isolation.
 */
export function validateEngram(engram: Engram): string[] {
  const issues: string[] = [];

  // Common field validation
  if (!engram.id) issues.push('id is required');
  if (!ENGRAM_TYPES.includes(engram.type)) issues.push(`type must be one of ${ENGRAM_TYPES.join(', ')}`);
  if (typeof engram.created_at !== 'number' || engram.created_at <= 0) issues.push('created_at must be a positive number');
  if (typeof engram.updated_at !== 'number' || engram.updated_at <= 0) issues.push('updated_at must be a positive number');
  if (!engram.group_id) issues.push('group_id is required');
  if (typeof engram.activation_strength !== 'number') issues.push('activation_strength must be a number');
  if (engram.decay_floor !== undefined && (engram.decay_floor < 0 || engram.decay_floor > 1)) issues.push('decay_floor must be between 0 and 1');
  if (typeof engram.content_confidence !== 'number' || engram.content_confidence < 0 || engram.content_confidence > 1) issues.push('content_confidence must be between 0 and 1');
  if (typeof engram.source_confidence !== 'number' || engram.source_confidence < 0 || engram.source_confidence > 1) issues.push('source_confidence must be between 0 and 1');
  if (typeof engram.uncertainty !== 'number' || engram.uncertainty < 0 || engram.uncertainty > 1) issues.push('uncertainty must be between 0 and 1');
  if (typeof engram.salience_score !== 'number' || engram.salience_score < 0 || engram.salience_score > 1) issues.push('salience_score must be between 0 and 1');
  if (!PRIORITIES.includes(engram.priority)) issues.push(`priority must be one of ${PRIORITIES.join(', ')}`);
  if (!engram.source_provenance) issues.push('source_provenance is required');

  // Type-specific validation
  if (isEpisodic(engram)) {
    if (typeof engram.content.event_time !== 'number') issues.push('episodic.content.event_time must be a number');
    if (!engram.content.description) issues.push('episodic.content.description is required');
    if (!engram.content.source) issues.push('episodic.content.source is required');
    if (engram.content.recollection_mode !== undefined &&
        engram.content.recollection_mode !== 'remember' &&
        engram.content.recollection_mode !== 'know') {
      issues.push('episodic.content.recollection_mode must be "remember" or "know"');
    }
  } else if (isEpisodicGroup(engram)) {
    if (!EPISODIC_GROUP_KINDS.includes(engram.content.kind)) {
      issues.push(`episodic_group.content.kind must be one of ${EPISODIC_GROUP_KINDS.join(', ')}`);
    }
    if (!engram.content.title) issues.push('episodic_group.content.title is required');
    if (!engram.content.description) issues.push('episodic_group.content.description is required');
    if (!Array.isArray(engram.content.member_engram_ids)) {
      issues.push('episodic_group.content.member_engram_ids must be an array');
    }
    if (engram.content.kind === 'life_story' && engram.content.parent_group_id) {
      issues.push('life_story is the apex tier and cannot have a parent_group_id');
    }
  } else if (isSemantic(engram)) {
    if (!SEMANTIC_SUBTYPES.includes(engram.content.subtype)) {
      issues.push(`semantic.content.subtype must be one of ${SEMANTIC_SUBTYPES.join(', ')}`);
    }
    if (!engram.content.subject) issues.push('semantic.content.subject is required');
    if (!engram.content.predicate) issues.push('semantic.content.predicate is required');
    if (!engram.content.object) issues.push('semantic.content.object is required');
    if (typeof engram.content.valid_from !== 'number') issues.push('semantic.content.valid_from must be a number');
    if (typeof engram.content.assertion_confidence !== 'number' ||
        engram.content.assertion_confidence < 0 ||
        engram.content.assertion_confidence > 1) {
      issues.push('semantic.content.assertion_confidence must be between 0 and 1');
    }
  } else if (isImplicit(engram)) {
    if (!IMPLICIT_SUBTYPES.includes(engram.content.subtype)) issues.push(`implicit.content.subtype must be one of ${IMPLICIT_SUBTYPES.join(', ')}`);
    if (!engram.content.trigger_pattern) issues.push('implicit.content.trigger_pattern is required');
    if (!engram.content.action) issues.push('implicit.content.action is required');
    if (typeof engram.content.weight !== 'number') issues.push('implicit.content.weight must be a number');
  } else if (isWorking(engram)) {
    if (!engram.content.session_id) issues.push('working.content.session_id is required');
    if (typeof engram.content.expires_at !== 'number') issues.push('working.content.expires_at must be a number');
    if (engram.content.binding_refs !== undefined && !Array.isArray(engram.content.binding_refs)) {
      issues.push('working.content.binding_refs must be an array if provided');
    }
  } else if (isProspective(engram)) {
    if (!engram.content.trigger_pattern) issues.push('prospective.content.trigger_pattern is required');
    if (!engram.content.intended_action) issues.push('prospective.content.intended_action is required');
    if (!['pending', 'triggered', 'completed', 'expired', 'cancelled'].includes(engram.content.completion_status)) {
      issues.push('prospective.content.completion_status must be a valid status');
    }
  }

  return issues;
}
