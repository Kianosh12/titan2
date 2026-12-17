/**
 * Cognitive Runtime orchestrator (M2.2).
 *
 * It executes the ten-stage cycle, validates every transition, enforces the
 * authority gate before execution, keeps plans and evaluations across
 * replanning, and produces a redacted trace. All side dependencies (engines,
 * authority state, clock, memory) are injected; nothing here is host specific
 * and no stage is skipped silently.
 */
import type { BrainContractV2 } from '../contracts/local-brain.js';
import { validateBrainContractV2 } from '../contracts/local-brain.js';
import type { MissionDefinition } from '../contracts/mission.js';
import { validateMissionDefinition } from '../contracts/mission.js';
import type { BrainOwnership } from '../contracts/ownership.js';
import { validateBrainOwnership } from '../contracts/ownership.js';
import type { Provenance } from '../contracts/common.js';
import type { AuthorityDecisionRecord } from '../authority/enforcer.js';
import type {
  AvailableEvidence,
  CognitiveEngineId,
  CognitiveError,
  CognitiveStage,
  ContextOutput,
  ContextInput,
  CritiqueOutput,
  DecisionInput,
  DecisionOption,
  DecisionOutput,
  EngineRequest,
  EngineResult,
  EngineResultOk,
  EvaluationInput,
  EvaluationOutput,
  ExecutiveInput,
  ExecutionReport,
  HypothesisInput,
  HypothesisOutput,
  KnowledgeInput,
  KnowledgeOutput,
  KnowledgeQuery,
  MemoryEntry,
  MemoryInput,
  MemoryOutput,
  MemoryRecallNote,
  PerceptionInput,
  PerceptionOutput,
  Plan,
  PlanningInput,
  SemanticInput,
  SemanticOutput,
} from './contracts.js';
import {
  COGNITIVE_STAGES,
  COGNITIVE_STAGE_ENGINES,
  cognitiveError,
  validateCritiqueOutput,
  validateDecisionOutput,
  validateEngineInput,
  validateEngineRequest,
  validateEngineResult,
  validateEngineOutput,
  validateEvaluationOutput,
  validateEvaluationInput,
  validateExecutionReport,
  validateKnowledgeOutput,
  validatePlan,
} from './contracts.js';
import type { CognitiveEngineRegistry } from './registry.js';
import { CognitiveRuntimeError, asCognitiveError } from './errors.js';
import type { CycleNode, CycleState, CycleStatus, StageRunSummary } from './cycle.js';
import {
  applyCycleTransition,
  assertStagesCovered,
  createCycleState,
  isTerminalNode,
} from './cycle.js';
import type { CycleTrace, CycleTraceEntry } from './trace.js';
import { assembleTrace, buildTraceEntry, summarizeForTrace, validateCycleTrace } from './trace.js';
import type { CognitiveAuthorityConfig } from './authority-gate.js';
import { checkPlanOwnership, evaluateDecisionAuthority } from './authority-gate.js';
import type { CognitiveMemoryStore, CognitiveMemoryScope } from './memory.js';
import { CognitiveMemoryGateway, createMemoryEntry, InMemoryCognitiveMemory } from './memory.js';
import type { MemoryReference } from './memory.js';

export const CHECKPOINT_VERSION = '1.0.0' as const;

export const DEFAULT_COGNITIVE_POLICY = {
  max_attempts_per_stage: 2,
  max_revisions: 2,
  budget_units: 100,
} as const;

export interface CognitivePolicy {
  max_attempts_per_stage: number;
  max_revisions: number;
  budget_units: number;
}

export interface CycleControlToken {
  cancelled?: boolean;
  pause_requested?: boolean;
}

export interface CycleClock {
  now(): string;
}

export interface CognitiveRuntimeDependencies {
  engines: CognitiveEngineRegistry;
  authority: CognitiveAuthorityConfig;
  memory?: CognitiveMemoryStore;
  clock?: CycleClock;
  /**
   * Set by a host that provides model inference itself (the Worker's planner
   * model). Off by default: a core-only host stays deterministic and refuses
   * model-backed engines.
   */
  allow_model_inference?: boolean;
}

export interface CognitiveCycleRequest {
  mission: MissionDefinition;
  brain: BrainContractV2;
  ownership: BrainOwnership | null;
  evidence: AvailableEvidence[];
  knowledge_queries: KnowledgeQuery[];
  decision_options: DecisionOption[];
  policy?: Partial<CognitivePolicy>;
  /** Scoped memory references resolved through the gateway before the cycle runs. */
  memory_refs?: MemoryReference[];
  cycle_seed?: string;
  control?: CycleControlToken;
  /** Declarative checkpoint: pause when this stage is about to run. */
  pause_before_stage?: CognitiveStage | null;
}

export interface CycleWorkingState {
  perception: PerceptionOutput | null;
  context: ContextOutput | null;
  semantic: SemanticOutput | null;
  knowledge: KnowledgeOutput | null;
  hypothesis: HypothesisOutput | null;
  plan: Plan | null;
  critique: CritiqueOutput | null;
  decision_output: DecisionOutput | null;
  authority: { allowed: boolean; reasons: string[]; decision_id: string | null; record: AuthorityDecisionRecord | null } | null;
  execution: ExecutionReport | null;
  evaluation: EvaluationOutput | null;
  revision_reason: string | null;
  /** Caller-supplied references resolved through the memory gateway at cycle entry. */
  memory_refs: MemoryEntry[];
  /** What the memory reasoning engine recalled from those entries. */
  memory_notes: MemoryRecallNote[];
}

export interface CognitiveCycleCheckpoint {
  checkpoint_version: string;
  cycle_id: string;
  mission_id: string;
  brain_id: string;
  brain_type: string;
  deterministic_key: string;
  mission: MissionDefinition;
  brain: BrainContractV2;
  ownership: BrainOwnership | null;
  evidence: AvailableEvidence[];
  knowledge_queries: KnowledgeQuery[];
  decision_options: DecisionOption[];
  policy: CognitivePolicy;
  stage: CognitiveStage;
  /** `paused` can resume; terminal statuses are recorded, never resumed. */
  status: CycleStatus;
  order: number;
  revisions: number;
  plans: Plan[];
  evaluations: EvaluationOutput[];
  stage_runs: StageRunSummary[];
  transitions: CycleState['transitions'];
  trace_entries: CycleTraceEntry[];
  trace_order: number;
  working: CycleWorkingState;
  memory: { working: MemoryEntry[]; durable: MemoryEntry[] };
}

export interface CognitiveCycleResult {
  cycle_id: string;
  status: CycleStatus;
  state: CycleState;
  trace: CycleTrace;
  plan: Plan | null;
  plans: Plan[];
  evaluation: EvaluationOutput | null;
  execution: ExecutionReport | null;
  authority: CycleWorkingState['authority'];
  memory: { working: MemoryEntry[]; durable: MemoryEntry[] };
  checkpoint: CognitiveCycleCheckpoint | null;
  error: CognitiveError | null;
  deterministic_key: string;
}

interface CycleExecution {
  state: CycleState;
  mission: MissionDefinition;
  brain: BrainContractV2;
  ownership: BrainOwnership | null;
  evidence: AvailableEvidence[];
  queries: KnowledgeQuery[];
  options: DecisionOption[];
  policy: CognitivePolicy;
  working: CycleWorkingState;
  plans: Plan[];
  evaluations: EvaluationOutput[];
  traceEntries: CycleTraceEntry[];
  traceOrder: number;
  control: CycleControlToken;
  pauseBefore: CognitiveStage | null;
  memory: CognitiveMemoryGateway;
  scope: CognitiveMemoryScope;
  deterministicKey: string;
}

type InvokeResult<O> = { ok: true; result: EngineResultOk<O> } | { ok: false; error: CognitiveError };

const EMPTY_WORKING = (): CycleWorkingState => ({
  perception: null,
  context: null,
  semantic: null,
  knowledge: null,
  hypothesis: null,
  plan: null,
  critique: null,
  decision_output: null,
  authority: null,
  execution: null,
  evaluation: null,
  revision_reason: null,
  memory_refs: [],
  memory_notes: [],
});

function slug(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'cycle';
}

export function makeCycleId(missionId: string, brainId: string, seed: string): string {
  const raw = `cyc_${slug(missionId)}_${slug(brainId)}_${slug(seed)}`;
  return raw.slice(0, 128);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export class CognitiveRuntime {
  readonly #deps: CognitiveRuntimeDependencies;

  constructor(deps: CognitiveRuntimeDependencies) {
    this.#deps = deps;
  }

  #clock(): CycleClock {
    return this.#deps.clock ?? { now: () => new Date().toISOString() };
  }

  #gateway(scope: CognitiveMemoryScope): CognitiveMemoryGateway {
    if (!this.#deps.memory) this.#deps.memory = new InMemoryCognitiveMemory();
    return new CognitiveMemoryGateway(this.#deps.memory, scope);
  }

  async runCycle(request: CognitiveCycleRequest): Promise<CognitiveCycleResult> {
    const mission = validateMissionDefinition(request.mission);
    const brain = validateBrainContractV2(request.brain);
    if (request.ownership) validateBrainOwnership(request.ownership);
    const policy: CognitivePolicy = { ...DEFAULT_COGNITIVE_POLICY, ...(request.policy ?? {}) };
    if (policy.max_attempts_per_stage < 1) {
      throw new CognitiveRuntimeError(cognitiveError('invalid_input', 'max_attempts_per_stage must be at least 1'));
    }
    const seed = request.cycle_seed ?? 'default';
    const deterministicKey = `${String(mission.mission_id)}:${String(brain.brain_id)}:${seed}`;
    const cycleId = makeCycleId(String(mission.mission_id), String(brain.brain_id), seed);
    const state = createCycleState({
      cycle_id: cycleId,
      mission_id: String(mission.mission_id),
      brain_id: String(brain.brain_id),
      brain_type: brain.type,
    });
    const execution: CycleExecution = {
      state,
      mission,
      brain,
      ownership: request.ownership ?? null,
      evidence: clone(request.evidence ?? []),
      queries: clone(request.knowledge_queries ?? []),
      options: clone(request.decision_options ?? []),
      policy,
      working: EMPTY_WORKING(),
      plans: [],
      evaluations: [],
      traceEntries: [],
      traceOrder: 0,
      control: request.control ?? {},
      pauseBefore: request.pause_before_stage ?? null,
      memory: this.#gateway({ mission_id: String(mission.mission_id), brain_id: String(brain.brain_id) }),
      scope: { mission_id: String(mission.mission_id), brain_id: String(brain.brain_id) },
      deterministicKey,
    };
    if (request.memory_refs !== undefined && request.memory_refs.length > 0) {
      const resolved = execution.memory.resolveRefs(request.memory_refs);
      if (resolved.issues.length > 0) {
        throw new CognitiveRuntimeError(
          cognitiveError('memory_reference_invalid', resolved.issues.join('; ')),
        );
      }
      for (const entry of resolved.entries) {
        if (entry.provenance === undefined) {
          throw new CognitiveRuntimeError(
            cognitiveError('memory_reference_invalid', `memory reference ${entry.key} has no provenance`),
          );
        }
      }
      execution.working.memory_refs = clone(resolved.entries);
    }
    return this.#drive(execution);
  }

  async resumeCycle(
    checkpoint: CognitiveCycleCheckpoint,
    options: { control?: CycleControlToken } = {},
  ): Promise<CognitiveCycleResult> {
    const restored = this.#restore(checkpoint);
    restored.control = options.control ?? {};
    restored.pauseBefore = null;
    return this.#drive(restored);
  }

  #restore(checkpoint: CognitiveCycleCheckpoint): CycleExecution {
    if (checkpoint.checkpoint_version !== CHECKPOINT_VERSION) {
      throw new CognitiveRuntimeError(
        cognitiveError('resume_invalid', `checkpoint version ${String(checkpoint.checkpoint_version)} cannot be resumed`),
      );
    }
    if (checkpoint.status !== 'paused' || !(COGNITIVE_STAGES as readonly string[]).includes(checkpoint.stage)) {
      throw new CognitiveRuntimeError(cognitiveError('resume_invalid', 'only a paused cycle at a valid stage can resume'));
    }
    const mission = validateMissionDefinition(checkpoint.mission);
    const brain = validateBrainContractV2(checkpoint.brain);
    if (checkpoint.ownership) validateBrainOwnership(checkpoint.ownership);
    const state: CycleState = {
      cycle_id: checkpoint.cycle_id,
      mission_id: checkpoint.mission_id,
      brain_id: checkpoint.brain_id,
      brain_type: checkpoint.brain_type,
      stage: checkpoint.stage,
      status: 'running',
      order: checkpoint.order,
      revisions: checkpoint.revisions,
      plan_history: clone(checkpoint.plans),
      evaluation_history: clone(checkpoint.evaluations),
      stage_runs: clone(checkpoint.stage_runs),
      transitions: clone(checkpoint.transitions),
    };
    return {
      state,
      mission,
      brain,
      ownership: checkpoint.ownership,
      evidence: clone(checkpoint.evidence),
      queries: clone(checkpoint.knowledge_queries),
      options: clone(checkpoint.decision_options),
      policy: checkpoint.policy,
      working: {
        ...clone(checkpoint.working),
        memory_refs: clone(checkpoint.working.memory_refs ?? []),
        memory_notes: clone(checkpoint.working.memory_notes ?? []),
      },
      plans: clone(checkpoint.plans),
      evaluations: clone(checkpoint.evaluations),
      traceEntries: clone(checkpoint.trace_entries),
      traceOrder: checkpoint.trace_order,
      control: {},
      pauseBefore: null,
      memory: this.#gateway({ mission_id: checkpoint.mission_id, brain_id: checkpoint.brain_id }),
      scope: { mission_id: checkpoint.mission_id, brain_id: checkpoint.brain_id },
      deterministicKey: checkpoint.deterministic_key,
    };
  }

  async #drive(execution: CycleExecution): Promise<CognitiveCycleResult> {
    for (;;) {
      if (execution.control.cancelled) return this.#settle(execution, 'cancelled', cognitiveError('cancelled', 'cycle cancelled by caller'));
      if (isTerminalNode(execution.state.stage)) return this.#settle(execution, execution.state.status as CycleStatus, null);
      const stage = execution.state.stage as CognitiveStage;
      if (execution.control.pause_requested || execution.pauseBefore === stage) {
        execution.state = { ...execution.state, status: 'paused' };
        return this.#paused(execution);
      }
      const outcome = await this.#runStage(execution, stage);
      if (!outcome.ok) {
        if (execution.control.cancelled) {
          return this.#settle(execution, 'cancelled', cognitiveError('cancelled', 'cycle cancelled by caller'));
        }
        return this.#settle(execution, 'failed', outcome.error);
      }
      const next = this.#nextStage(execution, stage);
      if (!next) {
        return this.#settle(execution, 'failed', cognitiveError('transition_invalid', `no valid transition from ${stage}`));
      }
      execution.state = applyCycleTransition(execution.state, next, {
        reason: this.#transitionReason(execution, stage, next),
        at: this.#clock().now(),
      });
    }
  }

  #transitionReason(execution: CycleExecution, from: CognitiveStage, to: CycleNode): string {
    if (from === 'evidence_critique') {
      return execution.working.critique?.verdict === 'reject' ? 'critique rejected the plan; revise it' : 'critique accepted the plan';
    }
    if (from === 'evaluation') return execution.working.evaluation?.verdict === 'fail' ? 'evaluation failed; replan' : 'evaluation passed';
    if (from === 'decision') return to === 'planning' ? 'decision rejected every option' : 'decision authorized execution';
    return `${from} completed`;
  }

  #nextStage(execution: CycleExecution, stage: CognitiveStage): CycleNode | null {
    switch (stage) {
      case 'context':
        return 'intent_outcome';
      case 'intent_outcome':
        return 'constraints_unknowns';
      case 'constraints_unknowns':
        return 'hypotheses';
      case 'hypotheses':
        return 'planning';
      case 'planning':
        return 'evidence_critique';
      case 'evidence_critique':
        return execution.working.critique?.verdict === 'reject' ? 'planning' : 'decision';
      case 'decision':
        return 'execution';
      case 'execution':
        return 'evaluation';
      case 'evaluation':
        return execution.working.evaluation?.verdict === 'pass' ? 'completed' : 'replanning';
      case 'replanning':
        return 'evidence_critique';
    }
  }

  async #runStage(execution: CycleExecution, stage: CognitiveStage): Promise<{ ok: true } | { ok: false; error: CognitiveError }> {
    let lastError: CognitiveError = cognitiveError('attempts_exhausted', `stage ${stage} produced no attempt`);
    for (let attempt = 1; attempt <= execution.policy.max_attempts_per_stage; attempt += 1) {
      if (execution.control.cancelled) return { ok: false, error: cognitiveError('cancelled', 'cycle cancelled by caller') };
      let outcome: { ok: true } | { ok: false; error: CognitiveError };
      try {
        outcome = await this.#runStageOnce(execution, stage, attempt);
      } catch (error) {
        outcome = { ok: false, error: asCognitiveError(error, 'invalid_input') };
      }
      if (outcome.ok) {
        this.#recordStageRun(execution, stage, 'succeeded', attempt, null);
        return { ok: true };
      }
      lastError = outcome.error;
      if (execution.control.cancelled) return { ok: false, error: cognitiveError('cancelled', 'cycle cancelled by caller') };
      if (!outcome.error.retryable || attempt === execution.policy.max_attempts_per_stage) break;
    }
    this.#recordStageRun(execution, stage, 'failed', execution.policy.max_attempts_per_stage, lastError);
    return { ok: false, error: lastError };
  }

  async #runStageOnce(
    execution: CycleExecution,
    stage: CognitiveStage,
    attempt: number,
  ): Promise<{ ok: true } | { ok: false; error: CognitiveError }> {
    switch (stage) {
      case 'context': {
        const recall = await this.#recallMemory(execution, stage, attempt);
        if (!recall.ok) return recall;
        const input: ContextInput = {
          mission: execution.mission,
          brain: this.#brainSummary(execution.brain),
          ownership: this.#ownershipContext(execution.ownership),
          memory_refs: [
            ...new Set([
              ...execution.memory.list('working').map((entry) => entry.key),
              ...execution.working.memory_notes.map((note) => note.key),
            ]),
          ],
          perception: null,
        };
        const result = await this.#invoke<ContextInput, ContextOutput>(execution, stage, 'context', input, attempt);
        if (!result.ok) return result;
        execution.working.context = result.result.output;
        this.#writeWorking(execution, stage, summarizeForTrace(result.result.output));
        return { ok: true };
      }
      case 'intent_outcome': {
        const input: PerceptionInput = {
          mission: execution.mission,
          brain: { brain_id: String(execution.brain.brain_id), type: execution.brain.type, domain: execution.brain.domain },
          constraints: [...execution.mission.constraints],
        };
        const result = await this.#invoke<PerceptionInput, PerceptionOutput>(execution, stage, 'perception', input, attempt);
        if (!result.ok) return result;
        execution.working.perception = result.result.output;
        this.#writeWorking(execution, stage, result.result.output.intent);
        return { ok: true };
      }
      case 'constraints_unknowns': {
        this.#requireWorking(execution, ['context', 'perception']);
        const input: SemanticInput = {
          mission: execution.mission,
          perception: execution.working.perception!,
          context: execution.working.context!,
        };
        const result = await this.#invoke<SemanticInput, SemanticOutput>(execution, stage, 'semantic', input, attempt);
        if (!result.ok) return result;
        execution.working.semantic = result.result.output;
        this.#writeWorking(execution, stage, `${result.result.output.concepts.length} concepts`);
        return { ok: true };
      }
      case 'hypotheses': {
        this.#requireWorking(execution, ['context', 'perception', 'semantic']);
        const knowledgeInput: KnowledgeInput = {
          queries: execution.queries,
          available: execution.evidence,
          context: execution.working.context!,
        };
        const knowledge = await this.#invoke<KnowledgeInput, KnowledgeOutput>(
          execution, stage, 'knowledge', knowledgeInput, attempt,
          { validate: validateKnowledgeOutput },
        );
        if (!knowledge.ok) return knowledge;
        const fabricated = this.#fabricatedEvidence(execution, knowledge.result.output);
        if (fabricated) {
          this.#traceFailure(execution, stage, 'knowledge', attempt, knowledgeInput, fabricated);
          return { ok: false, error: fabricated };
        }
        execution.working.knowledge = knowledge.result.output;
        const input: HypothesisInput = {
          mission: execution.mission,
          context: execution.working.context!,
          semantic: execution.working.semantic!,
          facts: execution.working.perception!.facts,
          evidence: knowledge.result.output.evidence,
          gaps: knowledge.result.output.gaps,
        };
        const result = await this.#invoke<HypothesisInput, HypothesisOutput>(execution, stage, 'hypothesis', input, attempt);
        if (!result.ok) return result;
        execution.working.hypothesis = result.result.output;
        this.#writeWorking(execution, stage, `${result.result.output.hypotheses.length} hypotheses`);
        return { ok: true };
      }
      case 'planning':
      case 'replanning':
        return this.#runPlanning(execution, stage, attempt);
      case 'evidence_critique': {
        this.#requireWorking(execution, ['context', 'plan', 'hypothesis', 'semantic', 'knowledge']);
        const input = {
          mission: execution.mission,
          context: execution.working.context!,
          plan: execution.working.plan!,
          hypothesis: execution.working.hypothesis!,
          evidence: execution.working.knowledge!.evidence,
          semantic: execution.working.semantic!,
        };
        const result = await this.#invoke<typeof input, CritiqueOutput>(
          execution, stage, 'critic', input, attempt,
          { validate: validateCritiqueOutput },
        );
        if (!result.ok) return result;
        execution.working.critique = result.result.output;
        if (result.result.output.verdict === 'reject') {
          execution.working.revision_reason = result.result.output.findings
            .map((finding) => `${finding.code}: ${finding.message}`)
            .join('; ');
        }
        this.#writeWorking(execution, stage, result.result.output.verdict);
        return { ok: true };
      }
      case 'decision':
        return this.#runDecision(execution, stage, attempt);
      case 'execution': {
        this.#requireWorking(execution, ['context', 'plan', 'decision_output']);
        const plan = execution.working.plan!;
        const input: ExecutiveInput = {
          mission: execution.mission,
          context: execution.working.context!,
          plan,
          decision_id: String(execution.working.decision_output!.decision.decision_id),
          approved_step_ids: plan.steps.map((step) => step.step_id),
          execution_boundary: {
            allowed_domains: this.#ownershipContext(execution.ownership)?.domains ?? [],
            side_effects: 'none',
          },
        };
        const result = await this.#invoke<ExecutiveInput, { report: ExecutionReport }>(
          execution, stage, 'executive', input, attempt,
          { validate: (output) => validateExecutionReport((output as { report?: unknown }).report) },
        );
        if (!result.ok) return result;
        const violation = this.#executionBoundaryViolation(plan, result.result.output.report, execution.working.authority?.allowed === true);
        if (violation) {
          this.#traceFailure(execution, stage, 'executive', attempt, input, violation);
          return { ok: false, error: violation };
        }
        execution.working.execution = result.result.output.report;
        this.#writeWorking(execution, stage, result.result.output.report.outcome);
        return { ok: true };
      }
      case 'evaluation': {
        this.#requireWorking(execution, ['context', 'plan', 'hypothesis', 'execution']);
        const input: EvaluationInput = {
          mission: execution.mission,
          context: execution.working.context!,
          plan: execution.working.plan!,
          hypothesis: execution.working.hypothesis!,
          execution: execution.working.execution!,
          criteria: execution.working.context!.mission_context.criteria,
        };
        const result = await this.#invoke<EvaluationInput, EvaluationOutput>(
          execution, stage, 'critic', input, attempt,
          { validate: validateEvaluationOutput },
        );
        if (!result.ok) return result;
        const evaluation = result.result.output;
        execution.evaluations.push(evaluation);
        execution.working.evaluation = evaluation;
        execution.state = { ...execution.state, evaluation_history: [...execution.evaluations] };
        if (evaluation.verdict === 'fail' && execution.plans.filter((plan) => plan.version > 1).length >= execution.policy.max_revisions) {
          const error = cognitiveError(
            'revision_limit_exceeded',
            `evaluation failed and ${execution.policy.max_revisions} plan revisions are already spent`,
          );
          this.#traceFailure(execution, stage, 'critic', attempt, input, error);
          return { ok: false, error };
        }
        this.#writeDurable(execution, 'evaluation', `${planVersion(execution.working.plan)}:${evaluation.verdict}`);
        this.#writeWorking(execution, stage, evaluation.verdict);
        return { ok: true };
      }
    }
  }

  async #runPlanning(
    execution: CycleExecution,
    stage: CognitiveStage,
    attempt: number,
  ): Promise<{ ok: true } | { ok: false; error: CognitiveError }> {
    this.#requireWorking(execution, ['context', 'semantic', 'hypothesis', 'knowledge']);
    const previous = execution.working.plan;
    if (previous && previous.version > execution.policy.max_revisions) {
      const error = cognitiveError('revision_limit_exceeded', `plan version ${previous.version} exceeds the revision limit`);
      this.#traceFailure(execution, stage, 'planning', attempt, previous, error);
      return { ok: false, error };
    }
    const revisionReason =
      stage === 'replanning'
        ? execution.working.evaluation?.rationale ?? 'evaluation failed'
        : execution.working.revision_reason;
    const input: PlanningInput = {
      mission: execution.mission,
      context: execution.working.context!,
      semantic: execution.working.semantic!,
      hypothesis: execution.working.hypothesis!,
      evidence: execution.working.knowledge!.evidence,
      previous_plan: previous,
      critique: stage === 'replanning' ? null : execution.working.critique,
      evaluation: stage === 'replanning' ? execution.working.evaluation : null,
      revision_reason: revisionReason,
    };
    const result = await this.#invoke<PlanningInput, { plan: Plan }>(
      execution, stage, 'planning', input, attempt,
      { validate: (output) => validatePlan((output as { plan?: unknown }).plan) },
    );
    if (!result.ok) return result;
    const plan = result.result.output.plan;
    if (String(plan.mission_id) !== execution.state.mission_id || String(plan.brain_id) !== execution.state.brain_id) {
      const error = cognitiveError('plan_invalid', 'plan mission/brain does not match the running cycle');
      this.#traceFailure(execution, stage, 'planning', attempt, input, error);
      return { ok: false, error };
    }
    if (previous && plan.version <= previous.version) {
      const error = cognitiveError('plan_invalid', `revision must increase the plan version (${plan.version})`);
      this.#traceFailure(execution, stage, 'planning', attempt, input, error);
      return { ok: false, error };
    }
    const ownership = checkPlanOwnership(plan, execution.ownership, execution.brain.type);
    if (!ownership.ok) {
      this.#traceFailure(execution, stage, 'planning', attempt, plan, ownership.error!);
      return { ok: false, error: ownership.error! };
    }
    execution.working.plan = plan;
    const duplicate = execution.plans.some((entry) => entry.plan_id === plan.plan_id && entry.version === plan.version);
    if (!duplicate) execution.plans.push(plan);
    execution.working.critique = null;
    execution.working.evaluation = null;
    execution.state = {
      ...execution.state,
      plan_history: [...execution.plans],
      revisions: execution.plans.filter((entry) => entry.version > 1).length,
    };
    this.#writeWorking(execution, stage, `${plan.plan_id} v${plan.version}`);
    return { ok: true };
  }

  async #runDecision(
    execution: CycleExecution,
    stage: CognitiveStage,
    attempt: number,
  ): Promise<{ ok: true } | { ok: false; error: CognitiveError }> {
    this.#requireWorking(execution, ['context', 'plan', 'critique', 'hypothesis', 'knowledge']);
    const plan = execution.working.plan!;
    const critique = execution.working.critique!;
    if (critique.verdict !== 'accept') {
      return { ok: false, error: cognitiveError('critique_rejected', 'decision requested for a plan the critic rejected') };
    }
    const input: DecisionInput = {
      mission: execution.mission,
      context: execution.working.context!,
      plan,
      critique,
      hypothesis: execution.working.hypothesis!,
      evidence: execution.working.knowledge!.evidence,
      options: execution.options,
    };
    const result = await this.#invoke<DecisionInput, DecisionOutput>(
      execution, stage, 'decision', input, attempt,
      {
        validate: validateDecisionOutput,
        decisionRefs: (output) => {
          const decision = (output as DecisionOutput).decision;
          return decision ? [String(decision.decision_id)] : [];
        },
      },
    );
    if (!result.ok) return result;
    const output = result.result.output;

    // The decision must select the plan that was reviewed and approved. A
    // mismatched reference is rejected before it can become a checkpoint.
    if (output.selected_plan_id !== plan.plan_id) {
      const mismatch = cognitiveError(
        'decision_plan_mismatch',
        `decision selected plan ${output.selected_plan_id} but the approved plan is ${plan.plan_id}`,
      );
      this.#traceFailure(execution, stage, 'decision', attempt, input, mismatch);
      return { ok: false, error: mismatch };
    }

    execution.working.decision_output = output;

    const gate = evaluateDecisionAuthority(this.#deps.authority, {
      request_id: `req_${execution.state.cycle_id}_${plan.version}`,
      mission_id: execution.state.mission_id,
      decision: output.decision,
      ownership: execution.ownership,
      now: this.#clock().now(),
    });
    execution.working.authority = {
      allowed: gate.allowed,
      reasons: gate.reasons,
      decision_id: String(output.decision.decision_id),
      record: gate.record,
    };
    if (!gate.allowed) {
      this.#traceFailure(execution, stage, 'decision', attempt, input, gate.error!);
      return { ok: false, error: gate.error! };
    }
    this.#writeDurable(execution, 'decision', `${String(output.decision.decision_id)}:${output.selected_plan_id}`);
    return { ok: true };
  }

  async #invoke<I, O>(
    execution: CycleExecution,
    stage: CognitiveStage,
    engineId: CognitiveEngineId,
    input: I,
    attempt: number,
    options: {
      validate?: (output: unknown) => unknown;
      evidenceRefs?: (output: unknown) => string[];
      decisionRefs?: (output: unknown) => string[];
    } = {},
  ): Promise<InvokeResult<O>> {
    const engine = this.#deps.engines.get(engineId);
    const failure = (error: CognitiveError): InvokeResult<O> => {
      this.#trace(execution, {
        stage,
        engineId,
        engineVersion: engine?.contract.engine_version ?? 'unregistered',
        attempt,
        status: 'failed',
        input,
        output: null,
        evidenceRefs: [],
        decisionRefs: [],
        retryCount: attempt - 1,
        failure: error,
      });
      return { ok: false, error };
    };
    if (!engine) {
      return failure(cognitiveError('engine_unavailable', `no ${engineId} engine registered`));
    }
    if (engine.contract.capabilities.uses_model_inference && !this.#deps.allow_model_inference) {
      return failure(
        cognitiveError('model_inference_unavailable', `${engineId} requires model inference, which M2.2 core does not provide`),
      );
    }
    const request: EngineRequest<I> = {
      engine_id: engineId,
      engine_version: engine.contract.engine_version,
      mission_id: execution.state.mission_id,
      brain_id: execution.state.brain_id,
      cycle_id: execution.state.cycle_id,
      stage,
      attempt,
      input,
    };
    let result: EngineResult<O>;
    try {
      validateEngineRequest(request);
      if (engineId === 'critic' && stage === 'evaluation') validateEvaluationInput(input);
      else validateEngineInput(engineId, input);
      result = (await engine.run(request)) as EngineResult<O>;
      validateEngineResult(result);
    } catch (error) {
      return failure(asCognitiveError(error, 'invalid_output'));
    }
    if (result.status === 'failed') return failure(result.error);
    try {
      if (options.validate) options.validate(result.output);
      else validateEngineOutput(engineId, result.output);
    } catch (error) {
      return failure(asCognitiveError(error, 'invalid_output'));
    }
    this.#trace(execution, {
      stage,
      engineId,
      engineVersion: engine.contract.engine_version,
      attempt,
      status: 'ok',
      input,
      output: result.output,
      evidenceRefs: options.evidenceRefs ? options.evidenceRefs(result.output) : result.evidence_refs,
      decisionRefs: options.decisionRefs ? options.decisionRefs(result.output) : [],
      retryCount: attempt - 1,
      failure: null,
    });
    return { ok: true, result };
  }

  #fabricatedEvidence(execution: CycleExecution, output: KnowledgeOutput): CognitiveError | null {
    const catalog = new Set(execution.evidence.map((entry) => entry.evidence_id));
    const unknown = output.evidence.filter((entry) => !catalog.has(entry.evidence_id)).map((entry) => entry.evidence_id);
    if (unknown.length === 0) return null;
    return cognitiveError('fabricated_evidence', `knowledge engine returned evidence outside the catalog: ${unknown.join(', ')}`);
  }

  #executionBoundaryViolation(plan: Plan, report: ExecutionReport, authorized: boolean): CognitiveError | null {
    if (report.plan_id !== plan.plan_id) {
      return cognitiveError('execution_boundary_violation', `report plan ${report.plan_id} is not the approved plan ${plan.plan_id}`);
    }
    const approved = new Set(plan.steps.map((step) => step.step_id));
    const foreign = report.steps.filter((step) => !approved.has(step.step_id)).map((step) => step.step_id);
    if (foreign.length > 0) {
      return cognitiveError('execution_boundary_violation', `executed steps outside the approved plan: ${foreign.join(', ')}`);
    }
    if (!authorized) {
      return cognitiveError('authority_denied', 'execution started without an authorized decision');
    }
    return null;
  }

  #traceFailure(
    execution: CycleExecution,
    stage: CognitiveStage,
    engineId: CognitiveEngineId,
    attempt: number,
    input: unknown,
    error: CognitiveError,
  ): void {
    this.#trace(execution, {
      stage,
      engineId,
      engineVersion: this.#engineVersion(engineId),
      attempt,
      status: 'failed',
      input,
      output: null,
      evidenceRefs: [],
      decisionRefs: [],
      retryCount: attempt - 1,
      failure: error,
    });
  }

  #trace(
    execution: CycleExecution,
    entry: {
      stage: CognitiveStage;
      engineId: CognitiveEngineId;
      engineVersion: string;
      attempt: number;
      status: 'ok' | 'failed' | 'skipped';
      input: unknown;
      output: unknown;
      evidenceRefs: string[];
      decisionRefs: string[];
      retryCount: number;
      failure: CognitiveError | null;
    },
  ): void {
    execution.traceOrder += 1;
    const built = buildTraceEntry({
      mission_id: execution.state.mission_id,
      brain_id: execution.state.brain_id,
      brain_type: execution.state.brain_type,
      cycle_id: execution.state.cycle_id,
      stage_id: entry.stage,
      engine_id: entry.engineId,
      engine_version: entry.engineVersion,
      attempt: entry.attempt,
      status: entry.status,
      input: entry.input,
      output: entry.output,
      evidence_refs: entry.evidenceRefs,
      decision_refs: entry.decisionRefs,
      retry_count: entry.retryCount,
      failure: entry.failure,
      order: execution.traceOrder,
      at: this.#clock().now(),
    });
    execution.traceEntries.push(built);
  }

  #engineVersion(engineId: CognitiveEngineId): string {
    return this.#deps.engines.get(engineId)?.contract.engine_version ?? 'unregistered';
  }

  #recordStageRun(
    execution: CycleExecution,
    stage: CognitiveStage,
    status: StageRunSummary['status'],
    attempts: number,
    error: CognitiveError | null,
  ): void {
    execution.state = {
      ...execution.state,
      stage_runs: [
        ...execution.state.stage_runs,
        {
          stage,
          engines: [...COGNITIVE_STAGE_ENGINES[stage]],
          status,
          attempts,
          order: execution.state.stage_runs.length + 1,
          error,
        },
      ],
    };
  }

  #requireWorking(execution: CycleExecution, keys: (keyof CycleWorkingState)[]): void {
    const missing = keys.filter((key) => execution.working[key] === null);
    if (missing.length > 0) {
      throw new CognitiveRuntimeError(
        cognitiveError('invalid_input', `stage ${execution.state.stage} requires prior outputs: ${missing.join(', ')}`),
      );
    }
  }

  #brainSummary(brain: BrainContractV2) {
    return {
      brain_id: String(brain.brain_id),
      type: brain.type,
      domain: brain.domain,
      autonomy_level: brain.autonomy?.level ?? 'supervised',
      decision_rights: [...brain.decision_rights],
      parent_brain_id: brain.governance.parent_brain_id ? String(brain.governance.parent_brain_id) : null,
      policy_refs: [...brain.autonomy.escalation_rules],
    };
  }

  #ownershipContext(ownership: BrainOwnership | null): ContextInput['ownership'] {
    if (!ownership) return null;
    return {
      domains: ownership.domain_scopes.map((scope) => scope.domain),
      department_ids: ownership.department_scopes.map((scope) => scope.department_id),
      unit_ids: ownership.unit_scopes.map((scope) => scope.unit_id),
      team_ids: ownership.team_ownerships.map((team) => team.team_id),
    };
  }

  #recallMemory(
    execution: CycleExecution,
    stage: CognitiveStage,
    attempt: number,
  ): Promise<{ ok: true } | { ok: false; error: CognitiveError }> {
    return this.#recallMemoryInner(execution, stage, attempt);
  }

  async #recallMemoryInner(
    execution: CycleExecution,
    stage: CognitiveStage,
    attempt: number,
  ): Promise<{ ok: true } | { ok: false; error: CognitiveError }> {
    const visible = [...execution.working.memory_refs, ...execution.memory.list('working')].slice(0, 20);
    const input: MemoryInput = {
      operation: 'recall',
      mission_id: execution.state.mission_id,
      brain_id: execution.state.brain_id,
      keys: [...new Set(visible.map((entry) => entry.key))],
      entries: visible,
      limits: { max_notes: 8 },
    };
    const result = await this.#invoke<MemoryInput, MemoryOutput>(execution, stage, 'memory', input, attempt);
    if (!result.ok) return result;
    execution.working.memory_notes = result.result.output.notes;
    return { ok: true };
  }

  #provenance(): Provenance {
    return { origin: 'generated', sources: [] };
  }

  #writeWorking(execution: CycleExecution, stage: CognitiveStage, summary: string): void {
    const entry = createMemoryEntry({
      tier: 'working',
      mission_id: execution.scope.mission_id,
      brain_id: execution.scope.brain_id,
      key: `stage:${stage}:${execution.state.cycle_id}`,
      summary,
      created_at: this.#clock().now(),
      provenance: this.#provenance(),
    });
    execution.memory.writeWorking(entry);
  }

  #writeDurable(execution: CycleExecution, kind: 'decision' | 'evaluation', summary: string): void {
    const entry = createMemoryEntry({
      tier: 'durable',
      mission_id: execution.scope.mission_id,
      brain_id: execution.scope.brain_id,
      key: `${kind}:${execution.state.cycle_id}:${execution.traceOrder}`,
      summary,
      created_at: this.#clock().now(),
      provenance: this.#provenance(),
    });
    execution.memory.writeDurable(entry);
  }

  #memoryLists(execution: CycleExecution): { working: MemoryEntry[]; durable: MemoryEntry[] } {
    return {
      working: execution.memory.list('working'),
      durable: execution.memory.list('durable'),
    };
  }

  #checkpoint(execution: CycleExecution, status: 'paused' | 'completed' | 'failed' | 'cancelled' = 'paused'): CognitiveCycleCheckpoint {
    const stage = (COGNITIVE_STAGES as readonly string[]).includes(execution.state.stage)
      ? (execution.state.stage as CognitiveStage)
      : lastExecutedStage(execution);
    return {
      checkpoint_version: CHECKPOINT_VERSION,
      cycle_id: execution.state.cycle_id,
      mission_id: execution.state.mission_id,
      brain_id: execution.state.brain_id,
      brain_type: execution.state.brain_type,
      deterministic_key: execution.deterministicKey,
      mission: clone(execution.mission),
      brain: clone(execution.brain),
      ownership: clone(execution.ownership),
      evidence: clone(execution.evidence),
      knowledge_queries: clone(execution.queries),
      decision_options: clone(execution.options),
      policy: clone(execution.policy),
      stage,
      status,
      order: execution.state.order,
      revisions: execution.state.revisions,
      plans: clone(execution.plans),
      evaluations: clone(execution.evaluations),
      stage_runs: clone(execution.state.stage_runs),
      transitions: clone(execution.state.transitions),
      trace_entries: clone(execution.traceEntries),
      trace_order: execution.traceOrder,
      working: clone(execution.working),
      memory: this.#memoryLists(execution),
    };
  }

  #traceFor(execution: CycleExecution, status: CycleStatus): CycleTrace {
    return assembleTrace({
      cycle_id: execution.state.cycle_id,
      mission_id: execution.state.mission_id,
      brain_id: execution.state.brain_id,
      brain_type: execution.state.brain_type,
      entries: execution.traceEntries,
      final_status: status,
    });
  }

  #paused(execution: CycleExecution): CognitiveCycleResult {
    const trace = this.#traceFor(execution, 'paused');
    validateCycleTrace(trace, { required_stages: trace.stages_executed });
    return {
      cycle_id: execution.state.cycle_id,
      status: 'paused',
      state: clone(execution.state),
      trace,
      plan: execution.working.plan,
      plans: clone(execution.plans),
      evaluation: execution.working.evaluation,
      execution: execution.working.execution,
      authority: execution.working.authority,
      memory: this.#memoryLists(execution),
      checkpoint: this.#checkpoint(execution),
      error: null,
      deterministic_key: execution.deterministicKey,
    };
  }

  #settle(execution: CycleExecution, status: CycleStatus, error: CognitiveError | null): CognitiveCycleResult {
    if ((status === 'failed' || status === 'cancelled') && !isTerminalNode(execution.state.stage)) {
      execution.state = applyCycleTransition(execution.state, status, {
        reason: error?.code ?? status,
        at: this.#clock().now(),
      });
    }
    const trace = this.#traceFor(execution, status);
    if (status === 'completed') {
      assertStagesCovered(trace.stages_executed);
      validateCycleTrace(trace);
    } else {
      validateCycleTrace(trace, { required_stages: trace.stages_executed });
    }
    return {
      cycle_id: execution.state.cycle_id,
      status,
      state: clone(execution.state),
      trace,
      plan: execution.working.plan,
      plans: clone(execution.plans),
      evaluation: execution.working.evaluation,
      execution: execution.working.execution,
      authority: execution.working.authority,
      memory: this.#memoryLists(execution),
      checkpoint: status === 'running' ? null : this.#checkpoint(execution, status),
      error,
      deterministic_key: execution.deterministicKey,
    };
  }
}

function lastExecutedStage(execution: CycleExecution): CognitiveStage {
  for (let index = execution.traceEntries.length - 1; index >= 0; index -= 1) {
    const stage = execution.traceEntries[index]?.stage_id;
    if (stage !== undefined && (COGNITIVE_STAGES as readonly string[]).includes(stage)) {
      return stage as CognitiveStage;
    }
  }
  return execution.state.stage_runs[execution.state.stage_runs.length - 1]?.stage ?? 'context';
}

function planVersion(plan: Plan | null): string {
  return plan ? `${plan.plan_id}@${plan.version}` : 'no-plan';
}
