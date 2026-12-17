/**
 * M2.2 cognitive engine contracts.
 *
 * Every cognitive responsibility is a versioned, independently replaceable
 * engine. Contracts are framework-free: no host-runtime APIs, no model provider
 * calls. An engine declares what it can do; the runtime enforces the boundary.
 */
import type { IssueList } from '../validation.js';
import {
  check,
  expectArray,
  expectEnum,
  expectIsoTimestamp,
  expectNonNegativeNumber,
  expectPositiveInteger,
  expectRecord,
  expectString,
  finish,
} from '../validation.js';
import type { Provenance } from '../contracts/common.js';
import { validateProvenance } from '../contracts/common.js';
import type { BrainDecision, DecisionScope } from '../contracts/decision.js';
import { BRAIN_DECISION_TYPES, validateBrainDecision } from '../contracts/decision.js';
import type { MissionDefinition } from '../contracts/mission.js';
import { validateMissionDefinition } from '../contracts/mission.js';
import { isVersion } from '../version.js';

export const COGNITIVE_CONTRACT_VERSION = '1.0.0' as const;

export const COGNITIVE_ENGINE_IDS = [
  'perception',
  'context',
  'semantic',
  'knowledge',
  'hypothesis',
  'planning',
  'critic',
  'decision',
  'executive',
  'memory',
] as const;
export type CognitiveEngineId = (typeof COGNITIVE_ENGINE_IDS)[number];

export const COGNITIVE_ENGINE_RESPONSIBILITIES: Readonly<Record<CognitiveEngineId, string>> = {
  perception: 'Extracts entities, signals, facts and ambiguities from the mission input.',
  context: 'Assembles mission, organization, ownership and execution context within boundaries.',
  semantic: 'Normalizes concepts, relationships and terminology; reports semantic conflicts.',
  knowledge: 'Retrieves available evidence with source, confidence and freshness; never invents evidence.',
  hypothesis: 'Generates competing explanations with assumptions, supporting evidence and uncertainty.',
  planning: 'Produces a structured multi-step plan with dependencies, outcomes and verification.',
  critic: 'Challenges assumptions, inspects plans and evaluates execution outcomes.',
  decision: 'Selects or rejects a proposal using explicit criteria; proposals still pass the authority gate.',
  executive: 'Coordinates approved cognitive actions inside an explicit execution boundary.',
  memory: 'Reads and writes cognitive memory, separating working context from durable records.',
};

export const COGNITIVE_STAGES = [
  'context',
  'intent_outcome',
  'constraints_unknowns',
  'hypotheses',
  'planning',
  'evidence_critique',
  'decision',
  'execution',
  'evaluation',
  'replanning',
] as const;
export type CognitiveStage = (typeof COGNITIVE_STAGES)[number];

/** Ordered engines invoked by each stage. The runtime never merges the responsibilities. */
export const COGNITIVE_STAGE_ENGINES: Readonly<Record<CognitiveStage, readonly CognitiveEngineId[]>> = {
  context: ['context'],
  intent_outcome: ['perception'],
  constraints_unknowns: ['semantic'],
  hypotheses: ['knowledge', 'hypothesis'],
  planning: ['planning'],
  evidence_critique: ['critic'],
  decision: ['decision'],
  execution: ['executive'],
  evaluation: ['critic'],
  replanning: ['planning'],
};

export const COGNITIVE_ERROR_CODES = [
  'invalid_input',
  'invalid_output',
  'engine_unavailable',
  'engine_contract_invalid',
  'capability_unavailable',
  'nondeterministic_engine_rejected',
  'model_inference_unavailable',
  'fabricated_evidence',
  'contradictory_evidence',
  'plan_invalid',
  'critique_rejected',
  'authority_denied',
  'ownership_violation',
  'execution_boundary_violation',
  'execution_failed',
  'revision_limit_exceeded',
  'attempts_exhausted',
  'cancelled',
  'unsupported_operation',
  'transition_invalid',
  'resume_invalid',
  'trace_incomplete',
  'memory_reference_invalid',
  'decision_plan_mismatch',
] as const;
export type CognitiveErrorCode = (typeof COGNITIVE_ERROR_CODES)[number];

export interface CognitiveError {
  code: CognitiveErrorCode;
  message: string;
  retryable: boolean;
  detail?: Readonly<Record<string, string | number | boolean>>;
}

export function cognitiveError(
  code: CognitiveErrorCode,
  message: string,
  retryable = false,
  detail?: Readonly<Record<string, string | number | boolean>>,
): CognitiveError {
  return detail ? { code, message, retryable, detail } : { code, message, retryable };
}

export function isCognitiveError(value: unknown): value is CognitiveError {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.code === 'string' &&
    (COGNITIVE_ERROR_CODES as readonly string[]).includes(record.code) &&
    typeof record.message === 'string' &&
    typeof record.retryable === 'boolean'
  );
}

/* ------------------------------------------------------------------ */
/* Engine declaration                                                  */
/* ------------------------------------------------------------------ */

export interface EngineCapabilities {
  /** Identical inputs and dependencies must produce identical outputs. */
  deterministic: boolean;
  /** True only for engines backed by a real model. M2.2 registers none. */
  uses_model_inference: boolean;
  side_effects: 'none' | 'declared_external';
  memory_access: 'none' | 'read' | 'write' | 'read_write';
  required_inputs: string[];
  produced_outputs: string[];
}

export interface EngineContract {
  engine_id: CognitiveEngineId;
  engine_version: string;
  contract_version: string;
  name: string;
  description: string;
  capabilities: EngineCapabilities;
  provenance: Provenance;
}

export interface EngineRequest<I> {
  engine_id: CognitiveEngineId;
  engine_version: string;
  mission_id: string;
  brain_id: string;
  cycle_id: string;
  stage: CognitiveStage;
  attempt: number;
  input: I;
}

export interface EngineProvenance {
  engine_id: CognitiveEngineId;
  engine_version: string;
  stage: CognitiveStage;
  attempt: number;
  order: number;
  at: string;
}

export interface EngineResultOk<O> {
  status: 'ok';
  output: O;
  capabilities_used: string[];
  evidence_refs: string[];
  confidence: number;
  provenance: EngineProvenance;
}

export interface EngineResultFailed {
  status: 'failed';
  error: CognitiveError;
  capabilities_used: string[];
  evidence_refs: string[];
  provenance: EngineProvenance;
}

export type EngineResult<O> = EngineResultOk<O> | EngineResultFailed;

export type EngineRun<I, O> = (request: EngineRequest<I>) => EngineResult<O> | Promise<EngineResult<O>>;

export interface CognitiveEngine<I = unknown, O = unknown> {
  contract: EngineContract;
  run: EngineRun<I, O>;
}

/** Convenience wrapper so fixtures and adapters build engines without boilerplate. */
export function defineEngine<I, O>(contract: EngineContract, run: EngineRun<I, O>): CognitiveEngine<I, O> {
  return { contract, run };
}

/* ------------------------------------------------------------------ */
/* Shared cognitive payloads                                           */
/* ------------------------------------------------------------------ */

export const COGNITIVE_SEVERITIES = ['low', 'medium', 'high'] as const;
export type CognitiveSeverity = (typeof COGNITIVE_SEVERITIES)[number];

export interface CognitiveEntity {
  entity_id: string;
  label: string;
  kind: string;
}

export interface CognitiveSignal {
  signal_id: string;
  kind: string;
  description: string;
  severity: CognitiveSeverity;
}

export interface CognitiveFact {
  fact_id: string;
  statement: string;
  source: 'mission' | 'context' | 'evidence';
  confidence: number;
}

export interface CognitiveAmbiguity {
  ambiguity_id: string;
  description: string;
  severity: CognitiveSeverity;
  resolvable_with: string[];
}

export interface BrainContextSummary {
  brain_id: string;
  type: string;
  domain: string;
  autonomy_level: string;
  decision_rights: string[];
  parent_brain_id: string | null;
  policy_refs: string[];
}

export interface OwnershipContext {
  domains: string[];
  department_ids: string[];
  unit_ids: string[];
  team_ids: string[];
}

export interface AvailableEvidence {
  evidence_id: string;
  source: { kind: 'mission' | 'document' | 'test' | 'observation'; ref: string };
  statement: string;
  observed_at: string;
  confidence: number;
}

export interface RetrievedEvidence extends AvailableEvidence {
  freshness: 'current' | 'stale' | 'unknown';
  retrieved_by: string;
}

export interface KnowledgeQuery {
  query_id: string;
  text: string;
  required: boolean;
}

export interface KnowledgeGap {
  query_id: string;
  reason: 'not_found' | 'unavailable' | 'insufficient_confidence';
  detail: string;
}

export interface SemanticConcept {
  concept_id: string;
  label: string;
  kind: 'entity' | 'constraint' | 'outcome' | 'term';
  normalized: string;
}

export interface SemanticRelation {
  from: string;
  to: string;
  relation: 'same_as' | 'part_of' | 'conflicts_with' | 'depends_on';
}

export interface SemanticConflict {
  conflict_id: string;
  terms: string[];
  description: string;
  severity: CognitiveSeverity;
}

export interface Hypothesis {
  hypothesis_id: string;
  statement: string;
  assumptions: string[];
  supporting_evidence: string[];
  contradicting_evidence: string[];
  uncertainty: number;
}

export interface PlanStep {
  step_id: string;
  action: string;
  depends_on: string[];
  expected_outcome: string;
  constraints: string[];
  verification: string;
  scope: DecisionScope;
}

export interface Plan {
  plan_id: string;
  version: number;
  mission_id: string;
  brain_id: string;
  origin: 'initial' | 'revision';
  steps: PlanStep[];
  created_at: string;
  provenance: Provenance;
}

export interface CritiqueFinding {
  finding_id: string;
  code:
    | 'contradiction'
    | 'missing_evidence'
    | 'invalid_plan'
    | 'risk'
    | 'failure_condition'
    | 'assumption_unverified';
  severity: 'low' | 'medium' | 'high' | 'blocking';
  target: string;
  message: string;
}

export interface CritiqueOutput {
  verdict: 'accept' | 'reject';
  findings: CritiqueFinding[];
  missing_evidence: string[];
  contradictions: { left: string; right: string; detail: string }[];
  risks: string[];
  failure_conditions: string[];
}

export interface StepExecutionResult {
  step_id: string;
  status: 'succeeded' | 'failed' | 'skipped';
  outcome: string;
  evidence_refs: string[];
  failure: CognitiveError | null;
}

export interface ExecutionReport {
  plan_id: string;
  steps: StepExecutionResult[];
  outcome: 'succeeded' | 'failed' | 'partial';
  failures: { step_id: string; code: CognitiveErrorCode; message: string }[];
}

export interface EvaluationCriterionResult {
  criterion: string;
  verdict: 'met' | 'unmet' | 'unknown';
  detail: string;
}

export interface MemoryEntry {
  entry_id: string;
  tier: 'working' | 'durable';
  mission_id: string;
  brain_id: string;
  key: string;
  summary: string;
  provenance: Provenance;
  created_at: string;
}

/* ------------------------------------------------------------------ */
/* Per-engine inputs and outputs                                       */
/* ------------------------------------------------------------------ */

export interface PerceptionInput {
  mission: MissionDefinition;
  brain: { brain_id: string; type: string; domain: string };
  constraints: string[];
}

export interface PerceptionOutput {
  entities: CognitiveEntity[];
  signals: CognitiveSignal[];
  facts: CognitiveFact[];
  ambiguities: CognitiveAmbiguity[];
  intent: string;
  expected_outcomes: string[];
}

export interface ContextInput {
  mission: MissionDefinition;
  brain: BrainContextSummary;
  ownership: OwnershipContext | null;
  memory_refs: string[];
  perception: PerceptionOutput | null;
}

export interface ContextOutput {
  mission_context: { objective: string; constraints: string[]; criteria: string[] };
  organization_context: { brain_id: string; parent_brain_id: string | null; domain: string };
  ownership_context: OwnershipContext;
  execution_context: { budget_units: number; max_retries: number; allowed_domains: string[] };
  boundaries: string[];
  provenance: Provenance;
}

export interface SemanticInput {
  mission: MissionDefinition;
  perception: PerceptionOutput;
  context: ContextOutput;
}

export interface SemanticOutput {
  concepts: SemanticConcept[];
  relations: SemanticRelation[];
  terminology: Record<string, string>;
  conflicts: SemanticConflict[];
}

export interface KnowledgeInput {
  queries: KnowledgeQuery[];
  available: AvailableEvidence[];
  context: ContextOutput;
}

export interface KnowledgeOutput {
  evidence: RetrievedEvidence[];
  gaps: KnowledgeGap[];
}

export interface HypothesisInput {
  mission: MissionDefinition;
  context: ContextOutput;
  semantic: SemanticOutput;
  facts: CognitiveFact[];
  evidence: RetrievedEvidence[];
  gaps: KnowledgeGap[];
}

export interface HypothesisOutput {
  hypotheses: Hypothesis[];
}

export interface PlanningInput {
  mission: MissionDefinition;
  context: ContextOutput;
  semantic: SemanticOutput;
  hypothesis: HypothesisOutput;
  evidence: RetrievedEvidence[];
  previous_plan: Plan | null;
  critique: CritiqueOutput | null;
  evaluation: EvaluationOutput | null;
  revision_reason: string | null;
}

export interface PlanningOutput {
  plan: Plan;
}

export interface CriticInput {
  mission: MissionDefinition;
  context: ContextOutput;
  plan: Plan;
  hypothesis: HypothesisOutput;
  evidence: RetrievedEvidence[];
  semantic: SemanticOutput;
}

export interface EvaluationInput {
  mission: MissionDefinition;
  context: ContextOutput;
  plan: Plan;
  hypothesis: HypothesisOutput;
  execution: ExecutionReport;
  criteria: string[];
}

export interface EvaluationOutput {
  verdict: 'pass' | 'fail';
  findings: CritiqueFinding[];
  failed_steps: string[];
  criteria: EvaluationCriterionResult[];
  rationale: string;
}

export interface DecisionOption {
  option_id: string;
  description: string;
  plan_version: number;
  expected_value: number;
  risk: number;
}

export interface DecisionInput {
  mission: MissionDefinition;
  context: ContextOutput;
  plan: Plan;
  critique: CritiqueOutput;
  hypothesis: HypothesisOutput;
  evidence: RetrievedEvidence[];
  options: DecisionOption[];
}

export interface DecisionOutput {
  decision: BrainDecision;
  selected_plan_id: string;
  rejected_plan_ids: string[];
  criteria: { criterion: string; score: number }[];
  action: string;
}

export interface ExecutiveInput {
  mission: MissionDefinition;
  context: ContextOutput;
  plan: Plan;
  decision_id: string;
  approved_step_ids: string[];
  execution_boundary: { allowed_domains: string[]; side_effects: 'none' };
}

export interface ExecutiveOutput {
  report: ExecutionReport;
}

/**
 * Memory reasoning contract (M2.3, contract 1.1.0).
 *
 * Storage operations are NOT part of this contract. Reads and writes go through
 * `CognitiveMemoryGateway` over `CognitiveMemoryStore`; the memory engine only
 * summarises entries that the gateway already resolved inside the caller's
 * scope. It never receives an unscoped store handle.
 */
export interface MemoryInput {
  operation: 'recall';
  mission_id: string;
  brain_id: string;
  /** Keys whose scoped entries were resolved by the gateway. */
  keys: string[];
  /** Scoped copies; contents never leave the mission/brain boundary. */
  entries: MemoryEntry[];
  limits: { max_notes: number };
}

export interface MemoryRecallNote {
  key: string;
  summary: string;
}

export interface MemoryOutput {
  notes: MemoryRecallNote[];
  /** Requested keys that had no entry; never silently treated as empty. */
  unresolved: string[];
}

/* ------------------------------------------------------------------ */
/* Contract validation                                                 */
/* ------------------------------------------------------------------ */

function validateStringArray(issues: IssueList, value: unknown, path: string): void {
  if (!expectArray(issues, value, path)) return;
  value.forEach((entry, index) => expectString(issues, entry, `${path}[${index}]`));
}

function validateConfidence(issues: IssueList, value: unknown, path: string): void {
  expectNonNegativeNumber(issues, value, path);
  if (typeof value === 'number' && value > 1) issues.push({ path, message: 'must be between 0 and 1' });
}

export function validateEngineContract(value: unknown): EngineContract {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<EngineContract>;
  expectEnum(issues, record.engine_id, '$.engine_id', COGNITIVE_ENGINE_IDS);
  expectString(issues, record.engine_version, '$.engine_version');
  if (typeof record.engine_version === 'string' && !isVersion(record.engine_version)) {
    issues.push({ path: '$.engine_version', message: 'must be a semantic version (x.y.z)' });
  }
  expectString(issues, record.contract_version, '$.contract_version');
  if (typeof record.contract_version === 'string' && record.contract_version.split('.')[0] !== COGNITIVE_CONTRACT_VERSION.split('.')[0]) {
    issues.push({ path: '$.contract_version', message: `must share major version ${COGNITIVE_CONTRACT_VERSION.split('.')[0]}` });
  }
  expectString(issues, record.name, '$.name');
  expectString(issues, record.description, '$.description');
  if (expectRecord(issues, record.capabilities, '$.capabilities')) {
    const capabilities = record.capabilities as Partial<EngineCapabilities>;
    check(issues, typeof capabilities.deterministic === 'boolean', '$.capabilities.deterministic', 'must be a boolean');
    check(issues, typeof capabilities.uses_model_inference === 'boolean', '$.capabilities.uses_model_inference', 'must be a boolean');
    expectEnum(issues, capabilities.side_effects, '$.capabilities.side_effects', ['none', 'declared_external'] as const);
    expectEnum(issues, capabilities.memory_access, '$.capabilities.memory_access', ['none', 'read', 'write', 'read_write'] as const);
    validateStringArray(issues, capabilities.required_inputs, '$.capabilities.required_inputs');
    validateStringArray(issues, capabilities.produced_outputs, '$.capabilities.produced_outputs');
  }
  if (expectRecord(issues, record.provenance, '$.provenance')) validateProvenance(issues, record.provenance, '$.provenance');
  finish('engine contract', issues);
  return record as EngineContract;
}

export function validateEngineRequest(value: unknown): EngineRequest<unknown> {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<EngineRequest<unknown>>;
  expectEnum(issues, record.engine_id, '$.engine_id', COGNITIVE_ENGINE_IDS);
  expectString(issues, record.engine_version, '$.engine_version');
  expectString(issues, record.mission_id, '$.mission_id');
  expectString(issues, record.brain_id, '$.brain_id');
  expectString(issues, record.cycle_id, '$.cycle_id');
  expectEnum(issues, record.stage, '$.stage', COGNITIVE_STAGES);
  expectPositiveInteger(issues, record.attempt, '$.attempt');
  if (!expectRecord(issues, record.input, '$.input')) issues.push({ path: '$.input', message: 'must be an object' });
  finish('engine request', issues);
  return record as EngineRequest<unknown>;
}

export function validateEngineResult(value: unknown): EngineResult<unknown> {
  const issues: IssueList = [];
  const record = ((expectRecord(issues, value, '$') ? value : {}) as unknown) as Partial<EngineResult<unknown>> &
    Record<string, unknown>;
  expectEnum(issues, record.status, '$.status', ['ok', 'failed'] as const);
  validateStringArray(issues, record.capabilities_used, '$.capabilities_used');
  validateStringArray(issues, record.evidence_refs, '$.evidence_refs');
  if (expectRecord(issues, record.provenance, '$.provenance')) {
    const provenance = record.provenance as Partial<EngineProvenance>;
    expectEnum(issues, provenance.engine_id, '$.provenance.engine_id', COGNITIVE_ENGINE_IDS);
    expectString(issues, provenance.engine_version, '$.provenance.engine_version');
    expectEnum(issues, provenance.stage, '$.provenance.stage', COGNITIVE_STAGES);
    expectPositiveInteger(issues, provenance.attempt, '$.provenance.attempt');
    expectNonNegativeNumber(issues, provenance.order, '$.provenance.order');
    expectIsoTimestamp(issues, provenance.at, '$.provenance.at');
  }
  if (record.status === 'ok') {
    if (record.output === undefined || record.output === null) issues.push({ path: '$.output', message: 'a successful result requires output' });
    validateConfidence(issues, record.confidence, '$.confidence');
    if (record.error !== undefined && record.error !== null) issues.push({ path: '$.error', message: 'a successful result carries no error' });
  } else if (record.status === 'failed') {
    if (!isCognitiveError(record.error)) {
      issues.push({ path: '$.error', message: 'a failed result requires a structured cognitive error' });
    }
    if (record.output !== undefined && record.output !== null) issues.push({ path: '$.output', message: 'a failed result carries no output' });
  }
  finish('engine result', issues);
  return record as EngineResult<unknown>;
}

export function validatePlan(value: unknown): Plan {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<Plan>;
  expectString(issues, record.plan_id, '$.plan_id', { pattern: /^pln_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/ });
  expectPositiveInteger(issues, record.version, '$.version');
  expectString(issues, record.mission_id, '$.mission_id');
  expectString(issues, record.brain_id, '$.brain_id');
  expectEnum(issues, record.origin, '$.origin', ['initial', 'revision'] as const);
  expectIsoTimestamp(issues, record.created_at, '$.created_at');
  if (expectRecord(issues, record.provenance, '$.provenance')) validateProvenance(issues, record.provenance, '$.provenance');
  if (expectArray(issues, record.steps, '$.steps', { minLength: 1 })) {
    const ids = new Set<string>();
    const dependencies = new Map<string, string[]>();
    record.steps!.forEach((step, index) => {
      const path = `$.steps[${index}]`;
      if (!expectRecord(issues, step, path)) return;
      expectString(issues, step.step_id, `${path}.step_id`);
      if (typeof step.step_id === 'string') {
        if (ids.has(step.step_id)) issues.push({ path: `${path}.step_id`, message: `duplicate step id "${step.step_id}"` });
        ids.add(step.step_id);
      }
      expectString(issues, step.action, `${path}.action`);
      expectString(issues, step.expected_outcome, `${path}.expected_outcome`);
      expectString(issues, step.verification, `${path}.verification`);
      validateStringArray(issues, step.constraints, `${path}.constraints`);
      if (expectArray(issues, step.depends_on, `${path}.depends_on`)) {
        step.depends_on.forEach((entry, depIndex) => expectString(issues, entry, `${path}.depends_on[${depIndex}]`));
        if (typeof step.step_id === 'string') dependencies.set(step.step_id, step.depends_on as string[]);
      }
      if (expectRecord(issues, step.scope, `${path}.scope`)) {
        const scope = step.scope as Partial<DecisionScope>;
        validateStringArray(issues, scope.domains, `${path}.scope.domains`);
        validateStringArray(issues, scope.mission_ids, `${path}.scope.mission_ids`);
        validateStringArray(issues, scope.unit_ids, `${path}.scope.unit_ids`);
        validateStringArray(issues, scope.team_ids, `${path}.scope.team_ids`);
      }
    });
    for (const [stepId, deps] of dependencies) {
      for (const dep of deps) {
        if (!ids.has(dep)) issues.push({ path: `$.steps[${stepId}].depends_on`, message: `unknown step "${dep}"` });
        if (dep === stepId) issues.push({ path: `$.steps[${stepId}].depends_on`, message: 'a step cannot depend on itself' });
      }
    }
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const cycles: string[] = [];
    const walk = (id: string): void => {
      if (visiting.has(id)) {
        cycles.push(id);
        return;
      }
      if (visited.has(id)) return;
      visiting.add(id);
      for (const dep of dependencies.get(id) ?? []) walk(dep);
      visiting.delete(id);
      visited.add(id);
    };
    for (const id of ids) walk(id);
    if (cycles.length > 0) issues.push({ path: '$.steps', message: `plan dependencies contain a cycle (${cycles.join(', ')})` });
  }
  finish('plan', issues);
  return record as Plan;
}

export function validateCritiqueOutput(value: unknown): CritiqueOutput {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<CritiqueOutput>;
  expectEnum(issues, record.verdict, '$.verdict', ['accept', 'reject'] as const);
  validateStringArray(issues, record.missing_evidence, '$.missing_evidence');
  validateStringArray(issues, record.risks, '$.risks');
  validateStringArray(issues, record.failure_conditions, '$.failure_conditions');
  if (expectArray(issues, record.findings, '$.findings')) {
    record.findings!.forEach((finding, index) => {
      const path = `$.findings[${index}]`;
      if (!expectRecord(issues, finding, path)) return;
      expectString(issues, finding.finding_id, `${path}.finding_id`);
      expectEnum(issues, finding.code, `${path}.code`, [
        'contradiction',
        'missing_evidence',
        'invalid_plan',
        'risk',
        'failure_condition',
        'assumption_unverified',
      ] as const);
      expectEnum(issues, finding.severity, `${path}.severity`, ['low', 'medium', 'high', 'blocking'] as const);
      expectString(issues, finding.target, `${path}.target`);
      expectString(issues, finding.message, `${path}.message`);
    });
  }
  if (expectArray(issues, record.contradictions, '$.contradictions')) {
    record.contradictions!.forEach((entry, index) => {
      const path = `$.contradictions[${index}]`;
      if (!expectRecord(issues, entry, path)) return;
      expectString(issues, entry.left, `${path}.left`);
      expectString(issues, entry.right, `${path}.right`);
      expectString(issues, entry.detail, `${path}.detail`);
    });
  }
  finish('critique output', issues);
  return record as CritiqueOutput;
}

export function validateEvaluationOutput(value: unknown): EvaluationOutput {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<EvaluationOutput>;
  expectEnum(issues, record.verdict, '$.verdict', ['pass', 'fail'] as const);
  expectString(issues, record.rationale, '$.rationale');
  validateStringArray(issues, record.failed_steps, '$.failed_steps');
  if (expectArray(issues, record.findings, '$.findings')) {
    record.findings!.forEach((finding, index) => {
      const path = `$.findings[${index}]`;
      if (!expectRecord(issues, finding, path)) return;
      expectString(issues, finding.finding_id, `${path}.finding_id`);
      expectString(issues, finding.target, `${path}.target`);
      expectString(issues, finding.message, `${path}.message`);
    });
  }
  if (expectArray(issues, record.criteria, '$.criteria')) {
    record.criteria!.forEach((entry, index) => {
      const path = `$.criteria[${index}]`;
      if (!expectRecord(issues, entry, path)) return;
      expectString(issues, entry.criterion, `${path}.criterion`);
      expectEnum(issues, entry.verdict, `${path}.verdict`, ['met', 'unmet', 'unknown'] as const);
      expectString(issues, entry.detail, `${path}.detail`);
    });
  }
  finish('evaluation output', issues);
  return record as EvaluationOutput;
}

export function validateExecutionReport(value: unknown): ExecutionReport {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<ExecutionReport>;
  expectString(issues, record.plan_id, '$.plan_id');
  expectEnum(issues, record.outcome, '$.outcome', ['succeeded', 'failed', 'partial'] as const);
  if (expectArray(issues, record.steps, '$.steps', { minLength: 1 })) {
    record.steps!.forEach((step, index) => {
      const path = `$.steps[${index}]`;
      if (!expectRecord(issues, step, path)) return;
      expectString(issues, step.step_id, `${path}.step_id`);
      expectEnum(issues, step.status, `${path}.status`, ['succeeded', 'failed', 'skipped'] as const);
      expectString(issues, step.outcome, `${path}.outcome`);
      validateStringArray(issues, step.evidence_refs, `${path}.evidence_refs`);
      if (step.failure !== null && step.failure !== undefined && !isCognitiveError(step.failure)) {
        issues.push({ path: `${path}.failure`, message: 'must be a structured cognitive error or null' });
      }
    });
  }
  if (expectArray(issues, record.failures, '$.failures')) {
    record.failures!.forEach((failure, index) => {
      const path = `$.failures[${index}]`;
      if (!expectRecord(issues, failure, path)) return;
      expectString(issues, failure.step_id, `${path}.step_id`);
      expectEnum(issues, failure.code, `${path}.code`, COGNITIVE_ERROR_CODES);
      expectString(issues, failure.message, `${path}.message`);
    });
  }
  finish('execution report', issues);
  return record as ExecutionReport;
}

export function validateKnowledgeOutput(value: unknown): KnowledgeOutput {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<KnowledgeOutput>;
  if (expectArray(issues, record.evidence, '$.evidence')) {
    record.evidence!.forEach((evidence, index) => {
      const path = `$.evidence[${index}]`;
      if (!expectRecord(issues, evidence, path)) return;
      expectString(issues, evidence.evidence_id, `${path}.evidence_id`, { pattern: /^evd_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/ });
      expectString(issues, evidence.statement, `${path}.statement`);
      expectIsoTimestamp(issues, evidence.observed_at, `${path}.observed_at`);
      validateConfidence(issues, evidence.confidence, `${path}.confidence`);
      expectEnum(issues, evidence.freshness, `${path}.freshness`, ['current', 'stale', 'unknown'] as const);
      expectString(issues, evidence.retrieved_by, `${path}.retrieved_by`);
      if (expectRecord(issues, evidence.source, `${path}.source`)) {
        expectEnum(issues, evidence.source.kind, `${path}.source.kind`, ['mission', 'document', 'test', 'observation'] as const);
        expectString(issues, evidence.source.ref, `${path}.source.ref`);
      }
    });
  }
  if (expectArray(issues, record.gaps, '$.gaps')) {
    record.gaps!.forEach((gap, index) => {
      const path = `$.gaps[${index}]`;
      if (!expectRecord(issues, gap, path)) return;
      expectString(issues, gap.query_id, `${path}.query_id`);
      expectEnum(issues, gap.reason, `${path}.reason`, ['not_found', 'unavailable', 'insufficient_confidence'] as const);
      expectString(issues, gap.detail, `${path}.detail`);
    });
  }
  finish('knowledge output', issues);
  return record as KnowledgeOutput;
}

export function validatePerceptionOutput(value: unknown): PerceptionOutput {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<PerceptionOutput>;
  expectString(issues, record.intent, '$.intent');
  validateStringArray(issues, record.expected_outcomes, '$.expected_outcomes');
  if (expectArray(issues, record.entities, '$.entities')) {
    record.entities!.forEach((entity, index) => {
      const path = `$.entities[${index}]`;
      if (!expectRecord(issues, entity, path)) return;
      expectString(issues, entity.entity_id, `${path}.entity_id`);
      expectString(issues, entity.label, `${path}.label`);
      expectString(issues, entity.kind, `${path}.kind`);
    });
  }
  if (expectArray(issues, record.signals, '$.signals')) {
    record.signals!.forEach((signal, index) => {
      const path = `$.signals[${index}]`;
      if (!expectRecord(issues, signal, path)) return;
      expectString(issues, signal.signal_id, `${path}.signal_id`);
      expectString(issues, signal.kind, `${path}.kind`);
      expectString(issues, signal.description, `${path}.description`);
      expectEnum(issues, signal.severity, `${path}.severity`, COGNITIVE_SEVERITIES);
    });
  }
  if (expectArray(issues, record.facts, '$.facts')) {
    record.facts!.forEach((fact, index) => {
      const path = `$.facts[${index}]`;
      if (!expectRecord(issues, fact, path)) return;
      expectString(issues, fact.fact_id, `${path}.fact_id`);
      expectString(issues, fact.statement, `${path}.statement`);
      expectEnum(issues, fact.source, `${path}.source`, ['mission', 'context', 'evidence'] as const);
      validateConfidence(issues, fact.confidence, `${path}.confidence`);
    });
  }
  if (expectArray(issues, record.ambiguities, '$.ambiguities')) {
    record.ambiguities!.forEach((ambiguity, index) => {
      const path = `$.ambiguities[${index}]`;
      if (!expectRecord(issues, ambiguity, path)) return;
      expectString(issues, ambiguity.ambiguity_id, `${path}.ambiguity_id`);
      expectString(issues, ambiguity.description, `${path}.description`);
      expectEnum(issues, ambiguity.severity, `${path}.severity`, COGNITIVE_SEVERITIES);
      validateStringArray(issues, ambiguity.resolvable_with, `${path}.resolvable_with`);
    });
  }
  finish('perception output', issues);
  return record as PerceptionOutput;
}

export function validateContextOutput(value: unknown): ContextOutput {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<ContextOutput>;
  if (expectRecord(issues, record.mission_context, '$.mission_context')) {
    const mission = record.mission_context as ContextOutput['mission_context'];
    expectString(issues, mission.objective, '$.mission_context.objective');
    validateStringArray(issues, mission.constraints, '$.mission_context.constraints');
    validateStringArray(issues, mission.criteria, '$.mission_context.criteria');
  }
  if (expectRecord(issues, record.organization_context, '$.organization_context')) {
    const organization = record.organization_context as ContextOutput['organization_context'];
    expectString(issues, organization.brain_id, '$.organization_context.brain_id');
    expectString(issues, organization.domain, '$.organization_context.domain');
    if (organization.parent_brain_id !== null) expectString(issues, organization.parent_brain_id, '$.organization_context.parent_brain_id');
  }
  if (expectRecord(issues, record.ownership_context, '$.ownership_context')) {
    const ownership = record.ownership_context as OwnershipContext;
    validateStringArray(issues, ownership.domains, '$.ownership_context.domains');
    validateStringArray(issues, ownership.department_ids, '$.ownership_context.department_ids');
    validateStringArray(issues, ownership.unit_ids, '$.ownership_context.unit_ids');
    validateStringArray(issues, ownership.team_ids, '$.ownership_context.team_ids');
  }
  if (expectRecord(issues, record.execution_context, '$.execution_context')) {
    const execution = record.execution_context as ContextOutput['execution_context'];
    expectNonNegativeNumber(issues, execution.budget_units, '$.execution_context.budget_units');
    expectNonNegativeNumber(issues, execution.max_retries, '$.execution_context.max_retries');
    validateStringArray(issues, execution.allowed_domains, '$.execution_context.allowed_domains');
  }
  validateStringArray(issues, record.boundaries, '$.boundaries');
  if (expectRecord(issues, record.provenance, '$.provenance')) validateProvenance(issues, record.provenance, '$.provenance');
  finish('context output', issues);
  return record as ContextOutput;
}

export function validateSemanticOutput(value: unknown): SemanticOutput {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<SemanticOutput>;
  if (expectArray(issues, record.concepts, '$.concepts')) {
    record.concepts!.forEach((concept, index) => {
      const path = `$.concepts[${index}]`;
      if (!expectRecord(issues, concept, path)) return;
      expectString(issues, concept.concept_id, `${path}.concept_id`);
      expectString(issues, concept.label, `${path}.label`);
      expectEnum(issues, concept.kind, `${path}.kind`, ['entity', 'constraint', 'outcome', 'term'] as const);
      expectString(issues, concept.normalized, `${path}.normalized`);
    });
  }
  if (expectArray(issues, record.relations, '$.relations')) {
    record.relations!.forEach((relation, index) => {
      const path = `$.relations[${index}]`;
      if (!expectRecord(issues, relation, path)) return;
      expectString(issues, relation.from, `${path}.from`);
      expectString(issues, relation.to, `${path}.to`);
      expectEnum(issues, relation.relation, `${path}.relation`, ['same_as', 'part_of', 'conflicts_with', 'depends_on'] as const);
    });
  }
  if (expectRecord(issues, record.terminology, '$.terminology')) {
    for (const [key, entry] of Object.entries(record.terminology)) expectString(issues, entry, `$.terminology.${key}`);
  }
  if (expectArray(issues, record.conflicts, '$.conflicts')) {
    record.conflicts!.forEach((conflict, index) => {
      const path = `$.conflicts[${index}]`;
      if (!expectRecord(issues, conflict, path)) return;
      expectString(issues, conflict.conflict_id, `${path}.conflict_id`);
      validateStringArray(issues, conflict.terms, `${path}.terms`);
      expectString(issues, conflict.description, `${path}.description`);
      expectEnum(issues, conflict.severity, `${path}.severity`, COGNITIVE_SEVERITIES);
    });
  }
  finish('semantic output', issues);
  return record as SemanticOutput;
}

export function validateHypothesisOutput(value: unknown): HypothesisOutput {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<HypothesisOutput>;
  if (expectArray(issues, record.hypotheses, '$.hypotheses')) {
    record.hypotheses!.forEach((hypothesis, index) => {
      const path = `$.hypotheses[${index}]`;
      if (!expectRecord(issues, hypothesis, path)) return;
      expectString(issues, hypothesis.hypothesis_id, `${path}.hypothesis_id`);
      expectString(issues, hypothesis.statement, `${path}.statement`);
      validateStringArray(issues, hypothesis.assumptions, `${path}.assumptions`);
      validateStringArray(issues, hypothesis.supporting_evidence, `${path}.supporting_evidence`);
      validateStringArray(issues, hypothesis.contradicting_evidence, `${path}.contradicting_evidence`);
      validateConfidence(issues, hypothesis.uncertainty, `${path}.uncertainty`);
    });
  }
  finish('hypothesis output', issues);
  return record as HypothesisOutput;
}

export function validateDecisionOutput(value: unknown): DecisionOutput {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<DecisionOutput>;
  try {
    validateBrainDecision(record.decision);
  } catch (error) {
    const detail = (error as { issues?: { path: string; message: string }[] }).issues?.[0];
    issues.push({ path: '$.decision', message: detail ? `${detail.path}: ${detail.message}` : 'brain decision is invalid' });
  }
  expectString(issues, record.selected_plan_id, '$.selected_plan_id');
  validateStringArray(issues, record.rejected_plan_ids, '$.rejected_plan_ids');
  expectString(issues, record.action, '$.action');
  if (expectArray(issues, record.criteria, '$.criteria')) {
    record.criteria!.forEach((criterion, index) => {
      const path = `$.criteria[${index}]`;
      if (!expectRecord(issues, criterion, path)) return;
      expectString(issues, criterion.criterion, `${path}.criterion`);
      validateConfidence(issues, criterion.score, `${path}.score`);
    });
  }
  finish('decision output', issues);
  return record as DecisionOutput;
}

export function validateMemoryOutput(value: unknown): MemoryOutput {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<MemoryOutput>;
  if (expectArray(issues, record.notes, '$.notes')) {
    record.notes!.forEach((note, index) => {
      const path = `$.notes[${index}]`;
      if (!expectRecord(issues, note, path)) return;
      expectString(issues, note.key, `${path}.key`);
      expectString(issues, note.summary, `${path}.summary`);
    });
  }
  validateStringArray(issues, record.unresolved, '$.unresolved');
  finish('memory output', issues);
  return record as MemoryOutput;
}

export function validateEvaluationInput(value: unknown): EvaluationInput {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Record<string, unknown>;
  expectRecord(issues, record.mission, '$.mission');
  expectRecord(issues, record.context, '$.context');
  expectRecord(issues, record.hypothesis, '$.hypothesis');
  validateStringArray(issues, record.criteria, '$.criteria');
  try {
    validatePlan(record.plan);
  } catch {
    issues.push({ path: '$.plan', message: 'must be a valid plan' });
  }
  try {
    validateExecutionReport(record.execution);
  } catch {
    issues.push({ path: '$.execution', message: 'must be a valid execution report' });
  }
  finish('evaluation input', issues);
  return record as unknown as EvaluationInput;
}

export function validateEngineOutput(engineId: CognitiveEngineId, value: unknown): unknown {
  switch (engineId) {
    case 'perception':
      return validatePerceptionOutput(value);
    case 'context':
      return validateContextOutput(value);
    case 'semantic':
      return validateSemanticOutput(value);
    case 'knowledge':
      return validateKnowledgeOutput(value);
    case 'hypothesis':
      return validateHypothesisOutput(value);
    case 'planning':
      return validatePlan((value as { plan?: unknown } | null)?.plan);
    case 'critic':
      return validateCritiqueOutput(value);
    case 'decision':
      return validateDecisionOutput(value);
    case 'executive':
      return validateExecutionReport((value as { report?: unknown } | null)?.report);
    case 'memory':
      return validateMemoryOutput(value);
  }
}

/** Input boundary check. The runtime builds these, so this guards adapters and external callers. */
export function validateEngineInput(engineId: CognitiveEngineId, value: unknown): unknown {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Record<string, unknown>;
  type Kind = 'record' | 'string' | 'array' | 'nullable_record';
  const specs: Record<CognitiveEngineId, Record<string, Kind>> = {
    perception: { mission: 'record', brain: 'record', constraints: 'array' },
    context: { mission: 'record', brain: 'record', ownership: 'nullable_record', perception: 'nullable_record', memory_refs: 'array' },
    semantic: { mission: 'record', perception: 'record', context: 'record' },
    knowledge: { queries: 'array', available: 'array', context: 'record' },
    hypothesis: { mission: 'record', context: 'record', semantic: 'record', facts: 'array', evidence: 'array', gaps: 'array' },
    planning: { mission: 'record', context: 'record', semantic: 'record', hypothesis: 'record', evidence: 'array' },
    critic: { mission: 'record', context: 'record', plan: 'record', hypothesis: 'record', evidence: 'array', semantic: 'record' },
    decision: { mission: 'record', context: 'record', plan: 'record', critique: 'record', hypothesis: 'record', evidence: 'array', options: 'array' },
    executive: { mission: 'record', context: 'record', plan: 'record', decision_id: 'string', approved_step_ids: 'array' },
    memory: { operation: 'string', mission_id: 'string', brain_id: 'string', keys: 'array', entries: 'array', limits: 'record' },
  };
  for (const [field, kind] of Object.entries(specs[engineId])) {
    const child = record[field];
    if (kind === 'record') expectRecord(issues, child, `$.${field}`);
    else if (kind === 'string') expectString(issues, child, `$.${field}`);
    else if (kind === 'array') expectArray(issues, child, `$.${field}`);
    else if (child !== null) expectRecord(issues, child, `$.${field}`);
  }
  if (engineId === 'planning') {
    if (record.previous_plan !== null) {
      try {
        validatePlan(record.previous_plan);
      } catch {
        issues.push({ path: '$.previous_plan', message: 'must be a valid plan or null' });
      }
    }
    if (record.critique !== null) {
      try {
        validateCritiqueOutput(record.critique);
      } catch {
        issues.push({ path: '$.critique', message: 'must be a valid critique or null' });
      }
    }
    if (record.evaluation !== null) {
      try {
        validateEvaluationOutput(record.evaluation);
      } catch {
        issues.push({ path: '$.evaluation', message: 'must be a valid evaluation or null' });
      }
    }
  }
  if (engineId === 'critic' || engineId === 'decision' || engineId === 'executive') {
    try {
      validatePlan(record.plan);
    } catch {
      issues.push({ path: '$.plan', message: 'must be a valid plan' });
    }
  }
  if (engineId === 'knowledge') {
    (record.queries as unknown[]).forEach((query, index) => {
      const path = `$.queries[${index}]`;
      if (!expectRecord(issues, query, path)) return;
      expectString(issues, query.query_id, `${path}.query_id`);
      expectString(issues, query.text, `${path}.text`);
      check(issues, typeof query.required === 'boolean', `${path}.required`, 'must be a boolean');
    });
    (record.available as unknown[]).forEach((evidence, index) => {
      if (expectRecord(issues, evidence, `$.available[${index}]`)) {
        expectString(issues, evidence.evidence_id, `$.available[${index}].evidence_id`);
      }
    });
  }
  if (engineId === 'memory') {
    expectEnum(issues, record.operation, '$.operation', ['recall'] as const);
    validateStringArray(issues, record.keys, '$.keys');
    if (expectArray(issues, record.entries, '$.entries')) {
      (record.entries as unknown[]).forEach((entry, index) => {
        if (!expectRecord(issues, entry, `$.entries[${index}]`)) return;
        const recordEntry = entry as Record<string, unknown>;
        expectString(issues, recordEntry.mission_id, `$.entries[${index}].mission_id`);
        expectString(issues, recordEntry.brain_id, `$.entries[${index}].brain_id`);
        expectString(issues, recordEntry.key, `$.entries[${index}].key`);
      });
    }
    if (expectRecord(issues, record.limits, '$.limits')) {
      const limits = record.limits as Record<string, unknown>;
      check(issues, typeof limits.max_notes === 'number', '$.limits.max_notes', 'must be a number');
    }
  }
  finish(`${engineId} input`, issues);
  return value;
}

/** Rarely used guard so engine ids stay exhaustive when a new id is added. */
export const COGNITIVE_DECISION_TYPES = BRAIN_DECISION_TYPES;
