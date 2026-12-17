/**
 * Phase 5 adaptive planning engine.
 *
 * One engine owns interpretation → strategy choice → decomposition → model
 * assignment → evaluation → acceptance, and the bounded replan/recovery
 * operations. It composes M2.5 selection, Phase 3/4 contracts and M2.6
 * validated adaptations; it never re-implements them.
 */
import type { Provenance } from '../contracts/common.js';
import type { ModelAvailability, ModelCapabilityProfile, QualityDimension, TaskPreferences } from '../intelligence/contracts.js';
import { QUALITY_DIMENSIONS } from '../intelligence/contracts.js';
import type { ModelEvaluationRecord } from '../intelligence/evidence.js';
import { selectModel } from '../intelligence/selection.js';
import { DEFAULT_SUITABILITY_POLICY } from '../intelligence/policy.js';
import type { SuitabilityPolicy } from '../intelligence/policy.js';
import { evaluatePlan, comparePlans, DEFAULT_EVALUATION_POLICY, type EvaluationPolicy, type ModelAssignmentSummary, type PlanEvaluation } from './plan-evaluation.js';
import { DecisionTraceLog, type DecisionTrace } from './trace.js';
import { buildMissionBrief, decideInformationGathering, type MissionBrief } from './understanding.js';
import { StrategyRegistry, builtinStrategies, rankStrategies, type RankedStrategy, type StrategyDirectives } from './strategies.js';
import {
  PLAN_LIMITS,
  PLANNING_CONTRACT_VERSION,
  validateCognitivePlan,
  type CognitivePlan,
  type PlanNode,
  type PlanRevision,
  type RevisionTrigger,
} from './contracts.js';
import { HierarchyError } from '../hierarchy/errors.js';

export interface LearningSignalSource {
  memory_id: string;
  mission_id: string | null;
  owner_brain_id: string | null;
  domain: string;
  recorded_at: string;
}

export interface LearningAdaptation {
  adaptation_id: string;
  kind: 'strategy' | 'model_preference' | 'parallelism' | 'verification' | 'capability';
  value: string;
  status: 'validated' | 'candidate' | 'hypothesis';
  evidence_ids: string[];
  /** Undefined on legacy ports; the memory adapter always sets it. */
  confidence?: number;
  source?: LearningSignalSource;
  /** Task kinds the lesson is about; empty or absent means the whole domain. */
  task_kinds?: string[];
  /** For `capability` lessons: the validated replacement capability. */
  replacement?: string;
}

export interface LearningSignalUse {
  adaptation_id: string;
  kind: LearningAdaptation['kind'];
  effect: 'strategy_selected' | 'team_reassigned' | 'verification_required';
  node_id: string | null;
  from: string | null;
  to: string | null;
  confidence: number | null;
  source: LearningSignalSource | null;
  evidence_ids: string[];
  reason: string;
}

/** What the planner did with the learning it was given — input to evidence and audit. */
export interface LearningApplication {
  domain: string;
  considered: LearningAdaptation[];
  applied: LearningSignalUse[];
  ignored: Array<{ adaptation_id: string; reason: 'not_validated' | 'low_confidence' | 'irrelevant_task_kind' | 'no_replacement' }>;
  evidence_ids: string[];
}

export interface LearningSignalPort {
  validatedAdaptations(domain: string): LearningAdaptation[];
}

export interface ModelIntelligence {
  profiles: readonly ModelCapabilityProfile[];
  evaluations: readonly ModelEvaluationRecord[];
  policy?: SuitabilityPolicy;
  availability?: Readonly<Record<string, ModelAvailability>>;
}

export interface PlanningEngineOptions {
  registry?: StrategyRegistry;
  model_intelligence: ModelIntelligence;
  learning?: LearningSignalPort;
  policy?: EvaluationPolicy;
  now?: () => string;
  provenance?: Provenance;
}

export interface ModelAssignment {
  node_id: string;
  model_id: string | null;
  model_version: string | null;
  score: number | null;
  alternatives: { model_id: string; score: number }[];
  eligible: boolean;
  reason: string;
}

export interface PlanRequest {
  brief: MissionBrief;
  plan_id?: string;
  authorized_actions?: string[];
  prior_failures?: number;
  committed_node_ids?: string[];
  /**
   * Per-mission learning signals. The lifecycle passes the validated lessons it
   * loaded from memory here, so the engine's own port stays the default.
   */
  learning?: LearningSignalPort;
}

export interface PlanningOutcome {
  decision: 'execute' | 'gather_first' | 'rejected';
  plan: CognitivePlan;
  evaluation: PlanEvaluation;
  assignments: ModelAssignment[];
  traces: DecisionTrace[];
  ranked_strategies: RankedStrategy[];
  considered_plans: { plan_id: string; strategy_id: string; accepted: boolean; rejected_reason: string | null }[];
  reason: string;
  learning: LearningApplication;
}

export interface ReplanChangeSet {
  add_nodes?: PlanNode[];
  remove_node_ids?: string[];
  reassign?: { node_id: string; brain_id: string }[];
  parallel_delta?: number;
}

export interface ReplanRequest {
  plan: CognitivePlan;
  trigger: RevisionTrigger;
  reason: string;
  evidence_ids?: string[];
  committed_node_ids?: string[];
  changes: ReplanChangeSet;
  authorized_actions?: string[];
}

export interface PlanCheckpoint {
  contract_version: string;
  plan: CognitivePlan;
  committed_node_ids: string[];
  assignments: ModelAssignment[];
  saved_at: string;
}

export interface PlanRecoveryResult {
  plan: CognitivePlan;
  restored_version: number;
  committed_node_ids: string[];
  active_assignments: ModelAssignment[];
  dropped_assignments: string[];
  authority: { restored_authority: false; revalidation_required: true; dropped_delegations: string[] };
}

const DEFAULT_PROVENANCE: Provenance = { origin: 'authored', sources: [] };
let planCounter = 0;

/**
 * Below this confidence a validated lesson is an anecdote and the planner keeps
 * its normal behaviour instead of acting on it.
 */
export const LEARNING_CONFIDENCE_FLOOR = 0.5;

const TASK_KIND_STOPWORDS = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'task', 'kind', 'work']);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3 && !TASK_KIND_STOPWORDS.has(word));
}

/**
 * A lesson limited to task kinds only applies when the mission actually talks
 * about that kind of work; an unrelated lesson must not change a decision.
 */
/**
 * Task kinds are semantic (`reasoning`, `frontend`), plan node kinds are
 * structural (`team`, `specialist`). A lesson covers a node when it names the
 * node's required capability or a word of its objective, not only its shape.
 */
function coversNode(kinds: readonly string[], node: PlanNode): boolean {
  if (kinds.includes(node.kind)) return true;
  if (node.required_capabilities.some((capability) => kinds.includes(capability))) return true;
  const objectiveWords = new Set(words(node.objective));
  return kinds.some((kind) => words(kind).some((word) => objectiveWords.has(word)));
}

function appliesToMission(adaptation: LearningAdaptation, brief: MissionBrief): boolean {  const kinds = adaptation.task_kinds ?? [];
  if (kinds.length === 0) return true;
  const missionWords = new Set([
    ...words(brief.objective),
    ...brief.outcomes.flatMap((outcome) => words(outcome.statement)),
    ...brief.capability_needs.flatMap((need) => words(need.statement)),
  ]);
  return kinds.some((kind) => words(kind).some((word) => missionWords.has(word)));
}

function nowIso(options: PlanningEngineOptions): string {
  return (options.now ?? (() => new Date().toISOString()))();
}

function makeId(prefix: string): string {
  planCounter += 1;
  return `${prefix}${planCounter}`;
}

function minimumFor(dimension: QualityDimension, risk: CognitivePlan['risk']): number {
  const highRisk = risk === 'high';
  if (dimension === 'reasoning' || dimension === 'coding') return highRisk ? 0.7 : 0.55;
  return highRisk ? 0.6 : 0.5;
}

export class CognitivePlanningEngine {
  readonly #options: PlanningEngineOptions;
  readonly #registry: StrategyRegistry;
  readonly #traces: DecisionTraceLog;
  readonly #policy: EvaluationPolicy;
  readonly #plans = new Map<string, CognitivePlan[]>();

  constructor(options: PlanningEngineOptions) {
    if (!options.model_intelligence || !Array.isArray(options.model_intelligence.profiles)) {
      throw new HierarchyError('invalid_contract', 'model intelligence with profiles is required');
    }
    this.#options = options;
    this.#registry = options.registry ?? new StrategyRegistry(builtinStrategies());
    this.#traces = new DecisionTraceLog();
    this.#policy = options.policy ?? DEFAULT_EVALUATION_POLICY;
  }

  get traces(): DecisionTraceLog {
    return this.#traces;
  }

  history(planId: string): CognitivePlan[] {
    return [...(this.#plans.get(planId) ?? [])];
  }

  plan(request: PlanRequest): PlanningOutcome {
    const brief = request.brief;
    const now = nowIso(this.#options);
    const strategyContext = {
      complexity: brief.complexity.score,
      risk: brief.risk,
      outcomes: brief.outcomes.length,
      capabilities: brief.capability_needs.length,
      unresolved_uncertainties: brief.uncertainties.filter((uncertainty) => uncertainty.resolved_by === null).length,
      calibrated_uncertainties: brief.uncertainties.filter((uncertainty) => typeof uncertainty.information_gain === 'number').length,
      has_contradictions: brief.constraints.some((constraint) => constraint.statement.includes('contradict')),
      requires_verification: brief.acceptance_criteria.length > 0 || this.#policy.require_verification,
      prior_failures: request.prior_failures ?? 0,
      resource_limits: brief.resource_limits,
    };
    const learning = this.#applyLearning(brief, request.learning ?? this.#options.learning);
    const ranked = this.#rankWithLearning(strategyContext, learning);    if (ranked.length === 0) throw new HierarchyError('invalid_contract', 'strategy registry is empty');
    const selectedStrategy = this.#chooseStrategy(ranked, learning);
    const strategySignal = learning.considered.find((adaptation) => adaptation.kind === 'strategy' && adaptation.value === selectedStrategy.strategy_id && adaptation.status === 'validated');
    if (strategySignal !== undefined) {
      learning.applied.push({
        adaptation_id: strategySignal.adaptation_id,
        kind: 'strategy',
        effect: 'strategy_selected',
        node_id: null,
        from: null,
        to: selectedStrategy.strategy_id,
        confidence: strategySignal.confidence ?? null,
        source: strategySignal.source ?? null,
        evidence_ids: [...strategySignal.evidence_ids],
        reason: `validated strategy lesson for ${learning.domain} selected ${selectedStrategy.strategy_id}`,
      });
    }
    const traces: DecisionTrace[] = [
      this.#traces.add({
        trace_id: makeId('trc_'),
        kind: 'strategy_selection',
        mission_id: brief.mission_id,
        plan_id: null,
        subject: 'planning strategy',
        inputs: { complexity: brief.complexity.score, risk: brief.risk, outcomes: brief.outcomes.length, learning_signals: learning.applied.length },
        candidates: ranked.map((entry) => ({ candidate_id: entry.strategy_id, summary: entry.reason, score: entry.score, rejected_reason: entry.strategy_id === selectedStrategy.strategy_id ? null : 'lower ranked or not preferred by validated adaptation' })),
        constraints: brief.constraints.map((constraint) => constraint.statement),
        criteria: ['mission context', 'validated learning signals only'],
        evidence_ids: learning.evidence_ids,
        assumptions: brief.assumptions.map((assumption) => assumption.statement),
        uncertainty: null,
        rationale: learning.applied.length > 0 ? `selected ${selectedStrategy.strategy_id}; validated adaptation ${learning.applied[0]!.adaptation_id} matched` : `selected ${selectedStrategy.strategy_id} on context score`,
        selected: selectedStrategy.strategy_id,
        evaluation: null,
        revision: null,
        recorded_at: now,
      }),
    ];
    const info = decideInformationGathering(brief);
    const gather = info.gather;
    traces.push(
      this.#traces.add({
        trace_id: makeId('trc_'),
        kind: 'information_gathering',
        mission_id: brief.mission_id,
        plan_id: null,
        subject: 'information gathering decision',
        inputs: { unresolved: brief.uncertainties.length, gather },
        candidates: [],
        constraints: [],
        criteria: [`information gain >= ${info.threshold}`],
        evidence_ids: brief.evidence_ids,
        assumptions: [],
        uncertainty: null,
        rationale: info.reason,
        selected: gather ? 'gather_first' : 'execute',
        evaluation: null,
        revision: null,
        recorded_at: now,
      }),
    );

    const planId = request.plan_id ?? makeId('pln_');
    const candidatePlans: CognitivePlan[] = [];
    const candidateEvaluations: PlanEvaluation[] = [];
    const assignmentsByPlan = new Map<string, ModelAssignment[]>();
    const learningChangesByPlan = new Map<string, LearningSignalUse[]>();
    const considered: PlanningOutcome['considered_plans'] = [];
    // Candidates are only real alternatives when they decompose differently.
    // Strategies that share a decomposition are one candidate, not three.
    const seenDecompositions = new Map<string, string>();
    for (const [index, strategy] of [selectedStrategy, ...ranked.filter((entry) => entry.strategy_id !== selectedStrategy.strategy_id)].entries()) {
      if (index >= PLAN_LIMITS.max_candidates) break;
      const strategyPlanId = index === 0 ? planId : `${planId}_${index}`;
      const { plan: built, learning_changes: learningChanges } = this.#buildPlan({ brief, planId: strategyPlanId, strategy, gather, now, targetUncertainties: info.target_uncertainty_ids, learning });
      const signature = built.nodes
        .map((node) => `${node.kind}:${node.assigned_team ?? ''}:${node.objective}`)
        .sort()
        .join('|');
      const equivalent = seenDecompositions.get(signature);
      if (equivalent) {
        considered.push({
          plan_id: strategyPlanId,
          strategy_id: strategy.strategy_id,
          accepted: false,
          rejected_reason: `equivalent_decomposition:${equivalent}`,
        });
        continue;
      }
      seenDecompositions.set(signature, strategyPlanId);
      if (learningChanges !== undefined && learningChanges.length > 0) learningChangesByPlan.set(strategyPlanId, learningChanges);
      const assignments = this.#assignModels(built);
      assignmentsByPlan.set(strategyPlanId, assignments);
      const evaluation = evaluatePlan({
        plan: built,
        brief,
        assignments: assignments.map(toSummary),
        policy: this.#policy,
        ...(request.committed_node_ids ? { committed_node_ids: request.committed_node_ids } : {}),
        ...(request.authorized_actions ? { authorized_actions: request.authorized_actions } : {}),
      });
      candidatePlans.push(built);
      candidateEvaluations.push(evaluation);
      considered.push({ plan_id: strategyPlanId, strategy_id: strategy.strategy_id, accepted: evaluation.accepted, rejected_reason: evaluation.accepted ? null : evaluation.hard_failures.map((failure) => failure.code).join(', ') });
    }
    const comparison = comparePlans(candidatePlans, candidateEvaluations);
    const plan = candidatePlans.find((candidate) => candidate.plan_id === comparison.selected_plan_id)!;
    const evaluation = candidateEvaluations.find((candidate) => candidate.plan_id === comparison.selected_plan_id)!;
    const assignments = assignmentsByPlan.get(plan.plan_id) ?? [];
    traces.push(
      this.#traces.add({
        trace_id: makeId('trc_'),
        kind: 'plan_selection',
        mission_id: brief.mission_id,
        plan_id: plan.plan_id,
        subject: 'candidate plan comparison',
        inputs: { candidates: candidatePlans.length, gather },
        candidates: considered.map((entry) => ({ candidate_id: entry.plan_id, summary: `${entry.strategy_id}: ${entry.accepted ? 'accepted' : entry.rejected_reason}`, score: null, rejected_reason: entry.rejected_reason })),
        constraints: comparison.dominated.map((entry) => `${entry.plan_id} dominated by ${entry.by}`),
        criteria: ['hard constraints first', 'Pareto over named dimensions', 'lexicographic tie-break'],
        evidence_ids: brief.evidence_ids,
        assumptions: [],
        uncertainty: evaluation.uncertainty,
        rationale: comparison.rationale,
        selected: plan.plan_id,
        evaluation,
        revision: null,
        recorded_at: now,
      }),
    );
    traces.push(
      this.#traces.add({
        trace_id: makeId('trc_'),
        kind: 'model_selection',
        mission_id: brief.mission_id,
        plan_id: plan.plan_id,
        subject: 'model assignment',
        inputs: { profiles: this.#options.model_intelligence.profiles.length, nodes: assignments.length },
        candidates: assignments.map((assignment) => ({
          candidate_id: `${assignment.node_id}:${assignment.model_id ?? 'none'}`,
          summary: assignment.reason,
          score: assignment.score,
          rejected_reason: assignment.eligible ? null : assignment.reason,
        })),
        constraints: ['hard constraints gate eligibility'],
        criteria: ['M2.5 suitability policy'],
        evidence_ids: brief.evidence_ids,
        assumptions: [],
        uncertainty: null,
        rationale: assignments.every((assignment) => assignment.eligible) ? 'every node has an eligible model' : 'at least one node has no eligible model',
        selected: assignments.map((assignment) => assignment.model_id).filter(Boolean).join(',') || null,
        evaluation: null,
        revision: null,
        recorded_at: now,
      }),
    );

    const finalPlan: CognitivePlan = evaluation.accepted ? { ...plan, status: 'accepted' } : { ...plan, status: 'rejected' };
    learning.applied.push(...(learningChangesByPlan.get(plan.plan_id) ?? []));
    learning.evidence_ids = [...new Set(learning.applied.flatMap((use) => use.evidence_ids))].sort();
    if (evaluation.accepted) {
      const versions = this.#plans.get(finalPlan.plan_id) ?? [];
      this.#plans.set(finalPlan.plan_id, [...versions, finalPlan]);
    }
    return {
      decision: evaluation.accepted ? (gather ? 'gather_first' : 'execute') : 'rejected',
      plan: finalPlan,
      evaluation,
      assignments,
      traces,
      ranked_strategies: ranked,
      considered_plans: considered,
      reason: evaluation.accepted ? comparison.rationale : evaluation.hard_failures.map((failure) => `${failure.code}: ${failure.detail}`).join('; '),
      learning,
    };
  }

  replan(request: ReplanRequest): CognitivePlan {
    const plan = validateCognitivePlan(request.plan);
    if (plan.status !== 'accepted') throw new HierarchyError('invalid_contract', 'only an accepted plan can be revised');
    if (plan.version >= PLAN_LIMITS.max_revisions) throw new HierarchyError('limit_exceeded', 'revision cap reached');
    const committed = new Set(request.committed_node_ids ?? []);
    const changes = request.changes;
    const authorized = new Set(request.authorized_actions ?? []);
    const byId = new Map(plan.nodes.map((node) => [node.node_id, node]));
    const removed = new Set(changes.remove_node_ids ?? []);
    for (const nodeId of removed) {
      if (committed.has(nodeId)) throw new HierarchyError('invalid_contract', `committed node ${nodeId} cannot be removed`);
      if (!byId.has(nodeId)) throw new HierarchyError('not_found', `node ${nodeId} does not exist`);
    }
    const additions = changes.add_nodes ?? [];
    if (additions.length + plan.nodes.length > this.#options.model_intelligence.profiles.length * PLAN_LIMITS.max_nodes || additions.length + plan.nodes.length > 256) {
      throw new HierarchyError('limit_exceeded', 'too many nodes');
    }
    for (const node of additions) {
      if (byId.has(node.node_id)) throw new HierarchyError('invalid_contract', `node ${node.node_id} already exists`);
      for (const action of node.requires_actions) {
        if (!authorized.has(action)) throw new HierarchyError('unauthorized', `action ${action} is not delegated`, { action });
      }
    }
    for (const change of changes.reassign ?? []) {
      if (committed.has(change.node_id)) throw new HierarchyError('invalid_contract', `committed node ${change.node_id} cannot be reassigned`);
      if (!byId.has(change.node_id)) throw new HierarchyError('not_found', `node ${change.node_id} does not exist`);
    }
    const keys = JSON.stringify({ additions: additions.map((node) => node.node_id).sort(), removed: [...removed].sort(), reassign: (changes.reassign ?? []).map((entry) => entry.node_id).sort(), parallel: changes.parallel_delta ?? 0 });
    const before = JSON.stringify({ ids: [...byId.keys()].sort(), parallel: changes.parallel_delta ?? 0 });
    if (keys === before && (changes.reassign ?? []).length === 0) throw new HierarchyError('invalid_contract', 'revision changes nothing');
    const reassigned = new Map((changes.reassign ?? []).map((entry) => [entry.node_id, entry.brain_id]));
    const replacement = new Map(
      additions
        .filter((node) => node.parent_node_id !== null && removed.has(node.parent_node_id))
        .map((node) => [node.parent_node_id as string, node.node_id]),
    );
    const rewritten = new Set<string>();
    const nextNodes = plan.nodes
      .filter((node) => !removed.has(node.node_id))
      .map((node) => {
        const depends_on = node.depends_on.map((dependency) => replacement.get(dependency) ?? dependency);
        const repointed = depends_on.some((dependency, index) => dependency !== node.depends_on[index]);
        if (repointed) rewritten.add(node.node_id);
        const fallback = node.recovery.fallback_node_id !== null && removed.has(node.recovery.fallback_node_id)
          ? { ...node.recovery, fallback_node_id: null }
          : node.recovery;
        return repointed || fallback !== node.recovery ? { ...node, depends_on, recovery: fallback } : node;
      });
    for (const node of nextNodes) {
      if (reassigned.has(node.node_id)) node.assigned_brain = reassigned.get(node.node_id)!;
    }
    const delta = changes.parallel_delta ?? 0;
    if (delta !== 0) {
      for (const node of nextNodes) {
        if (node.parallel_group !== null) node.depends_on = [...node.depends_on];
      }
      if (delta > 0 && briefParallelism(plan) + delta > PLAN_LIMITS.max_parallel) throw new HierarchyError('limit_exceeded', 'parallel width cap reached');
    }
    const revision: PlanRevision = {
      parent_version: plan.version,
      trigger: request.trigger,
      reason: request.reason,
      evidence_ids: [...(request.evidence_ids ?? [])],
      changed_node_ids: [...new Set([...removed, ...additions.map((node) => node.node_id), ...(changes.reassign ?? []).map((entry) => entry.node_id), ...rewritten])].sort(),
      committed_node_ids: [...committed].sort(),
      superseded_node_ids: [...removed].sort(),
      at: nowIso(this.#options),
    };
    const next: CognitivePlan = validateCognitivePlan({
      ...plan,
      version: plan.version + 1,
      status: 'accepted',
      nodes: [...nextNodes, ...additions],
      revision,
    });
    this.#plans.set(next.plan_id, [...(this.#plans.get(next.plan_id) ?? []), next]);
    this.#traces.add({
      trace_id: makeId('trc_'),
      kind: 'replan',
      mission_id: next.mission_id,
      plan_id: next.plan_id,
      subject: `revision ${next.version}`,
      inputs: { trigger: request.trigger, removed: removed.size, added: additions.length, committed: committed.size },
      candidates: [],
      constraints: [`${committed.size} committed nodes preserved`],
      criteria: ['completed work is preserved', 'authority is re-checked'],
      evidence_ids: revision.evidence_ids,
      assumptions: [],
      uncertainty: null,
      rationale: request.reason,
      selected: next.plan_id,
      evaluation: null,
      revision: { version: next.version, parent_version: plan.version, trigger: request.trigger, reason: request.reason },
      recorded_at: revision.at,
    });
    return next;
  }

  checkpoint(plan: CognitivePlan, committedNodeIds: readonly string[]): PlanCheckpoint {
    const validated = validateCognitivePlan(plan);
    return {
      contract_version: PLANNING_CONTRACT_VERSION,
      plan: validated,
      committed_node_ids: [...committedNodeIds].sort(),
      assignments: this.#assignModels(validated),
      saved_at: nowIso(this.#options),
    };
  }

  recover(checkpoint: PlanCheckpoint, options: { isActive: (brainId: string) => boolean; now?: string }): PlanRecoveryResult {
    if (!checkpoint || checkpoint.contract_version !== PLANNING_CONTRACT_VERSION) throw new HierarchyError('recovery_rejected', 'unsupported checkpoint');
    const plan = validateCognitivePlan(checkpoint.plan);
    const active: ModelAssignment[] = [];
    const dropped: string[] = [];
    const nodes = plan.nodes.map((node) => ({ ...node }));
    for (const assignment of checkpoint.assignments) {
      const node = nodes.find((entry) => entry.node_id === assignment.node_id);
      if (node === undefined) continue;
      const brainId = node.assigned_brain;
      if (brainId !== null && !options.isActive(brainId)) {
        node.assigned_brain = null;
        node.assigned_team = null;
        dropped.push(`${node.node_id}:${brainId}`);
        continue;
      }
      active.push(assignment);
    }
    return {
      plan: { ...plan, nodes },
      restored_version: plan.version,
      committed_node_ids: [...checkpoint.committed_node_ids],
      active_assignments: active,
      dropped_assignments: dropped,
      authority: { restored_authority: false, revalidation_required: true, dropped_delegations: dropped },
    };
  }

  #rankWithLearning(context: Parameters<typeof rankStrategies>[1], learning: LearningApplication): RankedStrategy[] {
    const ranked = rankStrategies(this.#registry, context, 3);
    const preferred = learning.considered.find((adaptation) => adaptation.kind === 'strategy' && adaptation.status === 'validated');
    if (preferred === undefined || ranked.some((entry) => entry.strategy_id === preferred.value)) return ranked;
    const strategy = this.#registry.get(preferred.value);
    if (strategy === null) return ranked;
    const advice = strategy.recommend(context);
    const extra: RankedStrategy = {
      strategy_id: strategy.strategy_id,
      version: strategy.version,
      score: Math.round(Math.max(0, Math.min(1, advice.score)) * 100) / 100,
      reason: `validated adaptation ${preferred.adaptation_id}`,
      directives: advice.directives,
    };
    return [extra, ...ranked].slice(0, PLAN_LIMITS.max_candidates - 1);
  }

  #chooseStrategy(ranked: RankedStrategy[], learning: LearningApplication): RankedStrategy {
    const preferred = learning.considered.find((adaptation) => adaptation.kind === 'strategy' && adaptation.status === 'validated');
    if (preferred === undefined) return ranked[0]!;
    const match = ranked.find((entry) => entry.strategy_id === preferred.value);
    return match ?? ranked[0]!;
  }

  #applyLearning(brief: MissionBrief, port: LearningSignalPort | undefined): LearningApplication {
    const domain = brief.scope.domains[0] ?? 'general';
    const application: LearningApplication = { domain, considered: [], applied: [], ignored: [], evidence_ids: [] };
    if (port === undefined) return application;
    const adaptations = port.validatedAdaptations(domain).filter((adaptation) => adaptation.status === 'validated');
    for (const adaptation of adaptations) {
      if (adaptation.confidence !== undefined && adaptation.confidence < LEARNING_CONFIDENCE_FLOOR) {
        application.ignored.push({ adaptation_id: adaptation.adaptation_id, reason: 'low_confidence' });
        continue;
      }
      if (!appliesToMission(adaptation, brief)) {
        application.ignored.push({ adaptation_id: adaptation.adaptation_id, reason: 'irrelevant_task_kind' });
        continue;
      }
      application.considered.push(adaptation);
    }
    application.considered.sort((a, b) => (a.adaptation_id < b.adaptation_id ? -1 : 1));
    application.evidence_ids = [...new Set(application.considered.flatMap((adaptation) => adaptation.evidence_ids))].sort();
    return application;
  }

  #buildPlan(input: {
    brief: MissionBrief;
    planId: string;
    strategy: RankedStrategy;
    gather: boolean;
    now: string;
    targetUncertainties: string[];
    learning: LearningApplication;
  }): { plan: CognitivePlan; learning_changes: LearningSignalUse[] } {
    const { brief, strategy, gather } = input;
    const directives: StrategyDirectives = strategy.directives;
    const nodes: PlanNode[] = [];
    const missionNode: PlanNode = {
      node_id: 'nod_mission',
      kind: 'mission',
      parent_node_id: null,
      objective: brief.objective,
      assigned_team: null,
      assigned_brain: null,
      required_capabilities: [],
      depends_on: [],
      parallel_group: null,
      inputs: [],
      outputs: [],
      expected_evidence: [],
      constraints: brief.constraints.map((constraint) => constraint.statement),
      failure_conditions: [],
      completion_criteria: brief.outcomes.map((outcome) => outcome.requirement_id),
      verification: { required: false, method: null },
      recovery: { strategy: 'none', fallback_node_id: null },
      requires_actions: [],
      reversible: true,
    };
    nodes.push(missionNode);
    let gatherId: string | null = null;
    if (gather) {
      gatherId = 'nod_gather';
      nodes.push({
        ...missionNode,
        node_id: gatherId,
        kind: 'subtask',
        parent_node_id: 'nod_mission',
        objective: `gather evidence for ${input.targetUncertainties.length} calibrated uncertainties`,
        required_capabilities: ['reasoning'],
        depends_on: ['nod_mission'],
        outputs: input.targetUncertainties.map((id) => `uncertainty:${id}`),
        expected_evidence: input.targetUncertainties.map((id) => `evd:${id}`),
        completion_criteria: input.targetUncertainties,
        verification: { required: true, method: 'evidence_review' },
        recovery: { strategy: 'retry', fallback_node_id: null },
      });
    }
    const outcomes = brief.outcomes.slice(0, Math.min(8, brief.resource_limits.max_parallel * 2));
    const parallel = directives.parallel_investigation && outcomes.length > 1;
    const investigationIds: string[] = [];
    for (const [index, outcome] of outcomes.entries()) {
      const nodeId = `nod_out_${index + 1}`;
      investigationIds.push(nodeId);
      const capabilities: QualityDimension[] = brief.capability_needs.length > 0 ? brief.capability_needs.map((need) => capabilityOf(need.statement)).filter((capability): capability is QualityDimension => capability !== null) : ['reasoning'];
      nodes.push({
        ...missionNode,
        node_id: nodeId,
        kind: index === 0 ? 'team' : 'specialist',
        parent_node_id: 'nod_mission',
        objective: outcome.statement,
        required_capabilities: capabilities.length > 0 ? [...new Set(capabilities)] : ['reasoning'],
        depends_on: gatherId !== null ? [gatherId] : ['nod_mission'],
        parallel_group: parallel ? 'grp_investigation' : null,
        outputs: [outcome.requirement_id],
        expected_evidence: [`evd:${outcome.requirement_id}`],
        completion_criteria: [`${outcome.requirement_id} produced with evidence`],
        verification: { required: true, method: 'evidence_check' },
        recovery: { strategy: directives.recovery_nodes > 0 ? 'reassign' : 'retry', fallback_node_id: null },
      });
    }
    if (directives.hypothesis_testing) {
      nodes.push({
        ...missionNode,
        node_id: 'nod_hypothesis',
        kind: 'subtask',
        objective: 'test competing hypotheses against gathered evidence',
        required_capabilities: ['reasoning'],
        depends_on: [...investigationIds],
        outputs: ['hypothesis_results'],
        expected_evidence: ['evd:hypothesis'],
        verification: { required: true, method: 'controlled_comparison' },
        recovery: { strategy: 'escalate', fallback_node_id: null },
      });
    }
    if (directives.critique_cycle) {
      nodes.push({
        ...missionNode,
        node_id: 'nod_critique',
        kind: 'subtask',
        objective: 'critique the produced findings and request revision where unsupported',
        required_capabilities: ['reasoning'],
        depends_on: [...investigationIds],
        outputs: ['critique'],
        expected_evidence: ['evd:critique'],
        verification: { required: true, method: 'independent_review' },
        recovery: { strategy: 'escalate', fallback_node_id: null },
      });
    }
    if (parallel && investigationIds.length > 1) {
      nodes.push({
        ...missionNode,
        node_id: 'nod_synthesis',
        kind: 'subtask',
        objective: 'synthesise independent findings and keep contradictions',
        required_capabilities: ['reasoning'],
        depends_on: [...investigationIds],
        outputs: ['synthesis'],
        expected_evidence: ['evd:synthesis'],
        verification: { required: true, method: 'contradiction_preserved' },
        recovery: { strategy: 'escalate', fallback_node_id: null },
      });
    }
    const acceptanceTargets = brief.acceptance_criteria.length > 0 ? brief.acceptance_criteria : [];
    const verificationCount = Math.max(acceptanceTargets.length === 0 ? 0 : 1, directives.verification_nodes);
    const verificationIds: string[] = [];
    for (let index = 0; index < verificationCount; index += 1) {
      const nodeId = `nod_verify_${index + 1}`;
      verificationIds.push(nodeId);
      nodes.push({
        ...missionNode,
        node_id: nodeId,
        kind: 'verification',
        objective: acceptanceTargets[index]?.statement ?? 'verify outcomes against acceptance criteria',
        required_capabilities: [],
        depends_on: [...investigationIds],
        outputs: acceptanceTargets[index] ? [acceptanceTargets[index]!.requirement_id] : ['verified'],
        expected_evidence: [acceptanceTargets[index] ? `evd:${acceptanceTargets[index]!.requirement_id}` : 'evd:verification'],
        completion_criteria: [acceptanceTargets[index]?.statement ?? 'verification record produced'],
        verification: { required: true, method: 'acceptance_check' },
        recovery: { strategy: 'escalate', fallback_node_id: null },
      });
    }
    if (directives.recovery_nodes > 0) {
      nodes.push({
        ...missionNode,
        node_id: 'nod_recovery',
        kind: 'subtask',
        objective: 'recover from a failed node without redoing committed work',
        required_capabilities: ['reasoning'],
        depends_on: [...verificationIds.length > 0 ? verificationIds : investigationIds],
        outputs: ['recovery_record'],
        expected_evidence: ['evd:recovery'],
        verification: { required: true, method: 'recovery_check' },
        recovery: { strategy: 'escalate', fallback_node_id: null },
      });
    }
    const learningChanges = this.#applySpecialtyLearning(nodes, input.learning, verificationIds, missionNode);
    const branches = nodes
      .filter((node) => node.kind !== 'mission' && node.kind !== 'verification')
      .slice(0, PLAN_LIMITS.max_branches)
      .map((node, index) => ({
        branch_id: `brn_${index + 1}`,
        node_id: node.node_id,
        when: node.recovery.strategy === 'none' ? ('on_uncertainty' as const) : ('on_failure' as const),
        target_node_id: nodes.find((candidate) => candidate.node_id === 'nod_recovery')?.node_id ?? node.node_id,
        detail: node.recovery.strategy === 'none' ? 'keep uncertainty visible' : `route to ${node.recovery.strategy}`,
      }));
    return {
      plan: validateCognitivePlan({
        contract_version: PLANNING_CONTRACT_VERSION,
        plan_id: input.planId,
        mission_id: brief.mission_id,
        version: 1,
        status: 'proposed',
        strategy_id: strategy.strategy_id,
        objective: brief.objective,
        scope: { ...brief.scope },
        risk: brief.risk,
        budget: { ...brief.resource_limits },
        nodes,
        branches,
        revision: null,
        created_at: input.now,
        provenance: this.#options.provenance ?? DEFAULT_PROVENANCE,
      }),
      learning_changes: learningChanges,
    };
  }

  /**
   * The specialty decision point.
   *
   * A validated lesson says a team performed poorly on a kind of task and names
   * the validated replacement. The planner changes which team owns those nodes,
   * keeps the objective, scope, acceptance criteria and completion criteria
   * untouched, and requires independent verification because the lesson is
   * evidence of a failure. Anything the lesson does not cover keeps the normal
   * (empty) assignment.
   */
  #applySpecialtyLearning(
    nodes: PlanNode[],
    learning: LearningApplication,
    verificationIds: string[],
    missionTemplate: PlanNode,
  ): LearningSignalUse[] {
    const changes: LearningSignalUse[] = [];
    const signals = learning.considered.filter((adaptation) => adaptation.kind === 'capability');
    for (const signal of signals) {
      const replacement = signal.replacement;
      if (replacement === undefined || replacement.length === 0 || replacement === signal.value) {
        learning.ignored.push({ adaptation_id: signal.adaptation_id, reason: 'no_replacement' });
        continue;
      }
      const kinds = signal.task_kinds ?? [];
      for (const node of nodes) {
        if (node.kind === 'mission' || node.kind === 'verification') continue;
        if (kinds.length > 0 && !coversNode(kinds, node)) continue;
        if (node.assigned_team !== null && node.assigned_team !== signal.value) continue;
        const from = node.assigned_team;
        node.assigned_team = replacement;
        node.constraints = [...node.constraints, `learning:${signal.adaptation_id}:${signal.value}->${replacement}`];
        changes.push({
          adaptation_id: signal.adaptation_id,
          kind: 'capability',
          effect: 'team_reassigned',
          node_id: node.node_id,
          from,
          to: replacement,
          confidence: signal.confidence ?? null,
          source: signal.source ?? null,
          evidence_ids: [...signal.evidence_ids],
          reason: `${signal.value} underperformed for ${kinds.length > 0 ? kinds.join('|') : node.kind}; ${replacement} owns it instead`,
        });
      }
    }
    if (changes.length > 0 && verificationIds.length === 0) {
      const signal = learning.considered.find((adaptation) => adaptation.kind === 'capability')!;
      const nodeId = 'nod_verify_learning';
      nodes.push({
        ...missionTemplate,
        node_id: nodeId,
        kind: 'verification',
        parent_node_id: 'nod_mission',
        objective: 'independently verify work owned by a replacement team',
        required_capabilities: [],
        depends_on: changes.map((change) => change.node_id!).filter((id) => id !== nodeId),
        outputs: ['verified'],
        expected_evidence: ['evd:learning_verification'],
        completion_criteria: ['independent verification record produced'],
        verification: { required: true, method: 'independent_review' },
        recovery: { strategy: 'escalate', fallback_node_id: null },
      });
      verificationIds.push(nodeId);
      changes.push({
        adaptation_id: signal.adaptation_id,
        kind: 'capability',
        effect: 'verification_required',
        node_id: nodeId,
        from: null,
        to: 'independent_review',
        confidence: signal.confidence ?? null,
        source: signal.source ?? null,
        evidence_ids: [...signal.evidence_ids],
        reason: 'a team that already failed this task kind does not grade its own work',
      });
    }
    return changes;
  }

  #assignModels(plan: CognitivePlan): ModelAssignment[] {
    const policy = this.#options.model_intelligence.policy ?? DEFAULT_SUITABILITY_POLICY;
    const availability = this.#options.model_intelligence.availability;
    const assignments: ModelAssignment[] = [];
    const used = new Map<string, number>();
    const now = nowIso(this.#options);
    for (const node of plan.nodes) {
      if (node.kind === 'mission' || node.kind === 'verification') {
        assignments.push({ node_id: node.node_id, model_id: null, model_version: null, score: null, alternatives: [], eligible: true, reason: 'no model required' });
        continue;
      }
      const requirements = {
        contract_version: '1.0.0',
        requirements_id: `rq_${node.node_id}`,
        mission_id: plan.mission_id,
        step_id: node.node_id,
        hard: {
          capabilities: node.required_capabilities.map((capability) => ({ capability, minimum: minimumFor(capability, plan.risk), minimum_confidence: 0.2 })),
          ...(plan.risk === 'high' ? { max_uncertainty: 0.7 } : {}),
        },
        preferences: { preferred_capabilities: node.required_capabilities, risk_tolerance: plan.risk === 'high' ? ('low' as const) : ('normal' as const) } satisfies TaskPreferences,
      };
      const result = selectModel({
        requirements: requirements as never,
        profiles: this.#options.model_intelligence.profiles,
        evaluations: this.#options.model_intelligence.evaluations,
        policy,
        ...(availability ? { availability } : {}),
        now,
      });
      if (result.status === 'selected') {
        used.set(result.selected.model_id, (used.get(result.selected.model_id) ?? 0) + 1);
        assignments.push({
          node_id: node.node_id,
          model_id: result.selected.model_id,
          model_version: result.selected.version,
          score: result.score.score,
          alternatives: result.ranked.slice(1, 3).map((entry) => ({ model_id: entry.model_id, score: entry.score })),
          eligible: true,
          reason: result.score.explanation,
        });
      } else {
        assignments.push({
          node_id: node.node_id,
          model_id: null,
          model_version: null,
          score: null,
          alternatives: [],
          eligible: false,
          reason: result.exclusions.map((exclusion) => `${exclusion.model_id}:${exclusion.code}`).join('; ') || 'no eligible model',
        });
      }
    }
    return assignments;
  }
}

function toSummary(assignment: ModelAssignment): ModelAssignmentSummary {
  return { node_id: assignment.node_id, model_id: assignment.model_id, eligible: assignment.eligible, reason: assignment.reason };
}

function capabilityOf(statement: string): QualityDimension | null {
  const value = statement.replace(/^requires\s+/, '').trim();
  return (QUALITY_DIMENSIONS as readonly string[]).includes(value) ? (value as QualityDimension) : null;
}

function briefParallelism(plan: CognitivePlan): number {
  const groups = new Map<string, number>();
  for (const node of plan.nodes) {
    if (node.parallel_group !== null) groups.set(node.parallel_group, (groups.get(node.parallel_group) ?? 0) + 1);
  }
  return Math.max(0, ...groups.values());
}

export { buildMissionBrief };
