/**
 * Mission read API (Phase G1) — GET /v1/missions/:id, /tasks and /events.
 *
 * These handlers are a read-only projection of the Phase F tables through the
 * single `MissionStore`: they never schedule, plan, execute, verify or write.
 * The Team Orchestrator stays the only executor and the live SSE stream of
 * POST /v1/team/run stays the only push channel; the Agent UI calls these
 * routes after a refresh to rebuild the workspace it lost from memory.
 *
 * Every value in a response comes from a stored row. A document, runtime record
 * or evidence row that was never written is `null` or an empty list, and no
 * timestamp, duration or status is estimated here.
 */

import {
  MissionStore,
  type MissionAttemptRecord,
  type MissionEvidenceRecord,
  type MissionTaskRecord,
  type PlanDocument,
} from './agent-core/mission-store';
import type {
  MissionRecoveryPlan,
  MissionStatusChange,
  MissionTaskState,
  MissionVerification,
} from './agent-core/mission-supervisor';
import type { MissionBrief, Specification } from './agent-core/mission-contracts';
import { AGENT_PRO_TURN_TOKEN_BUDGET } from './agent-core/turn-budget';
import { apiErrorResponse, type Env } from './chat';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, x-api-key, x-admin-key',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
};

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

export interface MissionTaskItem {
  plan_version: number;
  task_id: string;
  agent_id: string | null;
  assigned_agent: string | null;
  status: MissionTaskRecord['status'];
  attempts: number;
  tools_used: string[];
  content_chars: number;
  execution_status: string | null;
  error: string | null;
  result: unknown;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
  attempt_details: MissionAttemptRecord[];
}

interface RuntimePayload {
  mission_id: string;
  run_id: string | null;
  lifecycle_status: string;
  legacy_status: string | null;
  objective: string | null;
  degraded: boolean;
  degraded_reason: string | null;
  pause_reason: string | null;
  failure_reason: string | null;
  recovery: MissionRecoveryPlan | null;
  verification: MissionVerification | null;
  progress: MissionTaskState[] | null;
  history: MissionStatusChange[];
  revision: number;
  started_at: string | null;
  paused_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface MissionSnapshotResponse {
  object: 'mission';
  mission_id: string;
  objective: string;
  status: string;
  revision: number;
  created_at: string;
  updated_at: string;
  current_versions: { brief: number; specification: number; plan: number };
  runtime: RuntimePayload | null;
  brief: { kind: 'brief'; version: number; reason: string | null; created_at: string; payload: MissionBrief } | null;
  specification:
    | { kind: 'specification'; version: number; reason: string | null; created_at: string; payload: Specification }
    | null;
  plan: { kind: 'plan'; version: number; reason: string | null; created_at: string; payload: PlanDocument } | null;
  tasks: MissionTaskItem[];
  evidence: MissionEvidenceRecord[];
  counts: { tasks: number; attempts: number; evidence: number; events: number };
  /** CLI conversation this mission's turns ran in (null until a turn reports one). */
  cli_session_id: string | null;
  /** The enforced per-turn token budget every Agent Pro turn is held to. */
  turn_token_budget: number;
}

function toTaskItem(task: MissionTaskRecord, attempts: MissionAttemptRecord[]): MissionTaskItem {
  return {
    plan_version: task.plan_version,
    task_id: task.task_id,
    agent_id: task.agent_id,
    assigned_agent: task.assigned_agent,
    status: task.status,
    attempts: task.attempts,
    tools_used: task.tools_used,
    content_chars: task.content_chars,
    execution_status: task.execution_status,
    error: task.error,
    result: task.result,
    started_at: task.started_at,
    finished_at: task.finished_at,
    updated_at: task.updated_at,
    attempt_details: attempts.filter((a) => a.task_id === task.task_id && a.plan_version === task.plan_version),
  };
}

function groupAttempts(attempts: MissionAttemptRecord[], plan_version: number | undefined): Map<string, MissionAttemptRecord[]> {
  const byTask = new Map<string, MissionAttemptRecord[]>();
  for (const attempt of attempts) {
    if (plan_version !== undefined && attempt.plan_version !== plan_version) continue;
    const list = byTask.get(attempt.task_id) ?? [];
    list.push(attempt);
    byTask.set(attempt.task_id, list);
  }
  return byTask;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: CORS });
}

type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

/** `limit` is server-capped; anything outside [1, MAX_LIMIT] is a client error. */
function parseLimit(url: URL): Parsed<number> {
  const raw = url.searchParams.get('limit');
  if (raw === null) return { ok: true, value: DEFAULT_LIMIT };
  if (!/^\d+$/.test(raw)) return { ok: false, message: "'limit' must be a positive integer" };
  const value = Number(raw);
  if (value < 1 || value > MAX_LIMIT) {
    return { ok: false, message: `'limit' must be between 1 and ${MAX_LIMIT}` };
  }
  return { ok: true, value };
}

function parseNonNegativeInt(raw: string, name: string): Parsed<number> {
  if (!/^\d+$/.test(raw)) return { ok: false, message: `'${name}' must be a non-negative integer` };
  return { ok: true, value: Number(raw) };
}

/** Keyset cursor for /events and /tasks: the last storage id / task id returned. */
function parseCursor(url: URL, numeric: true): Parsed<number | undefined>;
function parseCursor(url: URL, numeric: false): Parsed<string | undefined>;
function parseCursor(url: URL, numeric: boolean): Parsed<number | string | undefined> {
  const raw = url.searchParams.get('after');
  if (raw === null || raw === '') return { ok: true, value: undefined };
  if (!numeric) return { ok: true, value: raw };
  return parseNonNegativeInt(raw, 'after');
}

function parsePlanVersion(url: URL): Parsed<number | undefined> {
  const raw = url.searchParams.get('plan_version');
  if (raw === null) return { ok: true, value: undefined };
  return parseNonNegativeInt(raw, 'plan_version');
}

async function openStore(env: Env): Promise<{ store: MissionStore } | { response: Response }> {
  if (!env.DB) return { response: apiErrorResponse('D1 binding (DB) is not available', 'configuration_error', 503) };
  return { store: new MissionStore(env.DB) };
}

function missingMission(missionId: string): Response {
  return apiErrorResponse(`No stored mission '${missionId}'`, 'not_found_error', 404);
}

/**
 * GET /v1/missions/:id — the whole mission as persisted: mission row, runtime
 * (lifecycle, timers, degraded record, recovery, verification, progress,
 * history), the current brief/specification/plan documents, the current plan
 * version's tasks with their stored attempts, and every stored evidence row.
 */
export async function handleMissionGet(_request: Request, env: Env, missionId: string): Promise<Response> {
  const opened = await openStore(env);
  if ('response' in opened) return opened.response;
  const { store } = opened;

  const mission = await store.loadMission(missionId);
  if (!mission) return missingMission(missionId);

  const evidence_count = await store.countEvidence(missionId);
  const [evidence, eventCount] = await Promise.all([
    evidence_count > 0 ? store.listEvidence(missionId, { limit: evidence_count }) : Promise.resolve([]),
    store.countEvents(missionId),
  ]);
  const byTask = groupAttempts(mission.attempts, mission.current_plan);

  const snapshot: MissionSnapshotResponse = {
    object: 'mission',
    mission_id: mission.mission_id,
    objective: mission.objective,
    status: mission.status,
    revision: mission.revision,
    created_at: mission.created_at,
    updated_at: mission.updated_at,
    current_versions: {
      brief: mission.current_brief,
      specification: mission.current_specification,
      plan: mission.current_plan,
    },
    runtime: mission.runtime
      ? {
          mission_id: mission.runtime.mission_id,
          run_id: mission.runtime.run_id,
          lifecycle_status: mission.runtime.lifecycle_status,
          legacy_status: mission.runtime.legacy_status,
          objective: mission.runtime.objective,
          degraded: mission.runtime.degraded,
          degraded_reason: mission.runtime.degraded_reason,
          pause_reason: mission.runtime.pause_reason,
          failure_reason: mission.runtime.failure_reason,
          recovery: mission.runtime.recovery,
          verification: mission.runtime.verification,
          progress: mission.runtime.progress,
          history: mission.runtime.history,
          revision: mission.runtime.revision,
          started_at: mission.runtime.started_at,
          paused_at: mission.runtime.paused_at,
          finished_at: mission.runtime.finished_at,
          created_at: mission.runtime.created_at,
          updated_at: mission.runtime.updated_at,
        }
      : null,
    cli_session_id: await store.getCliSessionId(mission.mission_id),
    turn_token_budget: AGENT_PRO_TURN_TOKEN_BUDGET,
    brief: mission.brief
      ? {
          kind: 'brief',
          version: mission.brief.version,
          reason: mission.brief.reason,
          created_at: mission.brief.created_at,
          payload: mission.brief.payload,
        }
      : null,
    specification: mission.specification
      ? {
          kind: 'specification',
          version: mission.specification.version,
          reason: mission.specification.reason,
          created_at: mission.specification.created_at,
          payload: mission.specification.payload,
        }
      : null,
    plan: mission.plan
      ? {
          kind: 'plan',
          version: mission.plan.version,
          reason: mission.plan.reason,
          created_at: mission.plan.created_at,
          payload: mission.plan.payload,
        }
      : null,
    tasks: mission.tasks.map((task) => toTaskItem(task, byTask.get(task.task_id) ?? [])),
    evidence,
    counts: {
      tasks: mission.tasks.length,
      attempts: mission.attempts.length,
      evidence: evidence.length,
      events: eventCount,
    },
  };
  return json(snapshot);
}

/**
 * GET /v1/missions/:id/tasks?plan_version=&after=&limit= — one plan version's
 * tasks in stable `task_id` order, each with its persisted attempts. `after` is
 * the last task_id of the previous page.
 */
export async function handleMissionTasks(request: Request, env: Env, missionId: string): Promise<Response> {
  const opened = await openStore(env);
  if ('response' in opened) return opened.response;
  const { store } = opened;

  const url = new URL(request.url);
  const limit = parseLimit(url);
  if (!limit.ok) return apiErrorResponse(limit.message, 'invalid_request_error', 400);
  const planVersion = parsePlanVersion(url);
  if (!planVersion.ok) return apiErrorResponse(planVersion.message, 'invalid_request_error', 400);
  const after = parseCursor(url, false);
  if (!after.ok) return apiErrorResponse(after.message, 'invalid_request_error', 400);

  const mission = await store.loadMission(missionId);
  if (!mission) return missingMission(missionId);

  const version = planVersion.value ?? mission.current_plan;
  const rows = await store.listTasksPage(missionId, version, { after_task_id: after.value, limit: limit.value + 1 });
  const hasMore = rows.length > limit.value;
  const page = hasMore ? rows.slice(0, limit.value) : rows;
  const attempts = await store.getAttempts(missionId, version);
  const byTask = groupAttempts(attempts, version);

  return json({
    object: 'list',
    mission_id: missionId,
    plan_version: version,
    data: page.map((task) => toTaskItem(task, byTask.get(task.task_id) ?? [])),
    has_more: hasMore,
    next_cursor: hasMore ? page[page.length - 1]!.task_id : null,
  });
}

/**
 * GET /v1/missions/:id/events?after=&limit=&type=&task_id= — the append-only log
 * in storage order. The cursor is the row `id` (unique append order), so pages
 * never overlap or skip even though a resumed run restarts `seq` at 1.
 */
export async function handleMissionEvents(request: Request, env: Env, missionId: string): Promise<Response> {
  const opened = await openStore(env);
  if ('response' in opened) return opened.response;
  const { store } = opened;

  const url = new URL(request.url);
  const limit = parseLimit(url);
  if (!limit.ok) return apiErrorResponse(limit.message, 'invalid_request_error', 400);
  const after = parseCursor(url, true);
  if (!after.ok) return apiErrorResponse(after.message, 'invalid_request_error', 400);

  const mission = await store.loadMission(missionId);
  if (!mission) return missingMission(missionId);

  const type = url.searchParams.get('type') ?? undefined;
  const task_id = url.searchParams.get('task_id') ?? undefined;
  const rows = await store.listEvents(missionId, {
    after_id: after.value,
    limit: limit.value + 1,
    ...(type !== undefined ? { type } : {}),
    ...(task_id !== undefined ? { task_id } : {}),
  });
  const hasMore = rows.length > limit.value;
  const page = hasMore ? rows.slice(0, limit.value) : rows;

  return json({
    object: 'list',
    mission_id: missionId,
    data: page,
    has_more: hasMore,
    next_cursor: hasMore ? String(page[page.length - 1]!.id) : null,
  });
}
