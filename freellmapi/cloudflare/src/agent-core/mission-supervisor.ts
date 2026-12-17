/**
 * Mission Supervisor (Phase E) — mission-level lifecycle control over the
 * existing Team Orchestrator.
 *
 * The supervisor never schedules or executes work: `TeamOrchestrator.executeGraph`
 * stays the only task scheduler and every specialist call still goes through
 * the Shared Gateway, Tool Registry and Bridge Hub. The supervisor owns what the
 * orchestrator does not: the mission state machine, whole-graph progress,
 * specialist monitoring, bounded recovery decisions and a verification gate that
 * refuses to report `completed` without evidence.
 *
 * Contracts are the Phase B–D types (`ExecutionPlan`, `Specification`,
 * `PlanValidationReport`, `TaskResult`, `AgentEvent`); no duplicate model.
 */
import type {
  ExecutionEvidence,
  ExecutionPlan,
  PlannedTask,
  ReviewOutcome,
  RunBudget,
  TaskResult,
  TaskStatus,
} from './contracts';
import { DEFAULT_BUDGET } from './contracts';
import { unsupportedCapability } from './criteria-capability';
import type { AgentEvent, AgentEventType, EventBus } from './events';
import type { Criterion, Specification } from './mission-contracts';
import { requirementCoverage } from './mission-contracts';
import type { MissionStatus } from './mission-contracts';
import type { CriterionId, RequirementId } from './contracts';
import { PlanRejectedError, type PlanAgentCatalog, type PlanValidationReport } from './plan-validation';

// ---- Lifecycle state machine ------------------------------------------------

/**
 * Mission lifecycle (Phase E). Coarser legacy `MissionStatus` stays the record
 * vocabulary; this is the runtime state the supervisor drives.
 */
export type MissionLifecycleStatus =
  | 'created'
  | 'analyzing'
  | 'specifying'
  | 'planning'
  | 'validating'
  | 'ready'
  | 'running'
  | 'waiting_for_connection'
  | 'paused'
  | 'recovering'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'cancelled';

export const MISSION_LIFECYCLE_STATUSES: readonly MissionLifecycleStatus[] = [
  'created',
  'analyzing',
  'specifying',
  'planning',
  'validating',
  'ready',
  'running',
  'waiting_for_connection',
  'paused',
  'recovering',
  'verifying',
  'completed',
  'failed',
  'cancelled',
];

export const MISSION_TERMINAL_STATUSES: readonly MissionLifecycleStatus[] = ['completed', 'failed', 'cancelled'];

const TRANSITIONS: Record<MissionLifecycleStatus, readonly MissionLifecycleStatus[]> = {
  created: ['analyzing', 'cancelled'],
  analyzing: ['specifying', 'planning', 'failed', 'cancelled'],
  specifying: ['planning', 'failed', 'cancelled'],
  planning: ['validating', 'failed', 'cancelled'],
  validating: ['ready', 'failed', 'cancelled'],
  ready: ['running', 'waiting_for_connection', 'paused', 'verifying', 'failed', 'cancelled'],
  running: ['waiting_for_connection', 'paused', 'recovering', 'verifying', 'failed', 'cancelled'],
  waiting_for_connection: ['running', 'verifying', 'failed', 'cancelled'],
  paused: ['running', 'waiting_for_connection', 'verifying', 'failed', 'cancelled'],
  recovering: ['running', 'paused', 'verifying', 'failed', 'cancelled'],
  verifying: ['completed', 'failed', 'running', 'cancelled'],
  completed: [],
  failed: [],
  cancelled: [],
};

export function canTransitionMission(from: MissionLifecycleStatus, to: MissionLifecycleStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export class MissionTransitionError extends Error {
  constructor(
    readonly from: MissionLifecycleStatus,
    readonly to: MissionLifecycleStatus,
  ) {
    super(`Illegal mission transition: ${from} → ${to}`);
    this.name = 'MissionTransitionError';
  }
}

export class MissionGateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MissionGateError';
  }
}

/** Coarse legacy projection for the `missions` record (no persistence in Phase E). */
export function toLegacyMissionStatus(status: MissionLifecycleStatus): MissionStatus {
  switch (status) {
    case 'created':
    case 'analyzing':
      return 'draft';
    case 'specifying':
      return 'briefed';
    case 'planning':
      return 'specified';
    case 'validating':
    case 'ready':
      return 'planned';
    case 'running':
    case 'paused':
    case 'recovering':
    case 'verifying':
      return 'running';
    case 'waiting_for_connection':
      return 'blocked';
    default:
      return status;
  }
}

export interface MissionStatusChange {
  from: MissionLifecycleStatus;
  to: MissionLifecycleStatus;
  reason: string;
  at: string;
}

// ---- Progress & task tracking ----------------------------------------------

export type SupervisedTaskStatus =
  | 'pending'
  | 'ready'
  | 'running'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'cancelled'
  /**
   * Phase F: a task a dead process left `running`. Its real outcome is unknown,
   * so it is never re-executed automatically and never counted as complete.
   */
  | 'unknown';

export interface MissionTaskState {
  task_id: string;
  agent_id: string;
  status: SupervisedTaskStatus;
  attempts: number;
  assigned_agent: string | null;
  tools_used: string[];
  /**
   * Workspace paths of media a tool in this task produced (e.g. a
   * `browser_screenshot` file). The bytes stay on the workspace; only the
   * reference is carried, so verification and evidence rows can point at the
   * real artifact instead of dropping it.
   */
  artifacts: string[];
  content_chars: number;
  execution_status: ExecutionEvidence | null;
  error: string | null;
}

export interface MissionProgress {
  total: number;
  required_total: number;
  completed: number;
  required_completed: number;
  running: number;
  pending: number;
  ready: number;
  blocked: number;
  failed: number;
  cancelled: number;
  /** Phase F: tasks whose real outcome a restart left unknown (never re-run). */
  unknown: number;
  percent: number;
  concurrency: { limit: number; observed_max: number };
  tasks: MissionTaskState[];
}

function isOptionalTask(task: PlannedTask, specification: Specification | null | undefined): boolean {
  if (!specification || !task.requirement_ids?.length) return false;
  const priorities = new Map(specification.requirements.map((r) => [r.id, r.priority ?? 'must']));
  return task.requirement_ids.every((id) => priorities.get(id) === 'could');
}

function isRetryableKind(kind: MissionFailureKind): boolean {
  return kind === 'transient_provider' || kind === 'transient_model' || kind === 'timeout';
}

/**
 * Workspace path of the media a tool result references, when it has one.
 *
 * The bridge reports produced media as `output.attachment` (path + media type +
 * dimensions, no bytes and no URL); the path is workspace-relative and is what
 * the signed attachment route resolves. Nothing is copied here.
 */
function artifactPathFromToolData(data: Record<string, unknown>): string | null {
  const output = data.output;
  if (!output || typeof output !== 'object') return null;
  const attachment = (output as Record<string, unknown>).attachment;
  if (!attachment || typeof attachment !== 'object') return null;
  const path = (attachment as Record<string, unknown>).path;
  return typeof path === 'string' && path.length > 0 ? path : null;
}

// ---- Recovery ---------------------------------------------------------------

export type MissionFailureKind =
  | 'timeout'
  | 'transient_provider'
  | 'transient_model'
  | 'tool_error'
  | 'engine_error'
  | 'missing_capability'
  | 'approval_required'
  | 'specialist_unfit'
  | 'dependency_blocked'
  | 'unknown';

export type RecoveryAction = 'retry' | 'reassign' | 'await_approval' | 'stop' | 'fail_mission';

export interface RecoveryDecision {
  task_id: string;
  failure_kind: MissionFailureKind;
  action: RecoveryAction;
  reason: string;
  attempts_used: number;
  retries_allowed: number;
  reassign_from: string | null;
  reassign_to: string | null;
}

export interface MissionRecoveryPlan {
  action: 'continue' | 'recover' | 'await_approval' | 'stop' | 'fail_mission';
  decisions: RecoveryDecision[];
  reasons: string[];
}

// ---- Verification -----------------------------------------------------------

export interface CriterionVerdict {
  criterion_id: CriterionId;
  requirement_id: RequirementId;
  priority: 'must' | 'should' | 'could';
  verified: boolean;
  task_id: string | null;
  reason: string;
  /**
   * True when the criterion needs a capability no available tool provides (a
   * `file://` browser check). It stays unverified — never a pass — and it is not
   * a repair target: no correction cycle can execute it.
   */
  unsupported?: boolean;
}

export interface MissionVerification {
  ok: boolean;
  mission_id: string;
  /** Phase D gate: absent report with a Specification is a bypass, not a pass. */
  plan_valid: boolean;
  required_task_ids: string[];
  optional_task_ids: string[];
  missing_required_tasks: string[];
  failed_tasks: { task_id: string; status: TaskStatus; error: string | null }[];
  missing_deliverables: string[];
  uncovered_requirements: RequirementId[];
  uncovered_must_requirements: RequirementId[];
  criteria: CriterionVerdict[];
  unverified_criteria: CriterionVerdict[];
  review_verdict: string | null;
  evidence: {
    task_id: string;
    agent_id: string;
    status: TaskStatus;
    execution_status: ExecutionEvidence | null;
    content_chars: number;
    tools_used: string[];
    /** Workspace paths of media this task's tools produced. */
    artifacts: string[];
  }[];
  reasons: string[];
}

export interface MissionSettlement {
  mission_id: string;
  status: MissionLifecycleStatus;
  legacy_status: MissionStatus;
  outcome: 'completed' | 'failed' | 'cancelled' | 'awaiting_approval' | 'awaiting_connection' | 'budget_exhausted' | 'segment_exhausted';
  verification: MissionVerification | null;
  recovery: MissionRecoveryPlan | null;
  progress: MissionProgress;
  /** True when the run claimed `completed` and verification refused it. */
  downgraded: boolean;
  reasons: string[];
}

export interface MissionRunState {
  mission_id: string;
  status: MissionLifecycleStatus;
  legacy_status: MissionStatus;
  progress: MissionProgress;
  history: MissionStatusChange[];
  verification: MissionVerification | null;
  recovery: MissionRecoveryPlan | null;
  reassignments: { task_id: string; from: string; to: string }[];
}

/**
 * Agent lookups the supervisor may use: the existing plan-validation catalog
 * plus the registry's reassignment query. No new capability surface.
 */
export interface MissionAgentSource extends PlanAgentCatalog {
  reassign?(agentId: string, exclude: ReadonlySet<string>): string | null;
}

export interface MissionEventSink {
  bus: EventBus;
  emit: (ev: AgentEvent) => void;
  /** Propagates a supervised cancel into the run's own CancellationSignal. */
  cancel?: () => void;
}

export interface MissionSupervisorOptions {
  mission_id: string;
  objective: string;
  plan: ExecutionPlan;
  specification?: Specification | null;
  /**
   * The Brief the plan answers. A conversational brief (no expected outcomes,
   * no constraints) is answer-only: its plan carries no task graph, so the
   * delivered answer is the only evidence that can exist. Constraints count:
   * the Specification must trace each one, so they are work, not prose.
   */
  brief?: { expected_outcomes?: string[]; constraints?: string[] } | null;
  plan_validation?: PlanValidationReport | null;
  budget?: RunBudget;
  agents?: MissionAgentSource;
  now?: () => number;
}

const VERIFIABLE_EVIDENCE: readonly ExecutionEvidence[] = ['executed', 'executed_and_verified'];

/**
 * A brief is answer-only when it promises nothing to execute or deliver:
 * `expected_outcomes` are the observable results and `constraints` are binding
 * limits that the Specification must record (a constraint no requirement traces
 * invalidates the spec), so either one makes the brief a work brief.
 */
export function isConversationalBrief(
  brief: { expected_outcomes?: string[]; constraints?: string[] } | null | undefined,
): boolean {
  if (!brief) return false;
  return (brief.expected_outcomes ?? []).length === 0 && (brief.constraints ?? []).length === 0;
}

/**
 * Phase F persisted supervisor state: what `snapshot()` writes and `restore()`
 * reads back after a restart. Plain data — no live handles, no callbacks.
 */
export interface SupervisorSnapshot {
  mission_id: string;
  objective: string;
  plan: ExecutionPlan;
  specification: Specification | null;
  plan_validation: PlanValidationReport | null;
  status: MissionLifecycleStatus;
  history: MissionStatusChange[];
  tasks: MissionTaskState[];
  reassignments: { task_id: string; from: string; to: string }[];
  recovery: MissionRecoveryPlan | null;
  verification: MissionVerification | null;
  paused: boolean;
  paused_from: MissionLifecycleStatus | null;
  degraded: boolean;
  degraded_reason: string | null;
  cancelled: boolean;
  cancel_reason: string | null;
}

export class MissionSupervisor {
  readonly mission_id: string;
  readonly objective: string;
  /** Set by `setPlan` once the existing planner produced the validated plan. */
  plan: ExecutionPlan;
  specification: Specification | null;
  planValidation: PlanValidationReport | null;
  /** The Brief the plan answers; a conversational brief is answer-only. */
  brief: { expected_outcomes?: string[]; constraints?: string[] } | null;
  private readonly budget: RunBudget;
  private readonly agents: MissionAgentSource | null;
  private readonly clock: () => number;

  private _status: MissionLifecycleStatus = 'created';
  private _history: MissionStatusChange[] = [];
  private readonly tasks = new Map<string, MissionTaskState>();
  private readonly reassignments: { task_id: string; from: string; to: string }[] = [];
  private readonly emitted: AgentEvent[] = [];
  private sink: MissionEventSink | null = null;
  private paused = false;
  private pausedFrom: MissionLifecycleStatus | null = null;
  private waiters: ((go: boolean) => void)[] = [];
  private cancelRequested = false;
  private cancelReason: string | null = null;
  private runningCount = 0;
  private maxObservedParallel = 0;
  private lastRecovery: MissionRecoveryPlan | null = null;
  private lastVerification: MissionVerification | null = null;
  private _degraded = false;
  private _degradedReason: string | null = null;

  constructor(opts: MissionSupervisorOptions) {
    this.mission_id = opts.mission_id;
    this.objective = opts.objective;
    this.plan = opts.plan;
    this.specification = opts.specification ?? null;
    this.planValidation = opts.plan_validation ?? null;
    this.brief = opts.brief ?? null;
    this.budget = opts.budget ?? DEFAULT_BUDGET;
    this.agents = opts.agents ?? null;
    this.clock = opts.now ?? Date.now;
    this.seedTasks();
  }

  private seedTasks(): void {
    for (const task of this.plan.tasks) {
      if (this.tasks.has(task.task_id)) continue;
      this.tasks.set(task.task_id, {
        task_id: task.task_id,
        agent_id: task.agent_id,
        status: 'pending',
        attempts: 0,
        assigned_agent: null,
        tools_used: [],
        artifacts: [],
        content_chars: 0,
        execution_status: null,
        error: null,
      });
    }
  }

  /**
   * Bind the plan once planning completes. The supervisor is created at run
   * start (so `mission_started` comes before planning) with an empty plan.
   */
  setPlan(input: {
    plan: ExecutionPlan;
    specification?: Specification | null;
    plan_validation?: PlanValidationReport | null;
    brief?: { expected_outcomes?: string[]; constraints?: string[] } | null;
  }): void {
    this.plan = input.plan;
    this.specification = input.specification ?? null;
    this.planValidation = input.plan_validation ?? null;
    this.brief = input.brief ?? this.brief;
    this.seedTasks();
  }

  get status(): MissionLifecycleStatus {
    return this._status;
  }

  /** Phase F: true when preparation fell back to the legacy planning path. */
  get degraded(): boolean {
    return this._degraded;
  }

  get degradedReason(): string | null {
    return this._degradedReason;
  }

  /**
   * Persistable view of everything the supervisor knows. Phase F writes it to
   * D1 through `MissionStore.saveRuntimeState`, and `restore` rebuilds a live
   * supervisor from it after a Worker restart.
   */
  snapshot(): SupervisorSnapshot {
    return {
      mission_id: this.mission_id,
      objective: this.objective,
      plan: this.plan,
      specification: this.specification,
      plan_validation: this.planValidation,
      status: this._status,
      history: this._history.map((h) => ({ ...h })),
      tasks: [...this.tasks.values()].map((t) => ({ ...t, tools_used: [...t.tools_used], artifacts: [...t.artifacts] })),
      reassignments: this.reassignments.map((r) => ({ ...r })),
      recovery: this.lastRecovery,
      verification: this.lastVerification,
      paused: this.paused,
      paused_from: this.pausedFrom,
      degraded: this._degraded,
      degraded_reason: this._degradedReason,
      cancelled: this.cancelRequested,
      cancel_reason: this.cancelReason,
    };
  }

  /**
   * Rebuild a supervisor after a restart without replaying transitions: the
   * stored status, history and per-task states are the record of what already
   * happened. Scheduling stays with the orchestrator; this only rehydrates
   * supervision state so the resumed run is judged against the same graph.
   */
  static restore(opts: MissionSupervisorOptions, snapshot: SupervisorSnapshot): MissionSupervisor {
    if (!MISSION_LIFECYCLE_STATUSES.includes(snapshot.status)) {
      throw new MissionGateError(`cannot restore mission with unknown lifecycle status '${String(snapshot.status)}'`);
    }
    const supervisor = new MissionSupervisor({
      ...opts,
      mission_id: snapshot.mission_id,
      objective: snapshot.objective,
      plan: snapshot.plan,
      specification: snapshot.specification,
      plan_validation: snapshot.plan_validation,
    });
    supervisor._status = snapshot.status;
    supervisor._history = snapshot.history.map((h) => ({ ...h }));
    supervisor.seedTasks();
    for (const task of snapshot.tasks) {
      supervisor.tasks.set(task.task_id, { ...task, tools_used: [...task.tools_used], artifacts: [...(task.artifacts ?? [])] });
    }
    supervisor.reassignments.push(...snapshot.reassignments.map((r) => ({ ...r })));
    supervisor.lastRecovery = snapshot.recovery;
    supervisor.lastVerification = snapshot.verification;
    supervisor.paused = snapshot.paused;
    supervisor.pausedFrom = snapshot.paused_from;
    supervisor._degraded = snapshot.degraded;
    supervisor._degradedReason = snapshot.degraded_reason;
    supervisor.cancelRequested = snapshot.cancelled;
    supervisor.cancelReason = snapshot.cancel_reason;
    return supervisor;
  }

  get history(): readonly MissionStatusChange[] {
    return this._history;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  isCancelled(): boolean {
    return this.cancelRequested;
  }

  isTerminal(): boolean {
    return MISSION_TERMINAL_STATUSES.includes(this._status);
  }

  /** Events this supervisor emitted (mission-level, through the run's EventBus). */
  emittedEvents(): readonly AgentEvent[] {
    return this.emitted;
  }

  get verification(): MissionVerification | null {
    return this.lastVerification;
  }

  get recovery(): MissionRecoveryPlan | null {
    return this.lastRecovery;
  }

  /** Join the run's event stream. The supervisor never builds its own bus. */
  attach(sink: MissionEventSink): void {
    this.sink = sink;
  }

  private emitEvent(type: AgentEventType, data: Record<string, unknown>, taskId: string | null = null): void {
    if (!this.sink) return;
    const ev = this.sink.bus.next(
      type,
      { mission_id: this.mission_id, source: 'mission_supervisor', ...data },
      { task_id: taskId },
    );
    this.emitted.push(ev);
    this.sink.emit(ev);
  }

  private transition(to: MissionLifecycleStatus, reason: string, announce = true): void {
    if (!canTransitionMission(this._status, to)) throw new MissionTransitionError(this._status, to);
    const from = this._status;
    this._status = to;
    const change: MissionStatusChange = { from, to, reason, at: new Date(this.clock()).toISOString() };
    this._history.push(change);
    if (announce) this.emitEvent('mission_status_changed', { from, to, reason });
  }

  // ---- Lifecycle driving ----------------------------------------------------

  /** Accept the mission: `created → analyzing`, mission_started. */
  beginMission(): void {
    this.transition('analyzing', 'mission accepted');
    this.emitEvent('mission_started', {
      objective: this.objective,
      task_count: this.plan.tasks.length,
      mode: this.plan.mode,
    });
  }

  /**
   * The run parked because the agent asked for a connector it does not have a
   * live connection to. `waiting_for_connection` is a real lifecycle state, not
   * a display hint: the mission cannot advance until the user authorizes or
   * refuses. Request ids come from the connect request store, never invented.
   */
  awaitingConnection(requests: { id: string; connector_id: string }[]): void {
    if (requests.length === 0) return;
    if (this._status !== 'running' && this._status !== 'ready') return;
    const detail = requests.map((r) => `${r.id}:${r.connector_id}`).join(',');
    this.transition('waiting_for_connection', `awaiting connection: ${detail}`);
  }

  /** Mission analysis / specification result from the existing Mission Engine. */
  recordPreparation(result: { ok: boolean; error?: string | null }): void {
    if (this._status !== 'analyzing') {
      throw new MissionGateError(`preparation result arrived in status '${this._status}', expected 'analyzing'`);
    }
    if (!result.ok) {
      // The existing architecture falls back to legacy planning without a
      // Specification; that is a valid continuation, recorded as degraded.
      this._degraded = true;
      this._degradedReason = result.error ?? 'no specification';
      this.transition('planning', `preparation degraded: ${this._degradedReason} — legacy planning path`);
      return;
    }
    this.transition('specifying', 'brief produced');
    this.transition('planning', 'specification produced');
  }

  /**
   * Acceptance gate: a plan only becomes runnable when Phase D validation says
   * it is valid. A Specification-backed plan without a validation report is a
   * bypassed gate, never an implicit pass.
   */
  acceptPlan(report?: PlanValidationReport | null): void {
    if (this._status === 'planning') this.transition('validating', 'plan produced');
    if (this._status !== 'validating') {
      throw new MissionGateError(`plan acceptance requires 'validating', current status '${this._status}'`);
    }
    const effective = report ?? this.planValidation;
    if (this.specification && !effective) {
      throw new MissionGateError('specification-backed plan has no Phase D validation report — gate not bypassable');
    }
    if (effective && !effective.valid) {
      this.transition('failed', 'plan rejected by Phase D validation');
      throw new PlanRejectedError(effective);
    }
    this.transition('ready', 'plan validated');
  }

  /** Execution may only start from `ready`. */
  beginRun(): void {
    if (this._status !== 'ready') {
      throw new MissionGateError(`cannot start execution from status '${this._status}' (plan not accepted)`);
    }
    this.transition('running', 'execution started');
  }

  /**
   * Phase F: re-enter a mission after a Worker restart.
   *
   * The plan stored with the mission was already accepted by the process that
   * died, so the preparation and Phase D gates are not replayed here; this only
   * walks the legal lifecycle chain to `running`, passing through `recovering`
   * when execution had already started, and records every step in the history.
   * Completed task states are untouched — the orchestrator replays them.
   */
  enterRecovery(reason = 'mission resumed after restart'): void {
    if (this.isTerminal()) {
      throw new MissionGateError(`cannot recover a mission in terminal status '${this._status}'`);
    }
    if (this._status === 'recovering') {
      this.transition('running', `${reason} — stored plan resumed`);
      return;
    }
    if (this._status === 'running') {
      this.transition('recovering', reason, false);
      this.transition('running', `${reason} — stored plan resumed`);
      return;
    }
    this.resumeFromPreExecution(reason);
  }

  /**
   * Walk `created…paused` to `running` through the declared transitions only.
   *
   * Every hop is recorded in the lifecycle history, but the log receives ONE
   * status change for the recovery. Emitting each hop produced four identical
   * "mission resumed after restart" messages for a single resume, which read as
   * duplicate supervisor activity.
   */
  private resumeFromPreExecution(reason: string): void {
    const from = this._status;
    const steps: MissionLifecycleStatus[] = [];
    while (this._status !== 'running') {
      const next = (
        {
          created: 'analyzing',
          analyzing: 'planning',
          specifying: 'planning',
          planning: 'validating',
          validating: 'ready',
          ready: 'running',
          paused: 'running',
        } as Partial<Record<MissionLifecycleStatus, MissionLifecycleStatus>>
      )[this._status] ?? null;
      if (!next || !canTransitionMission(this._status, next)) {
        throw new MissionGateError(`cannot recover a mission from status '${this._status}'`);
      }
      this.transition(next, reason, false);
      steps.push(next);
    }
    this.emitEvent('mission_status_changed', {
      from,
      to: 'running',
      reason,
      recovered_via: steps,
    });
  }

  // ---- Pause / resume / cancel ---------------------------------------------

  /**
   * Stop launching new tasks. In-flight specialist work keeps running: bridge
   * module ops and FreePi CLI turns cannot be cancelled mid-flight, and the
   * supervisor reports that limit rather than pretending otherwise.
   */
  pause(reason = 'paused by supervisor'): boolean {
    if (this.paused) return true;
    if (!canTransitionMission(this._status, 'paused')) return false;
    this.pausedFrom = this._status;
    this.transition('paused', reason);
    this.paused = true;
    this.emitEvent('execution_paused', { reason, in_flight: this.runningCount });
    return true;
  }

  /** Resume launching tasks; completed tasks are never re-run by this call. */
  resume(reason = 'resumed by supervisor'): boolean {
    if (!this.paused) return true;
    this.paused = false;
    const back = this.pausedFrom && canTransitionMission('paused', this.pausedFrom) ? this.pausedFrom : 'running';
    this.pausedFrom = null;
    if (this._status === 'paused') this.transition(back, reason);
    this.emitEvent('execution_resumed', { reason, status: this._status });
    this.releaseWaiters(true);
    return true;
  }

  cancel(reason = 'cancelled by supervisor'): boolean {
    if (this.isTerminal()) return false;
    this.cancelRequested = true;
    this.cancelReason = reason;
    this.sink?.cancel?.();
    this.releaseWaiters(false);
    if (canTransitionMission(this._status, 'cancelled')) this.transition('cancelled', reason);
    this.emitEvent('mission_cancelled', { reason, tasks: this.progress().tasks.map((t) => ({ task_id: t.task_id, status: t.status })) });
    return true;
  }

  private releaseWaiters(go: boolean): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w(go);
  }

  /** Execution gate called by the orchestrator before each launch pass. */
  async gate(): Promise<boolean> {
    if (this.cancelRequested) return false;
    if (!this.paused) return true;
    return new Promise<boolean>((resolve) => this.waiters.push(resolve));
  }

  // ---- Observation of the run's real events ---------------------------------

  observe(ev: AgentEvent): void {
    const taskId = ev.task_id;
    switch (ev.type) {
      case 'task_assigned': {
        if (!taskId) return;
        const st = this.task(taskId);
        st.status = 'running';
        st.assigned_agent = typeof ev.data.agent_id === 'string' ? ev.data.agent_id : st.agent_id;
        this.onTaskStart(taskId);
        return;
      }
      case 'agent_started': {
        if (!taskId) return;
        const st = this.task(taskId);
        if (st.status !== 'running') {
          st.status = 'running';
          this.onTaskStart(taskId);
        }
        this.emitTaskProgress(taskId, 'attempt started', (ev.data.attempt as number | undefined) ?? st.attempts + 1);
        return;
      }
      case 'retry_started': {
        if (!taskId) return;
        const st = this.task(taskId);
        st.attempts = typeof ev.data.attempt === 'number' ? ev.data.attempt : st.attempts;
        this.emitTaskProgress(taskId, 'retry started', st.attempts);
        return;
      }
      case 'tool_call': {
        if (!taskId) return;
        const st = this.task(taskId);
        const tool = typeof ev.data.tool_id === 'string' ? ev.data.tool_id : null;
        if (tool && !st.tools_used.includes(tool)) st.tools_used.push(tool);
        return;
      }
      case 'tool_result': {
        // A tool that produced media (browser_screenshot, read_media, …) reports
        // the workspace path it wrote; keep the reference so verification and
        // evidence rows point at the real artifact.
        if (!taskId) return;
        const artifact = artifactPathFromToolData(ev.data);
        if (!artifact) return;
        const st = this.task(taskId);
        if (!st.artifacts.includes(artifact)) st.artifacts.push(artifact);
        return;
      }
      case 'task_reassigned': {
        if (!taskId) return;
        const st = this.task(taskId);
        const from = typeof ev.data.from_agent === 'string' ? ev.data.from_agent : st.agent_id;
        const to = typeof ev.data.to_agent === 'string' ? ev.data.to_agent : st.agent_id;
        st.assigned_agent = to;
        this.reassignments.push({ task_id: taskId, from, to });
        this.emitEvent('specialist_reassigned', { from, to, reason: ev.data.reason ?? null }, taskId);
        return;
      }
      case 'agent_completed': {
        if (!taskId) return;
        const st = this.task(taskId);
        st.status = 'completed';
        this.onTaskEnd();
        const tools = Array.isArray(ev.data.tools_used) ? (ev.data.tools_used as string[]) : st.tools_used;
        st.tools_used = tools;
        st.content_chars = typeof ev.data.chars === 'number' ? ev.data.chars : st.content_chars;
        this.emitEvent('task_completed', { agent_id: st.assigned_agent ?? st.agent_id, attempts: st.attempts, tools_used: tools }, taskId);
        this.emitTaskProgress(taskId, 'task completed');
        return;
      }
      case 'task_failed': {
        if (!taskId) return;
        const st = this.task(taskId);
        st.status = 'failed';
        st.error = typeof ev.data.error === 'string' ? ev.data.error : 'task failed';
        this.onTaskEnd();
        this.emitTaskProgress(taskId, 'task failed');
        return;
      }
      case 'task_blocked': {
        if (!taskId) return;
        const st = this.task(taskId);
        st.status = 'blocked';
        st.error = typeof ev.data.reason === 'string' ? ev.data.reason : 'task blocked';
        this.emitTaskProgress(taskId, 'task blocked');
        return;
      }
      case 'task_cancelled': {
        if (!taskId) return;
        const st = this.task(taskId);
        st.status = 'cancelled';
        st.error = typeof ev.data.reason === 'string' ? ev.data.reason : 'task cancelled';
        this.onTaskEnd();
        this.emitTaskProgress(taskId, 'task cancelled');
        return;
      }
      case 'correction_applied': {
        if (!taskId) return;
        const st = this.task(taskId);
        st.status = 'running';
        this.onTaskStart(taskId);
        this.emitTaskProgress(taskId, 'correction cycle started');
        return;
      }
      default:
        return;
    }
  }

  private task(taskId: string): MissionTaskState {
    const existing = this.tasks.get(taskId);
    if (existing) return existing;
    const created: MissionTaskState = {
      task_id: taskId,
      agent_id: 'unknown',
      status: 'pending',
      attempts: 0,
      assigned_agent: null,
      tools_used: [],
      artifacts: [],
      content_chars: 0,
      execution_status: null,
      error: null,
    };
    this.tasks.set(taskId, created);
    return created;
  }

  private onTaskStart(taskId: string): void {
    const st = this.tasks.get(taskId);
    if (st && st.status === 'running' && st.attempts === 0) st.attempts = 1;
    this.runningCount += 1;
    this.maxObservedParallel = Math.max(this.maxObservedParallel, this.runningCount);
    this.emitEvent('task_started', { agent_id: st?.assigned_agent ?? null }, taskId);
  }

  private onTaskEnd(): void {
    this.runningCount = Math.max(0, this.runningCount - 1);
  }

  private emitTaskProgress(taskId: string, note: string, attempt?: number): void {
    const progress = this.progress();
    this.emitEvent(
      'task_progress',
      {
        note,
        attempt: attempt ?? this.task(taskId).attempts,
        completed: progress.completed,
        total: progress.total,
        percent: progress.percent,
        concurrency_observed: progress.concurrency.observed_max,
      },
      taskId,
    );
  }

  /** Authoritative task results override observed state at the end of a run. */
  absorbResults(results: TaskResult[]): void {
    for (const r of results) {
      const st = this.task(r.task_id);
      st.status = r.status === 'waiting' || r.status === 'planned' ? 'pending' : (r.status as SupervisedTaskStatus);
      st.attempts = Math.max(st.attempts, r.attempts);
      st.assigned_agent = r.agent_id;
      st.content_chars = r.content ? r.content.length : 0;
      st.execution_status = r.execution_status ?? st.execution_status;
      st.error = r.error;
    }
  }

  // ---- Whole-graph progress -------------------------------------------------

  progress(): MissionProgress {
    let completed = 0;
    let requiredTotal = 0;
    let requiredCompleted = 0;
    let running = 0;
    let pending = 0;
    let ready = 0;
    let blocked = 0;
    let failed = 0;
    let cancelled = 0;
    let unknown = 0;
    const taskStates: MissionTaskState[] = [];
    const states = new Map<string, SupervisedTaskStatus>();
    for (const t of this.plan.tasks) {
      const st = this.tasks.get(t.task_id);
      const depsOk = t.depends_on.every((d) => this.tasks.get(d)?.status === 'completed');
      const depsDead = t.depends_on.some((d) => {
        const s = this.tasks.get(d)?.status;
        return s === 'failed' || s === 'blocked' || s === 'cancelled';
      });
      let status: SupervisedTaskStatus = st?.status ?? 'pending';
      if (status === 'pending') status = depsDead ? 'blocked' : depsOk ? 'ready' : 'pending';
      states.set(t.task_id, status);
      taskStates.push({ ...(st as MissionTaskState), status });
      const optional = isOptionalTask(t, this.specification);
      if (!optional) {
        requiredTotal += 1;
        if (status === 'completed') requiredCompleted += 1;
      }
      if (status === 'completed') completed += 1;
      else if (status === 'running') running += 1;
      else if (status === 'ready') ready += 1;
      else if (status === 'blocked') blocked += 1;
      else if (status === 'failed') failed += 1;
      else if (status === 'cancelled') cancelled += 1;
      else if (status === 'unknown') unknown += 1;
      else pending += 1;
    }
    const total = this.plan.tasks.length;
    const percent = total === 0
      ? (this._status === 'completed' ? 100 : 0)
      : Math.round((completed / total) * 1000) / 10;
    return {
      total,
      required_total: requiredTotal,
      completed,
      required_completed: requiredCompleted,
      running,
      pending,
      ready,
      blocked,
      failed,
      cancelled,
      unknown,
      percent,
      concurrency: { limit: this.budget.max_concurrency, observed_max: this.maxObservedParallel },
      tasks: taskStates,
    };
  }

  // ---- Specialist monitoring ------------------------------------------------

  specialistReport(results: TaskResult[] = []): SpecialistMonitoring[] {
    const byId = new Map(results.map((r) => [r.task_id, r]));
    return this.plan.tasks.map((task) => {
      const st = this.tasks.get(task.task_id);
      const result = byId.get(task.task_id);
      const status: SupervisedTaskStatus = result
        ? (result.status === 'waiting' || result.status === 'planned' ? 'pending' : (result.status as SupervisedTaskStatus))
        : st?.status ?? 'pending';
      const content = result?.content ?? null;
      const evidence = result?.execution_status ?? st?.execution_status ?? null;
      const tools = st?.tools_used ?? [];
      const deviation: string[] = [];
      if (status === 'completed' && !content) deviation.push('completed without a deliverable');
      if (status === 'completed' && (task.required_tools?.length ?? 0) > 0 && tools.length === 0) {
        deviation.push('completed without executing any of its required tools');
      }
      if (status === 'completed' && evidence === null) deviation.push('no execution evidence recorded');
      if (status !== 'completed' && (task.requirement_ids?.length ?? 0) > 0) {
        deviation.push(`claimed requirements not satisfied (task ${status})`);
      }
      return {
        task_id: task.task_id,
        agent_id: result?.agent_id ?? st?.assigned_agent ?? task.agent_id,
        objective: task.objective,
        status,
        output_present: Boolean(content && content.trim()),
        output_chars: content ? content.length : 0,
        acceptance_criteria: [...task.acceptance_criteria],
        criteria_refs: [...(task.acceptance_criterion_refs ?? [])],
        requirement_ids: [...(task.requirement_ids ?? [])],
        tools_used: tools,
        attempts: result?.attempts ?? st?.attempts ?? 0,
        execution_status: evidence,
        approval: result?.execution_status === 'not_executed_approval_required' ? 'required' : 'none',
        error: result?.error ?? st?.error ?? null,
        deviation,
      };
    });
  }

  // ---- Recovery & failure management ---------------------------------------

  classifyFailure(result: TaskResult): MissionFailureKind {
    if (result.policy?.timed_out) return 'timeout';
    if (result.execution_status === 'not_executed_missing_tools') return 'missing_capability';
    if (result.execution_status === 'not_executed_approval_required') return 'approval_required';
    if (result.status === 'cancelled' && /dependency/i.test(result.error ?? '')) return 'dependency_blocked';
    const message = result.error ?? '';
    if (/timeout|timed out|aborted at its time limit/i.test(message)) return 'timeout';
    if (/missing tool|not registered|unknown tool|tool registry/i.test(message)) return 'missing_capability';
    if (/approval|not granted|unauthorized/i.test(message)) return 'approval_required';
    if (/tool|ENOENT|permission|403|401/i.test(message)) return 'tool_error';
    if (/bridge|engine|worker crashed|no server running/i.test(message)) return 'engine_error';
    if (/provider|rate limit|fetch failed|not reachable|http \d{3}|status: \d{3}/i.test(message)) {
      return 'transient_provider';
    }
    if (/json|schema|parse|malformed|empty response/i.test(message)) return 'transient_model';
    if (/specialist|agent/i.test(message)) return 'specialist_unfit';
    return 'unknown';
  }

  /**
   * Bounded recovery decision for a set of task results. Retries never exceed
   * `min(task.policy.max_retries, budget.max_retries_per_task)`; reassignment
   * only picks a specialist the real Agent Registry offers; a permanent
   * capability gap stops the mission instead of looping.
   */
  recoveryPlan(results: TaskResult[]): MissionRecoveryPlan {
    const decisions: RecoveryDecision[] = [];
    const reasons: string[] = [];
    for (const result of results) {
      if (result.status === 'completed') continue;
      const task = this.plan.tasks.find((t) => t.task_id === result.task_id);
      if (!task) continue;
      const kind = this.classifyFailure(result);
      const policyRetries = task.policy?.max_retries ?? this.budget.max_retries_per_task;
      const retriesAllowed = Math.max(0, Math.min(policyRetries, this.budget.max_retries_per_task));
      const retriesUsed = Math.max(0, result.attempts - 1);
      const tried = new Set<string>([task.agent_id, result.agent_id].filter(Boolean));
      const alternate = kind === 'specialist_unfit' || kind === 'unknown'
        ? this.agents?.reassign?.(result.agent_id, tried) ?? null
        : null;
      const base = {
        task_id: result.task_id,
        failure_kind: kind,
        attempts_used: result.attempts,
        retries_allowed: retriesAllowed,
        reassign_from: result.agent_id,
      };
      if (kind === 'approval_required') {
        decisions.push({ ...base, action: 'await_approval', reassign_to: null, reason: 'blocked on ungranted sensitive-tool approval' });
      } else if (kind === 'missing_capability' || kind === 'dependency_blocked') {
        decisions.push({ ...base, action: kind === 'missing_capability' ? 'fail_mission' : 'stop', reassign_to: null, reason: result.error ?? kind });
      } else if (isRetryableKind(kind) && retriesUsed < retriesAllowed) {
        decisions.push({ ...base, action: 'retry', reassign_to: null, reason: `retry ${retriesUsed + 1} of ${retriesAllowed} within policy and budget` });
      } else if (alternate && result.status === 'failed') {
        decisions.push({ ...base, action: 'reassign', reassign_to: alternate, reason: `reassign to a compatible specialist after '${kind}'` });
      } else if (isRetryableKind(kind)) {
        decisions.push({ ...base, action: 'stop', reassign_to: null, reason: `retry budget exhausted (${retriesUsed}/${retriesAllowed} used)` });
      } else {
        decisions.push({ ...base, action: kind === 'tool_error' || kind === 'engine_error' ? 'stop' : 'fail_mission', reassign_to: null, reason: result.error ?? kind });
      }
    }
    const actions = new Set(decisions.map((d) => d.action));
    const action: MissionRecoveryPlan['action'] = actions.has('fail_mission')
      ? 'fail_mission'
      : actions.has('await_approval')
        ? 'await_approval'
        : actions.has('retry') || actions.has('reassign')
          ? 'recover'
          : actions.has('stop')
            ? 'stop'
            : 'continue';
    for (const d of decisions) reasons.push(`${d.task_id}: ${d.action} (${d.failure_kind}) — ${d.reason}`);
    return { action, decisions, reasons };
  }

  /**
   * Supervised recovery pass: classifies failures, records the bounded plan and
   * moves through `recovering`. It never re-executes tasks itself — the
   * orchestrator's own bounded retries already ran, and a retry the policy does
   * not allow is refused rather than invented.
   */
  remediate(results: TaskResult[]): MissionRecoveryPlan {
    const plan = this.recoveryPlan(results);
    this.lastRecovery = plan;
    const failures = plan.decisions.length;
    if (failures === 0 || this._status !== 'running') return plan;
    const from = this._status;
    this.transition('recovering', `recovery: ${plan.action}`);
    this.emitEvent('recovery_started', { action: plan.action, decisions: plan.decisions, reasons: plan.reasons });
    const resumed = plan.action === 'recover' || plan.action === 'continue';
    this.emitEvent('recovery_completed', {
      action: plan.action,
      retried: plan.decisions.filter((d) => d.action === 'retry').map((d) => d.task_id),
      reassigned: plan.decisions.filter((d) => d.action === 'reassign').map((d) => d.task_id),
      stopped: plan.decisions.filter((d) => d.action === 'stop' || d.action === 'fail_mission').map((d) => d.task_id),
      resumed,
    });
    if (resumed && canTransitionMission(this._status, 'running')) this.transition('running', 'recovery planned');
    return plan;
  }

  // ---- Verification ---------------------------------------------------------

  private specCriteria(): { requirementId: RequirementId; criterion: Criterion; priority: 'must' | 'should' | 'could' }[] {
    if (!this.specification) return [];
    return this.specification.requirements.flatMap((r) =>
      r.acceptance_criteria.map((c) => ({ requirementId: r.id, criterion: c, priority: (r.priority ?? 'must') as 'must' | 'should' | 'could' })),
    );
  }

  /**
   * Evidence-based completion check. A criterion is only verified when a
   * completed task claims it and carries real execution evidence. Unproven
   * criteria, missing deliverables and failed tasks are reported, never hidden.
   */
  verify(args: { results: TaskResult[]; review?: ReviewOutcome | null }): MissionVerification {
    const results = args.results;
    this.absorbResults(results);
    if (canTransitionMission(this._status, 'verifying')) this.transition('verifying', 'verification started');
    this.emitEvent('verification_started', { verification: this.specification ? 'specification' : 'legacy' });
    const byId = new Map(results.map((r) => [r.task_id, r]));
    const reasons: string[] = [];
    // A direct_response plan carries no task graph by contract, so its answer is
    // the only evidence that can exist — but only for a conversational brief
    // (nothing to deliver) and only for `manual` criteria, which are judged on
    // the delivered answer. A `test`/`artifact` criterion needs real execution,
    // and a work brief must be proven by completed tasks
    // (tests/phase-e-worker-integration.test.ts pins the latter).
    const directAnswer = this.plan.mode === 'direct_response' ? (this.plan.direct_response ?? '').trim() : '';
    const conversationalBrief = isConversationalBrief(this.brief);
    const answerDelivers = (): boolean => directAnswer.length > 0 && conversationalBrief;

    const planValid = this.specification
      ? this.planValidation !== null && this.planValidation.valid
      : this.planValidation === null || this.planValidation.valid;
    if (!planValid) {
      reasons.push(
        this.specification && !this.planValidation
          ? 'specification-backed plan was never validated by the Phase D gate'
          : 'plan was rejected by Phase D validation',
      );
    }

    const requiredTaskIds: string[] = [];
    const optionalTaskIds: string[] = [];
    for (const t of this.plan.tasks) (isOptionalTask(t, this.specification) ? optionalTaskIds : requiredTaskIds).push(t.task_id);

    const missingRequired = requiredTaskIds.filter((id) => byId.get(id)?.status !== 'completed');
    if (missingRequired.length) reasons.push(`required tasks not completed: ${missingRequired.join(', ')}`);

    const failedTasks = results
      .filter((r) => r.status === 'failed' || r.status === 'blocked' || r.status === 'cancelled')
      .map((r) => ({ task_id: r.task_id, status: r.status, error: r.error }));
    if (failedTasks.length) reasons.push(`tasks not completed: ${failedTasks.map((t) => `${t.task_id} (${t.status})`).join(', ')}`);

    const missingDeliverables: string[] = [];
    for (const r of results) {
      if (r.status !== 'completed') continue;
      const empty = !r.content || !r.content.trim();
      const noEvidence = r.execution_status === null || r.execution_status === undefined;
      if (empty && (noEvidence || r.execution_status === 'static_inspection_only')) {
        missingDeliverables.push(r.task_id);
      }
    }
    if (missingDeliverables.length) reasons.push(`completed tasks without a deliverable: ${missingDeliverables.join(', ')}`);

    let uncovered: RequirementId[] = [];
    let uncoveredMust: RequirementId[] = [];
    if (this.specification) {
      const coverage = requirementCoverage(this.plan, this.specification);
      const priority = new Map(this.specification.requirements.map((r) => [r.id, r.priority ?? 'must']));
      uncovered = coverage.uncovered.filter((id) => {
        const task = this.plan.tasks.find((t) => t.requirement_ids?.includes(id));
        if (task && byId.get(task.task_id)?.status === 'completed') return false;
        const req = this.specification?.requirements.find((r) => r.id === id);
        const answerCovers = !!req?.acceptance_criteria.length && req.acceptance_criteria.every((c) => c.verification === 'manual');
        return !(answerDelivers() && answerCovers);
      });
      uncoveredMust = uncovered.filter((id) => priority.get(id) === 'must');
      if (uncoveredMust.length) reasons.push(`must requirements without a completed task: ${uncoveredMust.join(', ')}`);
      if (coverage.unknown.length) reasons.push(`plan claims undefined requirements: ${coverage.unknown.join(', ')}`);
    }

    const criteria: CriterionVerdict[] = [];
    if (this.specification) {
      for (const { requirementId, criterion, priority } of this.specCriteria()) {
        const answerable = criterion.verification === 'manual';
        if (answerDelivers() && answerable) {
          criteria.push({
            criterion_id: criterion.id,
            requirement_id: requirementId,
            priority,
            verified: true,
            task_id: null,
            reason: 'delivered in the direct_response answer',
          });
          continue;
        }
        const claiming = this.plan.tasks.filter((t) => t.acceptance_criterion_refs?.includes(criterion.id));
        let verified = false;
        let taskId: string | null = null;
        let reason = answerDelivers()
          ? `criterion needs execution evidence; a direct_response answer cannot prove a '${criterion.verification}' criterion`
          : 'no plan task claims evidence for this criterion';
        for (const task of claiming) {
          const r = byId.get(task.task_id);
          if (!r || r.status !== 'completed') continue;
          taskId = task.task_id;
          const evidence = r.execution_status ?? null;
          if (!r.content || !r.content.trim()) {
            reason = `task ${task.task_id} completed without a deliverable`;
            continue;
          }
          // `test` and `artifact` criteria need real execution; `manual`
          // criteria are proven by the delivered answer plus review.
          const needsExecution = criterion.verification !== 'manual';
          if (needsExecution && (!evidence || !VERIFIABLE_EVIDENCE.includes(evidence))) {
            reason = `task ${task.task_id} has no verifiable execution evidence (${evidence ?? 'none recorded'})`;
            continue;
          }
          verified = true;
          reason = needsExecution ? 'execution evidence recorded' : 'manual verification of the delivered answer';
          break;
        }
        const capabilityGap = verified ? null : unsupportedCapability(criterion.text);
        criteria.push({
          criterion_id: criterion.id,
          requirement_id: requirementId,
          priority,
          verified,
          task_id: taskId,
          reason: capabilityGap ? `unsupported capability: ${capabilityGap.reason}` : reason,
          ...(capabilityGap ? { unsupported: true } : {}),
        });
      }
    }

    const unverifiedCriteria = criteria.filter((c) => !c.verified);
    const unverifiedMust = unverifiedCriteria.filter((c) => c.priority === 'must');
    const unverifiedShould = unverifiedCriteria.filter((c) => c.priority === 'should');
    const unsupported = unverifiedCriteria.filter((c) => c.unsupported === true);
    if (unverifiedMust.length) reasons.push(`unverified must criteria: ${unverifiedMust.map((c) => c.criterion_id).join(', ')}`);
    if (unverifiedShould.length) reasons.push(`unverified should criteria: ${unverifiedShould.map((c) => c.criterion_id).join(', ')}`);
    // Named separately: these cannot be repaired, so they are never a reason to
    // spend a correction cycle — only a reason to report the mission unverified.
    if (unsupported.length) {
      reasons.push(`unsupported capability (not executable, not repairable): ${unsupported.map((c) => `${c.criterion_id} — ${c.reason}`).join('; ')}`);
    }

    const reviewVerdict = args.review?.verdict ?? null;
    if (reviewVerdict && reviewVerdict !== 'approved') reasons.push(`independent review verdict: ${reviewVerdict}`);

    const ok =
      planValid &&
      missingRequired.length === 0 &&
      failedTasks.length === 0 &&
      missingDeliverables.length === 0 &&
      uncoveredMust.length === 0 &&
      unverifiedMust.length === 0 &&
      unverifiedShould.length === 0 &&
      (reviewVerdict === null || reviewVerdict === 'approved');

    const verification: MissionVerification = {
      ok,
      mission_id: this.mission_id,
      plan_valid: planValid,
      required_task_ids: requiredTaskIds,
      optional_task_ids: optionalTaskIds,
      missing_required_tasks: missingRequired,
      failed_tasks: failedTasks,
      missing_deliverables: missingDeliverables,
      uncovered_requirements: uncovered,
      uncovered_must_requirements: uncoveredMust,
      criteria,
      unverified_criteria: unverifiedCriteria,
      review_verdict: reviewVerdict,
      evidence: results.map((r) => ({
        task_id: r.task_id,
        agent_id: r.agent_id,
        status: r.status,
        execution_status: r.execution_status ?? null,
        content_chars: r.content ? r.content.length : 0,
        tools_used: this.tasks.get(r.task_id)?.tools_used ?? [],
        artifacts: this.tasks.get(r.task_id)?.artifacts ?? [],
      })),
      reasons,
    };
    this.lastVerification = verification;
    this.emitEvent('verification_completed', {
      ok,
      reasons,
      verified_criteria: criteria.filter((c) => c.verified).map((c) => c.criterion_id),
      unverified_criteria: unverifiedCriteria.map((c) => c.criterion_id),
      failed_tasks: failedTasks.map((t) => t.task_id),
      missing_deliverables: missingDeliverables,
      review_verdict: reviewVerdict,
    });
    return verification;
  }

  // ---- Final settlement -----------------------------------------------------

  /**
   * Map the orchestrator's run outcome onto the mission lifecycle. `completed`
   * is downgraded to `failed` whenever verification refuses it.
   */
  settle(args: {
    run_status: 'completed' | 'failed' | 'budget_exceeded' | 'segment_exhausted' | 'cancelled' | 'blocked';
    results: TaskResult[];
    review?: ReviewOutcome | null;
    reason?: string | null;
    approval_required?: boolean;
    connection_required?: { request_ids: string[] } | null;
    /** The internal limit that ended the run, when one did. */
    budget?: { limit: string; configured: number; consumed: number; detail: string } | null;
  }): MissionSettlement {
    const reasons = args.reason ? [args.reason] : [];
    if (this.isTerminal()) {
      return this.settlement('cancelled' === this._status ? 'cancelled' : this._status === 'completed' ? 'completed' : 'failed', null, false, reasons);
    }
    if (this.cancelRequested || args.run_status === 'cancelled') {
      this.cancelReason ??= args.reason ?? 'run cancelled';
      if (canTransitionMission(this._status, 'cancelled')) this.transition('cancelled', this.cancelReason);
      this.emitEvent('mission_cancelled', { reason: this.cancelReason });
      return this.settlement('cancelled', null, false, [this.cancelReason]);
    }
    if (args.run_status === 'blocked' && args.connection_required) {
      // A connector gap is not a failure and not an approval pause: the run is
      // parked on a real, resolvable user action and resumes from its snapshot.
      const ids = args.connection_required.request_ids;
      const reason = ids.length ? `awaiting connection: ${ids.join(',')}` : 'awaiting connection';
      // The live run already parked the mission when the card was emitted
      // (awaitingConnection); settling into the same state is not a transition.
      if (this._status !== 'waiting_for_connection') this.transition('waiting_for_connection', reason);
      reasons.push(reason);
      const s = this.settlement('awaiting_connection', null, false, reasons);
      return { ...s, legacy_status: 'blocked' };
    }
    if (args.run_status === 'blocked' && args.approval_required) {
      if (canTransitionMission(this._status, 'paused')) this.transition('paused', 'awaiting sensitive-tool approval');
      this.paused = true;
      this.pausedFrom = 'running';
      reasons.push('mission paused: sensitive-tool approval required to continue');
      const s = this.settlement('awaiting_approval', null, false, reasons);
      return { ...s, legacy_status: 'blocked' };
    }
    if (args.run_status === 'budget_exceeded') {
      // A budget stop keeps the mission: it parks paused (legal from running)
      // with every completed task, artifact and counter intact, so an explicit
      // extension can continue it instead of starting over.
      const limit = args.budget ?? null;
      const reason = args.reason ?? (limit ? `budget exhausted (${limit.limit})` : 'budget exhausted');
      if (canTransitionMission(this._status, 'paused')) this.transition('paused', reason);
      this.paused = true;
      this.pausedFrom = 'running';
      this.emitEvent('mission_budget_exhausted', {
        limit: limit?.limit ?? null,
        configured: limit?.configured ?? null,
        consumed: limit?.consumed ?? null,
        detail: limit?.detail ?? reason,
        resumable: true,
      });
      reasons.push(reason);
      return this.settlement('budget_exhausted', null, false, reasons);
    }
    if (args.run_status === 'segment_exhausted') {
      // A segment boundary is a continuation point, not a stop: the mission
      // parks paused with everything it finished, and the next segment resumes
      // from the persisted plan, task results and budget ledger.
      const reason = args.reason ?? 'execution segment ended; the mission continues in the next segment';
      if (canTransitionMission(this._status, 'paused')) this.transition('paused', reason);
      this.paused = true;
      this.pausedFrom = 'running';
      this.emitEvent('mission_segment_exhausted', {
        reason,
        completed_tasks: args.results.filter((result) => result.status === 'completed').length,
        resumable: true,
      });
      reasons.push(reason);
      return this.settlement('segment_exhausted', null, false, reasons);
    }
    if (args.run_status === 'completed') {
      const verification = this.verify({ results: args.results, review: args.review ?? null });
      if (verification.ok) {
        if (canTransitionMission(this._status, 'completed')) this.transition('completed', 'verification passed');
        const progress = this.progress();
        this.emitEvent('mission_completed', {
          tasks_completed: progress.completed,
          tasks_total: progress.total,
          percent: progress.percent,
        });
        return this.settlement('completed', verification, false, reasons);
      }
      if (canTransitionMission(this._status, 'failed')) this.transition('failed', `verification refused completion: ${verification.reasons.join('; ')}`);
      this.emitEvent('mission_failed', { reasons: verification.reasons, downgraded_from: 'completed' });
      return this.settlement('failed', verification, true, [...reasons, ...verification.reasons]);
    }
    // failed | blocked without approval (budget and segment stops returned above)
    const verification = args.results.length > 0 || this.plan.tasks.length > 0
      ? this.verify({ results: args.results, review: args.review ?? null })
      : null;
    const failureReasons = [
      ...reasons,
      ...(verification?.reasons ?? []),
    ];
    if (canTransitionMission(this._status, 'failed')) this.transition('failed', failureReasons.join('; ') || 'mission failed');
    this.emitEvent('mission_failed', { reasons: failureReasons, run_status: args.run_status });
    const s = this.settlement('failed', verification, false, failureReasons);
    return args.run_status === 'blocked' ? { ...s, legacy_status: 'blocked' } : s;
  }

  private settlement(
    outcome: MissionSettlement['outcome'],
    verification: MissionVerification | null,
    downgraded: boolean,
    reasons: string[],
  ): MissionSettlement {
    return {
      mission_id: this.mission_id,
      status: this._status,
      legacy_status: outcome === 'awaiting_approval' ? 'blocked' : toLegacyMissionStatus(this._status),
      outcome,
      verification,
      recovery: this.lastRecovery,
      progress: this.progress(),
      downgraded,
      reasons,
    };
  }

  /** Serializable mission view returned on the run result (no D1 in Phase E). */
  state(): MissionRunState {
    return {
      mission_id: this.mission_id,
      status: this._status,
      legacy_status: toLegacyMissionStatus(this._status),
      progress: this.progress(),
      history: [...this._history],
      verification: this.lastVerification,
      recovery: this.lastRecovery,
      reassignments: [...this.reassignments],
    };
  }
}

export interface SpecialistMonitoring {
  task_id: string;
  agent_id: string;
  objective: string;
  status: SupervisedTaskStatus;
  output_present: boolean;
  output_chars: number;
  acceptance_criteria: string[];
  criteria_refs: CriterionId[];
  requirement_ids: RequirementId[];
  tools_used: string[];
  attempts: number;
  execution_status: ExecutionEvidence | null;
  approval: 'required' | 'none';
  error: string | null;
  /** Objective deviation signals (factual, derived from execution records). */
  deviation: string[];
}
