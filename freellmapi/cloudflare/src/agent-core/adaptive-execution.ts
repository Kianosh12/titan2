/**
 * Adaptive execution adapter (Stage 3).
 *
 * Binds the NeuroMesh execution library to one real team run: it builds the
 * versioned execution graph from the accepted `ExecutionPlan`, matches every
 * settled result to the task version it was launched for, turns a measured
 * failure into an evidence-linked revision through the existing Agent Registry,
 * and routes specialists through the adaptive model router. Nothing here
 * re-plans from scratch and nothing bypasses the scheduler: a revision only
 * changes the graph the existing loop walks.
 */
import {
  AdaptiveModelRouter,
  ExecutionRevisionController,
  createExecutionGraph,
  createExecutionNode,
  type ExecutionGraph,
  type ExecutionNode,
  type ExecutionRevisionPolicy,
  type GraphChange,
  type NodeObservation,
  type RevisionProposal,
  type RevisionRecord,
  type RouteCandidate,
  type AdaptiveRoutingPolicy,
  type RouteDecision,
  DEFAULT_ROUTING_POLICY,
} from '../../../../neuromesh/src/execution/index.js';
import type { AgentRegistry } from './agent-registry.js';
import type { AgentId, ExecutionPlan, PlannedTask, TaskResult } from './contracts.js';
import type { SpecialistProfile } from './personas.js';

export interface AdaptiveExecutionOptions {
  mission_id: string;
  revision_policy?: Partial<ExecutionRevisionPolicy>;
  route_candidates?: RouteCandidate[];
  routing_policy?: Partial<AdaptiveRoutingPolicy>;
  /** Durable write of a revision (plan document); failures are the caller's to report. */
  persist_revision?: (record: RevisionRecord, graph: ExecutionGraph, plan: ExecutionPlan) => Promise<void> | void;
}

export interface RevisionApplication {
  applied: boolean;
  record: RevisionRecord | null;
  reason: string | null;
  rejection_code: string | null;
  /** Task ids whose definition changed and that must run again. */
  requeue: string[];
  /** Tasks the revision added to the graph, already appended to the plan. */
  added: PlannedTask[];
}

function plannedTaskFromNode(node: ExecutionNode, template: PlannedTask | undefined): PlannedTask {
  return {
    task_id: node.node_id,
    agent_id: node.agent_id as AgentId,
    objective: node.objective,
    expected_output: template?.expected_output ?? node.objective,
    depends_on: [...node.depends_on],
    acceptance_criteria: [...(template?.acceptance_criteria ?? [])],
    ...(node.required_tools.length > 0 ? { required_tools: [...node.required_tools] } : {}),
    ...(template?.requirement_ids ? { requirement_ids: [...template.requirement_ids] } : {}),
    ...(template?.acceptance_criterion_refs ? { acceptance_criterion_refs: [...template.acceptance_criterion_refs] } : {}),
    ...(template?.resource_ids ? { resource_ids: [...template.resource_ids] } : {}),
    ...(template?.policy ? { policy: template.policy } : {}),
  };
}

function observationFor(task: PlannedTask, result: TaskResult, taskVersion: number, observedAt: string): NodeObservation {
  const status = result.status === 'completed'
    ? 'completed'
    : result.status === 'failed'
      ? 'failed'
      : result.status === 'blocked'
        ? 'blocked'
        : 'cancelled';
  return {
    node_id: task.task_id,
    status,
    task_version: taskVersion,
    error: result.error,
    evidence_ids:
      status === 'completed'
        ? [`task:${task.task_id}:completed:attempt${result.attempts}`]
        : [`task:${task.task_id}:${status}:attempt${result.attempts}`],
    observed_at: observedAt,
    missing_capabilities: [],
  };
}

export class AdaptiveExecutionRun {
  readonly #plan: ExecutionPlan;
  readonly #registry: AgentRegistry;
  readonly #options: AdaptiveExecutionOptions;
  readonly #controller: ExecutionRevisionController;
  readonly #router: AdaptiveModelRouter | null;
  #graph: ExecutionGraph;
  readonly #selectedModel = new Map<string, string | null>();
  readonly #revisionAttempted = new Set<string>();
  #lastProposal: RevisionProposal | null = null;

  constructor(plan: ExecutionPlan, registry: AgentRegistry, options: AdaptiveExecutionOptions) {
    this.#plan = plan;
    this.#registry = registry;
    this.#options = options;
    this.#controller = new ExecutionRevisionController({
      max_revisions: options.revision_policy?.max_revisions ?? 4,
      max_identical_revisions: options.revision_policy?.max_identical_revisions ?? 1,
      max_model_switches: options.revision_policy?.max_model_switches ?? 2,
      max_nodes: options.revision_policy?.max_nodes ?? 64,
    });
    this.#router =
      options.route_candidates && options.route_candidates.length > 0
        ? new AdaptiveModelRouter({ ...DEFAULT_ROUTING_POLICY, ...options.routing_policy })
        : null;
    const createdAt = new Date().toISOString();
    this.#graph = createExecutionGraph({
      mission_id: options.mission_id,
      created_at: createdAt,
      nodes: plan.tasks.map((task) =>
        createExecutionNode({
          node_id: task.task_id,
          agent_id: task.agent_id,
          objective: task.objective,
          depends_on: task.depends_on,
          required_tools: task.required_tools ?? [],
        }),
      ),
    });
    this.stamp();
  }

  graph(): ExecutionGraph {
    return this.#graph;
  }

  taskVersion(taskId: string): number {
    return this.#graph.nodes.find((node) => node.node_id === taskId)?.task_version ?? 0;
  }

  /** Writes the current graph identity onto the real plan tasks (additive fields). */
  stamp(): void {
    for (const task of this.#plan.tasks) {
      const node = this.#graph.nodes.find((candidate) => candidate.node_id === task.task_id);
      if (!node) continue;
      task.graph_version = this.#graph.graph_version;
      task.task_version = node.task_version;
    }
  }

  /** Accepts a result only for the version it was launched for. */
  settle(result: TaskResult, launchedVersion: number): 'accepted' | 'stale' {
    const node = this.#graph.nodes.find((candidate) => candidate.node_id === result.task_id);
    if (!node) return 'accepted';
    return node.task_version === launchedVersion ? 'accepted' : 'stale';
  }

  routeFor(profile: SpecialistProfile, taskId: string, requested: string | null): string | null {
    if (!this.#router) return requested;
    const candidates = this.#options.route_candidates ?? [];
    if (candidates.length === 0 && requested === null) return requested;
    const decision: RouteDecision = this.#router.decide({ requested, candidates });
    this.#selectedModel.set(taskId, decision.model_id);
    return decision.model_id;
  }

  lastDecision(): RouteDecision | null {
    return this.#router?.history().at(-1) ?? null;
  }

  observeModel(taskId: string, status: string, latencyMs: number): void {
    const model = this.#selectedModel.get(taskId);
    if (!this.#router || !model) return;
    const provider = this.#options.route_candidates?.find((candidate) => candidate.model_id === model)?.provider ?? 'requested';
    this.#router.observe({
      model_id: model,
      provider,
      outcome: status === 'completed' ? 'success' : status === 'blocked' ? 'refused' : 'failure',
      latency_ms: latencyMs,
      at: new Date().toISOString(),
    });
  }

  records(): RevisionRecord[] {
    return this.#controller.history(this.#options.mission_id);
  }

  lastProposal(): RevisionProposal | null {
    return this.#lastProposal;
  }

  revisionLimit(): number {
    return this.#controller.policy().max_revisions;
  }

  /**
   * Turns measured failures into at most one declared revision. The change set
   * is computed from real evidence: a failed node is reassigned through the
   * Agent Registry's capability scoring, and every dependent the failure
   * cancelled is re-versioned so it runs against the new node.
   */
  revise(results: Map<string, TaskResult>, options: { now?: string; tried?: Map<string, Set<string>> } = {}): RevisionApplication {
    const now = options.now ?? new Date().toISOString();
    const observations: NodeObservation[] = [];
    for (const task of this.#plan.tasks) {
      const result = results.get(task.task_id);
      if (!result) continue;
      const version = task.task_version ?? this.taskVersion(task.task_id);
      observations.push(observationFor(task, result, version, now));
    }

    const failed = [...results.values()].find(
      (result) =>
        result.status === 'failed' &&
        !this.#revisionAttempted.has(result.task_id) &&
        this.#graph.nodes.some((node) => node.node_id === result.task_id),
    );
    if (!failed) return this.noRevision('no measurable failure to revise');
    if (this.#controller.revisionCount(this.#options.mission_id) >= this.revisionLimit()) {
      return { applied: false, record: null, reason: 'revision budget exhausted', rejection_code: 'revision_limit', requeue: [], added: [] };
    }

    const failedNode = this.#graph.nodes.find((node) => node.node_id === failed.task_id);
    if (!failedNode) return this.noRevision('the failed task is not part of the execution graph');
    const evidenceId = observations.find((observation) => observation.node_id === failed.task_id)?.evidence_ids[0];
    const excluded = new Set<string>([failed.agent_id, ...(options.tried?.get(failed.task_id) ?? [])]);
    const alternate = this.#registry.reassign(failedNode.agent_id as AgentId, excluded, {
      required_tools: failedNode.required_tools,
      text: failedNode.objective,
    });
    this.#revisionAttempted.add(failed.task_id);
    if (!alternate || alternate === failedNode.agent_id) {
      return {
        applied: false,
        record: null,
        reason: 'no compatible specialist for a reassignment (controlled stop)',
        rejection_code: null,
        requeue: [],
        added: [],
      };
    }

    const changes: GraphChange[] = [{ kind: 'reassign', node: { ...failedNode, agent_id: alternate } }];
    const requeue: string[] = [failedNode.node_id];
    for (const dependent of this.#graph.nodes) {
      if (!dependent.depends_on.includes(failedNode.node_id)) continue;
      const dependentResult = results.get(dependent.node_id);
      if (!dependentResult || dependentResult.status === 'completed') continue;
      changes.push({ kind: 'modify', node: dependent });
      requeue.push(dependent.node_id);
    }

    const proposal: RevisionProposal = {
      mission_id: this.#options.mission_id,
      expected_graph_version: this.#graph.graph_version,
      trigger: 'capability_failure',
      reason: `task ${failedNode.node_id} failed (${failed.error ?? 'no detail'}); reassigned to ${alternate} by capability overlap`,
      evidence_ids: evidenceId ? [evidenceId] : [`task:${failedNode.node_id}:failed:attempt${failed.attempts}`],
      changes,
      observed_at: now,
    };
    this.#lastProposal = proposal;
    const outcome = this.#controller.revise(proposal, { graph: this.#graph, observations, now });
    if (outcome.status === 'rejected') {
      return { applied: false, record: null, reason: outcome.issues.join('; '), rejection_code: outcome.code, requeue: [], added: [] };
    }

    this.#graph = outcome.graph;
    this.applyToPlan(outcome.record);
    this.stamp();
    return { applied: true, record: outcome.record, reason: null, rejection_code: null, requeue, added: [] };
  }

  private applyToPlan(record: RevisionRecord): void {
    for (const taskId of [...record.modified, ...record.reassigned]) {
      const task = this.#plan.tasks.find((candidate) => candidate.task_id === taskId);
      const node = this.#graph.nodes.find((candidate) => candidate.node_id === taskId);
      if (!task || !node) continue;
      task.agent_id = node.agent_id as AgentId;
      task.objective = node.objective;
    }
    for (const taskId of record.added) {
      const node = this.#graph.nodes.find((candidate) => candidate.node_id === taskId);
      if (!node) continue;
      this.#plan.tasks.push(plannedTaskFromNode(node, undefined));
    }
  }

  private noRevision(reason: string): RevisionApplication {
    return { applied: false, record: null, reason, rejection_code: null, requeue: [], added: [] };
  }
}
