/**
 * Phase 7 integration contracts.
 *
 * These are the vocabulary of the *seam*, not a second implementation: the
 * lifecycle adapter in `lifecycle.ts` only calls the accepted Phase 1-6 engines.
 * Stages and audit records exist so a whole mission can be traced from the
 * objective to the evidence that evaluated it.
 */
import type { Provenance } from '../contracts/common.js';
import type { MissionBrief } from '../planning/understanding.js';
import type { MissionPlan } from '../hierarchy/runtime.js';
import type { MemoryCategory } from '../memory/contracts.js';
import type { CollaborativePlan, CollaborativeRun } from '../collaboration/fabric.js';
import type { EvaluationDecision } from '../hierarchy/evaluation.js';
import type { MissionOutcome } from '../hierarchy/runtime.js';
import type { PlanningOutcome, LearningSignalUse } from '../planning/engine.js';
import type { IntegrityVerdict, RewardClaimInput, KnownEvidence } from '../memory/guards.js';

export const INTEGRATION_CONTRACT_VERSION = '1.0.0';

/**
 * The documented lifecycle order. A run reports one outcome per stage, always
 * in this order; a stage that did not run is reported `skipped`, never omitted.
 */
export const LIFECYCLE_STAGES = [
  'objective_received',
  'understanding',
  'planning',
  'plan_evaluation',
  'model_selection',
  'delegation',
  'execution',
  'collaboration',
  'evidence_collection',
  'central_evaluation',
  'memory_capture',
  'learning_evaluation',
  'knowledge_validation',
  'plasticity_proposal',
  'monitoring_adaptation',
] as const;

export type LifecycleStage = (typeof LIFECYCLE_STAGES)[number];

/**
 * Resolve a stage by identity, never by position.
 *
 * Callers that skip a tail of the lifecycle name the first stage that did not
 * run. Inserting a stage elsewhere in `LIFECYCLE_STAGES` then leaves the
 * boundary where it is, instead of silently shifting every literal index.
 */
export function stageIndexOf(stage: LifecycleStage, order: readonly string[] = LIFECYCLE_STAGES): number {
  const index = order.indexOf(stage);
  if (index < 0) {
    throw new IntegrationError('contract_mismatch', `unknown lifecycle stage '${stage}'`, { stage, order: [...order] });
  }
  return index;
}

/** The tail of `order` starting at `stage` (inclusive), resolved by identity. */
export function stagesFrom(stage: LifecycleStage): LifecycleStage[];
export function stagesFrom(stage: LifecycleStage, order: readonly string[]): string[];
export function stagesFrom(stage: LifecycleStage, order: readonly string[] = LIFECYCLE_STAGES): string[] {
  return order.slice(stageIndexOf(stage, order));
}

export type StageStatus = 'ok' | 'skipped' | 'refused' | 'failed' | 'cancelled';

export interface StageOutcome {
  stage: LifecycleStage;
  status: StageStatus;
  detail: string;
  evidence_ids: string[];
  at: string;
}

export type IntegrationErrorCode =
  | 'contract_mismatch'
  | 'plan_rejected'
  | 'unauthorized_scope'
  | 'authority_rejected'
  | 'evaluation_refused'
  | 'memory_refused'
  | 'learning_refused'
  | 'model_assignment_refused'
  | 'cancelled'
  | 'execution_failed';

export class IntegrationError extends Error {
  readonly code: IntegrationErrorCode;
  readonly context: Record<string, unknown>;

  constructor(code: IntegrationErrorCode, message: string, context: Record<string, unknown> = {}) {
    super(`${code}: ${message}`);
    this.name = 'IntegrationError';
    this.code = code;
    this.context = context;
  }
}

/**
 * A bounded, redacted audit entry. It carries decisions and references only:
 * never a prompt, a secret or a chain of thought.
 */
export interface IntegrationAuditEntry {
  seq: number;
  stage: LifecycleStage;
  kind: 'stage' | 'decision' | 'refusal' | 'recovery' | 'truncation';
  mission_id: string;
  plan_id: string | null;
  plan_version: number | null;
  subject: string;
  refs: string[];
  detail: string;
  at: string;
}

export interface AuditLimits {
  max_entries: number;
  /** Entries kept from the head and tail when truncating; stage transitions are always kept. */
  keep_head: number;
  keep_tail: number;
}

export const DEFAULT_AUDIT_LIMITS: AuditLimits = {
  max_entries: 512,
  keep_head: 32,
  keep_tail: 64,
};

export interface CancellationPort {
  isCancelled(): boolean;
  reason?(): string;
}

export interface MemoryCandidateInput {
  memory_id: string;
  category: MemoryCategory;
  subject: string;
  statement: string;
  confidence: number;
  uncertainty: number;
  evidence_ids: string[];
  domains?: string[];
  team_ids?: string[];
  owner_brain_id: string;
  /** Only a candidate tied to an accepted evaluation may be promoted. */
  task_id: string | null;
  validator_id: string | null;
  independent_sources?: number;
}

export interface RewardClaim extends RewardClaimInput {
  brain_id: string;
}

export interface AdaptationRequest {
  adaptation_id: string;
  target_kind: string;
  target_id: string;
  risk: 'low' | 'moderate' | 'high';
  rationale: string;
  evidence_ids: string[];
  previous_config: { config_id: string; value: Record<string, unknown> };
  proposed_config: { config_id: string; value: Record<string, unknown> };
  expected_benefit: string;
  expected_risks: string[];
  evaluation_method: string;
  domain: string;
}

export interface LifecycleRequest {
  brief: MissionBrief;
  mission_plan: MissionPlan;
  /** Phase 4 plan, when the mission collaborates across brains. */
  collaborative_plan?: CollaborativePlan | null;
  authorized_actions?: string[];
  cancellation?: CancellationPort;
  memory_candidates?: MemoryCandidateInput[];
  reward_claims?: RewardClaim[];
  known_evidence?: KnownEvidence[];
  adaptation?: AdaptationRequest | null;
  provenance?: Provenance;
}

export interface LearningEvaluation {
  candidates: number;
  promoted: string[];
  /** Records this run found already stored and reused instead of rewriting. */
  duplicates: string[];
  refused: Array<{ memory_id: string; reason: string }>;
  /** Candidates left uncaptured or unpromoted because the mission was cancelled. */
  cancelled: Array<{ memory_id: string; reason: string }>;
  integrity: Array<{ brain_id: string; verdict: IntegrityVerdict; usable: boolean }>;
}

export interface TraceabilityLink {
  objective: string;
  plan_id: string | null;
  plan_version: number | null;
  accepted_tasks: string[];
  rejected_tasks: string[];
  evidence_ids: string[];
  memory_ids: string[];
  validated_memory_ids: string[];
  evaluation_id: string | null;
  verdict: string | null;
}

export type LifecycleStatus = 'completed' | 'rejected' | 'cancelled' | 'failed';

export type LearningInputStatus = 'loaded' | 'empty' | 'unavailable';

/** What learning the mission was given before planning, and what planning did with it. */
export interface LifecycleLearningInputs {
  status: LearningInputStatus;
  domain: string;
  loaded: number;
  accepted: Array<Pick<LearningSignalUse, 'adaptation_id' | 'kind' | 'effect' | 'node_id' | 'from' | 'to' | 'confidence' | 'evidence_ids'>>;
  refused: Array<{ memory_id: string; reason: string }>;
  duplicates: string[];
  reason: string | null;
  /** Where the applied decisions landed in the plan, for evidence traceability. */
  decision_refs: Array<{ adaptation_id: string; node_id: string | null; effect: string }>;
}

export interface LifecycleResult {
  contract_version: string;
  mission_id: string;
  status: LifecycleStatus;
  planning: PlanningOutcome | null;
  execution: MissionOutcome | null;
  collaboration: CollaborativeRun | null;
  evaluation: EvaluationDecision | null;
  learning: LearningEvaluation;
  learning_inputs: LifecycleLearningInputs;
  adaptation: { adaptation_id: string; state: string } | null;
  evidence_ids: string[];
  memory_ids: string[];
  validated_memory_ids: string[];
  stages: StageOutcome[];
  audit: IntegrationAuditEntry[];
  audit_truncated: boolean;
  traceability: TraceabilityLink;
  error: { code: IntegrationErrorCode; message: string } | null;
}
