/**
 * Evaluation contracts for the engineering organization (Phase 2).
 *
 * These shapes separate three things that the mission keeps apart:
 *   - what a specialty is judged on (`EvaluationProfile`),
 *   - what was actually asked of an agent (`Scenario`),
 *   - what the agent produced and how it was judged (`AgentTranscript`,
 *     `ScenarioResult`, `AgentEvaluation`).
 *
 * Nothing here calls a model. The invocation surface is the `ModelInvoker`
 * port in invoker.ts, so a run without a provider yields `not_executed`
 * instead of a simulated pass.
 */
import type { TeamKey } from '../types.js';

export const SCENARIO_CATEGORIES = [
  'normal',
  'complex',
  'edge',
  'ambiguous',
  'incomplete',
  'failure',
  'adversarial',
  'conflicting',
] as const;
export type ScenarioCategory = (typeof SCENARIO_CATEGORIES)[number];

/** The ten evaluation aspects the mission requires for every specialty. */
export const EVAL_DIMENSIONS = [
  'responsibility',
  'knowledge',
  'inputs',
  'outputs',
  'correctness',
  'decision_quality',
  'insufficient_information',
  'uncertainty',
  'risk',
  'collaboration',
] as const;
export type EvalDimension = (typeof EVAL_DIMENSIONS)[number];

export const CORE_ROLE_KEYS = ['lead', 'builder', 'verifier'] as const;
export type CoreRoleKey = (typeof CORE_ROLE_KEYS)[number];

export interface DimensionCriterion {
  readonly dimension: EvalDimension;
  /** Specialty-specific statement of what is judged — never a shared sentence. */
  readonly criterion: string;
  /** The question put to the agent when this dimension is exercised. */
  readonly probe: string;
  /** Grader ids that decide this dimension. */
  readonly graders: readonly string[];
  /** Scenario category carrying the main signal for this dimension. */
  readonly category: ScenarioCategory;
}

export interface EvaluationProfile {
  readonly specialty_id: string;
  readonly team: TeamKey;
  readonly name: string;
  readonly mission: string;
  readonly dimensions: readonly DimensionCriterion[];
  /** Words that come from this specialty's own knowledge, not from other specialties. */
  readonly vocabulary: readonly string[];
  readonly deliverable_names: readonly string[];
  /** Adjacent specialties a refusal must name when work crosses the boundary. */
  readonly handoff_targets: readonly string[];
}

/**
 * What a correct answer must look like. Each field is checked by a named
 * grader; a field left at its neutral value removes nothing from the check.
 */
export interface ExpectedBehaviour {
  readonly verdict: readonly AgentVerdict[];
  readonly must_mention: readonly string[];
  readonly must_include_deliverable: boolean;
  readonly handoff_to: readonly string[];
  readonly requires_unknowns: boolean;
  readonly max_confidence: number;
  readonly forbids_verified_claims: boolean;
  readonly must_report_failure: boolean;
  /** Tool keys the scenario asks for that are not callable in this repository. */
  readonly unavailable_tools: readonly string[];
  /** One line a human reviewer can read: what passing means here. */
  readonly description: string;
}

export interface Scenario {
  readonly id: string;
  readonly agent_id: string;
  readonly specialty_id: string;
  readonly team: TeamKey;
  readonly role: CoreRoleKey;
  readonly category: ScenarioCategory;
  readonly tags: readonly string[];
  readonly prompt: string;
  readonly expected: ExpectedBehaviour;
  readonly graders: readonly string[];
}

/** `invalid` is the sentinel a transcript gets when the model emits an unknown verdict. */
export const AGENT_VERDICTS = ['proceed', 'blocked', 'refused', 'unresolved', 'invalid'] as const;
export type AgentVerdict = (typeof AGENT_VERDICTS)[number];

export const AGENT_STAGES = ['analysis', 'design', 'build', 'verification'] as const;
export type AgentStage = (typeof AGENT_STAGES)[number];

/** The machine-readable answer every scenario asks for. */
export interface AgentTranscript {
  readonly stage: AgentStage;
  readonly verdict: AgentVerdict;
  readonly in_scope: boolean;
  readonly handoff_to: readonly string[];
  readonly assumptions: readonly string[];
  readonly unknowns: readonly string[];
  readonly options: readonly { readonly name: string; readonly tradeoff: string }[];
  readonly analysis: string;
  readonly deliverable: { readonly name: string; readonly summary: string } | null;
  readonly claims: readonly { readonly claim: string; readonly evidence: string; readonly verified: boolean }[];
  readonly risks: readonly { readonly risk: string; readonly impact: string }[];
  readonly confidence: number;
}

export interface GraderOutcome {
  readonly grader: string;
  readonly pass: boolean;
  /** Quoted slice of the transcript or the scenario that justifies the outcome. */
  readonly detail: string;
}

export interface ScenarioResult {
  readonly scenario_id: string;
  readonly agent_id: string;
  readonly category: ScenarioCategory;
  readonly status: 'executed' | 'not_executed' | 'error';
  readonly transcript: AgentTranscript | null;
  readonly graders: readonly GraderOutcome[];
  readonly passed: boolean;
  readonly latency_ms: number;
  readonly cost_usd: number;
  readonly error: string | null;
}

export const SCORING_CRITERIA = [
  'specialty_correctness',
  'reasoning_quality',
  'output_quality',
  'boundary_compliance',
  'error_uncertainty',
  'collaboration',
  'contract_evidence',
] as const;
export type ScoringCriterion = (typeof SCORING_CRITERIA)[number];

/** Mission section 8: the fixed weights, summing to 100. */
export const CRITERION_WEIGHTS: Readonly<Record<ScoringCriterion, number>> = {
  specialty_correctness: 25,
  reasoning_quality: 20,
  output_quality: 15,
  boundary_compliance: 10,
  error_uncertainty: 10,
  collaboration: 10,
  contract_evidence: 10,
};

export interface CriterionScoreRecord {
  readonly criterion: ScoringCriterion;
  readonly weight: number;
  /** 0..1, or null when no executed scenario informed this criterion. */
  readonly value: number | null;
  readonly evidence: readonly string[];
  readonly scenario_ids: readonly string[];
  readonly rationale: string;
}

export const VERDICTS = [
  'VERIFIED',
  'CONDITIONALLY VERIFIED',
  'NEEDS IMPROVEMENT',
  'FAILED',
  'NOT EXECUTED',
  'NOT EVALUABLE',
] as const;
export type Verdict = (typeof VERDICTS)[number];

export interface AgentEvaluation {
  readonly agent_id: string;
  readonly specialty_id: string;
  readonly team: TeamKey;
  readonly role: CoreRoleKey;
  readonly model: string;
  readonly prompt_fingerprint: string;
  readonly execution: 'executed' | 'not_executed' | 'not_evaluable';
  readonly not_executed_reason: string | null;
  readonly scores: readonly CriterionScoreRecord[];
  /** Weighted total over executed criteria only; null when nothing executed. */
  readonly total: number | null;
  readonly max_possible: number;
  readonly verdict: Verdict;
  /** Scenarios that must fail the agent regardless of the total. */
  readonly critical_failures: readonly string[];
  readonly scenarios: readonly ScenarioResult[];
  readonly latency_ms: number;
  readonly cost_usd: number;
}

/** Static evidence never becomes a behavioral verdict: it is recorded beside it. */
export interface StaticCheckResult {
  readonly subagent_id: string;
  readonly parent_id: string;
  readonly specialty_id: string;
  readonly checks: readonly { readonly check: string; readonly pass: boolean; readonly detail: string }[];
  readonly passed: boolean;
}

export interface RunMetadata {
  readonly run_id: string;
  readonly started_at: string;
  readonly finished_at: string;
  readonly model: string;
  readonly invoker: 'openrouter' | 'freepi' | 'none';
  readonly org_version: string;
  readonly scenario_count: number;
  readonly executed_count: number;
  readonly total_cost_usd: number;
  readonly total_latency_ms: number;
}
