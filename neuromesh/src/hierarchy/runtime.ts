/**
 * Hierarchical mission orchestration (Phase 3 §3, §4, §5, §9).
 *
 * This is glue, not a second runtime: structure lives in the organization
 * registry, authority in M2.1, negotiation and evaluation in their own modules.
 * The orchestrator only enforces the shape of the collaboration:
 *
 * - the Central Brain delegates a mission segment to each Team Brain;
 * - a Team Brain decomposes and delegates inside its own grant;
 * - routine decisions are routed locally (the Central Brain is not invoked);
 * - work runs in bounded parallel waves with failure isolation;
 * - the Central Brain evaluates original evidence, never self-reports.
 */
import type { BrainContractV2 } from '../contracts/local-brain.js';
import type { DecisionRight } from '../contracts/brain.js';
import { AuthorityEnforcer } from '../authority/enforcer.js';
import type { DelegationGrantContract, DelegationRevocationContract } from '../authority/delegation.js';
import type { Outcome } from '../learning/contracts.js';
import type { RewardAssessment, RewardEngine } from '../learning/reward.js';
import type { OrganizationalNode } from './contracts.js';
import { nodeHasAction } from './contracts.js';
import { OrganizationRegistry } from './registry.js';
import { HierarchyError } from './errors.js';
import { assertDependencyGraph } from './dependencies.js';
import type { TaskDelegation } from './delegation.js';
import { issueTaskDelegation, revalidateDelegation, revokeDelegation } from './delegation.js';
import {
  CentralEvaluationRole,
  type EvaluationDecision,
  type InMemoryEvaluationEvidence,
  type OutcomeClaim,
  type OriginalEvidence,
  type ExecutionRecord,
} from './evaluation.js';
import { buildRewardObservation } from './evaluation.js';
import { consumeBudget, emptyAutonomyUsage, LocalDecisionLedger, routeDecision, type AutonomyPolicy, type AutonomyUsage, type DecisionRequest, type LocalDecisionRecord } from './autonomy.js';
import {
  arbitrate,
  negotiate,
  validateNegotiationOutcome,
  type ConflictRecord,
  type EscalationRecord,
  type NegotiationOutcome,
  type NegotiationPolicy,
  type NegotiationPosition,
} from './negotiation.js';
import { MISSION_CHECKPOINT_VERSION, type MissionCheckpoint } from './recovery.js';

export interface PlannedTask {
  task_id: string;
  agent_id: string;
  capability_id: string;
  action: string;
  domain: string;
  depends_on?: string[];
  /**
   * Dependencies whose artifacts enrich this task when available. They are not
   * scheduler gates: the runtime waits for `depends_on` only, and an absent
   * optional input is reported as absent rather than blocking the task.
   */
  optional_depends_on?: string[];
  evidence_ids?: string[];
  /**
   * True for the plan's final-delivery task: the one producer whose artifact is
   * the mission's final reply. It runs after every producer and is the owner of
   * the criteria the host authored for that reply.
   */
  delivery?: boolean;
  /**
   * Explicit priority per acceptance criterion. Only a criterion marked `must`
   * may block a release; an unlisted criterion carries no inferred priority, and
   * owning a criterion is not the same as marking it mandatory.
   */
  criterion_priorities?: Record<string, 'must' | 'should'>;
}

export interface TeamPlan {
  team_id: string;
  tasks: PlannedTask[];
  authority_basis?: { kind: 'grant' | 'right'; grant_id: string | null };
  decision_rights?: DecisionRight[];
}

/**
 * Which producer task(s) must satisfy one mandatory acceptance criterion.
 *
 * `task` scope means every listed owner is judged on it individually;
 * `cross_task` means it is judged once over the combined verified artifacts of
 * all owners. Ownership is recorded by the planner as part of the plan, never
 * inferred from the artifact at acceptance time.
 */
export interface CriterionOwnership {
  criterion: string;
  scope: 'task' | 'cross_task';
  owners: string[];
  /**
   * `final_delivery` marks a host-authored reply criterion owned by the plan's
   * final-delivery producer. It is still task-scoped: its owner is a real task
   * that runs and whose artifact is judged.
   */
  source: 'declared' | 'single_team_default' | 'final_delivery';
}

export interface IndependentClaimInput {
  task_id: string;
  evidence_ids: string[];
  evaluator_id: string;
  evaluator_group: string;
  claimed_outcome: Outcome;
  summary: string;
}

export interface ConflictInput {
  conflict: ConflictRecord;
  positions: NegotiationPosition[];
  /**
   * A negotiation outcome already committed for this conflict (by the host, or
   * restored from a checkpoint). When present it is replayed as-is and
   * `negotiate()` does not run again; it may not carry an arbitration decision.
   */
  negotiation?: NegotiationOutcome;
  arbitration?: { resolution: string; rationale: string; evidence_ids: string[]; authority_boundary: boolean };
}

export interface MissionPlan {
  mission_id: string;
  teams: TeamPlan[];
  local_decisions?: DecisionRequest[];
  conflicts?: ConflictInput[];
  independent_evidence?: Omit<OriginalEvidence, 'digest'>[];
  independent_claims?: IndependentClaimInput[];
  reassignment?: Record<string, string>;
  /** Present when the mission declares criteria ownership; absent plans keep mission-wide acceptance. */
  criterion_ownership?: CriterionOwnership[];
}

export interface AgentExecution {
  status: 'succeeded' | 'failed' | 'blocked';
  observed_outcome: Outcome;
  self_claimed_outcome: Outcome;
  payload: Record<string, unknown>;
  committed?: boolean;
  failure_reason?: string;
}

export interface AgentRunContext {
  mission_id: string;
  team_brain_id: string;
  delegation: TaskDelegation;
  attempt: number;
  evidence_ids: string[];
}

export type AgentRunner = (task: PlannedTask, context: AgentRunContext) => Promise<AgentExecution>;

export interface TaskOutcome {
  task_id: string;
  team_id: string;
  agent_id: string;
  attempt: number;
  status: 'succeeded' | 'failed' | 'blocked' | 'skipped_duplicate';
  execution_id: string | null;
  evidence_ids: string[];
  failure_reason: string | null;
}

export interface MissionOutcome {
  mission_id: string;
  organization_revision: number;
  teams: { team_id: string; delegation_id: string; task_count: number }[];
  tasks: TaskOutcome[];
  delegations: TaskDelegation[];
  evaluation: EvaluationDecision;
  arbitration: EscalationRecord[];
  negotiation: NegotiationOutcome[];
  /** How many negotiations this run computed versus replayed from a committed outcome. */
  negotiation_sources: { computed: number; replayed: number };
  local_decisions: LocalDecisionRecord[];
  central_invocations: number;
  evidence_ids: string[];
  duplicate_work_prevented: string[];
  reward_assessments: RewardAssessment[];
  organization_change_revision: number | null;
}

export interface RuntimeOptions {
  mission_id: string;
  central_brain: BrainContractV2;
  registry: OrganizationRegistry;
  brain_contracts: readonly BrainContractV2[];
  evidence: InMemoryEvaluationEvidence;
  evaluation: CentralEvaluationRole;
  run_agent: AgentRunner;
  grants?: readonly DelegationGrantContract[];
  revocations?: readonly DelegationRevocationContract[];
  autonomy_policy?: AutonomyPolicy;
  negotiation_policy?: NegotiationPolicy;
  reward_engine?: RewardEngine;
  now?: () => string;
  max_parallel?: number;
  max_tasks?: number;
}

const DEFAULT_AUTONOMY_POLICY = {
  policy_id: 'pol_default_autonomy',
  version: '1.0.0',
  routine_areas: ['local_planning', 'task_decomposition', 'delegation', 'agent_assignment', 'local_execution_authorization', 'evidence_acceptance'] as const,
  always_central_areas: ['mission_governance', 'mission_evaluation', 'department_formation', 'global_resource_arbitration', 'cross_domain_coordination', 'policy_enforcement', 'escalation_handling'] as const,
  max_local_decisions: 64,
  max_local_cost: 1000,
  escalate_irreversible: true,
};

/** Bounded concurrency without timers: a fixed worker count over a sorted queue. */
async function runBounded<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await run(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

export class HierarchicalRuntime {
  readonly #options: RuntimeOptions;
  readonly #centralNode: OrganizationalNode;
  readonly #now: () => string;
  readonly #enforcer: AuthorityEnforcer;
  readonly #brains: Map<string, BrainContractV2>;
  readonly #delegations: TaskDelegation[] = [];
  readonly #attempts = new Map<string, number>();
  readonly #completed = new Set<string>();
  readonly #evidenceIds = new Set<string>();
  readonly #claims: OutcomeClaim[] = [];
  readonly #ledger = new LocalDecisionLedger();
  readonly #usage = new Map<string, AutonomyUsage>();
  readonly #evalContextId: string;
  readonly #execContextIds = new Set<string>();
  #rewardAssessments: RewardAssessment[] = [];
  #organizationChangeRevision: number | null = null;

  constructor(options: RuntimeOptions) {
    if (options.max_parallel !== undefined && (options.max_parallel < 1 || options.max_parallel > 16)) {
      throw new HierarchyError('invalid_contract', 'max_parallel must be in [1,16]');
    }
    const centralNode = options.registry.get(options.central_brain.brain_id);
    if (!centralNode) throw new HierarchyError('not_found', 'the Central Brain is not in the organization');
    if (centralNode.node_kind !== 'central_brain') throw new HierarchyError('invalid_hierarchy', 'central_brain must be a central node');
    if (centralNode.lifecycle !== 'active') throw new HierarchyError('invalid_hierarchy', 'the Central Brain must be active');
    this.#options = options;
    this.#centralNode = centralNode;
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#enforcer = new AuthorityEnforcer({ brains: options.brain_contracts, grants: options.grants ?? [], revocations: options.revocations ?? [] });
    this.#brains = new Map(options.brain_contracts.map((brain) => [brain.brain_id, brain]));
    const context = options.evaluation.openContext({
      context_id: 'ctx_central_eval',
      kind: 'evaluation',
      purpose: 'central independent evaluation of mission outcomes',
    });
    this.#evalContextId = context.context_id;
    const exec = options.evaluation.openContext({ context_id: 'ctx_central_exec', kind: 'execution', purpose: 'central execution context' });
    this.#execContextIds.add(exec.context_id);
  }

  get delegations(): TaskDelegation[] {
    return this.#delegations.map((delegation) => ({
      ...delegation,
      delegate: { ...delegation.delegate },
      decision_rights: [...delegation.decision_rights],
      authorized_capabilities: delegation.authorized_capabilities.map((capability) => ({ ...capability, actions: [...capability.actions] })),
      scope: { ...delegation.scope, domains: [...delegation.scope.domains], mission_ids: [...delegation.scope.mission_ids], team_ids: [...delegation.scope.team_ids], unit_ids: [...delegation.scope.unit_ids] },
      constraints: [...delegation.constraints],
      evidence_requirements: { ...delegation.evidence_requirements },
    }));
  }

  private delegationContext() {
    return {
      registry: this.#options.registry,
      brains: this.#options.brain_contracts,
      grants: this.#options.grants ?? [],
      revocations: this.#options.revocations ?? [],
      delegations: this.#delegations,
      now: this.#now(),
    };
  }

  private team(teamId: string): BrainContractV2 {
    const brain = this.#brains.get(teamId);
    if (!brain) throw new HierarchyError('not_found', `team brain ${teamId} is not registered`);
    if (brain.type !== 'team') throw new HierarchyError('invalid_hierarchy', `${teamId} is not a Team Brain`);
    return brain;
  }

  /** Central Brain delegates a mission segment to a Team Brain. */
  delegateSegment(
    teamId: string,
    input: {
      authority_basis?: TaskDelegation['authority_basis'];
      decision_rights?: DecisionRight[];
      expires_in_ms?: number;
      task_id?: string;
    } = {},
  ): TaskDelegation {
    const node = this.#options.registry.require(teamId);
    const issuedAt = this.#now();
    const delegation = issueTaskDelegation(
      {
        delegation_id: `dlg_${this.#options.mission_id.replace(/^mis_/, '')}_${teamId.replace(/^brn_/, '')}`,
        mission_id: this.#options.mission_id,
        task_id: input.task_id ?? `segment_${teamId}`,
        delegator_brain_id: this.#options.central_brain.brain_id,
        delegate: { kind: 'brain', id: teamId },
        authority_basis: input.authority_basis ?? { kind: 'right', grant_id: null },
        decision_rights: input.decision_rights ?? ['mission.plan', 'mission.assign'],
        authorized_capabilities: node.capabilities.map((capability) => ({
          capability_id: capability.capability_id,
          actions: [...capability.actions],
        })),
        scope: {
          domains: [...node.scope.domains],
          mission_ids: [...new Set([...node.scope.mission_ids, this.#options.mission_id])],
          team_ids: [...new Set([...node.scope.team_ids, teamId])],
          unit_ids: [...node.scope.unit_ids],
        },
        evidence_requirements: { min_evidence: 1, required_level: 'executed', independent: true },
        issued_at: issuedAt,
        expires_at: new Date(Date.parse(issuedAt) + (input.expires_in_ms ?? 3_600_000)).toISOString(),
        provenance: {
          origin: 'generated',
          sources: [{ kind: 'internal-note', title: `delegated by ${this.#options.central_brain.brain_id}` }],
          notes: 'task delegation issued by the hierarchical runtime',
        },
      },
      this.delegationContext(),
    );
    this.#delegations.push(delegation);
    return delegation;
  }

  /** Team Brain delegates one task to a specialist inside its own grant. */
  delegateTask(teamId: string, task: PlannedTask, options: { attempted_attempt?: number } = {}): TaskDelegation {
    const team = this.team(teamId);
    const teamNode = this.#options.registry.require(teamId);
    const agent = this.#options.registry.require(task.agent_id);
    if (agent.node_kind !== 'specialist_agent') throw new HierarchyError('invalid_hierarchy', `${task.agent_id} is not a specialist agent`);
    if (agent.parent_node_id !== teamId) {
      throw new HierarchyError('authority_escalation', `${task.agent_id} does not belong to ${teamId}`);
    }
    const parent = this.#delegations.find((delegation) => delegation.delegate.id === teamId && delegation.delegator_brain_id === this.#options.central_brain.brain_id);
    if (!parent) throw new HierarchyError('unauthorized', 'the team has no active mission delegation from the Central Brain');
    const validation = revalidateDelegation(parent, this.delegationContext());
    if (!validation.valid) throw new HierarchyError('delegation_revoked', 'the team delegation is not valid', { reasons: validation.reasons });
    const issuedAt = this.#now();
    const attempt = options.attempted_attempt ?? (this.#attempts.get(task.task_id) ?? 0) + 1;
    const delegation = issueTaskDelegation(
      {
        delegation_id: `dlg_${task.agent_id.replace(/^agt_/, '')}_${task.task_id}_${attempt}`,
        mission_id: this.#options.mission_id,
        task_id: task.task_id,
        delegator_brain_id: team.brain_id,
        delegate: { kind: 'agent', id: task.agent_id },
        authority_basis: { kind: 'right', grant_id: null },
        decision_rights: ['mission.plan'],
        authorized_capabilities: [{ capability_id: task.capability_id, actions: [task.action] }],
        scope: {
          domains: [task.domain],
          mission_ids: [this.#options.mission_id],
          team_ids: [teamId],
          unit_ids: [],
        },
        constraints: [`single task ${task.task_id}`],
        evidence_requirements: { min_evidence: 1, required_level: 'executed', independent: false },
        issued_at: issuedAt,
        expires_at: new Date(Date.parse(issuedAt) + 1_800_000).toISOString(),
        parent_delegation_id: parent.delegation_id,
        provenance: {
          origin: 'generated',
          sources: [{ kind: 'internal-note', title: `delegated by ${team.brain_id}` }],
          notes: 'task delegation issued by the hierarchical runtime',
        },
      },
      this.delegationContext(),
    );
    this.#delegations.push(delegation);
    return delegation;
  }

  /** Replaces a Team Brain while keeping mission continuity and scope boundaries. */
  replaceTeamBrain(teamId: string, replacementInput: unknown): { revision: number; delegation: TaskDelegation } {
    const replacement = this.#options.registry.replace(teamId, replacementInput);
    const delegation = this.delegateSegment(replacement.node_id, { expires_in_ms: 3_600_000 });
    this.#organizationChangeRevision = this.#options.registry.revision;
    return { revision: this.#options.registry.revision, delegation };
  }

  private validatePlan(plan: MissionPlan): void {
    if (!plan || typeof plan !== 'object' || plan.mission_id !== this.#options.mission_id) {
      throw new HierarchyError('invalid_contract', 'plan belongs to another mission');
    }
    // The canonical validator is the structural gate: it refuses malformed
    // `teams`/`tasks`, duplicate task identity and alternate dependency forms
    // with typed issues before any scheduler code reads the plan.
    assertDependencyGraph(plan);
    const maxTasks = this.#options.max_tasks ?? 64;
    if (plan.teams.length > 16) throw new HierarchyError('limit_exceeded', 'a mission may involve at most 16 teams');
    const seen = new Set<string>();
    let count = 0;
    for (const team of plan.teams) {
      if (seen.has(team.team_id)) throw new HierarchyError('invalid_contract', `team ${team.team_id} is planned twice`);
      seen.add(team.team_id);
      this.team(team.team_id);
      for (const task of team.tasks) {
        count += 1;
        if (count > maxTasks) throw new HierarchyError('limit_exceeded', `a mission may run at most ${maxTasks} tasks`);
      }
    }
  }

  private async recordEvidence(
    teamId: string,
    task: PlannedTask,
    attempt: number,
    execution: AgentExecution,
    executionId: string,
  ): Promise<{ evidenceId: string; committed: boolean }> {
    const producedAt = this.#now();
    const payload = {
      task_id: task.task_id,
      attempt,
      team_id: teamId,
      agent_id: task.agent_id,
      status: execution.status,
      observed_outcome: execution.observed_outcome,
      self_claimed_outcome: execution.self_claimed_outcome,
      ...execution.payload,
      produced_at: producedAt,
    };
    const record = await this.#options.evidence.putEvidence({
      evidence_id: await this.#uniqueEvidenceId(`evd_${task.task_id}_${attempt}_self`),
      mission_id: this.#options.mission_id,
      task_id: task.task_id,
      attempt_id: executionId,
      producer_brain_id: teamId,
      producer_agent_id: task.agent_id,
      producer_context_id: `ctx_team_${teamId}`,
      producer_kind: 'self',
      evidence_level: execution.status === 'succeeded' ? 'executed' : 'failed',
      claimed_outcome: execution.self_claimed_outcome,
      observed_outcome: execution.observed_outcome,
      payload,
      produced_at: producedAt,
      supersedes: null,
    });
    this.#evidenceIds.add(record.evidence_id);
    const committed = execution.status === 'succeeded' && (execution.committed ?? true);
    this.#options.evidence.putExecution({
      task_id: task.task_id,
      attempt_id: executionId,
      agent_id: task.agent_id,
      brain_id: teamId,
      context_id: `ctx_team_${teamId}`,
      status: execution.status === 'blocked' ? 'blocked' : execution.status === 'failed' ? 'failed' : 'succeeded',
      committed,
      evidence_ids: [record.evidence_id],
      started_at: producedAt,
      ended_at: producedAt,
    });
    if (committed) this.#completed.add(task.task_id);
    return { evidenceId: record.evidence_id, committed };
  }

  /**
   * Evidence identities are append-only. When a recovery re-runs an attempt
   * whose record already exists, the new execution gets its own identity
   * instead of overwriting the committed record of the earlier one.
   */
  async #uniqueEvidenceId(base: string): Promise<string> {
    if (!(await this.#options.evidence.read(base))) return base;
    for (let retry = 2; retry <= 128; retry += 1) {
      const candidate = `${base}_r${retry}`;
      if (!(await this.#options.evidence.read(candidate))) return candidate;
    }
    throw new HierarchyError('limit_exceeded', `too many executions of ${base}`);
  }

  private makeClaim(task: PlannedTask, teamId: string, evidenceId: string, outcome: Outcome, at: string): OutcomeClaim {
    const claim: OutcomeClaim = {
      claim_id: `clm_${teamId.replace(/^brn_/, '')}_${task.task_id}_${this.#attempts.get(task.task_id) ?? 1}`,
      task_id: task.task_id,
      brain_id: teamId,
      context_id: `ctx_team_${teamId}`,
      evaluator_id: `self_${teamId}`,
      evaluator_group: teamId,
      evaluator_kind: 'producer',
      claimed_outcome: outcome,
      confidence: 0.9,
      evidence_ids: [evidenceId],
      summary: `team ${teamId} reports ${outcome} for ${task.task_id}`,
      claimed_at: at,
    };
    this.#claims.push(claim);
    return claim;
  }

  async run(plan: MissionPlan): Promise<MissionOutcome> {
    this.validatePlan(plan);
    const startedAt = this.#now();
    const activeDelegations = new Map<string, TaskDelegation>();

    for (const team of plan.teams) {
      const delegation = this.delegateSegment(team.team_id, {
        ...(team.authority_basis ? { authority_basis: team.authority_basis } : {}),
        ...(team.decision_rights ? { decision_rights: team.decision_rights } : {}),
      });
      activeDelegations.set(team.team_id, delegation);
      this.#execContextIds.add(`ctx_team_${team.team_id}`);
    }

    for (const evidence of plan.independent_evidence ?? []) {
      const record = await this.#options.evidence.putEvidence(evidence);
      this.#evidenceIds.add(record.evidence_id);
    }

    const duplicateWorkPrevented: string[] = [];
    const executedOnce = new Set<string>();
    const taskOutcomes = new Map<string, TaskOutcome>();
    const failures: { task_id: string; reason: string }[] = [];

    const runTask = async (team: TeamPlan, task: PlannedTask): Promise<TaskOutcome> => {
      if (executedOnce.has(task.task_id) || this.#completed.has(task.task_id)) {
        duplicateWorkPrevented.push(task.task_id);
        const outcome: TaskOutcome = {
          task_id: task.task_id,
          team_id: team.team_id,
          agent_id: task.agent_id,
          attempt: this.#attempts.get(task.task_id) ?? 1,
          status: 'skipped_duplicate',
          execution_id: null,
          evidence_ids: [],
          failure_reason: 'already committed; duplicate execution refused',
        };
        taskOutcomes.set(task.task_id, outcome);
        return outcome;
      }
      executedOnce.add(task.task_id);
      const attempt = (this.#attempts.get(task.task_id) ?? 0) + 1;
      this.#attempts.set(task.task_id, attempt);
      const delegation = this.delegateTask(team.team_id, task, { attempted_attempt: attempt });
      const executionId = `exec_${task.task_id}_${attempt}`;
      const execution = await this.#options.run_agent(task, {
        mission_id: this.#options.mission_id,
        team_brain_id: team.team_id,
        delegation,
        attempt,
        evidence_ids: [...(task.evidence_ids ?? [])],
      });
      const { evidenceId, committed } = await this.recordEvidence(team.team_id, task, attempt, execution, executionId);
      const at = this.#now();
      this.makeClaim(task, team.team_id, evidenceId, execution.self_claimed_outcome, at);
      const status =
        execution.status === 'succeeded' && committed
          ? 'succeeded'
          : execution.status === 'blocked'
            ? 'blocked'
            : 'failed';
      const outcome: TaskOutcome = {
        task_id: task.task_id,
        team_id: team.team_id,
        agent_id: task.agent_id,
        attempt,
        status,
        execution_id: executionId,
        evidence_ids: [evidenceId],
        failure_reason: execution.failure_reason ?? (status === 'failed' ? 'execution failed' : null),
      };
      taskOutcomes.set(task.task_id, outcome);
      if (status !== 'succeeded') failures.push({ task_id: task.task_id, reason: outcome.failure_reason ?? 'failed' });
      return outcome;
    };

    const pending = new Map<string, { team: TeamPlan; task: PlannedTask }>();
    for (const team of plan.teams) {
      for (const task of team.tasks) {
        if (!pending.has(task.task_id)) pending.set(task.task_id, { team, task });
      }
    }
    while (pending.size > 0) {
      const ready: { team: TeamPlan; task: PlannedTask }[] = [];
      for (const entry of [...pending.values()].sort((left, right) => left.task.task_id.localeCompare(right.task.task_id))) {
        const { team, task } = entry;
        const dependencies = task.depends_on ?? [];
        const settled = dependencies.every((dependency) => taskOutcomes.has(dependency));
        if (!settled) continue;
        const failedDependency = dependencies.find((dependency) => {
          const status = taskOutcomes.get(dependency)?.status;
          return status !== 'succeeded' && status !== 'skipped_duplicate';
        });
        if (failedDependency) {
          taskOutcomes.set(task.task_id, {
            task_id: task.task_id,
            team_id: team.team_id,
            agent_id: task.agent_id,
            attempt: 0,
            status: 'blocked',
            execution_id: null,
            evidence_ids: [],
            failure_reason: `dependency ${failedDependency} did not succeed`,
          });
          failures.push({ task_id: task.task_id, reason: `dependency ${failedDependency} did not succeed` });
          pending.delete(task.task_id);
          continue;
        }
        ready.push(entry);
      }
      if (ready.length === 0) {
        if (pending.size > 0) throw new HierarchyError('invalid_contract', `task dependencies contain a cycle (${[...pending.keys()].sort().join(', ')})`);
        break;
      }
      const limit = this.#options.max_parallel ?? 4;
      await runBounded(ready, limit, async ({ team, task }) => {
        pending.delete(task.task_id);
        return runTask(team, task);
      });
    }

    const localDecisions: LocalDecisionRecord[] = [];
    let centralInvocations = 0;
    const autonomyPolicy = this.#options.autonomy_policy ?? (DEFAULT_AUTONOMY_POLICY as unknown as AutonomyPolicy);
    for (const request of plan.local_decisions ?? []) {
      const brain = this.#brains.get(request.brain_id);
      if (!brain) throw new HierarchyError('not_found', `decision brain ${request.brain_id} is not registered`);
      const usage = this.#usage.get(request.brain_id) ?? emptyAutonomyUsage();
      const route = routeDecision(request, autonomyPolicy, this.#enforcer, { brain, now: this.#now() }, usage);
      localDecisions.push(this.#ledger.record(route, request, this.#now()));
      if (route.disposition === 'local') this.#usage.set(request.brain_id, consumeBudget(usage, request));
      if (route.central_required) centralInvocations += 1;
    }

    const negotiations: NegotiationOutcome[] = [];
    const arbitration: EscalationRecord[] = [];
    const negotiationSources = { computed: 0, replayed: 0 };
    const seenConflicts = new Set<string>();
    for (const conflict of plan.conflicts ?? []) {
      const conflictId = conflict.conflict.conflict_id;
      if (seenConflicts.has(conflictId)) {
        throw new HierarchyError('invalid_contract', `conflict ${conflictId} is planned twice; one conflict has one negotiation`);
      }
      seenConflicts.add(conflictId);
      const outcome = conflict.negotiation
        ? validateNegotiationOutcome(conflict.negotiation, conflict.conflict, conflict.positions)
        : negotiate(conflict.conflict, conflict.positions, this.#options.negotiation_policy, this.#now());
      if (conflict.negotiation) negotiationSources.replayed += 1;
      else negotiationSources.computed += 1;
      negotiations.push(outcome);
      if (outcome.status === 'escalated') {
        if (!outcome.escalation) throw new HierarchyError('invalid_contract', 'an escalated conflict must carry an escalation record');
        if (!conflict.arbitration) throw new HierarchyError('negotiation_unresolved', 'an unresolved global conflict needs a Central Brain decision');
        const decided = arbitrate(
          outcome.escalation,
          {
            decision_id: `dec_${conflict.conflict.conflict_id.replace(/^cfl_/, '')}`,
            arbitrator_brain_id: this.#options.central_brain.brain_id,
            resolution: conflict.arbitration.resolution,
            rationale: conflict.arbitration.rationale,
            evidence_ids: conflict.arbitration.evidence_ids,
            authority_boundary: conflict.arbitration.authority_boundary,
            decided_at: this.#now(),
          },
          this.#options.central_brain.brain_id,
        );
        arbitration.push(decided);
        centralInvocations += 1;
      }
    }

    const independentClaims: OutcomeClaim[] = [];
    for (const claim of plan.independent_claims ?? []) {
      const record: OutcomeClaim = {
        claim_id: `clm_independent_${claim.task_id}_${claim.evaluator_id.replace(/[^A-Za-z0-9]/g, '_')}`,
        task_id: claim.task_id,
        brain_id: claim.evaluator_id,
        context_id: `ctx_independent_${claim.evaluator_group}`,
        evaluator_id: claim.evaluator_id,
        evaluator_group: claim.evaluator_group,
        evaluator_kind: 'independent',
        claimed_outcome: claim.claimed_outcome,
        confidence: 1,
        evidence_ids: [...claim.evidence_ids],
        summary: claim.summary,
        claimed_at: this.#now(),
      };
      claim.evidence_ids.forEach((id) => this.#evidenceIds.add(id));
      independentClaims.push(record);
    }

    const evaluation = await this.#options.evaluation.evaluate({
      mission_id: this.#options.mission_id,
      task_ids: [...taskOutcomes.keys()].sort(),
      claims: [...this.#claims, ...independentClaims],
      executing_context_ids: [...this.#execContextIds],
      evaluation_context_id: this.#evalContextId,
      minority_findings: negotiations.flatMap((outcome) => outcome.minority_findings),
      decided_at: this.#now(),
    });

    this.#rewardAssessments = [];
    if (this.#options.reward_engine) {
      for (const team of plan.teams) {
        const observation = buildRewardObservation(evaluation, {
          reward_id: `rwd_${this.#options.mission_id.replace(/^mis_/, '')}_${team.team_id.replace(/^brn_/, '')}`,
          brain_id: team.team_id,
          subject_id: team.team_id,
          domain: team.tasks[0]?.domain ?? team.team_id,
          observed_at: this.#now(),
        });
        this.#rewardAssessments.push(await this.#options.reward_engine.assess(observation));
      }
    }

    return {
      mission_id: this.#options.mission_id,
      organization_revision: this.#options.registry.revision,
      teams: plan.teams.map((team) => ({
        team_id: team.team_id,
        delegation_id: activeDelegations.get(team.team_id)!.delegation_id,
        task_count: team.tasks.length,
      })),
      tasks: [...taskOutcomes.values()].sort((left, right) => left.task_id.localeCompare(right.task_id)),
      delegations: this.delegations,
      evaluation,
      arbitration,
      negotiation: negotiations,
      negotiation_sources: negotiationSources,
      local_decisions: localDecisions,
      central_invocations: centralInvocations,
      evidence_ids: [...this.#evidenceIds].sort(),
      duplicate_work_prevented: [...new Set(duplicateWorkPrevented)].sort(),
      reward_assessments: this.#rewardAssessments,
      organization_change_revision: this.#organizationChangeRevision,
    };
  }

  checkpoint(input: { taken_at?: string } = {}): MissionCheckpoint {
    return {
      contract_version: MISSION_CHECKPOINT_VERSION,
      mission_id: this.#options.mission_id,
      revision: this.#delegations.length,
      organization: this.#options.registry.snapshot(),
      completed_task_ids: [...this.#completed].sort(),
      task_attempts: Object.fromEntries([...this.#attempts.entries()].sort(([left], [right]) => left.localeCompare(right))),
      delegations: this.delegations,
      evidence_ids: [...this.#evidenceIds].sort(),
      claims: this.#claims.map((claim) => ({ ...claim, evidence_ids: [...claim.evidence_ids] })),
      execution_record_ids: [],
      taken_at: input.taken_at ?? this.#now(),
    };
  }

  /** Revokes a delegation and revalidates it, used before reassignment. */
  revokeDelegationFor(delegationId: string, reason: string): TaskDelegation {
    const index = this.#delegations.findIndex((delegation) => delegation.delegation_id === delegationId);
    if (index < 0) throw new HierarchyError('not_found', `delegation ${delegationId} is not known`);
    const revoked = revokeDelegation(this.#delegations[index]!, {
      by_brain_id: this.#delegations[index]!.delegator_brain_id,
      at: this.#now(),
      reason,
    });
    this.#delegations[index] = revoked;
    return revoked;
  }

  /** Whether a task capability exists on the agent at all: no implicit escalation. */
  assertAgentCapability(agentId: string, task: PlannedTask): void {
    const node = this.#options.registry.require(agentId);
    if (!nodeHasAction(node, task.capability_id, task.action)) {
      throw new HierarchyError('capability_missing', `${agentId} does not declare ${task.capability_id}.${task.action}`);
    }
  }

  completedTaskIds(): string[] {
    return [...this.#completed].sort();
  }

  attempts(): Record<string, number> {
    return Object.fromEntries([...this.#attempts.entries()].sort(([left], [right]) => left.localeCompare(right)));
  }

  startedAt(plan: MissionPlan): string {
    return plan.mission_id === this.#options.mission_id ? this.#now() : this.#now();
  }
}
