/**
 * Stage 5 P2 — evolution control-plane contracts.
 *
 * These are data shapes plus pure validators, like every other contract module
 * here: no store, no clock, no model call. The aggregate that walks them lives
 * in `lifecycle.ts`, and the Worker owns persistence.
 *
 * A proposal is deliberately *independent of the active organization version*:
 * it names the parent it was derived from and may never write the active
 * pointer. Building a proposal is not a change.
 */
import type { GovernanceGrant } from '../learning/governance.js';

export const EVOLUTION_CONTRACT_VERSION = '1.0.0' as const;

/**
 * The main line. Every state is reachable from the one before it and nothing
 * skips a gate: a proposal cannot be authorized without an evaluation, and it
 * cannot be activated without an authorization decision.
 */
export const EVOLUTION_STATES = [
  'observed',
  'diagnosed',
  'proposed',
  'evaluated',
  'simulated',
  'validated',
  'awaiting_authorization',
  'authorized',
  'activated',
  'measuring',
  'retained',
] as const;

/** Ways out of the main line. All four are terminal. */
export const EVOLUTION_EXIT_STATES = ['rejected', 'superseded', 'expired', 'rolled_back'] as const;

export type EvolutionMainState = (typeof EVOLUTION_STATES)[number];
export type EvolutionExitState = (typeof EVOLUTION_EXIT_STATES)[number];
export type EvolutionState = EvolutionMainState | EvolutionExitState;

/**
 * Legal transitions. A state absent from this map can only be entered from the
 * states listed for it, so `EVOLUTION_TRANSITIONS[from]` is the whole rule.
 */
export const EVOLUTION_TRANSITIONS: Readonly<Record<EvolutionState, readonly EvolutionState[]>> = Object.freeze({
  observed: ['diagnosed', 'expired'],
  diagnosed: ['proposed', 'expired'],
  proposed: ['evaluated', 'rejected', 'superseded', 'expired'],
  evaluated: ['simulated', 'rejected', 'superseded'],
  simulated: ['validated', 'rejected', 'superseded'],
  validated: ['awaiting_authorization', 'rejected', 'superseded', 'expired'],
  awaiting_authorization: ['authorized', 'rejected', 'expired'],
  authorized: ['activated', 'expired'],
  activated: ['measuring', 'rolled_back'],
  measuring: ['retained', 'rolled_back'],
  retained: ['superseded', 'expired'],
  rejected: [],
  superseded: [],
  expired: [],
  rolled_back: [],
});

export function isEvolutionState(value: unknown): value is EvolutionState {
  return typeof value === 'string'
    && ((EVOLUTION_STATES as readonly string[]).includes(value) || (EVOLUTION_EXIT_STATES as readonly string[]).includes(value));
}

export function canTransition(from: EvolutionState, to: EvolutionState): boolean {
  return (EVOLUTION_TRANSITIONS[from] as readonly string[]).includes(to);
}

/** States in which a proposal is still competing for attention. */
export const OPEN_PROPOSAL_STATES: readonly EvolutionState[] = [
  'observed',
  'diagnosed',
  'proposed',
  'evaluated',
  'simulated',
  'validated',
  'awaiting_authorization',
  'authorized',
];

// ---------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------

export const EVOLUTION_EVIDENCE_LEVELS = ['claimed', 'executed', 'verified'] as const;
export type EvolutionEvidenceLevel = (typeof EVOLUTION_EVIDENCE_LEVELS)[number];

/**
 * One addressable piece of evidence, with the provenance needed to audit it.
 * `quarantined` is carried, not filtered: a diagnosis has to be able to say why
 * it ignored a record.
 */
export interface EvolutionEvidenceRef {
  kind: 'mission_evidence' | 'mission_event' | 'learning_adaptation' | 'memory_record';
  id: string;
  mission_id: string | null;
  task_id: string | null;
  level: EvolutionEvidenceLevel;
  quarantined: boolean;
  recorded_at: string;
}

export const EVOLUTION_SIGNALS = [
  'repeated_capability_failure',
  'missing_specialty',
  'brain_bottleneck',
  'execution_cost_growth',
  'weak_independent_verification',
  'skill_coverage_gap',
  'repeated_help_request',
  'collaboration_inefficiency',
] as const;
export type EvolutionSignal = (typeof EVOLUTION_SIGNALS)[number];

export const EVOLUTION_SUBJECT_KINDS = ['capability', 'specialty', 'team', 'agent', 'brain_link'] as const;
export type EvolutionSubjectKind = (typeof EVOLUTION_SUBJECT_KINDS)[number];

export interface EvolutionSubject {
  kind: EvolutionSubjectKind;
  id: string;
}

/**
 * A measured sample for one subject.
 *
 * `sample` separates an anomaly from a healthy observation of the same subject:
 * a diagnosis that cannot show healthy samples were rare is a guess. `origin_key`
 * names the shared root (one mission run, one retried task); samples sharing it
 * are one independent witness, however many rows they produce.
 */
export interface EvolutionObservation {
  observation_id: string;
  contract_version: string;
  signal: EvolutionSignal;
  subject: EvolutionSubject;
  mission_id: string;
  task_id: string;
  origin_key: string;
  sample: 'anomalous' | 'healthy';
  metric: { name: string; value: number; baseline: number; sample_size: number };
  evidence: EvolutionEvidenceRef[];
  recorded_at: string;
}

// ---------------------------------------------------------------------------
// Diagnosis
// ---------------------------------------------------------------------------

export const DIAGNOSIS_KINDS = [
  'capability_gap',
  'specialty_gap',
  'team_capability_gap',
  'collaboration_bottleneck',
  'verification_gap',
  'coverage_gap',
  'cost_regression',
] as const;
export type DiagnosisKind = (typeof DIAGNOSIS_KINDS)[number];

export type DiagnosisStatus = 'confirmed' | 'insufficient_data' | 'rejected';

export const DIAGNOSIS_REASONS = [
  'no_valid_evidence',
  'single_origin',
  'too_few_missions',
  'contradicted_by_healthy_samples',
  'claimed_evidence_only',
] as const;
export type DiagnosisReason = (typeof DIAGNOSIS_REASONS)[number];

/**
 * Why a diagnosis has the confidence it has. Every field is derived from the
 * observations; `rules` lists the rule ids that fired, so a reader can audit the
 * decision without rerunning it.
 */
export interface DiagnosisConfidence {
  score: number;
  independent_origins: number;
  missions: number;
  anomalous_samples: number;
  healthy_samples: number;
  verified_evidence: number;
  insufficient_data: boolean;
  rules: string[];
}

export interface EvolutionDiagnosis {
  diagnosis_id: string;
  contract_version: string;
  kind: DiagnosisKind;
  subject: EvolutionSubject;
  summary: string;
  status: DiagnosisStatus;
  reason: DiagnosisReason | null;
  confidence: DiagnosisConfidence;
  observation_ids: string[];
  evidence: EvolutionEvidenceRef[];
  diagnosed_at: string;
}

// ---------------------------------------------------------------------------
// Proposals
// ---------------------------------------------------------------------------

export const PROPOSAL_KINDS = [
  'fix_agent',
  'add_skill',
  'team_capability',
  'brain_collaboration',
  'new_specialty',
  'org_structure',
] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

/**
 * Kinds that change who the organization is (teams, specialties, wiring), as
 * opposed to how an existing agent reasons. These always need a human decision.
 */
export const STRUCTURAL_PROPOSAL_KINDS: readonly ProposalKind[] = ['new_specialty', 'org_structure', 'team_capability'];

export const RISK_LEVELS = ['low', 'medium', 'high'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export interface StructuralDiff {
  op: 'patch_agent' | 'add_skill' | 'extend_team_capability' | 'rewire_brain_link' | 'add_specialty' | 'reorganize';
  path: string;
  before: string | null;
  after: string;
  structural: boolean;
}

export interface ProposalTarget {
  team: string | null;
  specialty: string | null;
  agent: string | null;
  brain_link: string | null;
}

export interface ProposalCost {
  effort: 'small' | 'medium' | 'large';
  latency_delta_ms: number;
  operational_complexity: 1 | 2 | 3 | 4 | 5;
}

/** A shape this proposal considered and did not take, with the reason kept. */
export interface ProposalAlternative {
  alternative_id: string;
  kind: ProposalKind;
  description: string;
  rejected: boolean;
  rejection_reason: string | null;
}

export interface EvolutionProposal {
  proposal_id: string;
  contract_version: string;
  /** Material version of the proposal itself; bumps only when its content changes. */
  version: number;
  /** Persistence revision, guarded by the store. */
  revision: number;
  diagnosis_id: string;
  kind: ProposalKind;
  title: string;
  problem: string;
  rationale: string;
  target: ProposalTarget;
  /** The organization this proposal was derived from. Never the active pointer. */
  parent_organization_version: string;
  structural_diff: StructuralDiff;
  risk: RiskLevel;
  cost: ProposalCost;
  constraints: string[];
  assumptions: string[];
  success_criteria: string[];
  failure_criteria: string[];
  evidence: EvolutionEvidenceRef[];
  alternatives: ProposalAlternative[];
  /** A proposal may never authorize itself; the literal type says so. */
  requires_human_authorization: true;
  state: EvolutionState;
  produced_by: string;
  created_at: string;
  updated_at: string;
}

export function isStructuralProposal(proposal: Pick<EvolutionProposal, 'kind'>): boolean {
  return STRUCTURAL_PROPOSAL_KINDS.includes(proposal.kind);
}

// ---------------------------------------------------------------------------
// Evaluation and comparison
// ---------------------------------------------------------------------------

/**
 * Every dimension scores 0..1 with 1 best. Risk-shaped dimensions are inverted
 * when scored, so a higher score always means a better candidate.
 */
export const EVALUATION_DIMENSIONS = [
  'need_coverage',
  'organization_compatibility',
  'cost_latency',
  'operational_complexity',
  'regression_risk',
  'evidence_quality_independence',
  'reversibility',
  'structural_change',
] as const;
export type EvaluationDimension = (typeof EVALUATION_DIMENSIONS)[number];

export interface DimensionScore {
  score: number;
  rationale: string;
}

export interface CandidateViolation {
  code:
    | 'parent_version_conflict'
    | 'schema_incompatible'
    | 'shape_mismatch'
    | 'digest_mismatch'
    | 'identity_mismatch'
    | 'unreadable_payload';
  detail: string;
}

/**
 * The evaluator's input contract: any organization version, canonical or
 * stored. It is deliberately not `buildOrganization()` — a candidate arrives as
 * a version document and is judged on its own bytes.
 */
export interface CandidateOrganization {
  version_id: string;
  revision: number;
  schema_version: number;
  digest: string;
  parent_version_id: string | null;
  payload: unknown;
}

export interface CandidateValidation {
  status: 'valid' | 'invalid';
  violations: CandidateViolation[];
  organization_version_id: string;
  team_count: number;
  specialty_count: number;
  parent_organization_version: string;
}

export interface ProposalEvaluation {
  evaluation_id: string;
  contract_version: string;
  proposal_id: string;
  proposal_version: number;
  parent_organization_version: string;
  candidate: CandidateValidation;
  dimensions: Record<EvaluationDimension, DimensionScore>;
  evaluated_at: string;
  evaluator: string;
}

export interface ProposalRanking {
  proposal_id: string;
  total: number;
  dominated: boolean;
  dominated_by: string[];
}

/**
 * Comparison keeps every option and every reason. `recommended_proposal_id` is a
 * recommendation for a human decision, never an activation.
 */
export interface ProposalComparison {
  comparison_id: string;
  contract_version: string;
  diagnosis_id: string;
  parent_organization_version: string;
  evaluations: ProposalEvaluation[];
  ranking: ProposalRanking[];
  recommended_proposal_id: string | null;
  selection_rationale: string;
  rejected: { proposal_id: string; reason: string }[];
  activation: 'requires_human_authorization';
  policy: 'dominance_then_lexicographic';
  compared_at: string;
}

// ---------------------------------------------------------------------------
// Decisions, transitions and lineage
// ---------------------------------------------------------------------------

export const EVOLUTION_ACTOR_KINDS = ['human', 'system', 'policy'] as const;
export type EvolutionActorKind = (typeof EVOLUTION_ACTOR_KINDS)[number];

export interface EvolutionActor {
  kind: EvolutionActorKind;
  id: string;
}

export type EvolutionDecisionKind = 'authorize' | 'reject' | 'defer';

export interface EvolutionDecision {
  decision_id: string;
  proposal_id: string;
  proposal_version: number;
  decision: EvolutionDecisionKind;
  actor: EvolutionActor;
  grant: GovernanceGrant | null;
  reason: string;
  evidence: EvolutionEvidenceRef[];
  decided_at: string;
}

export interface EvolutionTransition {
  transition_id: string;
  proposal_id: string;
  proposal_version: number;
  from: EvolutionState;
  to: EvolutionState;
  actor: EvolutionActor;
  at: string;
  reason: string;
  evidence: EvolutionEvidenceRef[];
  parent_organization_version: string;
}

export interface EvolutionLineage {
  proposal_id: string;
  diagnosis_id: string;
  parent_organization_version: string;
  supersedes: string | null;
  superseded_by: string | null;
  observation_ids: string[];
  transitions: EvolutionTransition[];
  decisions: EvolutionDecision[];
  state: EvolutionState;
}

// ---------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------

/**
 * The control-plane policy. P2 ships with activation disabled: the plane can
 * observe, diagnose, propose, evaluate, compare and record a human decision, and
 * it cannot turn any of that into a live organization change.
 */
export interface EvolutionPolicy {
  version: string;
  min_independent_origins: number;
  min_missions: number;
  allow_activation: boolean;
  allow_structural_activation: boolean;
  max_proposals_per_diagnosis: number;
}

export const EVOLUTION_POLICY_V1: EvolutionPolicy = Object.freeze({
  version: 'evolution-policy/1',
  min_independent_origins: 2,
  min_missions: 2,
  allow_activation: false,
  allow_structural_activation: false,
  max_proposals_per_diagnosis: 4,
});

// ---------------------------------------------------------------------------
// Shape guards
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isEvidenceRef(value: unknown): value is EvolutionEvidenceRef {
  if (!isRecord(value)) return false;
  return typeof value.kind === 'string'
    && typeof value.id === 'string'
    && (value.mission_id === null || typeof value.mission_id === 'string')
    && (value.task_id === null || typeof value.task_id === 'string')
    && (EVOLUTION_EVIDENCE_LEVELS as readonly string[]).includes(String(value.level))
    && typeof value.quarantined === 'boolean'
    && typeof value.recorded_at === 'string';
}

export function isObservation(value: unknown): value is EvolutionObservation {
  if (!isRecord(value)) return false;
  return typeof value.observation_id === 'string'
    && (EVOLUTION_SIGNALS as readonly string[]).includes(String(value.signal))
    && isRecord(value.subject)
    && (EVOLUTION_SUBJECT_KINDS as readonly string[]).includes(String(value.subject.kind))
    && typeof value.subject.id === 'string'
    && typeof value.origin_key === 'string'
    && (value.sample === 'anomalous' || value.sample === 'healthy')
    && isRecord(value.metric)
    && Array.isArray(value.evidence);
}

export function isDiagnosis(value: unknown): value is EvolutionDiagnosis {
  if (!isRecord(value)) return false;
  return typeof value.diagnosis_id === 'string'
    && (DIAGNOSIS_KINDS as readonly string[]).includes(String(value.kind))
    && (value.status === 'confirmed' || value.status === 'insufficient_data' || value.status === 'rejected')
    && isRecord(value.confidence)
    && Array.isArray(value.observation_ids);
}

export function isProposal(value: unknown): value is EvolutionProposal {
  if (!isRecord(value)) return false;
  return typeof value.proposal_id === 'string'
    && (PROPOSAL_KINDS as readonly string[]).includes(String(value.kind))
    && typeof value.parent_organization_version === 'string'
    && value.requires_human_authorization === true
    && isEvolutionState(value.state)
    && isRecord(value.structural_diff);
}

export function isDecision(value: unknown): value is EvolutionDecision {
  if (!isRecord(value)) return false;
  return typeof value.decision_id === 'string'
    && typeof value.proposal_id === 'string'
    && (value.decision === 'authorize' || value.decision === 'reject' || value.decision === 'defer')
    && isRecord(value.actor)
    && (EVOLUTION_ACTOR_KINDS as readonly string[]).includes(String(value.actor.kind));
}

export function isTransition(value: unknown): value is EvolutionTransition {
  if (!isRecord(value)) return false;
  return typeof value.transition_id === 'string'
    && typeof value.proposal_id === 'string'
    && isEvolutionState(value.from)
    && isEvolutionState(value.to)
    && isRecord(value.actor)
    && typeof value.at === 'string'
    && typeof value.reason === 'string';
}
