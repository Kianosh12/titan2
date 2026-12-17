/**
 * Runs one NeuroMesh mission through the existing team runtime.
 *
 * The executor is the Worker's one team-run path (`executeTeamRun` in
 * `worker.ts`): same Mission Engine, same TeamOrchestrator, same tool
 * registry. This module only owns what the host adds — the mission record,
 * the mirrored event log, the selected teams and their routes, control
 * signals, and the persisted result/evidence.
 */
import { budgetForAnalysis, isAnalysisLevel, routeDomainForSpecialist, type AnalysisLevel } from './catalog.js';
import { briefFromEngineEvent, reviewFromEngineEvent, verificationFromEngineEvent } from './engine-events.js';
import {
  corroborateWorkerLessons,
  loadWorkerLearning,
  recordMissionEpisode,
  recordWorkerLesson,
  type LearningDatabase,
  type LessonSourceInput,
  type WorkerLearning,
} from './learning-bridge.js';
import { assessMissionReward } from './learning-lifecycle.js';
import {
  DEFAULT_LEASE_TTL_MS,
  LeaseUnavailableError,
  MissionLeaseOwner,
  MissionLeaseStore,
  OwnershipLostError,
  fenceStore,
  leaseTimestamp,
  type ExecutionFence,
} from './lease.js';
import { recoveryGate, type BridgeSessionStatus } from './recovery-gate.js';
import type { MissionRecord, MissionStatus, NeuromeshStore, StatusPatch } from './store.js';
import { TEAM_CATALOG } from './catalog.js';
import type { PlanLearningContext } from '../agent-core/planner.js';
import {
  ExecutionOwnershipLostError,
  type EngineExecutionFence,
} from '../agent-core/mission-store.js';
import type { ReviewOutcome } from '../agent-core/contracts.js';
import { sanitizeBudgetPatch } from '../agent-core/budget.js';
import type { TeamRunResult as EngineTeamRunResult } from '../agent-core/team-orchestrator.js';
import type { AdaptiveExecutionOptions } from '../agent-core/adaptive-execution.js';
import type { MissionDefinition } from '../../../../neuromesh/src/contracts/mission.js';
import { CONTRACT_VERSION } from '../../../../neuromesh/src/version.js';
import { CENTRAL_BRAIN_ID } from './cognitive/brains.js';
import { runMissionCognition, type CognitionModel } from './cognitive/mission-cognition.js';
import { runMeshCollaboration, type MeshNodeModel } from './mesh-collaboration.js';
import { type OrganizationProjection } from './organization-version.js';
import { resolveMissionOrganizationForCohort } from './rollout-routing.js';

export interface CancellationSignal {
  cancelled: boolean;
  signal?: AbortSignal;
  /** Abort the in-flight channel. Evidence of a real stop, not a status flag. */
  abort?: () => void;
}

export interface SupervisorHandle {
  /** True while the supervisor holds the run at its execution gate. */
  readonly isPaused: boolean;
  pause(reason?: string): boolean;
  resume(reason?: string): boolean;
  cancel(reason?: string): boolean;
}

export interface TeamRunOverrides {
  /**
   * Stage 3 route propagation: the mission host resolves a specialist's
   * canonical team route. The Worker merges this into the run options; the
   * older `modelForDomain` shape was dropped at that boundary and never
   * reached a specialist's turn.
   */
  modelForProfile?: (profile: { id: string }) => string | null;
  /** Stage 3 adaptive execution, enabled for NeuroMesh missions only. */
  adaptive?: AdaptiveExecutionOptions;
  onSupervisor?: (supervisor: SupervisorHandle) => void;
  cancellation?: CancellationSignal;
  /** Validated lessons retrieved for this mission; absent = no learning. */
  learning?: PlanLearningContext | null;
  /** Central-brain planning context; absent = the planner prompt is unchanged. */
  guidance?: string;
  /**
   * The stored mission this launch continues. An approval or restart resume
   * must pass it, or the orchestrator starts a fresh supervisor and re-emits
   * the lifecycle of a mission that already exists.
   */
  resumeMissionId?: string | null;
  /**
   * This attempt's execution lease, threaded into the engine's own Phase F
   * writes so a stale attempt cannot overwrite the projection a newer attempt
   * owns. Absent for every non-NeuroMesh caller of `/v1/team/run`.
   */
  executionFence?: EngineExecutionFence;
}

/** The worker's real team-run entry point, bound to its environment. */
export type TeamRunLauncher = (
  body: Record<string, unknown>,
  overrides?: TeamRunOverrides,
) => Promise<Response>;

export interface RunContext {
  store: NeuromeshStore;
  launch: TeamRunLauncher;
  /** D1 binding for Phase 6 learning; absent = lessons are neither read nor written. */
  learningDb?: LearningDatabase;
  /**
   * Resolves a cognition model for the mission's route. Null keeps cognition
   * off for that route (the mission path is unchanged).
   */
  cognitive?: {
    modelFor: (
      route: string | null,
      session?: { key: string; id?: string | null } | null,
    ) => CognitionModel | null;
  };
  /**
   * Stage 2 collaboration mesh. `db` is the same D1 the mission store uses;
   * `model` resolves a node's own FreePi route (null = event-only collaboration).
   */
  mesh?: { db: D1Database; model: MeshNodeModel | null };
  /**
   * Stage 5 organization resolution. Absent = the run context's own D1 (`mesh.db`,
   * else `learningDb`) is used; `false` keeps the mission on the canonical
   * organization with no version resolution.
   */
  organization?: { db: D1Database } | false;
  /**
   * Closes a mission's CLI conversation once the mission is terminal. The
   * engine releases on a normal finish; an aborted, cancelled or crashed run
   * never reaches that code, so the host closes it here as well. Best effort
   * and idempotent — a bridge that already forgot the pane answers
   * `released: false`.
   */
  releaseSession?: (key: string) => Promise<unknown>;
  /**
   * Bridge `session_status` probe for this mission's CLI session. Used only by
   * the recovery gate that may replace an *expired* execution lease; a missing
   * probe (or one that throws) parks recovery instead of guessing.
   */
  sessionStatus?: (key: string) => Promise<BridgeSessionStatus | null>;
  /** Runner identity recorded on the lease row (informational). */
  leaseOwner?: string;
  /** Execution lease TTL in milliseconds; defaults to `DEFAULT_LEASE_TTL_MS`. */
  leaseTtlMs?: number;
}

/**
 * The one session key a mission uses for its CLI conversation. The host's
 * mission id is stable across turns, a resume and a cancel, so the browser
 * surface, the runner and the bridge all address the same entry.
 */
export function missionSessionKey(missionId: string): string {
  return `mission:${missionId}`;
}

/** The mission as the cognitive runtime sees it: objective, bounds, acceptance. */
function cognitiveMissionDefinition(mission: MissionRecord, missionId: string): MissionDefinition {
  const criteria = mission.acceptance_criteria.length > 0 ? mission.acceptance_criteria : mission.outcomes;
  return {
    mission_id: missionId as MissionDefinition['mission_id'],
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    title: mission.objective.slice(0, 120),
    objective: mission.objective,
    constraints: mission.constraints.length > 0 ? mission.constraints : ['no constraint stated by the caller'],
    ownership: { brain_id: CENTRAL_BRAIN_ID as MissionDefinition['ownership']['brain_id'] },
    priority: 'normal',
    budget: {
      max_tokens: 8000,
      max_cost_units: 40,
      max_wall_ms: 600_000,
      max_tool_calls: 20,
      max_agents: Math.max(1, mission.max_parallel ?? 3),
      max_retries: 1,
    },
    criteria:
      criteria.length > 0
        ? criteria.map((text, index) => ({
            criterion_id: `ac_${index + 1}`,
            description: text,
            measure: 'binary' as const,
            threshold: 1,
            weight: 1,
            required_evidence: 'verified' as const,
          }))
        : [
            {
              criterion_id: 'ac_1',
              description: 'the mission objective is addressed',
              measure: 'binary' as const,
              threshold: 1,
              weight: 1,
              required_evidence: 'verified' as const,
            },
          ],
  } as MissionDefinition;
}

/** Live control handles for in-flight runs in this isolate. */
const liveRuns = new Map<
  string,
  { supervisor: SupervisorHandle | null; cancellation: CancellationSignal }
>();

/**
 * A mission whose outcome is already written. A control route that finds no
 * live handle in its isolate settles the row itself — status, terminal event
 * and conversation release — so a run that still owns the pre-launch claim must
 * notice that settlement instead of launching a channel nothing can cancel or
 * appending a second terminal event.
 */
const TERMINAL_MISSION_STATUSES: ReadonlySet<MissionStatus> = new Set(['completed', 'failed', 'cancelled']);

/**
 * Resolve the organization this mission runs with and record it.
 *
 * Fail-open: a D1 without migration 0012, or a resolution error, is reported as
 * `organization.unavailable` and the mission keeps the canonical organization it
 * had before Stage 5. The returned projection is the pinned value for the rest of
 * the run; nothing re-reads the pointer mid-mission.
 */
async function pinMissionOrganization(
  context: RunContext,
  store: NeuromeshStore,
  missionId: string,
): Promise<OrganizationProjection | undefined> {
  if (context.organization === false) return undefined;
  const db = context.organization?.db ?? context.mesh?.db ?? (context.learningDb as unknown as D1Database | undefined);
  if (!db) return undefined;
  const routed = await resolveMissionOrganizationForCohort(db, missionId);
  const organization = routed.state;
  await store
    .appendEvent(
      missionId,
      organization.status === 'resolved' ? 'organization.resolved' : 'organization.unavailable',
      organization.status === 'resolved'
        ? {
            ...organization.evidence,
            ...(routed.routing
              ? {
                  rollout_activation_id: routed.routing.activation_id,
                  rollout_cohort: routed.routing.cohort,
                  rollout_stage: routed.routing.stage_index,
                }
              : {}),
            ...(routed.routing_error ? { rollout_error: routed.routing_error } : {}),
          }
        : {
            code: organization.code,
            message: organization.message,
            // A mission without the active-organization row is not running a
            // smaller version of the same thing: these capabilities are absent
            // and the mission says so instead of implying collaboration.
            degraded: true,
            scope: 'organization',
            binding: 'DB',
            capabilities_unavailable: [
              'team_brain_activation',
              'mesh_collaboration_across_team_brains',
              'rollout_cohort_routing',
              'organization_lessons',
            ],
            capabilities_available: ['central_brain_planning', 'single_team_execution'],
            remediation: 'apply the NeuroMesh organization migration to the Worker D1 database (DB)',
          },
      new Date().toISOString(),
    )
    .catch(() => undefined);
  return organization.status === 'resolved' ? organization.projection : undefined;
}

export function liveHandles(missionId: string) {
  return liveRuns.get(missionId) ?? null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function analysisLevelOf(mission: MissionRecord): AnalysisLevel | null {
  const execution = mission.execution;
  const configured = execution.default_analysis_level;
  if (isAnalysisLevel(configured)) return configured;
  const roles = asRecord(execution.roles);
  const verifier = roles ? asRecord(roles.verifier) : null;
  const fromVerifier = verifier?.analysis_level;
  return isAnalysisLevel(fromVerifier) ? fromVerifier : null;
}

/** Team route for the profile's domain, from the mission's own selection. */
function routeTable(mission: MissionRecord): Map<string, string> {
  const table = new Map<string, string>();
  const teams = asRecord(mission.execution.teams);
  if (!teams) return table;
  for (const [domain, value] of Object.entries(teams)) {
    if (typeof value === 'string' && value.length > 0) table.set(domain, value);
  }
  return table;
}

/**
 * The ceilings this mission runs with: the analysis-level Agent Pro profile,
 * widened by a budget extension stored on the mission. An extension only raises
 * a ceiling; consumption lives in the engine's durable ledger and is never part
 * of this body, so a resume cannot reset what was already spent.
 */
function missionBudgetBody(mission: MissionRecord, level: AnalysisLevel | null): Record<string, number> {
  const base = budgetForAnalysis(level);
  const patch = sanitizeBudgetPatch(mission.execution.budget);
  const merged: Record<string, number> = { ...base };
  for (const [field, value] of Object.entries(patch)) {
    const current = merged[field] ?? 0;
    merged[field] = Math.max(current, value);
  }
  return merged;
}

/**
 * Wall clock of one execution segment. A multi-hour mission is executed as a
 * chain of these: each segment stops at a clean task boundary, persists its
 * results and budget ledger, and the next one resumes from them. The default is
 * deliberately below a Worker request's practical lifetime; a mission may set
 * its own in `execution.segment_budget_ms`.
 */
const DEFAULT_SEGMENT_BUDGET_MS = 15 * 60_000;

function segmentBudgetOf(mission: MissionRecord): number {
  const configured = mission.execution.segment_budget_ms;
  if (typeof configured === 'number' && Number.isFinite(configured) && configured > 0) {
    return Math.floor(configured);
  }
  return DEFAULT_SEGMENT_BUDGET_MS;
}

/**
 * Stage 3 adaptive execution for one mission: revision budget, the mission's
 * own routed models as routing candidates, and a durable revision record. The
 * record goes on the mission event log (`plan.revised`) so a resumed or audited
 * mission can show why its graph changed.
 */
function adaptiveOptions(
  missionId: string,
  routes: Map<string, string>,
  store: NeuromeshStore,
): AdaptiveExecutionOptions {
  const candidates = [...new Set(routes.values())].map((model_id) => ({
    model_id,
    provider: model_id.startsWith('freepi:') ? 'freepi' : 'http',
  }));
  return {
    mission_id: missionId,
    revision_policy: { max_revisions: 3, max_identical_revisions: 1, max_model_switches: 2 },
    ...(candidates.length > 0 ? { route_candidates: candidates } : {}),
    routing_policy: { failure_threshold: 2, cooldown_ms: 120_000 },
    persist_revision: async (record) => {
      await store.appendEvent(missionId, 'plan.revised', { ...record }, new Date().toISOString());
    },
  };
}

function scopeBlock(mission: MissionRecord): string {
  if (mission.domains.length === 0) return '';
  const lines = mission.domains.map((domain) => {
    const team = TEAM_CATALOG.find((candidate) => candidate.domain === domain);
    return `- ${team ? `${team.title} (${domain})` : domain}`;
  });
  return [
    '',
    'Scope: this mission is staffed only from these enabled engineering teams.',
    'A team below is a DOMAIN, not a specialist: a task\'s agent_id must be copied exactly from the "Available specialists" list — a team or domain name is never an agent id.',
    'A task that needs another discipline must be reported as blocked, never staffed outside this list.',
    ...lines,
  ].join('\n');
}

function requestText(mission: MissionRecord): string {
  const sections = [mission.objective];
  if (mission.outcomes.length > 0) sections.push(`Expected outcomes:\n${mission.outcomes.map((o) => `- ${o}`).join('\n')}`);
  if (mission.acceptance_criteria.length > 0) {
    sections.push(`Acceptance criteria:\n${mission.acceptance_criteria.map((c) => `- ${c}`).join('\n')}`);
  }
  if (mission.constraints.length > 0) sections.push(`Constraints:\n${mission.constraints.map((c) => `- ${c}`).join('\n')}`);
  return sections.join('\n\n') + scopeBlock(mission);
}

interface Frame {
  type: string;
  data: Record<string, unknown>;
  /**
   * The owning run id from the SSE envelope. `run_started`'s data never carries
   * it, so reading `data.run_id` left `runner_run_id` NULL for every mission
   * and made a parked approval impossible to resume.
   */
  run_id: string | null;
  /**
   * The owning task id from the SSE envelope (`AgentEvent.task_id`). The
   * supervisor attributes task events on the envelope, not in `data`, so
   * reading `data.task_id` alone left every artifact unattributed.
   */
  task_id: string | null;
}

/** Where an event's task attribution came from; never inferred. */
type AttributionSource = 'envelope' | 'payload' | 'unattributed';

/**
 * The task an engine event belongs to. The envelope is authoritative; the
 * payload is consulted only when the envelope carries no id (older
 * producers), and nothing is borrowed from a neighbouring event.
 */
function attributionOf(frame: Frame): { task_id: string | null; attribution: AttributionSource } {
  if (frame.task_id !== null) return { task_id: frame.task_id, attribution: 'envelope' };
  const payloadId = typeof frame.data.task_id === 'string' && frame.data.task_id.trim().length > 0 ? frame.data.task_id : null;
  if (payloadId !== null) return { task_id: payloadId, attribution: 'payload' };
  return { task_id: null, attribution: 'unattributed' };
}

function parseFrames(chunk: string): Frame[] {
  const frames: Frame[] = [];
  for (const block of chunk.split('\n\n')) {
    const payload = block
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('');
    if (!payload) continue;
    try {
      const parsed = JSON.parse(payload) as { type?: unknown; data?: unknown; run_id?: unknown; task_id?: unknown };
      if (typeof parsed.type === 'string') {
        frames.push({
          type: parsed.type,
          data: asRecord(parsed.data) ?? {},
          run_id: typeof parsed.run_id === 'string' && parsed.run_id.length > 0 ? parsed.run_id : null,
          task_id:
            typeof parsed.task_id === 'string' && parsed.task_id.trim().length > 0
              ? parsed.task_id
              : null,
        });
      }
    } catch {
      // A torn frame is dropped; the persisted log stays authoritative.
    }
  }
  return frames;
}

/** Map one engine event to the composer's event vocabulary. */
function translate(frame: Frame): { kind: string; payload: Record<string, unknown> } {
  const data = frame.data;
  const owner = attributionOf(frame);
  const taskId = owner.task_id;
  switch (frame.type) {
    case 'run_started':
      // The envelope names the run; older producers also put it in data.
      return { kind: 'mission.running', payload: { run_id: frame.run_id ?? data.run_id ?? null } };
    case 'planning_started':
      return { kind: 'planning.started', payload: {} };
    case 'planning_resumed':
      // A resume replays the stored plan; it did not plan anything again.
      return { kind: 'plan.resumed', payload: { plan: data.plan ?? null, tasks: data.tasks ?? null } };
    case 'agent_turn':
      // One real model turn inside an open specialist call.
      return {
        kind: 'agent.turn',
        payload: {
          task_id: taskId,
          attribution: owner.attribution,
          agent_id: data.agent_id ?? null,
          attempt: data.attempt ?? null,
          turn: data.turn ?? null,
          phase: data.phase ?? null,
          tools: data.tools ?? null,
          duration_ms: data.duration_ms ?? null,
        },
      };
    case 'plan_validated':
    case 'planning_completed':
      return { kind: 'plan.committed', payload: { plan: data.plan ?? data.plan_snapshot ?? null, tasks: data.tasks ?? null } };
    case 'brief_created':
      // The producer sends the brief fields directly (`mission_id`, `goal`,
      // …); it never wraps them in a `brief` key.
      return { kind: 'brief.created', payload: briefFromEngineEvent(data) };
    case 'task_assigned':
      return {
        kind: 'specialist.selected',
        payload: {
          task_id: taskId,
          attribution: owner.attribution,
          agent_id: data.agent_id ?? null,
          domain: data.domain ?? null,
          role: data.role ?? null,
          model: data.model ?? null,
        },
      };
    case 'task_started':
      return {
        kind: 'task.started',
        payload: { task_id: taskId, attribution: owner.attribution, action: data.action ?? null },
      };
    case 'task_completed':
      return {
        kind: 'artifact.produced',
        payload: {
          task_id: taskId,
          attribution: owner.attribution,
          // A payload naming a different task never overrides the envelope;
          // the conflicting value stays visible instead of vanishing.
          ...(typeof data.task_id === 'string' && data.task_id !== taskId ? { payload_task_id: data.task_id } : {}),
          status: data.status ?? null,
          artifact: data.artifact ?? data.output ?? null,
          verification: data.verification ?? null,
        },
      };
    case 'task_failed':
    case 'task_blocked':
      return {
        kind: 'task.failed',
        payload: { task_id: taskId, attribution: owner.attribution, error: data.error ?? null },
      };
    case 'verification_completed':
      return {
        kind: 'verification.completed',
        payload: {
          ...verificationFromEngineEvent(data, taskId),
          attribution: owner.attribution,
        },
      };
    case 'review_completed':
      return { kind: 'review.completed', payload: reviewFromEngineEvent(data) };
    case 'execution_paused':
      return { kind: 'mission.paused', payload: { reason: data.reason ?? null } };
    case 'execution_resumed':
      return { kind: 'mission.resumed', payload: { reason: data.reason ?? null } };
    case 'mission_completed':
      return { kind: 'mission_completed', payload: {} };
    case 'mission_failed':
      return { kind: 'mission_failed', payload: { error: data.error ?? null } };
    case 'mission_cancelled':
      return { kind: 'mission_cancelled', payload: { reason: data.reason ?? null } };
    case 'mission_started':
      return { kind: 'mission.started', payload: {} };
    default: {
      // Every other engine event keeps its own payload; the envelope id wins
      // when it has one, and a conflicting payload id is kept for inspection
      // instead of silently overriding it.
      const payloadId = typeof data.task_id === 'string' && data.task_id.trim().length > 0 ? data.task_id : null;
      if (taskId !== null) {
        return {
          kind: frame.type,
          payload: {
            ...data,
            task_id: taskId,
            attribution: owner.attribution,
            ...(payloadId !== null && payloadId !== taskId ? { payload_task_id: payloadId } : {}),
          },
        };
      }
      return { kind: frame.type, payload: data };
    }
  }
}

/**
 * The engine's result as it reaches this module: the authoritative
 * `TeamRunResult` from the TeamOrchestrator, every field optional because a
 * `run_final` frame is parsed JSON. The two extra fields are wire metadata the
 * engine's contract does not declare.
 */
type TeamRunResult = Partial<EngineTeamRunResult> & {
  /** The route an older worker frame carried; the mission record is the truth. */
  model_id?: unknown;
  review?: (Partial<ReviewOutcome> & { advisory_review_failures?: unknown }) | null;
};

/** Terminal outcomes stay distinct, and every one of them is stated in the
 *  result rather than inferred from a summary line:
 *  - `completed`: verification passed and the reviewer did not refuse it.
 *  - `failed`: execution genuinely failed.
 *  - `blocked`: a required capability, permission or dependency stopped it.
 *  - `unverified`: work exists, the evidence to accept it does not. */
export type MissionOutcome = 'completed' | 'failed' | 'blocked' | 'unverified';

/**
 * The verdict vocabulary of one acceptance check.
 *
 * Four states carry every mandatory outcome without ambiguity, so no `NOT RUN`
 * or `UNVERIFIED` state is added:
 * - `PASS`: evidence was inspected and satisfied the requirement.
 * - `FAIL`: evidence was inspected and refused the requirement.
 * - `BLOCKED`: the requirement could not be attempted (capability, approval).
 * - `NOT TESTED`: no usable evidence exists, including an absent or malformed
 *   input field. It is never a pass, and it is not a failure claim either: it
 *   is unresolved, and the terminal outcome never calls it complete.
 * Whether a check gates acceptance is a second axis, carried by `required` on
 * each check record; a verdict never implies it.
 */
export type VerificationCheckResult = 'PASS' | 'FAIL' | 'BLOCKED' | 'NOT TESTED';

/**
 * One acceptance check in the terminal report.
 *
 * `required: true` marks a mandatory check: the mission only counts as
 * `completed` when every mandatory check is `PASS`, and every non-PASS
 * mandatory check is listed in `unresolved_issues`.
 * `required: false` marks an optional check (a `could` criterion, the one
 * priority the engine's own verification gate does not require). It is
 * reported in `verification.optional_gaps`, never dropped, and never gates
 * completion.
 */
export interface VerificationCheck {
  id: string;
  check: string;
  result: VerificationCheckResult;
  required: boolean;
  detail: string;
}

interface FinalReportInput {
  mission_id: string;
  run_id: string | null;
  cli_session_id: string | null;
  result: TeamRunResult | null;
  /** The persisted mission status; `blocked` is reachable from the lifecycle
   *  vocabulary even though this store's own column does not use it. */
  status: MissionStatus | 'blocked';
  failure: string | null;
  activated_brains: { brain_id: string; team: string | null }[];
  central_cycle_status: string | null;
  /** The central cycle's own failure cause, kept for diagnosis (null if it did not fail). */
  central_cycle_error?: string | null;
}

/**
 * The engine's verification document, read as evidence instead of trusted as
 * truth. Every field keeps the name and shape the contract gives it; a field
 * that is present with the wrong type is listed in `malformed` rather than
 * coerced, so it can only ever end up unresolved.
 */
type NormalizedVerification = {
  ok: boolean | null;
  plan_valid: boolean | null;
  missing_required_tasks: string[];
  failed_tasks: { task_id: string; status?: string; error?: string | null }[];
  missing_deliverables: string[];
  uncovered_must_requirements: string[];
  criteria: { criterion_id: string; priority: string; verified: boolean; reason: string }[];
  malformed: string[];
};

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Only a real boolean is a verdict; `"true"`, `1` and `{}` are not. */
function strictFlagOf(value: unknown): boolean | null {
  if (value === true) return true;
  if (value === false) return false;
  return null;
}

function textListOf(value: unknown, field: string, malformed: string[]): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    malformed.push(field);
    return [];
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim().length > 0) out.push(item);
    else malformed.push(field);
  }
  return out;
}

const CRITERION_PRIORITIES = new Set(['must', 'should', 'could']);

/**
 * Normalises the verification document a run carried. `null` means the run
 * recorded no report at all; anything else yields the exact fields the check
 * builder needs, with invalid entries moved into `malformed`. Nothing here
 * infers a pass: an absent or invalid field stays `null`/absent, which the
 * check builder reports as `NOT TESTED`.
 */
function normalizeVerification(raw: unknown): NormalizedVerification | null {
  const record = recordOf(raw);
  if (!record) return null;
  const malformed: string[] = [];
  const failed_tasks: NormalizedVerification['failed_tasks'] = [];
  if (record.failed_tasks !== undefined) {
    if (!Array.isArray(record.failed_tasks)) malformed.push('failed_tasks');
    else {
      for (const item of record.failed_tasks) {
        const task = recordOf(item);
        if (!task || typeof task.task_id !== 'string' || task.task_id.length === 0) {
          malformed.push('failed_tasks');
          continue;
        }
        failed_tasks.push({
          task_id: task.task_id,
          status: typeof task.status === 'string' ? task.status : undefined,
          error: typeof task.error === 'string' ? task.error : null,
        });
      }
    }
  }
  const criteria: NormalizedVerification['criteria'] = [];
  if (record.criteria !== undefined) {
    if (!Array.isArray(record.criteria)) malformed.push('criteria');
    else {
      for (const item of record.criteria) {
        const criterion = recordOf(item);
        if (
          !criterion ||
          typeof criterion.criterion_id !== 'string' ||
          criterion.criterion_id.length === 0 ||
          typeof criterion.verified !== 'boolean'
        ) {
          malformed.push('criteria');
          continue;
        }
        const priority = typeof criterion.priority === 'string' ? criterion.priority.toLowerCase() : '';
        criteria.push({
          criterion_id: criterion.criterion_id,
          // An unrecognised priority is treated as mandatory: the report never
          // relaxes a requirement it cannot read.
          priority: CRITERION_PRIORITIES.has(priority) ? priority : 'unknown',
          verified: criterion.verified,
          reason: typeof criterion.reason === 'string' ? criterion.reason : '',
        });
      }
    }
  }
  return {
    ok: strictFlagOf(record.ok),
    plan_valid: strictFlagOf(record.plan_valid),
    missing_required_tasks: textListOf(record.missing_required_tasks, 'missing_required_tasks', malformed),
    failed_tasks,
    missing_deliverables: textListOf(record.missing_deliverables, 'missing_deliverables', malformed),
    uncovered_must_requirements: textListOf(record.uncovered_must_requirements, 'uncovered_must_requirements', malformed),
    criteria,
    malformed: [...new Set(malformed)],
  };
}

/**
 * `completed` is decided here, not inferred from the engine's run status: the
 * run has to have finished, the verification document has to be present, its
 * own verdict has to be exactly `true`, and every mandatory check has to be
 * `PASS`. A finished run that wrote a file but carried no (or a refused, or a
 * malformed) verification is `unverified`; only genuine, hard execution failure
 * is `failed`.
 */
function outcomeOf(
  input: FinalReportInput,
  verification: NormalizedVerification | null,
  checks: VerificationCheck[],
): MissionOutcome {
  const mandatoryAllPass = checks.every((check) => !check.required || check.result === 'PASS');
  if (input.status === 'completed' && verification?.ok === true && mandatoryAllPass) return 'completed';
  const needsCapability =
    input.status === 'blocked' ||
    // A reviewer that asks for a human parks the mission as blocked, not failed.
    checks.some((check) => check.id === 'reviewer' && check.result === 'BLOCKED') ||
    /capability|permission|not available|unavailable|approval|credentials?/i.test(input.failure ?? '');
  if (needsCapability) return 'blocked';
  const producedWork =
    (verification?.criteria ?? []).some((criterion) => criterion.verified) ||
    (verification?.missing_deliverables ?? []).length > 0 ||
    (verification?.uncovered_must_requirements ?? []).length > 0 ||
    (verification?.criteria ?? []).length > 0 ||
    (input.result?.task_results ?? []).some((task) => task.status === 'completed');
  const noHardFailure = (verification?.failed_tasks ?? []).length === 0;
  // No verification at all is the strongest form of "nothing was proven": work
  // that exists without it is unverified, never completed.
  if (verification?.ok !== true && producedWork && noHardFailure) return 'unverified';
  return 'failed';
}

/**
 * Turns the normalised evidence into checks. Every requirement the contract
 * names produces a check whether or not its evidence arrived, so a missing
 * mandatory result is an unresolved issue instead of a silent gap.
 */
function checksOf(verification: NormalizedVerification | null): VerificationCheck[] {
  if (!verification) {
    return [
      {
        id: 'verification',
        check: 'mission verification gate',
        result: 'NOT TESTED',
        required: true,
        detail: 'the run recorded no verification report, so no acceptance was proven',
      },
    ];
  }
  const checks: VerificationCheck[] = [
    {
      id: 'verification',
      check: 'mission verification gate',
      result: verification.ok === true ? 'PASS' : verification.ok === false ? 'FAIL' : 'NOT TESTED',
      required: true,
      detail:
        verification.ok === true
          ? 'the engine reported a passing verification gate'
          : verification.ok === false
            ? 'the engine reported a refused verification gate'
            : 'the run carried no boolean verification verdict',
    },
    {
      id: 'plan',
      check: 'plan validated against the specification',
      result: verification.plan_valid === true ? 'PASS' : verification.plan_valid === false ? 'FAIL' : 'NOT TESTED',
      required: true,
      detail:
        verification.plan_valid === true
          ? 'plan validation accepted the plan'
          : verification.plan_valid === false
            ? 'plan validation refused the plan'
            : 'no plan validation result was recorded',
    },
  ];
  for (const taskId of verification.missing_required_tasks) {
    checks.push({ id: `task:${taskId}`, check: 'required task executed', result: 'NOT TESTED', required: true, detail: 'task did not run' });
  }
  for (const task of verification.failed_tasks) {
    checks.push({
      id: `task:${task.task_id}`,
      check: 'required task executed',
      result: 'FAIL',
      required: true,
      detail: task.error ?? `task ended ${task.status ?? 'failed'}`,
    });
  }
  for (const criterion of verification.criteria) {
    checks.push({
      id: criterion.criterion_id,
      check: `criterion ${criterion.criterion_id} (${criterion.priority})`,
      result: criterion.verified ? 'PASS' : 'NOT TESTED',
      // 'could' is the one priority the engine's own gate does not require.
      required: criterion.priority !== 'could',
      detail: criterion.reason || (criterion.verified ? 'criterion verified' : 'no verification evidence was recorded'),
    });
  }
  for (const deliverable of verification.missing_deliverables) {
    checks.push({ id: `deliverable:${deliverable}`, check: 'deliverable present', result: 'FAIL', required: true, detail: deliverable });
  }
  for (const requirement of verification.uncovered_must_requirements) {
    checks.push({
      id: `requirement:${requirement}`,
      check: 'must requirement covered by the plan',
      result: 'FAIL',
      required: true,
      detail: 'no plan task claims this must requirement',
    });
  }
  for (const field of verification.malformed) {
    checks.push({
      id: `evidence:${field}`,
      check: `${field} is well-formed evidence`,
      result: 'NOT TESTED',
      required: true,
      detail: `${field} was present but is not valid evidence`,
    });
  }
  return checks;
}

const REVIEW_VERDICTS = new Set(['approved', 'needs_correction', 'incomplete', 'failed', 'requires_user_input']);

/**
 * The reviewer's verdict as an acceptance check, using the canonical verdict
 * vocabulary (approved / needs_correction / incomplete / failed /
 * requires_user_input). A verdict that did not come back from this mission's
 * own reviewer turn (`review_received === false`) or that is empty, unknown or
 * malformed is NOT TESTED — never an approval. An explicit refusal is FAIL, and
 * a request for a human is BLOCKED. When the run carried no review object at
 * all, the check is NOT TESTED and `required` decides whether that gap blocks
 * completion — see `reviewerRequiredOf`.
 */
function reviewCheckOf(review: TeamRunResult['review'] | undefined, required: boolean): VerificationCheck {
  const record = recordOf(review);
  if (!record) {
    return {
      id: 'reviewer',
      check: 'reviewer verdict',
      result: 'NOT TESTED',
      required,
      detail: required
        ? 'the run carried no reviewer verdict'
        : 'a direct answer dispatched no reviewer turn',
    };
  }
  const verdict = typeof record.verdict === 'string' ? record.verdict.trim().toLowerCase() : '';
  const reasons = Array.isArray(record.reasons) ? record.reasons.filter((r): r is string => typeof r === 'string') : [];
  const said = verdict.length > 0 ? verdict : 'no verdict';
  const detail = reasons.length > 0 ? `${said}: ${reasons.join('; ')}` : said;
  if (record.review_received === false || !REVIEW_VERDICTS.has(verdict)) {
    return { id: 'reviewer', check: 'reviewer verdict', result: 'NOT TESTED', required: true, detail };
  }
  if (verdict === 'approved') return { id: 'reviewer', check: 'reviewer verdict', result: 'PASS', required: true, detail };
  if (verdict === 'requires_user_input')
    return { id: 'reviewer', check: 'reviewer verdict', result: 'BLOCKED', required: true, detail };
  if (verdict === 'needs_correction' || verdict === 'failed')
    return { id: 'reviewer', check: 'reviewer verdict', result: 'FAIL', required: true, detail };
  return { id: 'reviewer', check: 'reviewer verdict', result: 'NOT TESTED', required: true, detail };
}

/**
 * Every task-bearing mission needs a reviewer verdict, and so does every plan
 * that is not a plain direct answer. The one exception, stated here so it
 * cannot widen silently: an empty `direct_response` — no task results and a
 * plan whose mode is exactly that. An absent result proves nothing about what
 * was dispatched, so it is never exempt.
 */
function reviewerRequiredOf(input: FinalReportInput): boolean {
  if (!input.result) return true;
  if ((input.result.task_results ?? []).length > 0) return true;
  return recordOf(input.result.plan)?.mode !== 'direct_response';
}

function finalReportOf(input: FinalReportInput): Record<string, unknown> {
  const verification = normalizeVerification(input.result?.mission_state?.verification ?? null);
  const checks = checksOf(verification);
  checks.push(reviewCheckOf(input.result?.review, reviewerRequiredOf(input)));
  const outcome = outcomeOf(input, verification, checks);

  const reviewVerdict =
    input.result?.review && typeof input.result.review.verdict === 'string' ? input.result.review.verdict : null;
  const reviewReasons = Array.isArray(input.result?.review?.reasons)
    ? (input.result.review.reasons as unknown[]).filter((reason): reason is string => typeof reason === 'string')
    : [];

  const unresolved: string[] = [];
  if (outcome === 'unverified') unresolved.push('acceptance evidence is insufficient to call the mission complete');
  if (outcome === 'blocked') unresolved.push(input.failure ?? 'a required capability was unavailable');
  for (const check of checks) {
    // Every mandatory check short of PASS is an open issue; a mandatory check
    // whose evidence never arrived is already NOT TESTED, so it cannot vanish.
    if (check.required && check.result !== 'PASS') unresolved.push(`${check.id}: ${check.detail}`);
  }
  // The reviewer verdict reaches `unresolved_issues` through its mandatory
  // check above (id `reviewer`), not through a text heuristic.
  // Optional checks are reported next to the verdict, never as blocking issues.
  const optionalGaps = checks
    .filter((check) => !check.required && check.result !== 'PASS')
    .map((check) => `${check.id}: ${check.detail}`);

  return {
    outcome,
    mission_id: input.mission_id,
    run_id: input.run_id,
    cli_session_id: input.cli_session_id,
    deliverables: (verification?.criteria ?? [])
      .filter((criterion) => criterion.verified)
      .map((criterion) => ({ criterion_id: criterion.criterion_id, evidence: criterion.reason })),
    tool_evidence: input.result ? evidenceFrom(input.result) : [],
    reviewer: { verdict: reviewVerdict, reasons: reviewReasons },
    verification: {
      // Only an explicit boolean `true` is a passing verification; a missing or
      // malformed verdict is never published as a truthy value.
      ok: verification?.ok === true,
      checks,
      pass: checks.filter((c) => c.result === 'PASS').length,
      fail: checks.filter((c) => c.result === 'FAIL').length,
      blocked: checks.filter((c) => c.result === 'BLOCKED').length,
      not_tested: checks.filter((c) => c.result === 'NOT TESTED').length,
      mandatory: checks.filter((c) => c.required).length,
      optional_gaps: optionalGaps,
    },
    activation: {
      team_brains: input.activated_brains,
      central_cycle_status: input.central_cycle_status,
      // The cause the central cycle recorded for its own failure, so a degraded
      // mission names why instead of only that it was degraded.
      central_cycle_error: input.central_cycle_error ?? null,
      team_collaboration: input.activated_brains.length > 0,
    },
    unresolved_issues: unresolved,
    failure: input.failure,
    finished_at: new Date().toISOString(),
  };
}

/**
 * Evidence rows for the durable table: one per executed task (as before) and one
 * per *attributed* criterion, so a mission with 28 criteria no longer stores a
 * single task row. A mission-level verdict has no task id and stays in the event
 * log rather than wearing a fabricated one; a criterion no task executed is never
 * written as if something had.
 */
export function evidenceFrom(result: TeamRunResult): { task_id: string; criterion?: string; status: string; detail?: string }[] {
  const rows: { task_id: string; criterion?: string; status: string; detail?: string }[] = [];
  for (const task of result.task_results ?? []) {
    if (typeof task.task_id !== 'string' || typeof task.status !== 'string') continue;
    rows.push({ task_id: task.task_id, status: task.status, detail: task.agent_id ?? '' });
  }
  const criteria = (result.mission_state as { verification?: { criteria?: unknown } } | null | undefined)?.verification?.criteria;
  if (!Array.isArray(criteria)) return rows;
  for (const raw of criteria) {
    const verdict = raw as { criterion_id?: unknown; task_id?: unknown; verified?: unknown; unsupported?: unknown; reason?: unknown };
    if (typeof verdict.criterion_id !== 'string' || verdict.criterion_id.length === 0) continue;
    if (typeof verdict.task_id !== 'string' || verdict.task_id.length === 0) continue;
    const unsupported = verdict.unsupported === true;
    rows.push({
      task_id: verdict.task_id,
      criterion: verdict.criterion_id,
      status: unsupported ? 'unsupported' : verdict.verified === true ? 'verified' : 'unverified',
      detail: typeof verdict.reason === 'string' ? verdict.reason : '',
    });
  }
  return rows;
}

/**
 * A provider error is stored on the mission, so it must never carry request
 * material: known key shapes, Authorization headers and query tokens are
 * masked, and the text is capped so one huge upstream body cannot flood D1.
 */
export function publicFailure(message: string): string {
  const scrubbed = message
    .trim()
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk|sk_live|sk_test|gsk|hf|xai|AIza)[-_]?[A-Za-z0-9_-]{12,}\b/g, '[redacted]')
    .replace(/([?&](?:key|api_key|apikey|token|access_token)=)[^&\s"']+/gi, '$1[redacted]')
    .replace(/("(?:api_?key|token|secret|authorization)"\s*:\s*")[^"]*(")/gi, '$1[redacted]$2')
    .replace(/\b(x-api-key|authorization)\b\s*[:=]\s*\S+/gi, '$1: [redacted]');
  return scrubbed.slice(0, 500);
}

/**
 * The status a run's end persists. A run parked on a sensitive-tool approval
 * is `paused` on disk (the column's vocabulary has no `approval_required`);
 * `lifecycleStatusOf` derives `approval_required` from the parked result.
 * Before this branch, every approval park was persisted as `failed`, which made
 * the mission terminal and unresumable.
 */
function terminalStatus(
  result: TeamRunResult | null,
  cancelled: boolean,
  paused: boolean,
  parked: boolean,
): MissionStatus {
  if (cancelled) return 'cancelled';
  if (paused || parked) return 'paused';
  if (!result) return 'failed';
  // A budget stop or a segment boundary is a continuation point: the work done
  // so far is kept, the mission stays resumable, and the persisted ledger and
  // task results let the next segment continue inside the same pool. Mapping
  // either to `failed` would make the mission terminal and its spend lost.
  if (result.status === 'budget_exceeded' || result.status === 'segment_exhausted') return 'paused';
  const missionState = result.mission_state?.status;
  // A finished run is only terminal `completed` on an explicit boolean `true`
  // verdict; absent, refused or malformed verification is not evidence. The
  // report is the final authority: a proposed `completed` is downgraded below
  // when the report does not accept it.
  if (result.status === 'completed' && missionState !== 'failed' && result.mission_state?.verification?.ok === true) {
    return 'completed';
  }
  return 'failed';
}

/**
 * The parked approval document for a run that asked for a gated tool. Returns
 * null unless the engine actually named tools, so nothing is ever presented as
 * pending that the run did not request.
 */
function parkedApprovalOf(
  result: TeamRunResult | null,
  runId: string | null,
  now: string,
): { approval_id: string; run_id: string; tools: string[]; reason: string; requested_at: string } | null {
  const requested = result?.approval_required;
  const tools = Array.isArray(requested?.tools)
    ? requested.tools.filter((tool): tool is string => typeof tool === 'string' && tool.length > 0)
    : [];
  if (!result || !requested || tools.length === 0) return null;
  const resumedRun = typeof requested.resume_run_id === 'string' && requested.resume_run_id.length > 0
    ? requested.resume_run_id
    : runId;
  if (!resumedRun) return null;
  const blocked = (result.task_results ?? []).find((task) => task.status === 'blocked');
  const reason =
    (blocked && typeof blocked.error === 'string' && blocked.error.length > 0 ? blocked.error : null) ??
    (typeof result.error === 'string' && result.error.length > 0 ? result.error : null) ??
    'the run stopped on a sensitive-tool approval gate';
  return {
    approval_id: `apr_${resumedRun}`,
    run_id: resumedRun,
    tools,
    reason,
    requested_at: now,
  };
}

/**
 * Turn one verified mission into a Phase 6 lesson. This reads the run's own
 * evidence — no new agent turn and no extra model call — and the Library's
 * validation bar decides whether the lesson is usable by later missions.
 */
async function captureMissionLesson(
  db: LearningDatabase,
  mission: MissionRecord,
  missionId: string,
  result: TeamRunResult,
  now: string,
): Promise<{ status: string; memory_id?: string; reason?: string; episode?: string; reward?: string }> {
  const tasks = (result.task_results ?? []).filter((task) => typeof task.task_id === 'string');
  // `TaskResult` carries no domain field: a task's domain is its specialist's
  // canonical team, and only when the result actually names that specialist.
  const domainOf = (task: { agent_id?: unknown }): string | null =>
    typeof task.agent_id === 'string' && task.agent_id.length > 0
      ? routeDomainForSpecialist(task.agent_id)
      : null;
  const completed = tasks.filter((task) => task.status === 'completed');
  const unfinished = tasks.filter((task) => task.status !== 'completed');
  const evidence = completed.map((task) => task.task_id as string);
  const teams = [...new Set(completed.map((task) => String(task.agent_id ?? '')).filter((id) => id.length > 0))];
  const route = typeof result.model_id === 'string' && result.model_id.length > 0 ? result.model_id : mission.model_route ?? 'auto';
  const domain = mission.domains[0] ?? 'general';
  const value = `teams:${teams.length > 0 ? teams.join('+') : 'n/a'} route:${route}`;
  const statement = [
    `Mission ${missionId} (${domain}) reached verified completion with ${completed.length} completed task(s).`,
    `Reusing "${value}" for this domain was verified end to end by the mission's own verification gate.`,
  ].join(' ');
  // Every artifact of this mission derives from one request root: three tasks
  // are one lineage, so they can never add up to independent corroboration.
  const requestRoot = `mission:${missionId}:request`;
  const sources: LessonSourceInput[] = [
    {
      kind: 'mission-request',
      ref: `mission:${missionId}`,
      producer_kind: 'tool',
      producer_id: 'mission-intake',
      mission_id: missionId,
      root: requestRoot,
      observed_at: now,
    },
    ...completed.map((task) => ({
      kind: 'task-artifact' as const,
      ref: `task:${task.task_id}`,
      producer_kind: 'agent' as const,
      producer_id: task.agent_id ?? 'agent:unassigned',
      model_id: typeof result.model_id === 'string' && result.model_id.length > 0 ? result.model_id : null,
      mission_id: missionId,
      task_id: task.task_id as string,
      root: requestRoot,
      observed_at: now,
    })),
  ];
  if (result.mission_state?.verification?.ok === true) {
    sources.push({
      kind: 'test-run',
      ref: `verification:${missionId}`,
      producer_kind: 'verifier',
      producer_id: 'validator:mission-verification',
      mission_id: missionId,
      root: requestRoot,
      observed_at: now,
    });
  }
  const outcome = await recordWorkerLesson(db, {
    mission_id: missionId,
    domains: mission.domains,
    value,
    statement,
    evidence_ids: evidence,
    sources,
    outcome: 'success',
    tasks: tasks.map((task) => ({ task_id: task.task_id as string, status: String(task.status), domain: domainOf(task) })),
    failures: unfinished.map((task) => task.task_id as string),
    recoveries: 0,
    team_ids: teams,
    task_kinds: [...new Set(completed.map(domainOf).filter((kind): kind is string => typeof kind === 'string'))],
    confidence: 0.6,
    recorded_at: now,
  });
  const episode = await recordMissionEpisode(db, {
    mission_id: missionId,
    domains: mission.domains,
    outcome: 'success',
    tasks: tasks.map((task) => ({ task_id: task.task_id as string, status: String(task.status), domain: domainOf(task) })),
    failures: unfinished.map((task) => task.task_id as string),
    recoveries: 0,
    team_ids: teams,
    route,
    sources,
    recorded_at: now,
  });
  // A later mission that backs the same value promotes the canonical candidate.
  await corroborateWorkerLessons(db, mission.domains, now);
  const reward = await assessMissionReward(db, {
    mission_id: missionId,
    mission_domain: domain,
    outcome: 'success',
    tasks: tasks.map((task) => ({ task_id: task.task_id as string, status: String(task.status) })),
    verification:
      result.mission_state?.verification?.ok === true
        ? { ok: true, verifier_id: 'validator:mission-verification', evidence_ids: evidence }
        : null,
    reviewer:
      result.review && result.review.verdict === 'approved'
        ? { reviewer_id: 'reviewer:mission-quality', verdict: 'approved', evidence_ids: evidence }
        : null,
    failures: unfinished.map((task) => task.task_id as string),
    recoveries: 0,
    recorded_at: now,
  });
  const status = outcome.status;
  return {
    status,
    ...('memory_id' in outcome ? { memory_id: outcome.memory_id } : {}),
    ...('reason' in outcome && outcome.reason ? { reason: outcome.reason } : {}),
    episode: episode.status,
    reward: `${reward.status}/${reward.learning_status}/${reward.proposal.status}`,
  };
}

/** A mission that did not complete is negative experience, never a lesson. */
async function captureMissionFailure(
  db: LearningDatabase,
  mission: MissionRecord,
  missionId: string,
  result: TeamRunResult | null,
  now: string,
): Promise<{ episode: string; reward: string }> {
  const tasks = (result?.task_results ?? []).filter((task) => typeof task.task_id === 'string');
  const completed = tasks.filter((task) => task.status === 'completed');
  const requestRoot = `mission:${missionId}:request`;
  const sources: LessonSourceInput[] = [
    {
      kind: 'mission-request',
      ref: `mission:${missionId}`,
      producer_kind: 'tool',
      producer_id: 'mission-intake',
      mission_id: missionId,
      root: requestRoot,
      observed_at: now,
    },
    ...completed.map((task) => ({
      kind: 'task-artifact' as const,
      ref: `task:${task.task_id}`,
      producer_kind: 'agent' as const,
      producer_id: task.agent_id ?? 'agent:unassigned',
      mission_id: missionId,
      task_id: task.task_id as string,
      root: requestRoot,
      observed_at: now,
    })),
  ];
  const episode = await recordMissionEpisode(db, {
    mission_id: missionId,
    domains: mission.domains,
    outcome: 'failure',
    tasks: tasks.map((task) => ({
      task_id: task.task_id as string,
      status: String(task.status),
      domain:
        typeof task.agent_id === 'string' && task.agent_id.length > 0 ? routeDomainForSpecialist(task.agent_id) : null,
    })),
    failures: tasks.filter((task) => task.status !== 'completed').map((task) => task.task_id as string),
    recoveries: 0,
    route: mission.model_route ?? 'auto',
    sources,
    recorded_at: now,
  });
  const reward = await assessMissionReward(db, {
    mission_id: missionId,
    mission_domain: mission.domains[0] ?? 'general',
    outcome: 'failure',
    tasks: tasks.map((task) => ({ task_id: task.task_id as string, status: String(task.status) })),
    verification: null,
    reviewer: null,
    failures: tasks.filter((task) => task.status !== 'completed').map((task) => task.task_id as string),
    recoveries: 0,
    recorded_at: now,
  });
  return { episode: episode.status, reward: `${reward.status}/${reward.learning_status}` };
}

/**
 * Run one mission under a durable execution lease.
 *
 * Ownership is taken before the mission claim and every execution-owned write
 * in the run carries the attempt's fence. A refused acquisition (another
 * attempt holds the lease, an expired lease without the recovery gate's
 * consent, or a lease table that cannot be read) means this run never starts a
 * model or CLI turn. On ownership loss the fenced store throws
 * `OwnershipLostError`, the channel is aborted and this function reports
 * `false` — the terminal outcome of a mission this run no longer owns is never
 * written, so ownership loss can never become success.
 */
export async function runMission(
  context: RunContext,
  missionId: string,
  options: {
    onLaunched?: (runId: string) => void;
    resume?: boolean;
    stallMs?: number;
    /**
     * Called, and awaited, whenever this runner returns `false`: the mission was
     * not executed and `refusal` says why. The caller owns the lifecycle write
     * (the runner no longer owns the row), so a refusal becomes a persisted
     * diagnostic instead of a mission left `queued` behind a swallowed promise.
     */
    onRefused?: (refusal: MissionStartRefusal) => void | Promise<void>;
  } = {},
): Promise<boolean> {
  const started = await beginMissionAttempt(context, missionId);
  if ('refusal' in started) {
    await options.onRefused?.(started.refusal);
    return false;
  }
  const attempt = started.attempt;
  const fenced: RunContext = {
    ...context,
    store: fenceStore(context.store, attempt, (error) => attempt.markLost(error.reason)),
  };
  try {
    return await executeMission(fenced, missionId, options, attempt);
  } catch (error) {
    if (error instanceof ExecutionOwnershipLostError) {
      await options.onRefused?.({ reason: 'ownership_lost', category: 'ownership', message: publicFailure(error.message) });
      return false;
    }
    throw error;
  } finally {
    await attempt.finish();
  }
}

/**
 * Take execution ownership for one attempt, or explain why not.
 *
 * A fresh or unexpired lease is decided by one atomic statement. An *expired*
 * lease is never replaced on the strength of the clock: the caller must pass
 * the recovery gate first (`recoveryGate`), which reads the bridge's own
 * session status. No probe, no record, a stale or unconfirmed turn, registry
 * loss and probe failure all park instead.
 */
/**
 * Why a runner never executed the mission it was asked to run. `reason` is the
 * machine category, `message` is already safe to persist (never a token or a
 * raw provider payload). The caller decides the lifecycle write; the runner
 * only reports, so ownership still decides what may be written.
 */
export interface MissionStartRefusal {
  reason: 'lease_unavailable' | 'lease_held' | 'recovery_unconfirmed' | 'claim_refused' | 'ownership_lost';
  category: 'startup' | 'ownership';
  message: string;
}

/**
 * Take execution ownership for one attempt, or explain why not.
 *
 * A fresh or unexpired lease is decided by one atomic statement. An *expired*
 * lease is never replaced on the strength of the clock: the caller must pass
 * the recovery gate first (`recoveryGate`), which reads the bridge's own
 * session status. No probe, no record, a stale or unconfirmed turn, registry
 * loss and probe failure all park instead.
 */
async function beginMissionAttempt(
  context: RunContext,
  missionId: string,
): Promise<{ attempt: MissionLeaseOwner } | { refusal: MissionStartRefusal }> {
  const lease = new MissionLeaseStore(context.store.database);
  const attemptId = crypto.randomUUID();
  const ttl = context.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
  const owner = context.leaseOwner ?? 'neuromesh-runner';
  const acquire = (replaceExpired: boolean) =>
    lease.acquire({
      mission_id: missionId,
      attempt_id: attemptId,
      owner,
      now: leaseTimestamp(),
      ttl_ms: ttl,
      replace_expired: replaceExpired,
    });

  let result: Awaited<ReturnType<typeof acquire>>;
  try {
    result = await acquire(false);
  } catch (error) {
    // An unreadable lease table cannot prove ownership: fail closed, never
    // treat the failure as an expired lease.
    if (error instanceof LeaseUnavailableError) {
      return { refusal: { reason: 'lease_unavailable', category: 'startup', message: 'the execution lease table could not be read' } };
    }
    throw error;
  }
  if (result.acquired) return { attempt: new MissionLeaseOwner(lease, missionId, attemptId, ttl) };
  if (!result.expired) {
    return { refusal: { reason: 'lease_held', category: 'startup', message: 'another attempt holds the execution lease' } };
  }

  const verdict = recoveryGate(await probeSessionStatus(context, missionId));
  if (verdict.decision !== 'proceed') {
    return { refusal: { reason: 'recovery_unconfirmed', category: 'startup', message: 'the previous attempt could not be proven stopped' } };
  }
  try {
    result = await acquire(true);
  } catch {
    return { refusal: { reason: 'lease_unavailable', category: 'startup', message: 'the execution lease table could not be read' } };
  }
  return result.acquired
    ? { attempt: new MissionLeaseOwner(lease, missionId, attemptId, ttl) }
    : { refusal: { reason: 'lease_held', category: 'startup', message: 'another attempt holds the execution lease' } };
}

async function probeSessionStatus(
  context: RunContext,
  missionId: string,
): Promise<BridgeSessionStatus | null> {
  if (!context.sessionStatus) return null;
  try {
    return await context.sessionStatus(missionSessionKey(missionId));
  } catch {
    return null;
  }
}

async function executeMission(
  context: RunContext,
  missionId: string,
  options: {
    onLaunched?: (runId: string) => void;
    /**
     * True when this launch continues a mission that already has a run
     * (`runner_run_id`). The engine then continues that run where the snapshot
     * still exists; a missing snapshot is reported as a real failure instead of
     * silently starting a duplicate run.
     */
    resume?: boolean;
    /**
     * How long a run may go without any execution event before the runner
     * reports `mission.stalled` and stops it once. It bounds silence, never
     * healthy work, and only fires when real events stop arriving.
     */
    stallMs?: number;
    onRefused?: (refusal: MissionStartRefusal) => void | Promise<void>;
  } = {},
  attempt: MissionLeaseOwner,
): Promise<boolean> {
  const { store, launch } = context;
  const claimedAt = new Date().toISOString();
  // The claim is the lease and the runner's first write, so it is issued before
  // any read that yields: a cancel or pause that lands during startup loses to
  // this claim exactly as it did before the ledger gate existed, and the live
  // run that follows aborts its channel instead of being refused at the door.
  const claimed = await store.claim(missionId, claimedAt);
  // The caller gets an explicit answer: false means this run never executed the
  // mission, so a resume must not leave the row `queued` behind it.
  if (!claimed) {
    await options.onRefused?.({ reason: 'claim_refused', category: 'startup', message: 'the mission claim was refused; another runner or a caller already settled it' });
    return false;
  }

  const mission = await store.get(missionId);
  if (!mission) {
    await options.onRefused?.({ reason: 'claim_refused', category: 'startup', message: 'the mission row no longer exists' });
    return false;
  }

  // Fail closed on the claim, before anything starts: an Agent Pro mission must
  // not spend a model call while its durable consumption cannot be recorded.
  // The claim is then given back as it was found — or honoured as the
  // cancellation or pause a caller asked for while the probe ran, never
  // overwritten — and the reason is a persisted event the caller can read back.
  if (mission.mode === 'pro') {
    const ledger = await store.budgetLedgerStatus();
    if (ledger.state !== 'available') {
      await store.appendEvent(
        missionId,
        'mission.budget_ledger_unavailable',
        {
          code: 'budget_ledger_unavailable',
          state: ledger.state,
          detail: ledger.detail,
          code_action: 'apply migration 0017_mission_budget_ledger.sql, then resume',
        },
        claimedAt,
      );
      const settledAt = new Date().toISOString();
      const released = await store.releaseClaim(missionId, claimedAt, settledAt);
      // No channel ever started here. The guarded statement settles only a
      // `running` row this run still owns, so a cancellation the control route
      // already wrote (it found no live handle in its isolate) keeps its own
      // status and event, and a second cancel records nothing more.
      if (released === 'cancelled') {
        await store.appendEvent(missionId, 'mission_cancelled', { reason: 'cancelled by caller' }, settledAt);
      }
      // The ledger refusal is its own explicit outcome (the row is back where
      // the caller left it, with the event that says why): not a lost claim.
      return true;
    }
  }

  // Re-read after the claim: a pause/cancel that landed while the launch gate
  // ran must be visible to this run, not hidden behind the pre-claim snapshot.
  const snapshot = (await store.get(missionId)) ?? null;
  if (!snapshot) return false;
  Object.assign(mission, snapshot);
  // A cancel that landed while the ledger probe ran reached no live handle, so
  // the HTTP control route settled the row itself: status, terminal event and
  // conversation release are already written. Launching now would start a
  // channel that cancellation can no longer stop, append `mission.running`
  // after `mission_cancelled`, and settle the mission a second time.
  if (TERMINAL_MISSION_STATUSES.has(snapshot.status)) return true;

  const abort = new AbortController();
  const cancellation: CancellationSignal = {
    cancelled: false,
    signal: abort.signal,
    abort: () => abort.abort(),
  };
  const handle = { supervisor: null as SupervisorHandle | null, cancellation };
  liveRuns.set(missionId, handle);
  // Keep the lease valid for the whole channel. A renewal that finds the lease
  // gone (or expired, or unreadable) is ownership loss: stop the channel here
  // and let the fenced store refuse every later mission write.
  attempt.startRenewal((error) => {
    abort.abort();
    handle.supervisor?.cancel(`execution ownership lost: ${error.reason}`);
  });
  await store.appendEvent(missionId, 'mission.running', { mode: mission.mode }, claimedAt);

  // Stage 5 P1: resolve the active organization once, before planning. The version
  // pinned here is the version this mission runs with: the Brain projection handed
  // to cognition and the `organization.resolved` event are the same resolution, so
  // an activation that lands mid-mission cannot change work already in flight.
  const organization = await pinMissionOrganization(context, store, missionId);

  const level = analysisLevelOf(mission);
  const routes = routeTable(mission);
  const body: Record<string, unknown> = {
    request: requestText(mission),
    stream: true,
    mission: true,
    // Stable identity of this mission (never the run id): the worker keys the
    // mission's CLI conversation by it, so every turn — and a resume — lands in
    // the same conversation, and two concurrent missions never share one.
    mission_id: missionId,
    // The Agent Pro profile, widened by whatever a budget extension stored on
    // this mission. Consumption is not sent: the engine reads its own ledger, so
    // there is one source of truth for what was already spent.
    budget: missionBudgetBody(mission, level),
    // Every Agent Pro mission runs as recoverable segments: one Worker request
    // never has to span the whole multi-hour mission.
    segment_budget_ms: segmentBudgetOf(mission),
    max_parallel: mission.max_parallel ?? undefined,
  };
  if (mission.model_route && mission.model_route !== 'auto') body.model = mission.model_route;
  // A continuation of an existing run sends its id, so the engine resumes the
  // snapshot of that run (same plan, same tasks, same evidence) rather than
  // creating a second one. Without a stored run id there is nothing to resume.
  if (options.resume && mission.runner_run_id) body.resume_run_id = mission.runner_run_id;
  // A mission runs autonomously: registered tools execute under the central
  // execution policy (destructive, secret and remote-mutation calls are refused
  // by policy with a code the agent can act on). There is no human grant to
  // wait for, so `execution.allow_sensitive` is accepted for compatibility and
  // no longer gates the normal cycle.
  body.policy = 'autonomous';
  body.allow_sensitive = true;
  // Kept for callers that still record a grant; the autonomous policy decides,
  // so this list is informational and never a gate.
  const granted = mission.execution.approved_tools;
  if (Array.isArray(granted) && granted.length > 0) {
    body.approved_tools = granted.filter((tool): tool is string => typeof tool === 'string');
  }

  const modelForProfile = routes.size === 0 ? undefined : (profile: { id: string }) => {
    const domain = routeDomainForSpecialist(profile.id);
    return domain ? (routes.get(domain) ?? null) : null;
  };

  // Phase 6 learning: Mission B plans with the lessons earlier missions
  // persisted. An unreadable or empty store leaves the planner untouched.
  const learning: WorkerLearning | null = context.learningDb
    ? await loadWorkerLearning(context.learningDb, mission.domains, {
        mission_id: missionId,
        brain_id: 'brain:worker-mission-engine',
      })
    : null;
  if (learning !== null && learning.status !== 'empty') {
    await store.appendEvent(
      missionId,
      'learning.retrieved',
      {
        status: learning.status,
        domain: learning.domain,
        memory_ids: learning.lessons.map((lesson) => lesson.memory_id),
        origin_missions: learning.lessons.map((lesson) => lesson.mission_id),
        reason: learning.reason,
      },
      claimedAt,
    );
  }
  const planningLearning: PlanLearningContext | null =
    learning && learning.status === 'applied' && learning.prompt !== null && learning.domain !== null
      ? { domain: learning.domain, lessons: learning.lessons, prompt: learning.prompt }
      : null;
  let planningGuidance: string | null = null;
  let activatedBrains: { brain_id: string; team: string | null; cycle_id: string | null; verdict: string | null }[] = [];
  let centralCycleStatus: string | null = null;
  let centralCycleError: string | null = null;
  let cognitionDegradedReason: string | null = null;
  let cognitionRan = false;

  // Cognitive runtime: the central brain reads the mission, decides a strategy
  // and runs the team brains it activates, then hands the strategy to the
  // Planner. It advises — planning, execution, verification and lifecycle stay
  // with their existing owners. A failure here never blocks the mission.
  if (context.cognitive) {
    try {
      const model = context.cognitive.modelFor(mission.model_route ?? null, {
        key: missionSessionKey(missionId),
      });
      const prior = model ? await store.events(missionId, 0, 500).catch(() => []) : [];
      if (!model) {
        await store.appendEvent(
          missionId,
          'cognition.degraded',
          { applied: false, reason: `no cognition model for route ${mission.model_route}` },
          new Date().toISOString(),
        );
      } else {
        const recorded = new Set(
          prior
            .filter((event) => event.kind.startsWith('cognition.cycle.'))
            .map((event) => String(event.payload.cycle_id ?? ''))
            .filter((id) => id.length > 0),
        );
        const attempts = prior.filter((event) => event.kind === 'cognition.cycle.started').length;
        const cognition = await runMissionCognition({
          mission: cognitiveMissionDefinition(mission, missionId),
          model,
          generation: `run${attempts + 1}`,
          now: () => new Date().toISOString(),
          existing_cycle_ids: recorded,
          organization,
          emit: (event) => store.appendEvent(missionId, event.kind, event.payload, new Date().toISOString()).then(() => undefined),
        });
        await store.appendEvent(
          missionId,
          cognition.applied ? 'cognition.strategy' : 'cognition.degraded',
          {
            applied: cognition.applied,
            reason: cognition.degraded_reason,
            model: cognition.model,
            latency_ms: cognition.latency_ms,
            cycles: cognition.cycles.map((cycle) => ({
              brain_id: cycle.brain_id,
              team: cycle.team,
              cycle_id: cycle.cycle_id,
              status: cycle.status,
              decision_id: cycle.decision_id,
              plan_id: cycle.plan_id,
              verdict: cycle.evaluation?.verdict ?? null,
              // The cycle keeps the cause of its own failure; without it a
              // later "central_cycle_failed" cannot be traced to anything.
              error: cycle.error ?? null,
            })),
          },
          new Date().toISOString(),
        );
        if (cognition.strategy) planningGuidance = cognition.strategy;
        // A cycle with no team is the central brain reading the mission, not a
        // team brain taking part: only team cycles are mesh participants, and
        // the count the event publishes must match the nodes it created.
        activatedBrains = cognition.cycles
          .filter((cycle) => typeof cycle.team === 'string' && cycle.team.length > 0)
          .map((cycle) => ({
            brain_id: cycle.brain_id,
            team: cycle.team,
            cycle_id: cycle.cycle_id,
            verdict: cycle.evaluation?.verdict ?? null,
          }));
        const centralCycle = cognition.cycles.find((cycle) => !cycle.team);
        centralCycleStatus = centralCycle?.status ?? null;
        centralCycleError = centralCycle?.error ?? null;
        cognitionDegradedReason = cognition.degraded_reason;
        cognitionRan = true;
      }
    } catch (error) {
      await store.appendEvent(
        missionId,
        'cognition.degraded',
        { applied: false, reason: publicFailure((error as Error).message) },
        new Date().toISOString(),
      );
    }
  }

  // Stage 2 collaboration mesh: the activated team brains become independent
  // nodes with their own mailboxes and model routes. Peer traffic is addressed
  // node-to-node; the central brain gets findings and a digest. Fail-open — the
  // mission continues on its plan/execute path if the mesh cannot run.
  if (context.mesh && activatedBrains.length === 0 && cognitionRan) {
    // No team brain took part. Say which of the two reasons it was, with the
    // central brain's own recorded status — never a bare "no brain activated"
    // that reads as if the mesh had run and found nothing.
    await store.appendEvent(
      missionId,
      'mesh.degraded',
      {
        applied: false,
        reason:
          centralCycleStatus === null
            ? 'central_brain_did_not_run'
            : `no_team_brain_activated:central_cycle_${centralCycleStatus}`,
        team_collaboration: false,
        central_brain_only: true,
        activated_brains: 0,
        central_cycle_status: centralCycleStatus,
        central_cycle_error: centralCycleError,
        cognition_reason: cognitionDegradedReason,
      },
      new Date().toISOString(),
    );
  }

  if (context.mesh && activatedBrains.length > 0) {
    try {
      const mesh = await runMeshCollaboration({
        db: context.mesh.db,
        mission_id: missionId,
        objective: mission.objective,
        activated: activatedBrains,
        model: context.mesh.model,
        // Team nodes run on the mission's own FreePi route; anything else
        // (an 'auto' or HTTP-pool model) falls back to the default FreePi route.
        default_route: mission.model_route ?? null,
        session: { key: missionSessionKey(missionId) },
        emit: (kind, payload, at) => store.appendEvent(missionId, kind, payload, at).then(() => undefined),
        now: () => new Date().toISOString(),
      });
      await store.appendEvent(
        missionId,
        mesh.applied ? 'mesh.completed' : 'mesh.degraded',
        {
          applied: mesh.applied,
          reason: mesh.reason,
          // `no_team_brain_activated` is the mesh's own verdict; these fields
          // say why, so a degraded run is not read as team collaboration.
          team_collaboration: mesh.applied,
          central_brain_only: !mesh.applied,
          activated_brains: activatedBrains.length,
          organization: organization ? 'resolved' : 'unavailable',
          nodes: mesh.nodes,
          published: mesh.published,
          rejected: mesh.rejected,
          duplicates: mesh.duplicates,
          delivered: mesh.delivered,
          failed: mesh.failed,
          dead: mesh.dead,
          retries: mesh.retries,
          evidence_ids: mesh.evidence_ids,
          model_invocations: mesh.model_invocations,
          peer_edges: mesh.peer_edges,
          max_concurrent: mesh.max_concurrent,
          latency_ms: mesh.latency_ms,
        },
        new Date().toISOString(),
      );
    } catch (error) {
      await store.appendEvent(
        missionId,
        'mesh.degraded',
        { applied: false, reason: publicFailure((error as Error).message) },
        new Date().toISOString(),
      );
    }
  }

  let result: TeamRunResult | null = null;
  let cancelled = false;
  let paused = false;
  let failure: string | null = null;
  let runId: string | null = mission.runner_run_id ?? null;

  // Progress is reported from real frames only. `phase` moves when an engine
  // event says it moved; `stalled` is a measurement of missing events, never a
  // guess about what the model is doing.
  let phase: 'planning' | 'awaiting_approval' | 'executing' | 'retrying' | 'stalled' = 'planning';
  let lastFrameAt = Date.now();
  let lastFrameKind = 'run_started';
  let stalledAt: number | null = null;
  const stallMs = options.stallMs ?? 300_000;
  const notePhase = async (next: typeof phase, taskId: string | null): Promise<void> => {
    if (next === phase) return;
    const from = phase;
    phase = next;
    await store.appendEvent(missionId, 'mission.progress', { phase: next, from, task_id: taskId }, new Date().toISOString());
  };
  const phaseOf = (kind: string): typeof phase | null => {
    // Only execution-shaped events move the phase here. A plan arriving is
    // handled by its payload at the call site (any event that hands over a plan
    // ends planning), so the transition does not depend on an event name.
    if (kind === 'mission_approval_required') return 'awaiting_approval';
    if (kind === 'task.started' || kind === 'agent.turn' || kind === 'agent.started') return 'executing';
    if (kind === 'task.failed') return 'retrying';
    return null;
  };

  let controlTimer: ReturnType<typeof setInterval> | null = null;
  let stallTimer: ReturnType<typeof setInterval> | null = null;
  let stallCheckInFlight = false;

  /** The pause state the supervisor holds, falling back to this run's own flag. */
  const holdsPause = (): boolean => (handle.supervisor ? handle.supervisor.isPaused : paused);

  const applyControl = async (): Promise<void> => {
    const current = await store.get(missionId);
    if (!current) return;
    if (current.cancellation_requested && !cancellation.cancelled) {
      cancellation.cancelled = true;
      // A status flag alone left the in-flight bridge turn running (measured:
      // 58 s of work after the user's cancel). Abort the channel too.
      cancellation.abort?.();
      handle.supervisor?.cancel('cancelled by caller');
    }
    if (current.pause_requested && !paused) {
      // A pause the supervisor refused (it is still preparing its plan) is not
      // an applied pause: the row keeps its status and the next poll retries.
      const applied = handle.supervisor
        ? holdsPause() || handle.supervisor.pause('paused by caller')
        : true;
      if (!applied) return;
      paused = true;
      // Paused time is not idle time: the stall clock restarts from here.
      lastFrameAt = Date.now();
      const moved = await store.transition(missionId, 'paused', {}, { status: ['running', 'paused'] });
      if (moved && current.status !== 'paused') {
        await store.appendEvent(
          missionId,
          'mission.paused',
          { reason: 'paused by caller' },
          new Date().toISOString(),
        );
      }
    } else if (!current.pause_requested && paused) {
      paused = false;
      handle.supervisor?.resume('resumed by caller');
      lastFrameAt = Date.now();
      if (current.status === 'paused') {
        await store.transition(missionId, 'running', {}, { status: ['paused', 'running'] });
      }
    }
  };

  try {
    const response = await launch(body, {
      modelForProfile,
      cancellation,
      // Continue the stored mission, not a fresh one: an approval resume that
      // omits this starts a new supervisor and replays its lifecycle.
      resumeMissionId: options.resume ? missionId : null,
      adaptive: adaptiveOptions(missionId, routes, store),
      learning: planningLearning,
      executionFence: attempt.fenceFor(missionId),
      ...(planningGuidance ? { guidance: planningGuidance } : {}),
      onSupervisor: (supervisor) => {
        handle.supervisor = supervisor;
        void applyControl();
      },
    });
    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => '');
      let code = `http_${response.status}`;
      let message = text || `team run refused with HTTP ${response.status}`;
      try {
        const parsed = JSON.parse(text) as { error?: { code?: string; message?: string } };
        if (parsed.error?.code) code = parsed.error.code;
        if (parsed.error?.message) message = parsed.error.message;
      } catch {
        // Keep the raw body as the message.
      }
      failure = publicFailure(message);
      const settledAt = new Date().toISOString();
      // A launch that never ran settles through the same guard as a real
      // settle: a row another transition already moved is left alone, and its
      // terminal event is not written twice.
      const settled = await store.transition(
        missionId,
        cancellation.cancelled ? 'cancelled' : 'failed',
        { error: { code, message: failure }, finished_at: settledAt },
        { notTerminal: true },
        settledAt,
      );
      if (settled) {
        await store.appendEvent(missionId, 'mission_failed', { code, message: failure }, settledAt);
      }
      return true;
    }

    controlTimer = setInterval(() => {
      void applyControl().catch(() => undefined);
    }, 1000);

    // One bounded stall check. When no execution event has arrived for
    // `stallMs`, the runner records the measurement and stops the run once —
    // it never retries in a loop and never invents progress in between.
    stallTimer = setInterval(() => {
      if (stalledAt !== null || cancellation.cancelled || stallCheckInFlight) return;
      // A paused run has nothing to be idle on: the pause itself is the state,
      // so it never counts against the stall budget and the clock restarts with
      // the resume instead of reporting the pause as a stall.
      if (holdsPause()) {
        lastFrameAt = Date.now();
        return;
      }
      const idle = Date.now() - lastFrameAt;
      if (idle < stallMs) return;
      stallCheckInFlight = true;
      void (async () => {
        // The row is the authority before a stall is declared: a pause applied
        // by the control route (this run has no supervisor to ask) is a pause,
        // not missing progress.
        if ((await store.get(missionId))?.status === 'paused') {
          lastFrameAt = Date.now();
          return;
        }
        stalledAt = idle;
        await store.appendEvent(
          missionId,
          'mission.stalled',
          {
            idle_ms: idle,
            last_event: lastFrameKind,
            last_event_at: new Date(lastFrameAt).toISOString(),
            phase,
          },
          new Date().toISOString(),
        );
        cancellation.cancelled = true;
        cancellation.abort?.();
        await notePhase('stalled', null);
        handle.supervisor?.cancel(`stalled: no execution progress for ${Math.round(idle / 1000)}s`);
      })()
        .catch(() => undefined)
        .finally(() => {
          stallCheckInFlight = false;
        });
      // The check runs at a quarter of the budget (25 ms floor) and never slower
      // than 15 s, so the reported bound is the measurement, not the poll: with
      // the 300 s default this is still one check every 15 s. The quarter is
      // exact: no rounding of the interval.
    }, Math.min(15_000, Math.max(25, stallMs / 4)));

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';
      for (const frame of parseFrames(blocks.join('\n\n'))) {
        // Every received frame is evidence of life, even one this build does
        // not recognise. The stall clock moves on that, not on assumptions.
        lastFrameAt = Date.now();
        lastFrameKind = frame.type;
        // The envelope names the run that produced the frame; older producers
        // put it in `data`. Either way it is persisted once, before any branch,
        // so a parked approval always knows its run even if the final frame
        // never arrives.
        const frameRunId = frame.run_id ?? (typeof frame.data.run_id === 'string' ? frame.data.run_id : null);
        if (frameRunId && frameRunId !== runId) {
          runId = frameRunId;
          await store.attachRun(missionId, frameRunId, new Date().toISOString());
          options.onLaunched?.(frameRunId);
        }
        if (frame.type === 'run_final') {
          result = (frame.data.result as TeamRunResult | undefined) ?? (frame.data as TeamRunResult);
          continue;
        }
        if (frame.type === 'run_failed') {
          // `reason` is the orchestrator's key; `error` is the Worker's own
          // catch path. Reading only `error` dropped every orchestrator cause
          // and stored "the team run failed" instead of the real failure.
          const reason = frame.data.reason ?? frame.data.error;
          const text = typeof reason === 'string' ? publicFailure(reason) : '';
          failure = text.length > 0 ? text : 'the team run failed';
          await store.appendEvent(missionId, 'mission_failed', { message: failure }, new Date().toISOString());
          continue;
        }
        const { kind, payload } = translate(frame);
        if (kind === 'mission_cancelled') cancelled = true;
        await store.appendEvent(missionId, kind, payload, new Date().toISOString());
        const nextPhase = phaseOf(kind);
        if (nextPhase) {
          await notePhase(nextPhase, typeof payload.task_id === 'string' ? payload.task_id : null);
        }
        // Any event that hands the runner a plan — one the engine validated, or
        // the stored one it replayed on a resume — is the mission's current plan
        // and means planning is over. The effect follows the payload, not the
        // event name.
        if (payload.plan != null) {
          await store.setStatus(missionId, paused ? 'paused' : 'running', { plan: payload.plan });
          await notePhase('executing', null);
        }
        // The mission-level Brief is part of the persisted contract, not just a
        // streamed message; store it on the mission row.
        if (kind === 'brief.created' && payload.mission_id === missionId && payload.goal !== undefined) {
          await store.setStatus(missionId, paused ? 'paused' : 'running', { brief: payload });
        }
        // Task evidence names a real task. Mission-level verification (no
        // task on the envelope or payload) stays in the event log with
        // `level: 'mission'` and `task_id: null` — it is never written as a
        // task evidence row under an invented id.
        if (kind === 'verification.completed' && typeof payload.task_id === 'string' && typeof payload.status === 'string') {
          await store.recordEvidence(
            missionId,
            [
              {
                task_id: payload.task_id,
                status: payload.status,
                detail: JSON.stringify(payload.evidence ?? {}),
              },
            ],
            new Date().toISOString(),
          );
        }
      }
    }
  } catch (error) {
    failure = publicFailure(error instanceof Error ? error.message : String(error));
  } finally {
    if (controlTimer) clearInterval(controlTimer);
    if (stallTimer) clearInterval(stallTimer);
    liveRuns.delete(missionId);
  }

  // A failed run also carries its cause on the result itself; without this the
  // stored message fell back to "the mission did not complete" whenever the
  // stream ended without a separate run_failed frame (a resume or a refusal).
  if (!failure && result && result.status !== 'completed' && typeof result.error === 'string') {
    const reason = publicFailure(result.error);
    if (reason.length > 0) failure = reason;
  }

  const finishedAt = new Date().toISOString();
  const finalMission = await store.get(missionId);
  // Another transition settled this row while the channel ran (a control route
  // in an isolate with no live handle, or a different isolate). Its status,
  // terminal event and conversation release are written; re-settling would
  // append a second terminal event and overwrite that transition with this
  // run's stale view. The conversation is given back idempotently in case this
  // isolate's channel was the one holding it open.
  if (finalMission && TERMINAL_MISSION_STATUSES.has(finalMission.status)) {
    if (context.releaseSession) await context.releaseSession(missionSessionKey(missionId)).catch(() => undefined);
    return true;
  }
  // The row read here is the token every settle write is compared against: a
  // status, pause/cancel flag or run id that moves while the channel closes
  // means another transition owns the row, and this settle must not overwrite
  // it (a terminal status in particular) nor append a second terminal event.
  const settleToken = finalMission
    ? {
        status: finalMission.status,
        pause_requested: finalMission.pause_requested,
        cancellation_requested: finalMission.cancellation_requested,
        runner_run_id: finalMission.runner_run_id,
      }
    : null;
  const settle = async (
    status: MissionStatus,
    patch: StatusPatch,
    purpose: 'terminal' | 'paused' | 'approval',
  ): Promise<boolean> => {
    if (!settleToken) return false;
    // `store` is the fenced proxy: the lease guard rides on every transition and
    // event here (no fence argument appears), so a run whose attempt lost or
    // outlived its lease cannot write terminal state, a result or its events.
    // The run-id CAS below is an additional guard, never the only one.
    const moved = await store.transition(missionId, status, patch, settleToken, finishedAt);
    if (!moved) {
      const observed = (await store.get(missionId))?.status ?? null;
      // The row moved under this settle: record the conflict once instead of
      // writing a stale status or a second terminal event.
      await store.appendEvent(
        missionId,
        'mission.settle_conflict',
        { attempted: status, observed, purpose },
        finishedAt,
      );
    }
    return moved;
  };
  const cancelledNow = cancellation.cancelled || cancelled;
  const parked = cancelledNow
    ? null
    : parkedApprovalOf(result, runId ?? finalMission?.runner_run_id ?? null, finishedAt);
  // A pause the row already holds — applied by the control route on this live
  // run, not only by this run's own poll — is still a pause at settle: the row
  // is the source of truth for the lifecycle.
  const pausedNow = !cancelledNow && finalMission?.status === 'paused';
  // The lifecycle's own proposal; the report below has the final say on
  // `completed`, so this is not the status that gets persisted yet.
  const runStatus = terminalStatus(result, cancelledNow, pausedNow, parked !== null);

  if (parked) {
    // The engine stopped on a sensitive-tool gate and holds the run open. The
    // mission is NOT failed: it stays paused on disk (the column's vocabulary
    // has no approval_required) with the parked run documented, so a reload, a
    // restart or a second Worker isolate still knows the exact run, tools and
    // reason waiting on a grant.
    const settled = await settle(
      'paused',
      {
        result: { ...(result ?? {}), approval_required: parked },
        plan: result?.plan ?? finalMission?.plan ?? null,
        error: null,
        finished_at: null,
      },
      'approval',
    );
    if (!settled) return true;
    await store.appendEvent(missionId, 'mission_approval_required', parked, finishedAt);
    return true;
  }

  if (runStatus === 'paused') {
    // A pause that outlived the run: the engine stops launching tasks and the
    // mission stays resumable; resume re-launches from the persisted record.
    // A budget or segment stop keeps the result it produced (completed tasks,
    // the ledger, the exact limit) so the pause explains itself and the next
    // segment continues from the stored spend instead of a blank pool.
    const stop = result?.budget?.stop ?? null;
    const stopped = result?.status === 'budget_exceeded' || result?.status === 'segment_exhausted';
    const code =
      result?.status === 'budget_exceeded'
        ? 'budget_exhausted'
        : result?.status === 'segment_exhausted'
          ? 'segment_exhausted'
          : null;
    const message = stopped
      ? (stop
          ? `mission budget exhausted: ${stop.limit} (${stop.detail}); extend the budget or resume to continue`
          : 'execution segment ended; resume to continue')
      : null;
    const settled = await settle(
      'paused',
      {
        result: result ?? null,
        plan: result?.plan ?? finalMission?.plan ?? null,
        error: code && message ? { code, message } : null,
        finished_at: null,
      },
      'paused',
    );
    if (!settled) return true;
    if (stopped) {
      await store.appendEvent(
        missionId,
        code === 'budget_exhausted' ? 'mission.budget_exhausted' : 'mission.segment_exhausted',
        {
          code,
          limit: stop?.limit ?? null,
          detail: stop?.detail ?? null,
          configured: result?.budget?.configured ?? null,
          consumed: result?.budget?.consumed ?? null,
          remaining: result?.budget?.remaining ?? null,
          stop_class: result?.stop_class ?? null,
          resumable: true,
        },
        finishedAt,
      );
    }
    return true;
  }

  if (result) {
    await store.recordEvidence(missionId, evidenceFrom(result), finishedAt);
  }
  // The reviewer's verdict is contract, not just the summary text: persist the
  // full ReviewOutcome alongside the run result.
  const reviewRecord = recordOf(result?.review);
  const review = reviewRecord
    ? {
        ...reviewFromEngineEvent(reviewRecord),
        advisory_review_failures: reviewRecord.advisory_review_failures,
      }
    : null;
  const stalledNow = stalledAt !== null;
  // The terminal result carries its own evidence: outcome, deliverables,
  // executed tool evidence, reviewer verdict, per-check verdicts, activation and
  // the identifiers needed to trace the session. A file write alone never makes
  // this say `completed` — that verdict comes from verification and the reviewer.
  const finalReport = finalReportOf({
    mission_id: missionId,
    run_id: runId ?? finalMission?.runner_run_id ?? null,
    cli_session_id: typeof result?.cli_session_id === 'string' ? result.cli_session_id : null,
    result,
    status: runStatus,
    failure,
    activated_brains: activatedBrains.map((brain) => ({ brain_id: brain.brain_id, team: brain.team })),
    central_cycle_status: centralCycleStatus,
    central_cycle_error: centralCycleError,
  });
  // Single source of truth: the mission persists as completed only when the
  // report accepts it. A run the lifecycle called completed but the report did
  // not (absent/refused/malformed verification, a failed mandatory check) keeps
  // its work and evidence and persists as failed with outcome `unverified`.
  const status: MissionStatus =
    runStatus === 'completed' && finalReport.outcome !== 'completed' ? 'failed' : runStatus;
  const settled = await settle(
    status,
    {
      result: result ? { ...result, final_report: finalReport } : failure ? { error: failure, final_report: finalReport } : null,
      plan: result?.plan ?? finalMission?.plan ?? null,
      review,
      error:
        status === 'completed'
          ? null
          : stalledNow
            ? {
                code: 'execution_stalled',
                message: `no execution progress for ${Math.round((stalledAt ?? 0) / 1000)}s (last event: ${lastFrameKind})`,
              }
            : {
                code: cancellation.cancelled ? 'cancelled' : 'mission_failed',
                message:
                  failure ??
                  (finalReport.outcome === 'unverified'
                    ? 'the mission ended without acceptance evidence for its work'
                    : 'the mission did not complete'),
              },
      finished_at: finishedAt,
    },
    'terminal',
  );
  // A lost CAS means another transition already settled this row: its terminal
  // event and release stand, and this run writes neither.
  if (!settled) return true;
  // A terminal mission gives its CLI conversation back. The engine already does
  // this on a normal finish; a cancelled, stalled or aborted run ends here
  // without ever reaching that code, so the host closes the pane and drops the
  // registry entry for every terminal outcome.
  if (context.releaseSession) {
    await context.releaseSession(missionSessionKey(missionId)).catch(() => undefined);
  }
  if (status === 'completed') {
    await store.appendEvent(missionId, 'mission_completed', {}, finishedAt);
    if (context.learningDb && result) {
      const lesson = await captureMissionLesson(context.learningDb, mission, missionId, result, finishedAt);
      await store.appendEvent(
        missionId,
        lesson.status === 'validated' || lesson.status === 'duplicate' ? 'learning.recorded' : 'learning.candidate',
        { ...lesson, domain: mission.domains[0] ?? null },
        finishedAt,
      );
    }
  } else if (status === 'cancelled') {
    await store.appendEvent(
      missionId,
      'mission_cancelled',
      stalledNow
        ? { reason: 'execution_stalled', idle_ms: stalledAt, last_event: lastFrameKind }
        : { reason: cancellation.cancelled ? 'cancelled by caller' : 'cancelled' },
      finishedAt,
    );
    if (context.learningDb) {
      const captured = await captureMissionFailure(context.learningDb, mission, missionId, result, finishedAt);
      await store.appendEvent(missionId, 'learning.failure_recorded', { ...captured, domain: mission.domains[0] ?? null }, finishedAt);
    }
  } else {
    if (!failure) {
      await store.appendEvent(
        missionId,
        'mission_failed',
        { message: 'the mission did not complete', outcome: finalReport.outcome },
        finishedAt,
      );
    }
    if (context.learningDb) {
      const captured = await captureMissionFailure(context.learningDb, mission, missionId, result, finishedAt);
      await store.appendEvent(missionId, 'learning.failure_recorded', { ...captured, domain: mission.domains[0] ?? null }, finishedAt);
    }
  }
  return true;
}
