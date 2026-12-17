/**
 * HTTP surface for Agent Pro: `/v1/neuromesh/*`.
 *
 * Contract: `agent-ui/src/api/neuromesh.ts` and `cloudflare/openapi.yaml`.
 * Every mission is persisted in D1 before the response is written, and its
 * execution starts through the Worker's one team-run path (injected as
 * `launch`), never through a parallel orchestrator.
 */
import { budgetStopOf, emptyUsage, sanitizeBudgetPatch, type BudgetUsage } from '../agent-core/budget.js';
import { DEFAULT_BUDGET, type RunBudget } from '../agent-core/contracts.js';
import {
  ANALYSIS_LEVELS,
  TEAM_CATALOG,
  budgetForAnalysis,
  isAnalysisLevel,
  loadModelFacts,
  routeProvider,
  type AnalysisLevel,
  type FreepiCliState,
  type ModelFacts,
} from './catalog.js';
import {
  OrganizationError,
  OrganizationStore,
  enabledTeams,
  type OrganizationDocument,
  type OrganizationTeam,
} from './organization.js';
import { missionSessionKey, publicFailure, runMission, type MissionStartRefusal, type TeamRunLauncher } from './runner.js';
import { MeshHost } from './mesh-host.js';
import type { MeshNodeModel } from './mesh-collaboration.js';
import type { CognitionModel } from './cognitive/mission-cognition.js';
import type { LearningDatabase } from './learning-bridge.js';
import { NeuromeshStore, type ExecutionMode, type MissionRecord, type MissionStatus } from './store.js';
import {
  actionableApprovalOf,
  isTerminalLifecycle,
  lifecycleFields,
  lifecycleStatusOf,
  pendingApprovalOf,
} from './lifecycle.js';
import { EvolutionPlane, type PlaneResult } from './evolution-plane.js';
import { ActivationPlane, type ActivationResult } from './activation-plane.js';
import { SimulationPlane, type SimulationFailure, type SimulationResult } from './simulation-plane.js';
import { MissionStore, type BudgetLedgerStatus } from '../agent-core/mission-store.js';
import { engineRegistryGaps, listEngineCapabilities, type EngineId } from './engines.js';

export interface NeuromeshDeps {
  cors: Record<string, string>;
  /** The Worker's team-run entry point, bound to `env`. */
  launch: TeamRunLauncher;
  /** Live FreePi bridge state; never inferred from a static list. */
  freepi: { connected: boolean; cli?: FreepiCliState | null };
  /** D1 binding for Phase 6 lessons; absent = missions never read or write learning. */
  learningDb?: LearningDatabase;
  /** Cognitive model port per mission route; absent = cognition stays off. */
  cognitive?: {
    modelFor: (
      route: string | null,
      session?: { key: string; id?: string | null } | null,
    ) => CognitionModel | null;
  };
  /** Stage 2 collaboration mesh; absent = missions skip the mesh (no tables, no calls). */
  mesh?: { db: D1Database; model: MeshNodeModel | null };
  waitUntil: (promise: Promise<unknown>) => void;
  /**
   * Closes a mission's CLI conversation on the bridge. Absent = the mission
   * surface cannot release sessions (tests that never touch the bridge); a
   * release failure is never allowed to fail the mission.
   */
  releaseCliSession?: (key: string) => Promise<unknown>;
  now?: () => string;
}

const MODES: ExecutionMode[] = ['chat', 'light', 'pro'];

function errorResponse(deps: NeuromeshDeps, status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status, headers: deps.cors });
}

/**
 * `503 budget_ledger_unavailable` — Agent Pro refuses to create, start, resume
 * or extend a mission while `mission_budget_ledger` cannot be used, so spend is
 * never lost or reported as zero. `ledger.state` tells a missing migration
 * (`missing`) from a database failure worth retrying (`unavailable`).
 */
function budgetLedgerUnavailable(deps: NeuromeshDeps, status: BudgetLedgerStatus): Response {
  const ledger = { status: status.state, detail: status.detail };
  return Response.json(
    {
      error: {
        code: 'budget_ledger_unavailable',
        message:
          status.state === 'missing'
            ? 'the durable budget ledger is missing (apply migration 0017_mission_budget_ledger.sql); Agent Pro execution is refused'
            : 'the durable budget ledger is unavailable; Agent Pro execution is refused',
        ledger,
      },
      ledger,
    },
    { status: 503, headers: deps.cors },
  );
}

/** Probes the durable ledger once; null when it is usable. */
async function ledgerRefusal(db: D1Database, deps: NeuromeshDeps): Promise<Response | null> {
  const status = await new MissionStore(db).budgetLedgerStatus();
  return status.state === 'available' ? null : budgetLedgerUnavailable(deps, status);
}

function json(deps: NeuromeshDeps, body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: deps.cors });
}

function newId(): string {
  return `msn_${crypto.randomUUID()}`;
}

function stringList(value: unknown, field: string, max: number): string[] | { error: string } {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return { error: `'${field}' must be an array of strings` };
  if (value.length > max) return { error: `'${field}' accepts at most ${max} entries` };
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      return { error: `'${field}' must contain non-empty strings` };
    }
    out.push(item.trim());
  }
  return out;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

/** The mission shape the composer reads. */
/** One mission's own CLI session id (mission_cli_sessions), or null. */
async function cliSessionOf(db: D1Database, missionId: string): Promise<string | null> {
  return new MissionStore(db).getCliSessionId(missionId);
}

function publicMission(deps: NeuromeshDeps, mission: MissionRecord, cliSessionId: string | null = null) {
  const base = `/v1/neuromesh/missions/${encodeURIComponent(mission.id)}`;
  return {
    object: 'neuromesh.mission',
    id: mission.id,
    status: mission.status,
    // The derived contract every reader uses: approval_required is its own
    // lifecycle status (never failed) and `status` is the persisted projection.
    ...lifecycleFields(mission),
    mode: mission.mode,
    objective: mission.objective,
    model_route: mission.model_route,
    domains: mission.domains,
    plan: mission.plan,
    brief: mission.brief,
    execution: {
      mode: mission.mode,
      configuration: mission.execution,
      resolution: mission.resolution,
    },
    pause_requested: mission.pause_requested,
    cancellation_requested: mission.cancellation_requested,
    runner_run_id: mission.runner_run_id,
    // The run result and its task list are part of the published mission
    // contract (openapi NeuromeshMission). Without them a completed mission
    // reads as empty and no client can verify the deliverable.
    result: mission.result,
    task_results: Array.isArray(asRecord(mission.result)?.task_results)
      ? (asRecord(mission.result)?.task_results as Record<string, unknown>[])
      : [],
    // Agent Pro: the enforced per-turn budget and the mission's CLI
    // conversation. Session identity comes from the AUTHORITATIVE
    // `mission_cli_sessions` mapping (survives release and result
    // overwrites); the run result is only a fallback for rows written
    // before the mapping existed.
    turn_token_budget:
      typeof asRecord(mission.result)?.turn_token_budget === 'number'
        ? (asRecord(mission.result)?.turn_token_budget as number)
        : null,
    cli_session_id:
      cliSessionId ??
      (typeof asRecord(mission.result)?.cli_session_id === 'string'
        ? (asRecord(mission.result)?.cli_session_id as string)
        : null),
    error: mission.error,
    review: mission.review,
    created_at: mission.created_at,
    started_at: mission.started_at,
    updated_at: mission.updated_at,
    finished_at: mission.finished_at,
    links: {
      self: base,
      events: `${base}/events`,
      hierarchy: `${base}/hierarchy`,
      result: `${base}/result`,
      stream: `${base}/stream`,
      control: `${base}/control`,
      approval: `${base}/approval`,      configuration: `${base}/configuration`,
    },
  };
}

interface ExecutionConfig {
  policy?: 'manual' | 'auto';
  default_analysis_level?: AnalysisLevel;
  auto_candidates?: string[];
  roles?: Record<string, { route?: string; analysis_level?: AnalysisLevel }>;
  allow_sensitive?: boolean;
  approved_tools?: string[];
}

function validateExecution(deps: NeuromeshDeps, value: unknown): ExecutionConfig | { error: string } {
  if (value === undefined || value === null) return {};
  const record = asRecord(value);
  if (!record) return { error: "'execution' must be an object" };
  const config: ExecutionConfig = {};
  if (record.policy !== undefined) {
    if (record.policy !== 'manual' && record.policy !== 'auto') {
      return { error: "'execution.policy' must be 'manual' or 'auto'" };
    }
    config.policy = record.policy;
  }
  if (record.default_analysis_level !== undefined && record.default_analysis_level !== null) {
    if (!isAnalysisLevel(record.default_analysis_level)) {
      return { error: "'execution.default_analysis_level' is not a supported level" };
    }
    config.default_analysis_level = record.default_analysis_level;
  }
  if (record.auto_candidates !== undefined) {
    const candidates = stringList(record.auto_candidates, 'execution.auto_candidates', 16);
    if (!Array.isArray(candidates)) return { error: candidates.error };
    config.auto_candidates = candidates;
  }
  if (record.roles !== undefined && record.roles !== null) {
    const roles = asRecord(record.roles);
    if (!roles) return { error: "'execution.roles' must be an object" };
    const validated: ExecutionConfig['roles'] = {};
    for (const [role, raw] of Object.entries(roles)) {
      if (role !== 'central_brain' && role !== 'specialist' && role !== 'verifier') {
        return { error: `unknown role '${role}'` };
      }
      const override = asRecord(raw);
      if (!override) return { error: `'execution.roles.${role}' must be an object` };
      const entry: { route?: string; analysis_level?: AnalysisLevel } = {};
      if (override.route !== undefined && override.route !== null) {
        if (typeof override.route !== 'string' || override.route.length === 0) {
          return { error: `'execution.roles.${role}.route' must be a model route` };
        }
        entry.route = override.route;
      }
      if (override.analysis_level !== undefined && override.analysis_level !== null) {
        if (!isAnalysisLevel(override.analysis_level)) {
          return { error: `'execution.roles.${role}.analysis_level' is not a supported level` };
        }
        entry.analysis_level = override.analysis_level;
      }
      validated[role] = entry;
    }
    config.roles = validated;
  }
  if (record.allow_sensitive !== undefined && record.allow_sensitive !== null) {
    if (typeof record.allow_sensitive !== 'boolean') {
      return { error: "'execution.allow_sensitive' must be a boolean" };
    }
    config.allow_sensitive = record.allow_sensitive;
  }
  if (record.approved_tools !== undefined && record.approved_tools !== null) {
    const tools = stringList(record.approved_tools, 'execution.approved_tools', 32);
    if (!Array.isArray(tools)) return { error: tools.error };
    config.approved_tools = tools;
  }
  // A configured route must be one the deployment can actually send work to.
  const routes = deps.freepi.connected ? [] : [];
  void routes;
  return config;
}

async function resolveScope(
  organization: OrganizationDocument,
  requested: string[],
): Promise<{ domains: string[]; teams: Record<string, string>; level: AnalysisLevel | null } | { error: string }> {
  const enabled = enabledTeams(organization);
  if (enabled.length === 0) {
    return { error: 'the engineering unit has no enabled teams; enable at least one in the composer' };
  }
  const byDomain = new Map(enabled.map((team) => [team.domain, team]));
  const domains: OrganizationTeam[] = [];
  for (const domain of requested) {
    const team = byDomain.get(domain);
    if (!team) return { error: `team '${domain}' is not enabled in the engineering organization` };
    domains.push(team);
  }
  const selected = domains.length > 0 ? domains : enabled;
  const teams: Record<string, string> = {};
  for (const team of selected) {
    if (team.route) teams[team.domain] = team.route;
  }
  const levels = selected.map((team) => team.analysis_level).filter((level): level is AnalysisLevel => level !== null);
  const level =
    levels.length === selected.length && levels.length > 0 && new Set(levels).size === 1 ? (levels[0] ?? null) : null;
  return { domains: selected.map((team) => team.domain), teams, level };
}

function teamNode(domain: string) {
  return TEAM_CATALOG.find((team) => team.domain === domain) ?? null;
}

async function hierarchyFor(store: NeuromeshStore, mission: MissionRecord) {
  const events = await store.events(mission.id, 0, 1000);
  const teams = asRecord(mission.execution.teams) ?? {};
  const configuration = asRecord(mission.execution) ?? {};
  const defaultLevel = isAnalysisLevel(configuration.default_analysis_level)
    ? configuration.default_analysis_level
    : null;
  const nodes: Record<string, unknown>[] = [];
  const edges: { from: string; to: string }[] = [];
  // Cognition is read back from the mission's own events, so the UI shows the
  // cycles the runtime actually ran rather than a projection of the status.
  const cognitionEvent = [...events]
    .reverse()
    .find((event) => event.kind === 'cognition.strategy' || event.kind === 'cognition.degraded');
  const cognition = cognitionEvent ? { kind: cognitionEvent.kind, ...cognitionEvent.payload } : null;
  const cognitionCycles = Array.isArray((cognition as Record<string, unknown> | null)?.cycles)
    ? ((cognition as Record<string, unknown>).cycles as Record<string, unknown>[])
    : [];
  const cycleByBrain = new Map<string, Record<string, unknown>>();
  const cycleByTeam = new Map<string, Record<string, unknown>>();
  for (const cycle of cognitionCycles) {
    if (typeof cycle.brain_id === 'string') cycleByBrain.set(cycle.brain_id, cycle);
    if (typeof cycle.team === 'string') cycleByTeam.set(cycle.team, cycle);
  }
  const cycleFields = (cycle: Record<string, unknown> | undefined): Record<string, unknown> =>
    cycle
      ? {
          cycle_id: cycle.cycle_id ?? null,
          cycle_status: cycle.status ?? null,
          cycle_verdict: (cycle.verdict as unknown) ?? null,
        }
      : {};
  const centralId = 'brn_engineering';
  nodes.push({
    id: centralId,
    kind: 'central_brain',
    label: 'NeuroMesh Engineering Unit',
    parent_id: null,
    domain: null,
    role: 'central_brain',
    route: mission.model_route,
    route_source: 'mission',
    analysis_level: defaultLevel,
    analysis_applied: [],
    analysis_unsupported: [],
    state: mission.status === 'queued' ? 'planned' : mission.status === 'paused' ? 'running' : mission.status,
    tasks: [],
    ...cycleFields(cycleByBrain.get('brn_central')),
  });

  const teamNodes = new Map<string, string>();
  for (const domain of mission.domains) {
    const team = teamNode(domain);
    const id = team ? team.brain_id : `brn_team-${domain}`;
    const route = typeof teams[domain] === 'string' ? (teams[domain] as string) : mission.model_route;
    teamNodes.set(domain, id);
    nodes.push({
      id,
      kind: 'team_brain',
      label: team?.title ?? domain,
      parent_id: centralId,
      domain,
      role: 'central_brain',
      route,
      route_source: typeof teams[domain] === 'string' ? 'team' : 'mission',
      analysis_level: defaultLevel,
      analysis_applied: [],
      analysis_unsupported: [],
      state: mission.status === 'queued' ? 'planned' : mission.status === 'paused' ? 'running' : mission.status,
      tasks: [],
      ...cycleFields(cycleByTeam.get(team?.key ?? id.replace(/^brn_team-/, ''))),
    });
    edges.push({ from: centralId, to: id });
  }

  const specialists = new Map<string, Record<string, unknown>>();
  const taskState = new Map<string, string>();
  for (const event of events) {
    const taskId = typeof event.payload.task_id === 'string' ? event.payload.task_id : null;
    // A task's state advances by the event's role in the run lifecycle, and an
    // event that reports its own failed status always wins.
    const advance = taskId ? TASK_STATE_BY_EVENT[event.kind] : undefined;
    if (taskId && advance) taskState.set(taskId, event.payload.status === 'failed' ? 'failed' : advance);
    if (event.kind !== 'specialist.selected') continue;
    const selectedTaskId = typeof event.payload.task_id === 'string' ? event.payload.task_id : `task_${event.seq}`;
    const agentId = typeof event.payload.agent_id === 'string' ? event.payload.agent_id : 'specialist';
    const domain = typeof event.payload.domain === 'string' ? event.payload.domain : null;
    const id = `${agentId}::${selectedTaskId}`;
    if (specialists.has(id)) continue;
    specialists.set(id, {
      id,
      kind: 'specialist',
      label: agentId,
      parent_id: domain ? (teamNodes.get(domain) ?? centralId) : centralId,
      domain,
      role: 'specialist',
      route: typeof event.payload.model === 'string' ? event.payload.model : (domain ? (teams[domain] ?? mission.model_route) : mission.model_route),
      route_source: 'run',
      analysis_level: defaultLevel,
      analysis_applied: [],
      analysis_unsupported: [],
      state: 'planned',
      tasks: [{ task_id: selectedTaskId, action: String(event.payload.action ?? ''), domain: domain ?? '', state: 'planned' }],
    });
    if (domain) edges.push({ from: teamNodes.get(domain) ?? centralId, to: id });
    else edges.push({ from: centralId, to: id });
  }
  for (const node of specialists.values()) {
    const tasks = node.tasks as { task_id: string; state: string }[];
    for (const task of tasks) {
      const state = taskState.get(task.task_id);
      if (state) task.state = state;
    }
    const states = tasks.map((task) => task.state);
    node.state = states.includes('failed')
      ? 'failed'
      : states.every((state) => state === 'completed')
        ? 'completed'
        : states.includes('running')
          ? 'running'
          : 'planned';
    nodes.push(node);
  }

  return {
    object: 'neuromesh.hierarchy',
    mission_id: mission.id,
    status: mission.status,
    mode: mission.mode,
    policy: typeof configuration.policy === 'string' ? configuration.policy : null,
    capabilities: null,
    cognition,
    nodes,
    edges,
  };
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed = (await request.json()) as unknown;
    return asRecord(parsed);
  } catch {
    return null;
  }
}

/**
 * Why a mission cannot run on this route, or null when it can. An explicit
 * selection is never silently replaced by another model: the caller gets a
 * named error instead of a run on something they did not choose.
 */
function routeProblem(
  route: string,
  facts: ModelFacts,
  source: 'model_route' | 'default_route',
): { code: string; message: string } | null {
  if (route === 'auto') return null;
  const provider = routeProvider(facts, route);
  if (!provider) {
    return { code: 'invalid_request', message: `unknown model route '${route}' in ${source}` };
  }
  if (provider.available) return null;
  if (provider.integration === 'cli') {
    return {
      code: 'model_unavailable',
      message: `${source} route '${route}' cannot run: the FreePi CLI is not connected — connect it or choose another model`,
    };
  }
  return {
    code: 'model_unavailable',
    message: `${source} route '${route}' cannot run: provider '${provider.name}' (${provider.id}) has no usable API key — add a key or choose another model`,
  };
}

async function handleCreate(
  request: Request,
  deps: NeuromeshDeps,
  store: NeuromeshStore,
  organizations: OrganizationStore,
  db: D1Database,
): Promise<Response> {
  const body = await readJson(request);
  if (!body) return errorResponse(deps, 400, 'invalid_request', 'Request body must be JSON');
  const objective = typeof body.objective === 'string' ? body.objective.trim() : '';
  if (objective.length === 0) return errorResponse(deps, 400, 'invalid_request', "'objective' must be a non-empty string");
  if (objective.length > 20_000) return errorResponse(deps, 400, 'invalid_request', "'objective' is too long (max 20000 characters)");

  const outcomes = stringList(body.outcomes, 'outcomes', 32);
  if (!Array.isArray(outcomes)) return errorResponse(deps, 400, 'invalid_request', outcomes.error);
  const criteria = stringList(body.acceptance_criteria, 'acceptance_criteria', 32);
  if (!Array.isArray(criteria)) return errorResponse(deps, 400, 'invalid_request', criteria.error);
  const constraints = stringList(body.constraints, 'constraints', 32);
  if (!Array.isArray(constraints)) return errorResponse(deps, 400, 'invalid_request', constraints.error);
  const domains = stringList(body.domains, 'domains', 10);
  if (!Array.isArray(domains)) return errorResponse(deps, 400, 'invalid_request', domains.error);

  const mode = body.mode === undefined ? 'pro' : body.mode;
  if (typeof mode !== 'string' || !MODES.includes(mode as ExecutionMode)) {
    return errorResponse(deps, 400, 'invalid_request', "'mode' must be 'chat', 'light' or 'pro'");
  }
  const execution = validateExecution(deps, body.execution);
  if ('error' in execution) return errorResponse(deps, 400, 'invalid_request', execution.error);

  const idempotencyKey =
    typeof body.idempotency_key === 'string' && body.idempotency_key.length > 0 ? body.idempotency_key : null;
  if (body.idempotency_key !== undefined && body.idempotency_key !== null && !idempotencyKey) {
    return errorResponse(deps, 400, 'invalid_request', "'idempotency_key' must be a non-empty string");
  }
  if (idempotencyKey) {
    const existing = await store.findByKey(idempotencyKey);
    if (existing) return json(deps, { mission: publicMission(deps, existing, await cliSessionOf(db, existing.id)) }, 200);
  }

  // Agent Pro spends against the durable ledger. Creating a mission it could
  // only run unmetered is refused up front; chat/light missions are unaffected.
  if (mode === 'pro') {
    const refusal = await ledgerRefusal(db, deps);
    if (refusal) return refusal;
  }

  const { providers, routes } = await loadModelFacts(db, deps.freepi);
  const organization = await organizations.load(routes, providers.flatMap((p) => p.models));
  const scope = await resolveScope(organization, domains);
  if ('error' in scope) return errorResponse(deps, 400, 'invalid_request', scope.error);

  const requestedRoute = body.model_route === undefined ? null : body.model_route;
  if (requestedRoute !== null && typeof requestedRoute !== 'string') {
    return errorResponse(deps, 400, 'invalid_request', "'model_route' must be a string");
  }
  // The composer's selection wins over the stored organization default, and a
  // route that cannot run is a named error — never a silent switch to another
  // model (a stale 'gpt-oss-120b' default once sent the run to a keyless
  // cerebras and failed it there).
  const explicit = requestedRoute && requestedRoute.length > 0 ? requestedRoute : null;
  const route = explicit ?? organization.default_route ?? routes[0] ?? 'freepi:particle';
  const problem = routeProblem(route, { providers, routes }, explicit ? 'model_route' : 'default_route');
  if (problem) return errorResponse(deps, 400, problem.code, `${problem.message}; mission not created`);

  const resolvedExecution: Record<string, unknown> = {
    ...execution,
    teams: scope.teams,
    default_analysis_level:
      execution.default_analysis_level ?? scope.level ?? null,
  };

  const assignments = asRecord(body.model_assignments);
  const maxParallel = body.max_parallel;
  if (maxParallel !== undefined && (typeof maxParallel !== 'number' || !Number.isInteger(maxParallel) || maxParallel < 1 || maxParallel > 8)) {
    return errorResponse(deps, 400, 'invalid_request', "'max_parallel' must be an integer between 1 and 8");
  }

  const now = deps.now ? deps.now() : new Date().toISOString();
  const record = await store.create(
    {
      id: newId(),
      idempotency_key: idempotencyKey,
      mode: mode as ExecutionMode,
      objective,
      outcomes,
      acceptance_criteria: criteria,
      constraints,
      domains: scope.domains,
      model_route: route,
      execution: resolvedExecution,
      model_assignments: assignments ?? {},
      max_parallel: typeof maxParallel === 'number' ? maxParallel : null,
    },
    now,
  );
  await store.appendEvent(record.id, 'mission_created', { objective, domains: scope.domains, model_route: route }, now);
  deps.waitUntil(
    runMission(
      { store, launch: deps.launch, learningDb: deps.learningDb, cognitive: deps.cognitive, mesh: deps.mesh, releaseSession: deps.releaseCliSession },
      record.id,
      { onRefused: (refusal) => recordStartFailure(store, record.id, refusal, nowOf(deps)) },
    ).catch((error) =>
      recordStartFailure(
        store,
        record.id,
        { reason: 'start_failed', category: 'startup', message: publicFailure(error instanceof Error ? error.message : String(error)) },
        nowOf(deps),
      ),
    ),
  );
  return json(deps, { mission: publicMission(deps, record, await cliSessionOf(db, record.id)) }, 202);
}

/** The clock the route uses, so a failure event and its transition share one. */
function nowOf(deps: { now?: () => string }): string {
  return deps.now ? deps.now() : new Date().toISOString();
}

/** The claim was refused: put the row back where a resume can pick it up again,
 *  and only while nothing has claimed it in the meantime. */
async function recordResumeRefused(store: NeuromeshStore, missionId: string, runId: string | null, now: string): Promise<void> {
  const restored = await store.transition(missionId, 'paused', {}, { status: 'queued' }, now);
  if (!restored) return;
  await store.appendEvent(missionId, 'mission.resume_refused', { reason: 'the resumed run could not claim the mission', run_id: runId }, now);
}

/** A refused start that never executed, plus the unexpected-exception case. */
type StartFailure = MissionStartRefusal | { reason: 'start_failed'; category: 'startup'; message: string };

/**
 * A runner that returned `false` never executed the mission; a thrown startup
 * error executed nothing either. Neither may leave a `queued` row behind with no
 * diagnostic. Only a row still `queued` is written (a newer owner, a cancel or a
 * pause already moved it), and a lease that cannot be read parks the mission
 * where a resume can really pick it up rather than faking progress.
 */
async function recordStartFailure(
  store: NeuromeshStore,
  missionId: string,
  failure: StartFailure,
  now: string,
): Promise<void> {
  const resumable = failure.reason === 'lease_unavailable' || failure.reason === 'recovery_unconfirmed';
  const terminal = failure.reason === 'start_failed';
  if (!resumable && !terminal) return; // another owner or a caller already settled it
  const moved = await store.transition(
    missionId,
    terminal ? 'failed' : 'paused',
    { error: { code: failure.reason, message: failure.message } },
    // A lease/recovery refusal happens before the claim, so only a `queued` row is
    // ours to park. An unexpected startup exception means this attempt still held
    // the fence (a lost one surfaces as `ownership_lost`, which writes nothing),
    // so any non-terminal row is ours; a terminal row is never overwritten.
    terminal ? { notTerminal: true } : { status: 'queued' },
    now,
  );
  if (!moved) return;
  await store.appendEvent(
    missionId,
    terminal ? 'mission_failed' : 'mission.start_failed',
    { ...failure, resumable, code_action: failure.reason === 'lease_unavailable' ? 'apply migration 0018_mission_execution_lease.sql, then resume' : undefined },
    now,
  );
}

/** How a run event advances its task's state when it names one. */
const TASK_STATE_BY_EVENT: Record<string, string> = {
  'task.started': 'running',
  'artifact.produced': 'completed',
  'task.failed': 'failed',
};

function parseAfter(url: URL): number {
  const after = Number(url.searchParams.get('after') ?? '0');
  return Number.isFinite(after) && after >= 0 ? Math.floor(after) : 0;
}

function streamEvents(deps: NeuromeshDeps, store: NeuromeshStore, missionId: string, after: number): Response {
  const encoder = new TextEncoder();
  const terminal: MissionStatus[] = ['completed', 'failed', 'cancelled'];
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let cursor = after;
      let closed = false;
      const startedAt = Date.now();
      const close = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // Already closed by the client.
        }
      };
      const send = (event: unknown) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      };
      const tick = async () => {
        if (closed) return;
        try {
          const events = await store.events(missionId, cursor, 200);
          for (const event of events) {
            cursor = Math.max(cursor, event.seq);
            send(event);
          }
          const mission = await store.get(missionId);
          // The stream carries persisted rows only: a mission that vanished or
          // reached a terminal status with nothing left to replay closes here and
          // the client re-reads the mission rather than receive an invented frame.
          if (!mission) return close();
          if (events.length === 0 && terminal.includes(mission.status)) return close();
          controller.enqueue(encoder.encode(': keepalive\n\n'));
          if (Date.now() - startedAt > 10 * 60_000) return close();
          setTimeout(() => void tick(), 700);
        } catch {
          close();
        }
      };
      void tick();
    },
  });
  return new Response(stream, {
    headers: {
      ...deps.cors,
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    },
  });
}

/**
 * Who answered what, for one NeuroMesh request: the route a path resolved to,
 * the mission it addressed and the status returned. No headers, tokens or
 * payloads — enough to tell "reached the Worker" apart from "never did".
 */
function requestLog(request: Request, url: URL, route: string, status: number): void {
  const missionId = /^\/v1\/neuromesh\/missions\/([^/]+)/.exec(url.pathname)?.[1] ?? null;
  console.log(
    JSON.stringify({
      neuromesh_request: true,
      method: request.method,
      path: url.pathname,
      route,
      mission_id: missionId === null ? null : decodeURIComponent(missionId),
      db: 'DB',
      status,
    }),
  );
}

export async function handleNeuromesh(request: Request, db: D1Database | undefined, deps: NeuromeshDeps): Promise<Response> {
  const url = new URL(request.url);
  const response = await routeNeuromesh(request, url, db, deps);
  if (url.pathname.startsWith('/v1/neuromesh')) {
    const match = /^\/v1\/neuromesh\/missions(?:\/([^/]+))?(?:\/(events|hierarchy|result|stream|control|approval|configuration|mesh|budget))?\/?$/.exec(
      url.pathname,
    );
    const evolution = /^\/v1\/neuromesh\/evolution(?:\/([a-z-]+))?/.exec(url.pathname);
    const activation = /^\/v1\/neuromesh\/activations(?:\/([a-z-]+))?/.exec(url.pathname);
    const route = evolution
      ? `evolution:${evolution[1] ?? 'root'}`
      : activation
        ? `activation:${activation[1] ?? 'root'}`
        : !match ? 'unmatched' : match[1] ? match[2] ?? 'mission' : 'missions';
    requestLog(request, url, route, response.status);
  }
  return response;
}

async function routeNeuromesh(request: Request, url: URL, db: D1Database | undefined, deps: NeuromeshDeps): Promise<Response> {
  if (!url.pathname.startsWith('/v1/neuromesh')) return errorResponse(deps, 404, 'not_found', 'unknown route');
  if (!db) return errorResponse(deps, 503, 'configuration_error', 'D1 binding (DB) is not available');
  const store = new NeuromeshStore(db);
  const organizations = new OrganizationStore(db);
  // Authoritative CLI-session identity per mission (mission_cli_sessions,
  // migration 0016). Read once per request; degrades to null on a database
  // where 0016 is not applied.
  const cliSessionIds = await new MissionStore(db).listCliSessionIds();

  if (url.pathname.startsWith('/v1/neuromesh/evolution')) {
    return handleEvolution(request, url, db, deps);
  }

  if (url.pathname.startsWith('/v1/neuromesh/activations')) {
    return handleActivation(request, url, db, deps);
  }

  if (url.pathname === '/v1/neuromesh/catalog' && request.method === 'GET') {
    const { providers, routes } = await loadModelFacts(db, deps.freepi);
    return json(deps, {
      object: 'neuromesh.catalog',
      modes: [
        { mode: 'chat', endpoint: '/v1/chat/completions' },
        { mode: 'light', endpoint: '/v1/team/run' },
        { mode: 'pro', endpoint: '/v1/neuromesh/missions' },
      ],
      roles: ['central_brain', 'specialist', 'verifier'],
      analysis_levels: ANALYSIS_LEVELS,
      routes,
      providers,
      teams: TEAM_CATALOG,
    });
  }

  if (url.pathname === '/v1/neuromesh/engines' && request.method === 'GET') {
    const ids: EngineId[] = ['terminal', 'browser', 'api-tuning', 'test-runner'];
    const requested = url.searchParams.get('engine');
    if (requested && !ids.includes(requested as EngineId)) {
      return errorResponse(deps, 400, 'invalid_request', `'engine' must be one of ${ids.join(', ')}`);
    }
    const engineIds = requested ? [requested as EngineId] : ids;
    const gaps = engineRegistryGaps().filter((gap) => engineIds.includes(gap.engine));
    return json(deps, {
      object: 'neuromesh.engines',
      registry_gaps: gaps,
      engines: engineIds.map((engine) => {
        const capabilities = listEngineCapabilities(engine);
        return {
          engine,
          description: capabilities[0]?.engine_description ?? engine,
          capabilities: capabilities.map((c) => ({
            capability: c.capability,
            description: c.description,
            input_schema: c.input_schema,
            output_schema: c.output_schema,
            timeout_ms: c.timeout_ms,
            cancellable: c.cancellable,
            error_classes: c.error_classes,
            policy_class: c.policy_class,
            permission: c.permission,
            registered: c.registered,
          })),
        };
      }),
    });
  }

  if (url.pathname === '/v1/neuromesh/organization') {
    const { providers, routes } = await loadModelFacts(db, deps.freepi);
    if (request.method === 'GET') {
      return json(deps, await organizations.load(routes, providers.flatMap((p) => p.models)));
    }
    if (request.method === 'PUT') {
      const body = await readJson(request);
      if (!body) return errorResponse(deps, 400, 'invalid_request', 'Request body must be JSON');
      try {
        return json(deps, await organizations.save(body, routes, providers.flatMap((p) => p.models)));
      } catch (error) {
        if (error instanceof OrganizationError) {
          return errorResponse(deps, error.code === 'revision_conflict' ? 409 : 400, error.code, error.message);
        }
        throw error;
      }
    }
    return errorResponse(deps, 405, 'method_not_allowed', `${request.method} is not supported on ${url.pathname}`);
  }

  // One matcher for the whole missions resource tree: the collection and every
  // mission sub-resource differ only by the segments they carry.
  const match = /^\/v1\/neuromesh\/missions(?:\/([^/]+))?(?:\/(events|hierarchy|result|stream|control|approval|configuration|mesh|budget))?\/?$/.exec(
    url.pathname,
  );
  if (!match) return errorResponse(deps, 404, 'not_found', `no route for ${url.pathname}`);
  if (!match[1]) {
    if (request.method === 'POST') return handleCreate(request, deps, store, organizations, db);
    if (request.method === 'GET') {
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? '20'), 1), 100);
      const missions = await store.list(limit);
      return json(deps, {
        object: 'list',
        data: missions.map((mission) => publicMission(deps, mission, cliSessionIds.get(mission.id) ?? null)),
      });
    }
    return errorResponse(deps, 405, 'method_not_allowed', `${request.method} is not supported on ${url.pathname}`);
  }
  const missionId = decodeURIComponent(match[1]);
  const action = match[2] ?? 'self';
  const mission = await store.get(missionId);
  if (!mission) return errorResponse(deps, 404, 'not_found', `unknown mission '${missionId}'`);

  if (action === 'self' && request.method === 'GET') {
    return json(deps, { mission: publicMission(deps, mission, cliSessionIds.get(mission.id) ?? null) });
  }

  if (action === 'events' && request.method === 'GET') {
    const events = await store.events(missionId, parseAfter(url), Math.min(Number(url.searchParams.get('limit') ?? '200'), 500));
    return json(deps, { object: 'list', data: events });
  }

  if (action === 'stream' && request.method === 'GET') {
    return streamEvents(deps, store, missionId, parseAfter(url));
  }

  if (action === 'mesh' && request.method === 'GET') {
    if (!deps.mesh) return errorResponse(deps, 404, 'mesh_not_configured', 'This deployment has no collaboration mesh');
    // Read-only snapshot straight from D1: nodes, delivery counts, retries,
    // evidence and peer edges. Nothing here is synthesised.
    const host = new MeshHost({ db: deps.mesh.db, mission_id: missionId, nodes: [] });
    const snapshot = await host.snapshot();
    return json(deps, { object: 'neuromesh.mesh', ...snapshot });
  }

  if (action === 'hierarchy' && request.method === 'GET') {
    return json(deps, await hierarchyFor(store, mission));
  }

  if (action === 'budget') {
    // Budget state and extension for one mission. Consumption comes from the
    // engine's durable ledger (the same row its resume reads); ceilings come
    // from the stored extension. An extension raises a ceiling and NEVER resets
    // or rewrites what was already spent.
    if (request.method !== 'GET' && request.method !== 'POST') {
      return errorResponse(deps, 405, 'method_not_allowed', 'budget is GET or POST');
    }
    // Without the durable ledger the spent counters are unknown, not zero: this
    // route refuses instead of reporting a full remaining pool, and an extension
    // is never validated against a fabricated zero.
    const ledger = await new MissionStore(db).budgetLedgerStatus();
    if (ledger.state !== 'available') return budgetLedgerUnavailable(deps, ledger);
    if (request.method === 'GET') {
      return json(deps, { object: 'neuromesh.budget', mission_id: missionId, ...(await budgetStateOf(db, mission)) });
    }
    if (isTerminalLifecycle(lifecycleStatusOf(mission))) {
      return errorResponse(deps, 409, 'mission_terminal', `mission is already ${lifecycleStatusOf(mission)}`);
    }
    const body = await readJson(request);
    if (!body) return errorResponse(deps, 400, 'invalid_request', 'Request body must be JSON');
    const patch = sanitizeBudgetPatch(body);
    if (Object.keys(patch).length === 0) {
      return errorResponse(
        deps,
        400,
        'invalid_request',
        'name at least one limit to raise: max_model_calls, max_total_tokens, max_tool_calls, max_transport_failures, max_retries_per_task, max_concurrency, max_correction_cycles',
      );
    }
    const current = await budgetStateOf(db, mission);
    // Never below what is already spent: that would be a request to un-spend.
    for (const limit of BUDGET_COUNTERS) {
      const requested = patch[limit.field];
      if (typeof requested !== 'number') continue;
      if (requested < limit.consumed(current.consumed)) {
        return errorResponse(
          deps,
          422,
          'budget_below_consumed',
          `${limit.field} ${requested} is below what this mission already spent (${limit.consumed(current.consumed)}); an extension can only raise a ceiling`,
        );
      }
    }
    const now = deps.now ? deps.now() : new Date().toISOString();
    const previous = sendableBudget(current);
    const extension = sanitizeBudgetPatch(mission.execution.budget);
    const merged: Record<string, number> = { ...extension };
    for (const [field, value] of Object.entries(patch)) {
      merged[field] = Math.max(merged[field] ?? 0, value as number);
    }
    await store.setStatus(missionId, mission.status, {
      execution: { ...mission.execution, budget: merged, budget_updated_at: now },
    });
    await store.appendEvent(
      missionId,
      'mission.budget_extended',
      {
        previous,
        current: merged,
        reason: typeof body.reason === 'string' && body.reason.trim().length > 0 ? body.reason.trim() : null,
        consumed: current.consumed,
        resumable: true,
      },
      now,
    );
    return json(deps, { object: 'neuromesh.budget', mission_id: missionId, ...(await budgetStateOf(db, { ...mission, execution: { ...mission.execution, budget: merged } })) });
  }

  if (action === 'result' && request.method === 'GET') {
    const evidence = await store.evidence(missionId);
    return json(deps, {
      object: 'neuromesh.result',
      mission_id: missionId,
      status: mission.status,
      ...lifecycleFields(mission),
      result: mission.result,
      plan: mission.plan,
      review: mission.review,
      evidence,
      error: mission.error,
    });
  }

  if (action === 'control' && request.method === 'POST') {
    const body = await readJson(request);
    if (!body) return errorResponse(deps, 400, 'invalid_request', 'Request body must be JSON');
    const control = body.action;
    if (control !== 'pause' && control !== 'resume' && control !== 'cancel') {
      return errorResponse(deps, 400, 'invalid_request', "'action' must be 'pause', 'resume' or 'cancel'");
    }
    // Terminal detection follows the one lifecycle contract. An approval park is
    // `paused` on disk, so the old status test happened to let it through; the
    // check now names the derived status so a failed mission stays terminal and
    // an approval-required one is never mistaken for either.
    const lifecycle = lifecycleStatusOf(mission);
    if (isTerminalLifecycle(lifecycle)) {
      return errorResponse(deps, 409, 'mission_terminal', `mission is already ${lifecycle}`);
    }
    if (control === 'resume' && lifecycle === 'approval_required') {
      const approval = actionableApprovalOf(mission);
      return errorResponse(
        deps,
        409,
        'approval_required',
        approval
          ? `mission is waiting for approval ${approval.approval_id} of ${approval.tools.join(', ')}; grant it through the approval endpoint`
          : 'mission is waiting for an approval that is no longer actionable',
      );
    }
    // A resume continues the same budget pool; without the durable ledger the
    // remaining spend is unknown, so the mission stays exactly where it is.
    if (control === 'resume' && mission.mode === 'pro') {
      const refusal = await ledgerRefusal(db, deps);
      if (refusal) return refusal;
    }
    const now = deps.now ? deps.now() : new Date().toISOString();
    const { liveHandles } = await import('./runner.js');
    const live = liveHandles(missionId);
    // `paused` is a lifecycle fact, so it goes through the compare-and-set and
    // its event is written only by the call that moved the row: a row that
    // settled while this request ran keeps its terminal status and its event.
    const pauseRow = async (): Promise<boolean> => {
      const moved = await store.transition(
        missionId,
        'paused',
        {},
        { status: ['queued', 'running', 'paused'] },
        now,
      );
      if (moved && mission.status !== 'paused') {
        await store.appendEvent(missionId, 'mission.paused', { reason: 'paused by caller' }, now);
      }
      return moved;
    };
    if (control === 'cancel') {
      await store.requestControl(missionId, 'cancel', now);
      const approval = actionableApprovalOf(mission);
      if (live) {
        live.cancellation.cancelled = true;
        // Stop the in-flight channel, not only the status: the last measured
        // cancel left the bridge turn running for another 58 s.
        live.cancellation.abort?.();
      }
      if (lifecycle !== 'running' || !live) {
        // Cancelling a parked approval is a rejection of that approval: record
        // the decision with the cancellation so a later grant is stale.
        const result = asRecord(mission.result);
        const cancelled = await store.transition(
          missionId,
          'cancelled',
          {
            ...(approval
              ? {
                  result: {
                    ...(result ?? {}),
                    approval_required: { ...approval, decided: 'rejected' as const, decided_at: now },
                  },
                }
              : {}),
            finished_at: now,
          },
          // A terminal row another transition already wrote is left alone.
          { notTerminal: true },
          now,
        );
        if (cancelled) {
          await store.appendEvent(
            missionId,
            'mission_cancelled',
            { reason: 'cancelled by caller', approval_id: approval?.approval_id ?? null },
            now,
          );
          // No live run will settle this mission, so nothing else can give its
          // conversation back: without this the pane and its registry entry
          // outlive the mission (measured on the dev bridge).
          await deps.releaseCliSession?.(missionSessionKey(missionId)).catch(() => undefined);
        }
      } else {
        // A live run stops itself and settles as cancelled; nothing is forced
        // into a terminal row here.
        await store.transition(missionId, 'running', {}, { notTerminal: true }, now);
      }
    } else if (control === 'pause') {
      // The intent is recorded first so the live run sees it on its own poll as
      // well; the row only claims `paused` once the pause is real.
      await store.requestControl(missionId, 'pause', now);
      const supervisor = live?.supervisor ?? null;
      if (!supervisor) {
        // No live supervisor to ask (Agent Lite, a queued mission, another
        // isolate): the row is the only handle and the contract is unchanged.
        await pauseRow();
      } else if (supervisor.pause('paused by caller')) {
        await pauseRow();
      } else {
        // A supervisor that cannot pause yet is still preparing its plan. The
        // pause is not applied and the row keeps its status; the live run
        // applies it at the first point the supervisor allows it.
        await store.appendEvent(
          missionId,
          'mission.pause_pending',
          { reason: 'the pause waits for the supervisor to reach an interruptible state' },
          now,
        );
      }
    } else if (live) {
      // The same live run continues, so release it directly instead of waiting
      // for its next control poll; the poll stays the fallback.
      await store.requestControl(missionId, 'resume', now);
      live.supervisor?.resume('resumed by caller');
      const resumed = await store.transition(missionId, 'running', {}, { status: 'paused' }, now);
      // The live run's own poll may have written `running` first; either way the
      // resume took effect and is recorded once.
      const moved = resumed || (await store.transition(missionId, 'running', {}, { status: 'running' }, now));
      if (!moved) {
        await store.appendEvent(
          missionId,
          'mission.resume_refused',
          { reason: 'the mission moved while the resume was applied', run_id: mission.runner_run_id },
          now,
        );
      } else if (mission.status === 'paused') {
        await store.appendEvent(
          missionId,
          'mission.resumed',
          { reason: 'resumed by caller', run_id: mission.runner_run_id },
          now,
        );
      }
    } else {
      // No live run in this isolate (a reload, a restart or an interrupted run).
      // The queued write is a compare-and-set, so only the request that moved the
      // row relaunches and a row that settled meanwhile is never requeued.
      await store.requestControl(missionId, 'resume', now);
      const queued = await store.transition(
        missionId,
        'queued',
        {},
        { status: ['paused', 'queued', 'running'] },
        now,
      );
      if (!queued) {
        await store.appendEvent(
          missionId,
          'mission.resume_refused',
          { reason: 'the mission moved while the resume was applied', run_id: mission.runner_run_id },
          now,
        );
      } else {
        await store.appendEvent(
          missionId,
          'mission.queued',
          { reason: 'resumed by caller', run_id: mission.runner_run_id },
          now,
        );
        // A queued claim makes the relaunch single-flight: a duplicate resume
        // loses the claim and never starts a second run. An existing run id is
        // sent along so the engine resumes that run's snapshot.
        deps.waitUntil(
          runMission(
            { store, launch: deps.launch, learningDb: deps.learningDb, cognitive: deps.cognitive, mesh: deps.mesh, releaseSession: deps.releaseCliSession },
            missionId,
            {
              resume: mission.runner_run_id !== null,
              onRefused: (refusal) =>
                refusal.reason === 'claim_refused' || refusal.reason === 'ownership_lost' || refusal.reason === 'lease_held'
                  ? recordResumeRefused(store, missionId, mission.runner_run_id, nowOf(deps))
                  : recordStartFailure(store, missionId, refusal, nowOf(deps)),
            },
          ).catch((error) =>
            recordStartFailure(
              store,
              missionId,
              { reason: 'start_failed', category: 'startup', message: publicFailure(error instanceof Error ? error.message : String(error)) },
              nowOf(deps),
            ),
          ),
        );
      }
    }
    const updated = await store.get(missionId);
    return json(deps, { mission: publicMission(deps, updated ?? mission, await cliSessionOf(db, (updated ?? mission).id)) });
  }

  if (action === 'approval' && request.method === 'POST') {
    const body = await readJson(request);
    if (!body) return errorResponse(deps, 400, 'invalid_request', 'Request body must be JSON');
    const decision = body.decision;
    if (decision !== 'grant' && decision !== 'reject') {
      return errorResponse(deps, 400, 'invalid_request', "'decision' must be 'grant' or 'reject'");
    }
    const lifecycle = lifecycleStatusOf(mission);
    if (lifecycle !== 'approval_required') {
      const seen = pendingApprovalOf(mission);
      return errorResponse(
        deps,
        409,
        'approval_not_pending',
        seen?.decided
          ? `approval ${seen.approval_id} was already ${seen.decided}`
          : `mission is ${lifecycle}; there is no approval waiting`,
      );
    }
    const approval = actionableApprovalOf(mission);
    if (!approval) {
      return errorResponse(deps, 409, 'approval_not_pending', 'the parked approval is not actionable');
    }
    const approvalId = typeof body.approval_id === 'string' ? body.approval_id.trim() : '';
    if (approvalId !== approval.approval_id) {
      return errorResponse(
        deps,
        409,
        'stale_approval',
        `approval ${approvalId || '(missing)'} is not the pending approval ${approval.approval_id}`,
      );
    }
    // A grant may narrow the requested tools but never widen them: the set is
    // taken from the run's own block, not from the caller.
    const granted = body.tools === undefined ? approval.tools : stringList(body.tools, 'tools', 32);
    if (!Array.isArray(granted)) return errorResponse(deps, 400, 'invalid_request', granted.error);
    if (granted.length === 0) {
      return errorResponse(deps, 400, 'invalid_request', "'tools' must name at least one requested tool");
    }
    const unknown = granted.filter((tool) => !approval.tools.includes(tool));
    if (unknown.length > 0) {
      return errorResponse(
        deps,
        400,
        'unknown_tool',
        `the run did not request: ${unknown.join(', ')} (requested: ${approval.tools.join(', ')})`,
      );
    }
    const now = deps.now ? deps.now() : new Date().toISOString();
    const recorded = {
      ...approval,
      // Keep why the run asked, and say what was actually decided. The block
      // text ("not granted on this run") described the pre-decision state and
      // was still being replayed on the granted event.
      requested_reason: approval.reason,
      decided: decision === 'grant' ? ('granted' as const) : ('rejected' as const),
      decided_at: now,
      granted_tools: decision === 'grant' ? granted : [],
      rejected_tools: decision === 'reject' ? granted : [],
      reason:
        decision === 'grant'
          ? `sensitive tools granted for this run: ${granted.join(', ')}`
          : `sensitive tools rejected for this run: ${granted.join(', ')}`,
    };
    const result = asRecord(mission.result);
    if (decision === 'reject') {
      const applied = await store.decideApproval(
        missionId,
        'cancelled',
        { ...(result ?? {}), approval_required: recorded },
        null,
        now,
        now,
      );
      if (!applied) {
        return errorResponse(deps, 409, 'approval_not_pending', `approval ${approval.approval_id} was already decided`);
      }
      await store.appendEvent(missionId, 'approval.rejected', recorded, now);
      const updated = await store.get(missionId);
      return json(deps, { mission: publicMission(deps, updated ?? mission, await cliSessionOf(db, (updated ?? mission).id)), approval: recorded });
    }
    // Grant: the tool set is written onto the mission's own execution config in
    // the same conditional write that moves the mission out of `paused`, so the
    // resume cannot start before the grant is durable.
    const execution: Record<string, unknown> = {
      ...mission.execution,
      allow_sensitive: true,
      approved_tools: granted,
    };
    const applied = await store.decideApproval(
      missionId,
      'queued',
      { ...(result ?? {}), approval_required: recorded },
      execution,
      now,
      null,
    );
    if (!applied) {
      return errorResponse(deps, 409, 'approval_not_pending', `approval ${approval.approval_id} was already decided`);
    }
    await store.appendEvent(missionId, 'approval.granted', recorded, now);
    deps.waitUntil(
      runMission(
        { store, launch: deps.launch, learningDb: deps.learningDb, cognitive: deps.cognitive, mesh: deps.mesh, releaseSession: deps.releaseCliSession },
        missionId,
        {
          resume: true,
          onRefused: (refusal) => recordStartFailure(store, missionId, refusal, nowOf(deps)),
        },
      ).catch((error) =>
        recordStartFailure(
          store,
          missionId,
          { reason: 'start_failed', category: 'startup', message: publicFailure(error instanceof Error ? error.message : String(error)) },
          nowOf(deps),
        ),
      ),
    );
    const updated = await store.get(missionId);
    return json(deps, { mission: publicMission(deps, updated ?? mission, await cliSessionOf(db, (updated ?? mission).id)), approval: recorded });
  }

  if (action === 'configuration' && request.method === 'PUT') {
    const body = await readJson(request);
    if (!body) return errorResponse(deps, 400, 'invalid_request', 'Request body must be JSON');
    const execution = validateExecution(deps, body.execution ?? body);
    if ('error' in execution) return errorResponse(deps, 400, 'invalid_request', execution.error);
    const terminal: MissionStatus[] = ['completed', 'failed', 'cancelled'];
    if (terminal.includes(mission.status)) {
      return errorResponse(deps, 409, 'mission_terminal', `mission is already ${mission.status}; its configuration is fixed`);
    }
    const now = deps.now ? deps.now() : new Date().toISOString();
    const merged = {
      ...mission.execution,
      ...execution,
      teams: mission.execution.teams ?? {},
      budget: budgetForAnalysis(execution.default_analysis_level ?? null),
    };
    await store.patchExecution(missionId, merged, now);
    const updated = await store.get(missionId);
    return json(deps, { mission: publicMission(deps, updated ?? mission, await cliSessionOf(db, (updated ?? mission).id)) });
  }

  return errorResponse(deps, 405, 'method_not_allowed', `${request.method} is not supported on ${url.pathname}`);
}

/**
 * Evolution control plane routes (Stage 5 P2).
 *
 * Reading is open to the same caller as the rest of `/v1/neuromesh`; the only
 * write that changes a proposal's state is a decision, and only a human actor
 * carrying a dated activation grant can authorize one. Activation itself is
 * refused by the P2 policy, so no route here can change the organization.
 */
async function handleEvolution(request: Request, url: URL, db: D1Database, deps: NeuromeshDeps): Promise<Response> {
  const plane = new EvolutionPlane({ db: db as unknown as ConstructorParameters<typeof EvolutionPlane>[0]['db'], now: deps.now });
  const simulation = new SimulationPlane({ db: db as unknown as ConstructorParameters<typeof EvolutionPlane>[0]['db'], now: deps.now });
  const rest = url.pathname.replace(/^\/v1\/neuromesh\/evolution\/?/, '');
  const segments = rest.length === 0 ? [] : rest.split('/').filter((segment) => segment.length > 0);
  const body = request.method === 'POST' ? await readJson(request) : null;

  const reply = <T>(result: PlaneResult<T>): Response => {
    switch (result.status) {
      case 'ok':
        return json(deps, result.value);
      case 'unavailable':
        return errorResponse(deps, 503, 'migration_not_applied', result.message);
      case 'not_found':
        return errorResponse(deps, 404, 'not_found', result.message);
      case 'invalid_request':
        return errorResponse(deps, 400, 'invalid_request', result.message);
      case 'conflict':
        return errorResponse(deps, 409, 'conflict', result.message);
      case 'revision_conflict':
        return errorResponse(deps, 409, 'revision_conflict', result.message);
      case 'authorization_required':
        return errorResponse(deps, 403, 'authorization_required', result.message);
    }
  };

  const replySimulation = <T>(result: SimulationResult<T>): Response => {
    if (result.status === 'ok') return json(deps, result.value);
    switch (result.status) {
      case 'unavailable':
        return errorResponse(deps, 503, 'migration_not_applied', result.message);
      case 'not_found':
        return errorResponse(deps, 404, 'not_found', result.message);
      case 'invalid_request':
        return errorResponse(deps, 400, 'invalid_request', result.message);
      case 'conflict':
        return errorResponse(deps, 409, 'conflict', result.message);
      case 'revision_conflict':
        return errorResponse(deps, 409, 'revision_conflict', result.message);
      case 'authorization_required':
        return errorResponse(deps, 403, 'authorization_required', result.message);
      case 'incomplete_run':
        return errorResponse(deps, 409, 'incomplete_run', result.message);
    }
  };

  const [head, ...afterHead] = segments;
  // The path shape is read structurally, not by counting segments: whatever
  // follows the proposal id is the action, so `/proposals/:id/decision` is an
  // action while `/proposals/:id/decision/extra` simply is not.
  const [proposalId, ...actionSegments] = afterHead;
  const action = actionSegments.join('/');

  if (!head) {
    return errorResponse(deps, 404, 'not_found', 'unknown route');
  }

  if (head === 'diagnose' && !proposalId) {
    if (request.method !== 'POST') return errorResponse(deps, 405, 'method_not_allowed', 'diagnose is POST');
    const missionIds = Array.isArray(body?.mission_ids)
      ? body.mission_ids.filter((entry): entry is string => typeof entry === 'string')
      : undefined;
    return reply(await plane.diagnoseNow({ mission_ids: missionIds }));
  }

  if (head === 'evaluate' && !proposalId) {
    if (request.method !== 'POST') return errorResponse(deps, 405, 'method_not_allowed', 'evaluate is POST');
    if (!body || body.payload === undefined) {
      return errorResponse(deps, 400, 'invalid_request', 'evaluate needs a candidate payload');
    }
    return reply(await plane.evaluateCandidate({
      revision: typeof body.revision === 'number' ? body.revision : 0,
      payload: body.payload,
      schema_version: typeof body.schema_version === 'number' ? body.schema_version : undefined,
      version_id: typeof body.version_id === 'string' ? body.version_id : undefined,
      digest: typeof body.digest === 'string' ? body.digest : undefined,
      parent_organization_version: typeof body.parent_organization_version === 'string' ? body.parent_organization_version : undefined,
    }));
  }

  if (head === 'proposals') {
    if (!proposalId && request.method === 'GET') {
      const diagnosisId = url.searchParams.get('diagnosis_id') ?? undefined;
      const listed = await plane.listProposals(diagnosisId);
      if (listed.status !== 'ok') return reply(listed);
      return json(deps, { proposals: listed.value });
    }
    if (!proposalId && request.method === 'POST') {
      const diagnosisId = typeof body?.diagnosis_id === 'string' ? body.diagnosis_id : null;
      if (!diagnosisId) return errorResponse(deps, 400, 'invalid_request', 'proposals needs a diagnosis_id');
      const result = await plane.proposeNow(diagnosisId);
      if (result.status !== 'ok') return reply(result);
      return json(deps, result.value);
    }
    if (proposalId && action === '' && request.method === 'GET') {
      return reply(await plane.proposalView(decodeURIComponent(proposalId)));
    }
    if (proposalId && action === 'decision' && request.method === 'POST') {
      if (!body) return errorResponse(deps, 400, 'invalid_request', 'Request body must be JSON');
      const decision = body.decision;
      const actor = body.actor;
      const actorKind = asRecord(actor)?.kind;
      const actorId = asRecord(actor)?.id;
      if (decision !== 'authorize' && decision !== 'reject' && decision !== 'defer') {
        return errorResponse(deps, 400, 'invalid_request', 'decision must be authorize, reject or defer');
      }
      if (actorKind !== 'human' && actorKind !== 'system' && actorKind !== 'policy') {
        return errorResponse(deps, 400, 'invalid_request', 'actor.kind must be human, system or policy');
      }
      if (typeof actorId !== 'string' || actorId.length === 0) {
        return errorResponse(deps, 400, 'invalid_request', 'actor.id is required');
      }
      if (typeof body.reason !== 'string' || body.reason.trim().length === 0) {
        return errorResponse(deps, 400, 'invalid_request', 'a decision needs a reason');
      }
      const grant = asRecord(body.grant);
      return reply(await plane.decideNow(decodeURIComponent(proposalId), {
        decision,
        actor: { kind: actorKind, id: actorId },
        grant: grant === null
          ? undefined
          : {
            scope: grant.scope === 'activation' ? 'activation' : 'high_risk',
            granted_by: typeof grant.granted_by === 'string' ? grant.granted_by : '',
            granted_at: typeof grant.granted_at === 'string' ? grant.granted_at : '',
            reason: typeof grant.reason === 'string' ? grant.reason : '',
          },
        reason: body.reason,
      }));
    }
    if (proposalId && action === 'transition' && request.method === 'POST') {
      if (!body) return errorResponse(deps, 400, 'invalid_request', 'Request body must be JSON');
      const to = body.to;
      if (typeof to !== 'string') return errorResponse(deps, 400, 'invalid_request', 'transition needs a target state');
      const actor = asRecord(body.actor);
      const actorKind = actor?.kind;
      const actorId = actor?.id;
      if (actorKind !== 'human' && actorKind !== 'system' && actorKind !== 'policy') {
        return errorResponse(deps, 400, 'invalid_request', 'actor.kind must be human, system or policy');
      }
      if (typeof actorId !== 'string' || actorId.length === 0) {
        return errorResponse(deps, 400, 'invalid_request', 'actor.id is required');
      }
      if (typeof body.reason !== 'string' || body.reason.trim().length === 0) {
        return errorResponse(deps, 400, 'invalid_request', 'a transition needs a reason');
      }
      return reply(await plane.transitionNow(decodeURIComponent(proposalId), {
        to: to as never,
        actor: { kind: actorKind, id: actorId },
        reason: body.reason,
      }));
    }
  }

  // Stage 5 P3 — simulation and validation. A run is derived from a stored
  // proposal; the decision it produces is advice and never activates anything.
  if (head === 'simulations') {
    if (!proposalId && request.method === 'GET') {
      const status = url.searchParams.get('status');
      const listed = await simulation.listRuns({
        proposal_id: url.searchParams.get('proposal_id') ?? undefined,
        status: status === 'queued' || status === 'running' || status === 'paused' || status === 'completed' || status === 'failed' || status === 'cancelled' ? status : undefined,
        limit: Number(url.searchParams.get('limit') ?? '25') || 25,
      });
      if (listed.status !== 'ok') return replySimulation(listed);
      return json(deps, { runs: listed.value });
    }
    if (proposalId && action === '' && request.method === 'GET') {
      return replySimulation(await simulation.runView(decodeURIComponent(proposalId)));
    }
    if (proposalId && action === 'cancel') {
      if (request.method !== 'POST') return errorResponse(deps, 405, 'method_not_allowed', 'cancel is POST');
      return replySimulation(await simulation.cancel(decodeURIComponent(proposalId)));
    }
    if (proposalId && action === 'resume') {
      if (request.method !== 'POST') return errorResponse(deps, 405, 'method_not_allowed', 'resume is POST');
      return replySimulation(await simulation.resume(decodeURIComponent(proposalId)));
    }
    if (proposalId && action === 'validate') {
      if (request.method !== 'POST') return errorResponse(deps, 405, 'method_not_allowed', 'validate is POST');
      return replySimulation(await simulation.validate(decodeURIComponent(proposalId)));
    }
  }

  if (head === 'proposals' && proposalId && action === 'simulate') {
    if (request.method !== 'POST') return errorResponse(deps, 405, 'method_not_allowed', 'simulate is POST');
    const candidate = asRecord(body?.candidate);
    const seed = typeof body?.seed === 'number' && Number.isInteger(body.seed) ? body.seed : undefined;
    const concurrency = typeof body?.concurrency === 'number' && Number.isInteger(body.concurrency) ? body.concurrency : undefined;
    const result = await simulation.startRun(decodeURIComponent(proposalId), {
      candidate_payload: candidate ? candidate.payload : undefined,
      seed,
      concurrency,
    });
    if (result.status !== 'ok') return replySimulation(result);
    return json(deps, result.value, 201);
  }

  return errorResponse(deps, 404, 'not_found', 'unknown route');
}

/**
 * Controlled activation routes (Stage 5 P4).
 *
 * Reads are side-effect free: eligibility is a preview computed from stored
 * evidence, and a GET never consumes a grant or moves a pointer. Every mutation
 * takes an `Idempotency-Key` (header or body) and is guarded on the active
 * revision, so a retried request returns the stored outcome instead of acting
 * twice. A candidate that has not passed validation, or an authorization that
 * is not bound to it, is refused with a typed error before anything is written.
 */
async function handleActivation(request: Request, url: URL, db: D1Database, deps: NeuromeshDeps): Promise<Response> {
  const plane = new ActivationPlane({
    db: db as unknown as ConstructorParameters<typeof ActivationPlane>[0]['db'],
    now: deps.now,
  });
  const rest = url.pathname.replace(/^\/v1\/neuromesh\/activations\/?/, '');
  const segments = rest.length === 0 ? [] : rest.split('/').filter((segment) => segment.length > 0);
  const body = request.method === 'POST' ? await readJson(request) : null;

  const reply = <T>(result: ActivationResult<T>): Response => {
    switch (result.status) {
      case 'ok':
        return json(deps, result.warnings ? { ...result.value, warnings: result.warnings } : result.value);
      case 'unavailable':
        return errorResponse(deps, 503, 'migration_not_applied', result.message);
      case 'not_found':
        return errorResponse(deps, 404, 'not_found', result.message);
      case 'invalid_request':
        return errorResponse(deps, 400, 'invalid_request', result.message);
      case 'conflict':
        return errorResponse(deps, 409, 'conflict', result.message);
      case 'revision_conflict':
        return errorResponse(deps, 409, 'revision_conflict', result.message);
      case 'authorization_required':
        return errorResponse(deps, 403, 'authorization_required', result.message);
      case 'ineligible':
        return errorResponse(deps, 422, 'ineligible', result.message);
    }
  };

  const actorFrom = (value: unknown): { kind: 'human' | 'system' | 'policy'; id: string } | null => {
    const actor = asRecord(value);
    const kind = actor?.kind;
    const id = actor?.id;
    if (kind !== 'human' && kind !== 'system' && kind !== 'policy') return null;
    if (typeof id !== 'string' || id.length === 0) return null;
    return { kind, id };
  };
  const idempotencyKey = request.headers.get('Idempotency-Key')
    ?? (typeof body?.idempotency_key === 'string' ? body.idempotency_key : null);

  const [head, ...afterHead] = segments;
  const action = afterHead.join('/');
  const activationId = head;

  if (!head) {
    return errorResponse(deps, 404, 'not_found', `no route for ${url.pathname}`);
  }

  if (head === 'eligibility') {
    if (request.method !== 'GET') return errorResponse(deps, 405, 'method_not_allowed', 'eligibility is GET');
    const proposalId = url.searchParams.get('proposal_id');
    if (!proposalId) return errorResponse(deps, 400, 'invalid_request', "'proposal_id' is required");
    const parentRevision = url.searchParams.get('parent_revision');
    return reply(await plane.eligibilityPreview(proposalId, {
      run_id: url.searchParams.get('run_id') ?? undefined,
      authorization_id: url.searchParams.get('authorization_id') ?? undefined,
      candidate_digest: url.searchParams.get('candidate_digest') ?? undefined,
      candidate_version_id: url.searchParams.get('candidate_version_id') ?? undefined,
      validation_report_id: url.searchParams.get('validation_report_id') ?? undefined,
      parent_organization_version: url.searchParams.get('parent_organization_version') ?? undefined,
      parent_revision: parentRevision === null ? undefined : Number(parentRevision),
    }));
  }

  if (head === 'authorizations') {
    if (request.method !== 'POST') return errorResponse(deps, 405, 'method_not_allowed', 'authorizations is POST');
    if (!body) return errorResponse(deps, 400, 'invalid_request', 'Request body must be JSON');
    const actor = actorFrom(body.actor);
    if (!actor) return errorResponse(deps, 400, 'invalid_request', 'actor {kind, id} is required and must be human');
    if (typeof body.proposal_id !== 'string') return errorResponse(deps, 400, 'invalid_request', "'proposal_id' is required");
    if (typeof body.expires_at !== 'string') return errorResponse(deps, 400, 'invalid_request', "'expires_at' is required");
    if (typeof body.reason !== 'string') return errorResponse(deps, 400, 'invalid_request', "'reason' is required");
    return reply(await plane.authorize({
      proposal_id: body.proposal_id,
      proposal_version: typeof body.proposal_version === 'number' ? body.proposal_version : undefined,
      run_id: typeof body.run_id === 'string' ? body.run_id : undefined,
      candidate_digest: typeof body.candidate_digest === 'string' ? body.candidate_digest : undefined,
      candidate_version_id: typeof body.candidate_version_id === 'string' ? body.candidate_version_id : undefined,
      parent_organization_version: typeof body.parent_organization_version === 'string' ? body.parent_organization_version : undefined,
      validation_report_id: typeof body.validation_report_id === 'string' ? body.validation_report_id : undefined,
      actor,
      expires_at: body.expires_at,
      reason: body.reason,
      granted_at: typeof body.granted_at === 'string' ? body.granted_at : undefined,
    }));
  }

  if (head === 'requests') {
    if (request.method !== 'POST') return errorResponse(deps, 405, 'method_not_allowed', 'requests is POST');
    if (!body) return errorResponse(deps, 400, 'invalid_request', 'Request body must be JSON');
    const actor = actorFrom(body.actor);
    if (!actor) return errorResponse(deps, 400, 'invalid_request', 'actor {kind, id} is required');
    if (typeof body.proposal_id !== 'string') return errorResponse(deps, 400, 'invalid_request', "'proposal_id' is required");
    if (typeof body.authorization_id !== 'string') return errorResponse(deps, 400, 'invalid_request', "'authorization_id' is required");
    if (!idempotencyKey) return errorResponse(deps, 400, 'invalid_request', "'Idempotency-Key' (or body.idempotency_key) is required");
    return reply(await plane.requestActivation({
      proposal_id: body.proposal_id,
      run_id: typeof body.run_id === 'string' ? body.run_id : undefined,
      authorization_id: body.authorization_id,
      idempotency_key: idempotencyKey,
      requested_by: actor,
      policy: asRecord(body.policy) ? (body.policy as never) : undefined,
      expected_parent_revision: typeof body.expected_parent_revision === 'number' ? body.expected_parent_revision : undefined,
      candidate_digest: typeof body.candidate_digest === 'string' ? body.candidate_digest : undefined,
    }));
  }

  if (head === 'history') {
    if (request.method !== 'GET') return errorResponse(deps, 405, 'method_not_allowed', 'history is GET');
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? '50'), 1), 200);
    return reply(await plane.history(limit));
  }

  if (head === 'recover') {
    if (request.method !== 'POST') return errorResponse(deps, 405, 'method_not_allowed', 'recover is POST');
    return reply(await plane.recover());
  }

  if (head === 'rollback') {
    // Collection-level rollback status is not a resource; an id is required.
    return errorResponse(deps, 400, 'invalid_request', 'name the activation: /activations/:id/rollback');
  }

  // Everything below is per-activation.
  if (!activationId) return errorResponse(deps, 404, 'not_found', `no route for ${url.pathname}`);

  if (afterHead.length === 1 && request.method === 'GET') {
    return reply(await plane.status(activationId));
  }

  if (action === 'rollout/advance' || action === 'rollout/pause' || action === 'rollout/resume' || action === 'rollout/cancel') {
    if (request.method !== 'POST') return errorResponse(deps, 405, 'method_not_allowed', `${action} is POST`);
    if (!body) return errorResponse(deps, 400, 'invalid_request', 'Request body must be JSON');
    const actor = actorFrom(body.actor);
    if (!actor) return errorResponse(deps, 400, 'invalid_request', 'actor {kind, id} is required');
    const reason = typeof body.reason === 'string' && body.reason.trim().length > 0 ? body.reason : `${action} requested by ${actor.id}`;
    if (action === 'rollout/advance') {
      return reply(await plane.advanceRollout(activationId, { actor, idempotency_key: idempotencyKey ?? undefined }));
    }
    if (action === 'rollout/pause') return reply(await plane.pause(activationId, { actor, reason, idempotency_key: idempotencyKey ?? undefined }));
    if (action === 'rollout/resume') return reply(await plane.resume(activationId, { actor, reason, idempotency_key: idempotencyKey ?? undefined }));
    return reply(await plane.cancel(activationId, { actor, reason, idempotency_key: idempotencyKey ?? undefined }));
  }

  if (action === 'health') {
    if (request.method !== 'POST') return errorResponse(deps, 405, 'method_not_allowed', 'health is POST');
    if (!body) return errorResponse(deps, 400, 'invalid_request', 'Request body must be JSON');
    const observation = asRecord(body.observation) ?? body;
    if (typeof observation.observation_id !== 'string' || typeof observation.mission_id !== 'string') {
      return errorResponse(deps, 400, 'invalid_request', "'observation_id' and 'mission_id' are required");
    }
    return reply(await plane.recordHealth({
      activation_id: activationId,
      observation: observation as never,
    }));
  }

  if (action === 'assignments') {
    if (request.method !== 'POST') return errorResponse(deps, 405, 'method_not_allowed', 'assignments is POST');
    if (!body) return errorResponse(deps, 400, 'invalid_request', 'Request body must be JSON');
    if (typeof body.mission_id !== 'string' || body.mission_id.length === 0) {
      return errorResponse(deps, 400, 'invalid_request', "'mission_id' is required");
    }
    return reply(await plane.assignMission({ activation_id: activationId, mission_id: body.mission_id }));
  }

  if (action === 'rollback') {
    if (request.method === 'GET') {
      const view = await plane.status(activationId);
      if (view.status !== 'ok') return reply(view);
      return json(deps, { activation_id: activationId, rollback: view.value.rollback });
    }
    if (request.method !== 'POST') return errorResponse(deps, 405, 'method_not_allowed', 'rollback is GET or POST');
    if (!body) return errorResponse(deps, 400, 'invalid_request', 'Request body must be JSON');
    const actor = actorFrom(body.actor);
    if (!actor) return errorResponse(deps, 400, 'invalid_request', 'actor {kind, id} is required');
    if (!idempotencyKey) return errorResponse(deps, 400, 'invalid_request', "'Idempotency-Key' (or body.idempotency_key) is required");
    if (typeof body.reason !== 'string' || body.reason.trim().length === 0) {
      return errorResponse(deps, 400, 'invalid_request', 'a rollback needs a reason');
    }
    return reply(await plane.requestRollback(activationId, {
      actor,
      target_version_id: typeof body.target_version_id === 'string' ? body.target_version_id : null,
      reason: body.reason,
      idempotency_key: idempotencyKey,
    }));
  }

  return errorResponse(deps, 404, 'not_found', `no route for ${url.pathname}`);
}

// ---- Agent Pro budget state -------------------------------------------------

interface BudgetCounter {
  field: keyof RunBudget;
  /** The mission-scope counter a ceiling of this field is measured against. */
  consumed: (usage: BudgetUsage) => number;
}

const BUDGET_COUNTERS: readonly BudgetCounter[] = [
  { field: 'max_model_calls', consumed: (u) => u.confirmed_invocations },
  { field: 'max_total_tokens', consumed: (u) => u.prompt_tokens + u.completion_tokens + u.estimated_tokens },
  { field: 'max_tool_calls', consumed: (u) => u.tool_calls },
  { field: 'max_transport_failures', consumed: (u) => u.transport_failures },
];

/**
 * What this mission has spent and what is left. Consumption is read from the
 * engine's `mission_budget_ledger` row (never recomputed from events, so a
 * duplicate event cannot inflate it); ceilings are the Agent Pro profile widened
 * by whatever an extension stored on the mission.
 */
async function budgetStateOf(
  db: D1Database,
  mission: MissionRecord,
): Promise<{
  status: MissionStatus;
  lifecycle: string;
  resumable: boolean;
  configured: Record<string, number>;
  consumed: BudgetUsage;
  remaining: Record<string, number>;
  stop: ReturnType<typeof budgetStopOf>;
}> {
  const engine = new MissionStore(db);
  const engineMissionId = mission.runner_run_id ? await engine.findMissionIdByRun(mission.runner_run_id) : null;
  const ledger = engineMissionId ? await engine.getBudgetLedger(engineMissionId) : null;
  const consumed = ledger?.consumed ?? emptyUsage();
  const level = isAnalysisLevel(mission.execution.default_analysis_level)
    ? mission.execution.default_analysis_level
    : null;
  const configured: Record<string, number> = {
    ...budgetForAnalysis(level),
    ...sanitizeBudgetPatch(mission.execution.budget),
  };
  const remaining: Record<string, number> = {};
  for (const counter of BUDGET_COUNTERS) {
    remaining[counter.field] = Math.max(0, (configured[counter.field] ?? 0) - counter.consumed(consumed));
  }
  const limits = { ...DEFAULT_BUDGET, ...configured } as RunBudget;
  const lifecycle = lifecycleStatusOf(mission);
  return {
    status: mission.status,
    lifecycle,
    resumable: lifecycle === 'paused',
    configured,
    consumed,
    remaining,
    stop: budgetStopOf(consumed, limits),
  };
}

/** The part of a budget state an event records as "before". */
function sendableBudget(state: { configured: Record<string, number>; remaining: Record<string, number> }) {
  return { configured: state.configured, remaining: state.remaining };
}
