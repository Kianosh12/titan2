/**
 * Mission store (Phase F) — the single D1 repository behind mission
 * persistence and recovery.
 *
 * It is a plain repository: it never schedules, plans or verifies anything.
 * `TeamOrchestrator` stays the only executor/scheduler, `MissionSupervisor`
 * stays the only lifecycle owner, and this file only reads/writes the Phase F
 * tables created by d1/migrations/0002_mission_recovery.sql.
 *
 * Every write is idempotent: rows are keyed by natural identity
 * (mission/plan/task/attempt, AgentEvent.event_id, evidence fingerprint), and
 * replayed streams insert nothing new. A task left `running` by a dead process
 * becomes `unknown` and is reported to the resume path — never re-executed
 * there.
 */
import type { ExecutionPlan, RunBudget, TaskResult } from './contracts';
import { sanitizeBudgetPatch, sanitizeUsage, type BudgetUsage } from './budget';
import type { AgentEvent } from './events';
import type { MissionBrief, MissionStatus, Specification } from './mission-contracts';
import type { PlanValidationReport } from './plan-validation';
import type {
  MissionLifecycleStatus,
  MissionRecoveryPlan,
  MissionStatusChange,
  MissionTaskState,
  MissionVerification,
  SupervisedTaskStatus,
} from './mission-supervisor';

export const TERMINAL_LIFECYCLE_STATUSES: readonly MissionLifecycleStatus[] = [
  'completed',
  'failed',
  'cancelled',
];

export function isTerminalLifecycle(status: string): boolean {
  return (TERMINAL_LIFECYCLE_STATUSES as readonly string[]).includes(status);
}

export interface MissionAttemptIdentity {
  mission_id: string;
  plan_version: number;
  task_id: string;
  attempt_no: number;
}

/**
 * A durable attempt number already belongs to a different attempt. This is not
 * a replay of the same attempt, so the write must not be dropped: the caller
 * has to see that the execution history would otherwise lose a row.
 */
export class MissionAttemptConflictError extends Error {
  constructor(
    readonly identity: MissionAttemptIdentity,
    readonly existing: { agent_id: string | null; status: AttemptStatus },
  ) {
    super(
      `attempt ${identity.task_id}#${identity.attempt_no} of plan ${identity.plan_version} already belongs to ` +
        `${existing.agent_id ?? 'no agent'} (${existing.status}); refusing to reuse its number`,
    );
    this.name = 'MissionAttemptConflictError';
  }
}

export interface MissionRuntimeRecord {
  mission_id: string;
  run_id: string | null;
  lifecycle_status: MissionLifecycleStatus;
  legacy_status: MissionStatus | null;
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

export interface MissionRuntimePatch {
  run_id?: string | null;
  objective?: string | null;
  lifecycle_status?: MissionLifecycleStatus;
  legacy_status?: MissionStatus | null;
  degraded?: boolean;
  degraded_reason?: string | null;
  pause_reason?: string | null;
  failure_reason?: string | null;
  recovery?: MissionRecoveryPlan | null;
  verification?: MissionVerification | null;
  progress?: MissionTaskState[] | null;
  history?: MissionStatusChange[];
  started_at?: string | null;
  paused_at?: string | null;
  finished_at?: string | null;
}

export interface MissionTaskRecord {
  mission_id: string;
  plan_version: number;
  task_id: string;
  agent_id: string | null;
  assigned_agent: string | null;
  status: SupervisedTaskStatus;
  attempts: number;
  tools_used: string[];
  content_chars: number;
  execution_status: string | null;
  error: string | null;
  result: TaskResult | null;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
}

export type AttemptStatus = 'running' | 'completed' | 'failed' | 'not_started';

export interface MissionAttemptRecord {
  mission_id: string;
  plan_version: number;
  task_id: string;
  attempt_no: number;
  agent_id: string | null;
  status: AttemptStatus;
  failure_kind: string | null;
  error: string | null;
  duration_ms: number;
  started_at: string;
  finished_at: string | null;
}

export interface MissionEvidenceInput {
  plan_version: number;
  criterion_id: string;
  task_id: string;
  kind: 'tool_execution' | 'artifact' | 'review';
  tool_id?: string | null;
  tool_call_id?: string | null;
  artifact_path?: string | null;
  detail: string;
}

export interface StoredDocument<T> {
  kind: 'brief' | 'specification' | 'plan';
  version: number;
  payload: T;
  reason: string | null;
  created_at: string;
}

export interface MissionRecord {
  mission_id: string;
  objective: string;
  status: MissionStatus;
  revision: number;
  current_brief: number;
  current_specification: number;
  current_plan: number;
  created_at: string;
  updated_at: string;
  runtime: MissionRuntimeRecord | null;
  brief: StoredDocument<MissionBrief> | null;
  specification: StoredDocument<Specification> | null;
  plan: StoredDocument<PlanDocument> | null;
  tasks: MissionTaskRecord[];
  attempts: MissionAttemptRecord[];
}

/** A plan revision is stored with its Phase D gate report. */
export interface PlanDocument {
  plan: ExecutionPlan;
  validation: PlanValidationReport | null;
}

/** Everything the orchestrator's resume seam needs, loaded from D1. */
export interface MissionResumeData {
  mission_id: string;
  run_id: string;
  objective: string;
  plan_version: number;
  plan: ExecutionPlan;
  plan_validation: PlanValidationReport | null;
  brief: MissionBrief | null;
  specification: Specification | null;
  /** Completed task results, replayed into `TeamRunOptions.resumeResults`. */
  results: TaskResult[];
  /** Tasks a dead process left `running`: never executed again automatically. */
  unknown_task_ids: string[];
  /** Tool calls already spent from this mission's pool (never reset on resume). */
  tool_calls_used: number;
  /**
   * Durable Agent Pro budget ledger: what the mission already spent before this
   * segment. A resume continues inside the same pool; it is never restarted.
   */
  budget_consumed: BudgetUsage | null;
  /** Ceiling overrides persisted by a budget extension (wins over the profile). */
  budget_configured: Partial<RunBudget> | null;
  /**
   * State of the durable ledger the consumption came from. Anything other than
   * `available` means the seed is unknown, not zero, and a resume must be
   * refused (the caller returns `503 budget_ledger_unavailable`).
   */
  budget_ledger: BudgetLedgerState;
  /**
   * Wall clock already spent since the mission started. A resume keeps this:
   * the run budget is measured from the mission's real start, so a restart
   * neither resets the deadline nor grants a fresh 240 s.
   */
  elapsed_ms: number;
  tasks: MissionTaskRecord[];
  runtime: MissionRuntimeRecord;
}

export type ResumeClaim =
  | { status: 'missing' }
  | { status: 'terminal'; runtime: MissionRuntimeRecord }
  | { status: 'busy'; runtime: MissionRuntimeRecord }
  | { status: 'claimed'; lease_id: string; attempt_count: number; runtime: MissionRuntimeRecord };

/** A resume lease older than this belonged to a process that died mid-resume. */
const DEFAULT_RESUME_LEASE_TTL_MS = 10 * 60 * 1000;

interface MissionRow {
  mission_id: string;
  objective: string;
  status: MissionStatus;
  revision: number;
  current_brief: number;
  current_specification: number;
  current_plan: number;
  created_at: string;
  updated_at: string;
}

interface RuntimeRow {
  mission_id: string;
  run_id: string | null;
  lifecycle_status: MissionLifecycleStatus;
  legacy_status: string | null;
  objective: string | null;
  degraded: number;
  degraded_reason: string | null;
  pause_reason: string | null;
  failure_reason: string | null;
  recovery_json: string | null;
  verification_json: string | null;
  progress_json: string | null;
  history_json: string | null;
  revision: number;
  started_at: string | null;
  paused_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

interface TaskRow {
  mission_id: string;
  plan_version: number;
  task_id: string;
  agent_id: string | null;
  assigned_agent: string | null;
  status: SupervisedTaskStatus;
  attempts: number;
  tools_used: string | null;
  content_chars: number;
  execution_status: string | null;
  error: string | null;
  result: string | null;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
}

interface AttemptRow {
  mission_id: string;
  plan_version: number;
  task_id: string;
  attempt_no: number;
  agent_id: string | null;
  status: AttemptStatus;
  failure_kind: string | null;
  error: string | null;
  duration_ms: number;
  started_at: string;
  finished_at: string | null;
}

interface DocumentRow {
  mission_id: string;
  kind: 'brief' | 'specification' | 'plan';
  version: number;
  payload: string;
  reason: string | null;
  created_at: string;
}

interface EventLogRow {
  id: number;
  mission_id: string;
  client_event_id: string;
  run_id: string;
  seq: number;
  type: string;
  task_id: string | null;
  agent_id: string | null;
  plan_version: number;
  payload: string;
  created_at: string;
}

interface EvidenceRow {
  id: number;
  mission_id: string;
  plan_version: number;
  criterion_id: string;
  task_id: string;
  kind: 'tool_execution' | 'artifact' | 'review';
  tool_id: string | null;
  tool_call_id: string | null;
  artifact_path: string | null;
  detail: string;
  created_at: string;
}

/** One stored event exactly as the log holds it, in append order. */
export interface MissionEventRecord {
  id: number;
  event_id: string;
  run_id: string;
  seq: number;
  type: string;
  task_id: string | null;
  agent_id: string | null;
  plan_version: number;
  /** Event timestamp from the stored payload; null when the payload is unreadable. */
  timestamp: string | null;
  created_at: string;
  /** The stored payload's `data` field; null when the payload is unreadable. */
  data: Record<string, unknown> | null;
}

/** One stored evidence row. */
export interface MissionEvidenceRecord {
  id: number;
  plan_version: number;
  criterion_id: string;
  task_id: string;
  kind: 'tool_execution' | 'artifact' | 'review';
  tool_id: string | null;
  tool_call_id: string | null;
  artifact_path: string | null;
  detail: string;
  created_at: string;
}

export interface ListEventsOptions {
  /** Exclusive keyset cursor: the last `id` of the previous page. */
  after_id?: number;
  limit: number;
  type?: string;
  task_id?: string;
}

export interface ListEvidenceOptions {
  after_id?: number;
  limit: number;
  plan_version?: number;
  criterion_id?: string;
  task_id?: string;
}

function parseJson<T>(raw: string | null): T | null {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function isoNow(clock: () => Date): string {
  return clock().toISOString();
}

/** A table the deployed schema has not created yet (migration not applied). */
function isMissingTableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /no such table/i.test(message);
}

export type BudgetLedgerState = 'available' | 'missing' | 'unavailable';

/** Availability of the durable budget ledger (`mission_budget_ledger`, 0017). */
export interface BudgetLedgerStatus {
  state: BudgetLedgerState;
  /** The database error for `unavailable` / `missing`, else null. */
  detail: string | null;
}

/**
 * The durable budget ledger is not usable. Agent Pro must not run, resume or
 * extend a mission while consumption would be lost — a missing table is never
 * treated as "nothing spent".
 */
export class BudgetLedgerUnavailableError extends Error {
  constructor(readonly status: BudgetLedgerStatus) {
    super(
      status.state === 'missing'
        ? 'the durable budget ledger table (mission_budget_ledger) is missing; apply migration 0017_mission_budget_ledger.sql'
        : `the durable budget ledger is unavailable: ${status.detail ?? 'unknown database error'}`,
    );
    this.name = 'BudgetLedgerUnavailableError';
  }
}

/**
 * The execution attempt that drove this store no longer owns the mission.
 * Raised instead of writing: a stale attempt must not overwrite the runtime,
 * task, attempt, event or evidence state a newer attempt has taken over.
 */
export class ExecutionOwnershipLostError extends Error {
  constructor(
    readonly host_mission_id: string,
    readonly attempt_id: string,
  ) {
    super(`execution ownership lost for mission '${host_mission_id}' (attempt '${attempt_id}')`);
    this.name = 'ExecutionOwnershipLostError';
  }
}

/**
 * The execution lease an engine write is fenced against. Supplied only by the
 * NeuroMesh runner; every other caller (Agent Lite, /v1/team/run, resumes) has
 * no lease and writes unfenced, exactly as before.
 */
export interface EngineExecutionFence {
  /** Host mission id the `mission_execution_lease` row is keyed by. */
  host_mission_id: string;
  attempt_id: string;
  /** Fence timestamp: the lease must still be unexpired at this instant. */
  now: () => string;
  /** True while the attempt still owns the mission. */
  owned: () => Promise<boolean>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const DOCUMENT_COLUMNS: Record<'brief' | 'specification' | 'plan', 'current_brief' | 'current_specification' | 'current_plan'> = {
  brief: 'current_brief',
  specification: 'current_specification',
  plan: 'current_plan',
};

export class MissionStore {
  private readonly db: D1Database;
  private readonly clock: () => Date;
  private readonly leaseTtlMs: number;
  private readonly fence: EngineExecutionFence | null;

  constructor(
    db: D1Database,
    opts: { now?: () => Date; lease_ttl_ms?: number; fence?: EngineExecutionFence } = {},
  ) {
    this.db = db;
    this.clock = opts.now ?? (() => new Date());
    this.leaseTtlMs = opts.lease_ttl_ms ?? DEFAULT_RESUME_LEASE_TTL_MS;
    this.fence = opts.fence ?? null;
  }

  /**
   * The guarded predicate an execution-owned statement adds to its own `WHERE`
   * (and, for upserts, to both the insert and the conflict update), so the
   * write and the ownership check are one statement. Null when unfenced.
   */
  private ownedGuard(): { clause: string; bindings: unknown[] } | null {
    const fence = this.fence;
    if (!fence) return null;
    return {
      clause:
        'EXISTS (SELECT 1 FROM mission_execution_lease WHERE mission_id = ? AND attempt_id = ? AND expires_at > ?)',
      bindings: [fence.host_mission_id, fence.attempt_id, fence.now()],
    };
  }

  /**
   * Run one execution-owned write under its guard. A statement that lands no
   * row is classified against the lease: while it is still ours that is the
   * write's own idempotent result, and once it is not, the attempt has lost
   * ownership and raises instead of silently dropping the write.
   */
  private async writeOwned(
    sql: string,
    bindings: unknown[],
    guard: { clause: string; bindings: unknown[] } | null,
  ): Promise<number> {
    const changes = await this.run(sql, ...bindings);
    if (guard && changes === 0) {
      const fence = this.fence as EngineExecutionFence;
      if (!(await fence.owned())) throw new ExecutionOwnershipLostError(fence.host_mission_id, fence.attempt_id);
    }
    return changes;
  }

  /**
   * `AND <guard>` for a statement that already narrows rows. Empty when the
   * store is unfenced, so the original SQL stays byte-for-byte unchanged.
   */
  private guardTail(guard: { clause: string; bindings: unknown[] } | null): { sql: string; bindings: unknown[] } {
    return guard ? { sql: ` AND ${guard.clause}`, bindings: guard.bindings } : { sql: '', bindings: [] };
  }

  /**
   * A guarded upsert: the insert row is gated by the lease, and the conflict
   * update repeats the same gate so a conflicting write from a stale attempt
   * changes nothing. Invalidated call sites pass the values, then the guard
   * bindings once for each gate.
   */
  private upsert(gate: { clause: string } | null, columns: number): string {
    return gate ? `SELECT ${Array.from({ length: columns }, () => '?').join(', ')} WHERE ${gate.clause}` : `VALUES (${Array.from({ length: columns }, () => '?').join(', ')})`;
  }

  private async first<T>(sql: string, ...bindings: unknown[]): Promise<T | null> {
    return (await this.db.prepare(sql).bind(...bindings).first<T>()) ?? null;
  }

  private async all<T>(sql: string, ...bindings: unknown[]): Promise<T[]> {
    const res = await this.db.prepare(sql).bind(...bindings).all<T>();
    return res.results ?? [];
  }

  private async run(sql: string, ...bindings: unknown[]): Promise<number> {
    const res = await this.db.prepare(sql).bind(...bindings).run();
    return res.meta?.changes ?? 0;
  }

  // ---- Mission CLI session registry (0016) -----------------------------------

  /**
   * The CLI session id this mission's turns run in, or null when no turn has
   * reported one yet. A mission reads only its own row — transient CLI state
   * never leaks between missions.
   */
  async getCliSessionId(mission_id: string): Promise<string | null> {
    try {
      const row = await this.first<{ cli_session_id: string }>(
        'SELECT cli_session_id FROM mission_cli_sessions WHERE mission_id = ?',
        mission_id,
      );
      return row?.cli_session_id ?? null;
    } catch {
      // A database where 0016 is not applied degrades to "no session yet"
      // instead of failing the mission read; every caller treats null the same.
      return null;
    }
  }

  /**
   * Every mission's CLI session id in one read, so a list or snapshot response
   * carries session identity without one query per mission. A database without
   * 0016 reads as an empty map.
   */
  async listCliSessionIds(): Promise<Map<string, string>> {
    const sessions = new Map<string, string>();
    try {
      const rows = await this.all<{ mission_id: string; cli_session_id: string }>(
        'SELECT mission_id, cli_session_id FROM mission_cli_sessions',
      );
      for (const row of rows) sessions.set(row.mission_id, row.cli_session_id);
    } catch {
      // Unapplied 0016: every mission simply reads as "no session yet".
    }
    return sessions;
  }

  /**
   * Remember the CLI session id the bridge reported for this mission. Idempotent
   * per mission: the first turn pins the conversation, later turns (and the
   * resume that reconnects to it) re-store the same id.
   */
  async saveCliSessionId(mission_id: string, cli_session_id: string): Promise<void> {
    const now = isoNow(this.clock);
    const guard = this.ownedGuard();
    try {
      await this.writeOwned(
        `INSERT INTO mission_cli_sessions (mission_id, cli_session_id, created_at, updated_at)
         ${this.upsert(guard, 4)}
         ON CONFLICT(mission_id) DO UPDATE SET
           cli_session_id = excluded.cli_session_id,
           updated_at = excluded.updated_at${guard ? ` WHERE ${guard.clause}` : ''}`,
        [mission_id, cli_session_id, now, now, ...(guard ? [...guard.bindings, ...guard.bindings] : [])],
        guard,
      );
    } catch (error) {
      // A stale attempt must not pin its session over the newer attempt's.
      if (error instanceof ExecutionOwnershipLostError) throw error;
      // Unapplied 0016 (or a transient D1 failure): persistence is best-effort,
      // the in-run session scope still keeps the mission's turns together.
    }
  }

  /**
   * Drop the mission's CLI session row so a finished or cancelled mission never
   * leaks transient session state into a later mission. The bridge reaps the
   * conversation itself; this only forgets the mapping.
   */
  async releaseCliSession(mission_id: string): Promise<void> {
    const guard = this.ownedGuard();
    const tail = this.guardTail(guard);
    try {
      await this.writeOwned(
        `DELETE FROM mission_cli_sessions WHERE mission_id = ?${tail.sql}`,
        [mission_id, ...tail.bindings],
        guard,
      );
    } catch (error) {
      // A stale attempt must not drop the session a newer attempt is using.
      if (error instanceof ExecutionOwnershipLostError) throw error;
      // Best-effort, like the save: unapplied 0016 has nothing to release.
    }
  }

  // ---- Mission creation & runtime state -------------------------------------

  /**
   * Insert the mission row on first use; a second call for the same mission is
   * a no-op. The coarse 0001 `status` keeps 0001 consumers working; the real
   * lifecycle lives in `mission_runtime_state`.
   */
  async startMission(input: {
    mission_id: string;
    run_id: string;
    objective: string;
    lifecycle_status: MissionLifecycleStatus;
    legacy_status: MissionStatus;
  }): Promise<void> {
    const now = isoNow(this.clock);
    const guard = this.ownedGuard();
    await this.writeOwned(
      `INSERT OR IGNORE INTO missions (mission_id, objective, status, created_at, updated_at)
       ${this.upsert(guard, 5)}`,
      [input.mission_id, input.objective, input.legacy_status, now, now, ...(guard?.bindings ?? [])],
      guard,
    );
    await this.writeOwned(
      `INSERT INTO mission_runtime_state
         (mission_id, run_id, lifecycle_status, legacy_status, objective, started_at, created_at, updated_at)
       ${this.upsert(guard, 8)}
       ON CONFLICT(mission_id) DO UPDATE SET
         run_id = excluded.run_id,
         lifecycle_status = excluded.lifecycle_status,
         legacy_status = excluded.legacy_status,
         objective = excluded.objective,
         updated_at = excluded.updated_at${guard ? ` WHERE ${guard.clause}` : ''}`,
      [
        input.mission_id,
        input.run_id,
        input.lifecycle_status,
        input.legacy_status,
        input.objective,
        now,
        now,
        now,
        ...(guard ? [...guard.bindings, ...guard.bindings] : []),
      ],
      guard,
    );
  }

  /** Merge a partial runtime update; revision bumps only when status changes. */
  async saveRuntimeState(mission_id: string, patch: MissionRuntimePatch): Promise<void> {
    const now = isoNow(this.clock);
    const current = await this.first<RuntimeRow>(
      'SELECT * FROM mission_runtime_state WHERE mission_id = ?',
      mission_id,
    );
    const next = {
      run_id: patch.run_id !== undefined ? patch.run_id : current?.run_id ?? null,
      lifecycle_status: patch.lifecycle_status ?? current?.lifecycle_status ?? 'created',
      legacy_status: patch.legacy_status !== undefined ? patch.legacy_status : current?.legacy_status ?? null,
      objective: patch.objective !== undefined ? patch.objective : current?.objective ?? null,
      degraded: patch.degraded !== undefined ? (patch.degraded ? 1 : 0) : current?.degraded ?? 0,
      degraded_reason: patch.degraded_reason !== undefined ? patch.degraded_reason : current?.degraded_reason ?? null,
      pause_reason: patch.pause_reason !== undefined ? patch.pause_reason : current?.pause_reason ?? null,
      failure_reason: patch.failure_reason !== undefined ? patch.failure_reason : current?.failure_reason ?? null,
      recovery_json: patch.recovery !== undefined ? JSON.stringify(patch.recovery) : current?.recovery_json ?? null,
      verification_json: patch.verification !== undefined ? JSON.stringify(patch.verification) : current?.verification_json ?? null,
      progress_json: patch.progress !== undefined ? JSON.stringify(patch.progress) : current?.progress_json ?? null,
      history_json: patch.history !== undefined ? JSON.stringify(patch.history) : current?.history_json ?? null,
      started_at: patch.started_at !== undefined ? patch.started_at : current?.started_at ?? null,
      paused_at: patch.paused_at !== undefined ? patch.paused_at : current?.paused_at ?? null,
      finished_at: patch.finished_at !== undefined ? patch.finished_at : current?.finished_at ?? null,
    };
    const statusChanged = current !== null && patch.lifecycle_status !== undefined && current.lifecycle_status !== patch.lifecycle_status;
    const revision = (current?.revision ?? 0) + (statusChanged ? 1 : 0);
    const guard = this.ownedGuard();
    await this.writeOwned(
      `INSERT INTO mission_runtime_state
         (mission_id, run_id, lifecycle_status, legacy_status, objective, degraded, degraded_reason,
          pause_reason, failure_reason, recovery_json, verification_json, progress_json, history_json,
          revision, started_at, paused_at, finished_at, created_at, updated_at)
       ${this.upsert(guard, 19)}
       ON CONFLICT(mission_id) DO UPDATE SET
         run_id = excluded.run_id,
         lifecycle_status = excluded.lifecycle_status,
         legacy_status = excluded.legacy_status,
         objective = excluded.objective,
         degraded = excluded.degraded,
         degraded_reason = excluded.degraded_reason,
         pause_reason = excluded.pause_reason,
         failure_reason = excluded.failure_reason,
         recovery_json = excluded.recovery_json,
         verification_json = excluded.verification_json,
         progress_json = excluded.progress_json,
         history_json = excluded.history_json,
         revision = excluded.revision,
         started_at = excluded.started_at,
         paused_at = excluded.paused_at,
         finished_at = excluded.finished_at,
         updated_at = excluded.updated_at${guard ? ` WHERE ${guard.clause}` : ''}`,
      [
        mission_id,
        next.run_id,
        next.lifecycle_status,
        next.legacy_status,
        next.objective,
        next.degraded,
        next.degraded_reason,
        next.pause_reason,
        next.failure_reason,
        next.recovery_json,
        next.verification_json,
        next.progress_json,
        next.history_json,
        revision,
        next.started_at,
        next.paused_at,
        next.finished_at,
        current?.created_at ?? now,
        now,
        ...(guard ? [...guard.bindings, ...guard.bindings] : []),
      ],
      guard,
    );
    if (next.legacy_status) {
      const tail = this.guardTail(guard);
      await this.writeOwned(
        `UPDATE missions SET status = ?, updated_at = ? WHERE mission_id = ?${tail.sql}`,
        [next.legacy_status, now, mission_id, ...tail.bindings],
        guard,
      );
    }
  }

  // ---- Brief / Specification / Plan revisions -------------------------------

  /**
   * Append a new document revision and point the mission at it. Re-saving the
   * exact same payload for the current version is a no-op (idempotent replay);
   * a genuinely new payload gets the next version, so history is never lost.
   */
  async saveDocument<T>(
    mission_id: string,
    kind: 'brief' | 'specification' | 'plan',
    payload: T,
    reason: string | null = null,
  ): Promise<number> {
    const column = DOCUMENT_COLUMNS[kind];
    const mission = await this.first<MissionRow>('SELECT * FROM missions WHERE mission_id = ?', mission_id);
    if (!mission) throw new Error(`cannot save ${kind}: mission '${mission_id}' does not exist`);
    const current = mission[column];
    if (current >= 1) {
      const existing = await this.first<DocumentRow>(
        'SELECT * FROM mission_documents WHERE mission_id = ? AND kind = ? AND version = ?',
        mission_id,
        kind,
        current,
      );
      if (existing && existing.payload === JSON.stringify(payload)) return current;
    }
    const version = current + 1;
    const now = isoNow(this.clock);
    const guard = this.ownedGuard();
    await this.writeOwned(
      `INSERT OR IGNORE INTO mission_documents (mission_id, kind, version, payload, reason, created_at)
       ${this.upsert(guard, 6)}`,
      [mission_id, kind, version, JSON.stringify(payload), reason, now, ...(guard?.bindings ?? [])],
      guard,
    );
    const tail = this.guardTail(guard);
    await this.writeOwned(
      `UPDATE missions SET ${column} = MAX(${column}, ?), revision = revision + 1, updated_at = ? WHERE mission_id = ?${tail.sql}`,
      [version, now, mission_id, ...tail.bindings],
      guard,
    );
    return version;
  }

  // ---- Tasks, attempts, events, evidence ------------------------------------

  async saveTaskState(input: {
    mission_id: string;
    plan_version: number;
    task_id: string;
    status: SupervisedTaskStatus;
    agent_id?: string | null;
    assigned_agent?: string | null;
    attempts?: number;
    tools_used?: string[];
    content_chars?: number;
    execution_status?: string | null;
    error?: string | null;
    result?: TaskResult | null;
    started_at?: string | null;
    finished_at?: string | null;
  }): Promise<void> {
    const now = isoNow(this.clock);
    const current = await this.first<TaskRow>(
      'SELECT * FROM mission_task_state WHERE mission_id = ? AND plan_version = ? AND task_id = ?',
      input.mission_id,
      input.plan_version,
      input.task_id,
    );
    const guard = this.ownedGuard();
    await this.writeOwned(
      `INSERT INTO mission_task_state
         (mission_id, plan_version, task_id, agent_id, assigned_agent, status, attempts, tools_used,
          content_chars, execution_status, error, result, started_at, finished_at, updated_at)
       ${this.upsert(guard, 15)}
       ON CONFLICT(mission_id, plan_version, task_id) DO UPDATE SET
         agent_id = excluded.agent_id,
         assigned_agent = excluded.assigned_agent,
         status = excluded.status,
         attempts = excluded.attempts,
         tools_used = excluded.tools_used,
         content_chars = excluded.content_chars,
         execution_status = excluded.execution_status,
         error = excluded.error,
         result = excluded.result,
         started_at = excluded.started_at,
         finished_at = excluded.finished_at,
         updated_at = excluded.updated_at${guard ? ` WHERE ${guard.clause}` : ''}`,
      [
        input.mission_id,
        input.plan_version,
        input.task_id,
        input.agent_id !== undefined ? input.agent_id : current?.agent_id ?? null,
        input.assigned_agent !== undefined ? input.assigned_agent : current?.assigned_agent ?? null,
        input.status,
        input.attempts !== undefined ? input.attempts : current?.attempts ?? 0,
        JSON.stringify(
          input.tools_used !== undefined ? input.tools_used : parseJson<string[]>(current?.tools_used ?? null) ?? [],
        ),
        input.content_chars !== undefined ? input.content_chars : current?.content_chars ?? 0,
        input.execution_status !== undefined ? input.execution_status : current?.execution_status ?? null,
        input.error !== undefined ? input.error : current?.error ?? null,
        input.result !== undefined ? (input.result === null ? null : JSON.stringify(input.result)) : current?.result ?? null,
        input.started_at !== undefined ? input.started_at : current?.started_at ?? null,
        input.finished_at !== undefined ? input.finished_at : current?.finished_at ?? null,
        now,
        ...(guard ? [...guard.bindings, ...guard.bindings] : []),
      ],
      guard,
    );
  }

  /** Persist a completed/failed task result: the restart replay source. */
  async saveTaskResult(mission_id: string, plan_version: number, result: TaskResult): Promise<void> {
    const now = isoNow(this.clock);
    await this.saveTaskState({
      mission_id,
      plan_version,
      task_id: result.task_id,
      status: result.status === 'completed' ? 'completed' : result.status === 'blocked' ? 'blocked' : 'failed',
      agent_id: result.agent_id,
      attempts: result.attempts,
      content_chars: result.content?.length ?? 0,
      execution_status: result.execution_status ?? null,
      error: result.error,
      result,
      finished_at: now,
    });
  }

  /**
   * Next durable attempt number for one task under one plan version. Numbers
   * are monotonic over the task's whole history — retries, in-task
   * reassignment, a re-queue after a graph revision and a resume — so the
   * composite key below can never be handed to a different execution.
   */
  async nextAttemptNo(mission_id: string, plan_version: number, task_id: string): Promise<number> {
    const row = await this.first<{ next: number }>(
      `SELECT COALESCE(MAX(attempt_no), 0) + 1 AS next FROM mission_attempts
       WHERE mission_id = ? AND plan_version = ? AND task_id = ?`,
      mission_id,
      plan_version,
      task_id,
    );
    return row?.next ?? 1;
  }

  /**
   * Record the start of one execution attempt. Replaying the same attempt is a
   * no-op; a number already owned by another attempt throws
   * `MissionAttemptConflictError` instead of being silently ignored.
   */
  async beginAttempt(input: {
    mission_id: string;
    plan_version: number;
    task_id: string;
    attempt_no: number;
    agent_id: string | null;
  }): Promise<void> {
    const guard = this.ownedGuard();
    const changes = await this.writeOwned(
      `INSERT INTO mission_attempts
         (mission_id, plan_version, task_id, attempt_no, agent_id, status, started_at)
       ${guard ? `SELECT ?, ?, ?, ?, ?, 'running', ? WHERE ${guard.clause}` : `VALUES (?, ?, ?, ?, ?, 'running', ?)`}
       ON CONFLICT (mission_id, plan_version, task_id, attempt_no) DO NOTHING`,
      [
        input.mission_id,
        input.plan_version,
        input.task_id,
        input.attempt_no,
        input.agent_id,
        isoNow(this.clock),
        ...(guard?.bindings ?? []),
      ],
      guard,
    );
    if (changes > 0) return;
    const existing = await this.first<AttemptRow>(
      `SELECT * FROM mission_attempts WHERE mission_id = ? AND plan_version = ? AND task_id = ? AND attempt_no = ?`,
      input.mission_id,
      input.plan_version,
      input.task_id,
      input.attempt_no,
    );
    if (existing && existing.agent_id === input.agent_id) return; // replay of this attempt
    throw new MissionAttemptConflictError(input, {
      agent_id: existing?.agent_id ?? null,
      status: existing?.status ?? 'not_started',
    });
  }

  /** Idempotent: an attempt that already has a final status is not rewritten. */
  async finishAttempt(input: {
    mission_id: string;
    plan_version: number;
    task_id: string;
    attempt_no: number;
    status: Exclude<AttemptStatus, 'running'>;
    failure_kind?: string | null;
    error?: string | null;
    duration_ms?: number;
  }): Promise<void> {
    const guard = this.ownedGuard();
    const tail = this.guardTail(guard);
    const probe = await this.writeOwned(
      `UPDATE mission_attempts SET status = ?, failure_kind = ?, error = ?, duration_ms = ?, finished_at = ?
       WHERE mission_id = ? AND plan_version = ? AND task_id = ? AND attempt_no = ? AND status = 'running'${tail.sql}`,
      [
        input.status,
        input.failure_kind ?? null,
        input.error ?? null,
        input.duration_ms ?? 0,
        isoNow(this.clock),
        input.mission_id,
        input.plan_version,
        input.task_id,
        input.attempt_no,
        ...tail.bindings,
      ],
      guard,
    );
  }

  /** Append one event; replaying the same AgentEvent inserts nothing. */
  async appendEvent(mission_id: string, ev: AgentEvent, plan_version = 0): Promise<boolean> {
    const guard = this.ownedGuard();
    const changes = await this.writeOwned(
      `INSERT OR IGNORE INTO mission_event_log
         (mission_id, client_event_id, run_id, seq, type, task_id, agent_id, plan_version, payload)
       ${this.upsert(guard, 9)}`,
      [
        mission_id,
        ev.event_id,
        ev.run_id,
        ev.seq,
        ev.type,
        ev.task_id,
        ev.agent_id,
        plan_version,
        JSON.stringify(ev),
        ...(guard?.bindings ?? []),
      ],
      guard,
    );
    return changes > 0;
  }

  async countEvents(mission_id: string): Promise<number> {
    const row = await this.first<{ n: number }>(
      'SELECT COUNT(*) AS n FROM mission_event_log WHERE mission_id = ?',
      mission_id,
    );
    return row?.n ?? 0;
  }

  /** Record one evidence row; the unique identity index dedups replays. */
  async recordEvidence(mission_id: string, evidence: MissionEvidenceInput): Promise<boolean> {
    const guard = this.ownedGuard();
    const changes = await this.writeOwned(
      `INSERT OR IGNORE INTO mission_evidence
         (mission_id, plan_version, criterion_id, task_id, kind, tool_id, tool_call_id, artifact_path, detail)
       ${this.upsert(guard, 9)}`,
      [
        mission_id,
        evidence.plan_version,
        evidence.criterion_id,
        evidence.task_id,
        evidence.kind,
        evidence.tool_id ?? null,
        evidence.tool_call_id ?? null,
        evidence.artifact_path ?? null,
        evidence.detail,
        ...(guard?.bindings ?? []),
      ],
      guard,
    );
    return changes > 0;
  }

  async countEvidence(mission_id: string): Promise<number> {
    const row = await this.first<{ n: number }>(
      'SELECT COUNT(*) AS n FROM mission_evidence WHERE mission_id = ?',
      mission_id,
    );
    return row?.n ?? 0;
  }

  // ---- Reads: event log & evidence -------------------------------------------

  /**
   * Page the append-only event log in its storage order.
   *
   * `id` is the AUTOINCREMENT key, so `ORDER BY id` is the exact append order and
   * is unique: a replayed event is deduplicated by `event_id` at insert time, so
   * no row appears twice and pages never overlap or skip. `seq` is the per-run
   * sequence number stored alongside; a resumed mission starts a new run whose
   * seq restarts, which is why the cursor is `id` and not `seq`.
   */
  async listEvents(mission_id: string, opts: ListEventsOptions): Promise<MissionEventRecord[]> {
    const where = ['mission_id = ?'];
    const bindings: unknown[] = [mission_id];
    if (opts.after_id !== undefined) {
      where.push('id > ?');
      bindings.push(opts.after_id);
    }
    if (opts.type !== undefined) {
      where.push('type = ?');
      bindings.push(opts.type);
    }
    if (opts.task_id !== undefined) {
      where.push('task_id = ?');
      bindings.push(opts.task_id);
    }
    bindings.push(opts.limit);
    const rows = await this.all<EventLogRow>(
      `SELECT * FROM mission_event_log WHERE ${where.join(' AND ')} ORDER BY id ASC LIMIT ?`,
      ...bindings,
    );
    return rows.map((r) => {
      const payload = parseJson<Record<string, unknown>>(r.payload);
      const timestamp = typeof payload?.timestamp === 'string' ? payload.timestamp : null;
      const data =
        payload && typeof payload.data === 'object' && payload.data !== null
          ? (payload.data as Record<string, unknown>)
          : null;
      return {
        id: r.id,
        event_id: r.client_event_id,
        run_id: r.run_id,
        seq: r.seq,
        type: r.type,
        task_id: r.task_id,
        agent_id: r.agent_id,
        plan_version: r.plan_version,
        timestamp,
        created_at: r.created_at,
        data,
      };
    });
  }

  /** Page stored evidence in storage order (`id` ascending, unique). */
  async listEvidence(mission_id: string, opts: ListEvidenceOptions): Promise<MissionEvidenceRecord[]> {
    const where = ['mission_id = ?'];
    const bindings: unknown[] = [mission_id];
    if (opts.after_id !== undefined) {
      where.push('id > ?');
      bindings.push(opts.after_id);
    }
    if (opts.plan_version !== undefined) {
      where.push('plan_version = ?');
      bindings.push(opts.plan_version);
    }
    if (opts.criterion_id !== undefined) {
      where.push('criterion_id = ?');
      bindings.push(opts.criterion_id);
    }
    if (opts.task_id !== undefined) {
      where.push('task_id = ?');
      bindings.push(opts.task_id);
    }
    bindings.push(opts.limit);
    const rows = await this.all<EvidenceRow>(
      `SELECT * FROM mission_evidence WHERE ${where.join(' AND ')} ORDER BY id ASC LIMIT ?`,
      ...bindings,
    );
    return rows.map((r) => ({
      id: r.id,
      plan_version: r.plan_version,
      criterion_id: r.criterion_id,
      task_id: r.task_id,
      kind: r.kind,
      tool_id: r.tool_id,
      tool_call_id: r.tool_call_id,
      artifact_path: r.artifact_path,
      detail: r.detail,
      created_at: r.created_at,
    }));
  }

  /**
   * Page one plan version's tasks by `task_id` (stable keyset order). Attempts
   * are read separately by the caller so each page stays one round trip per table.
   */
  async listTasksPage(
    mission_id: string,
    plan_version: number,
    opts: { after_task_id?: string; limit: number },
  ): Promise<MissionTaskRecord[]> {
    const where = ['mission_id = ?', 'plan_version = ?'];
    const bindings: unknown[] = [mission_id, plan_version];
    if (opts.after_task_id !== undefined) {
      where.push('task_id > ?');
      bindings.push(opts.after_task_id);
    }
    bindings.push(opts.limit);
    const rows = await this.all<TaskRow>(
      `SELECT * FROM mission_task_state WHERE ${where.join(' AND ')} ORDER BY task_id ASC LIMIT ?`,
      ...bindings,
    );
    return rows.map((r) => this.mapTaskRow(r));
  }

  // ---- Recovery --------------------------------------------------------------

  /**
   * Claim the mission for one resume. A terminal mission is never claimed
   * again — the caller answers with the stored outcome. A mission whose lease
   * already completed is also not re-run.
   *
   * The claim is one conditional upsert, not a read-then-write: while another
   * worker holds a live lease the upsert matches no row (`changes === 0`), so
   * two concurrent resumes can never both run the same pending tasks. A lease
   * older than the TTL belonged to a process that died mid-resume and is
   * reclaimable.
   */
  async claimResume(mission_id: string, lease_id: string): Promise<ResumeClaim> {
    const runtime = await this.getRuntime(mission_id);
    if (!runtime) return { status: 'missing' };
    if (isTerminalLifecycle(runtime.lifecycle_status)) return { status: 'terminal', runtime };
    const now = this.clock();
    const staleBefore = new Date(now.getTime() - this.leaseTtlMs).toISOString();
    const changes = await this.run(
      `INSERT INTO mission_resume_leases (mission_id, lease_id, status, attempt_count, claimed_at)
       VALUES (?, ?, 'claimed', 1, ?)
       ON CONFLICT(mission_id) DO UPDATE SET
         lease_id = excluded.lease_id,
         status = 'claimed',
         attempt_count = mission_resume_leases.attempt_count + 1,
         claimed_at = excluded.claimed_at,
         released_at = NULL,
         outcome = NULL
       WHERE mission_resume_leases.status NOT IN ('claimed', 'completed')
          OR (mission_resume_leases.status = 'claimed' AND mission_resume_leases.claimed_at <= ?)`,
      mission_id,
      lease_id,
      now.toISOString(),
      staleBefore,
    );
    const lease = await this.first<{ lease_id: string; status: string; attempt_count: number }>(
      'SELECT lease_id, status, attempt_count FROM mission_resume_leases WHERE mission_id = ?',
      mission_id,
    );
    // `changes` is the D1 answer; adapters that omit meta still prove the claim
    // by reading back the lease id we just wrote.
    if (changes === 0 && lease?.lease_id !== lease_id) {
      if (lease?.status === 'completed') return { status: 'terminal', runtime };
      return { status: 'busy', runtime };
    }
    return { status: 'claimed', lease_id, attempt_count: lease?.attempt_count ?? 1, runtime };
  }

  async completeResume(mission_id: string, lease_id: string, outcome: string): Promise<void> {
    // A lease is closed once: a repeated call (double release) is a no-op
    // rather than a rewrite of the first released_at/outcome.
    await this.run(
      `UPDATE mission_resume_leases SET status = 'completed', released_at = ?, outcome = ?
       WHERE mission_id = ? AND lease_id = ? AND status = 'claimed'`,
      isoNow(this.clock),
      outcome,
      mission_id,
      lease_id,
    );
  }

  /**
   * Close a lease whose attempt failed before it could produce a mission
   * result (prepareResume threw, the run threw, no stored plan). The row stays
   * `failed` and re-claimable, so the caller can retry immediately instead of
   * waiting out the TTL; `completed` stays reserved for a lease whose run
   * actually finished, which claimResume reports as terminal.
   */
  async releaseResume(mission_id: string, lease_id: string): Promise<void> {
    await this.run(
      `UPDATE mission_resume_leases SET status = 'failed', released_at = ?, outcome = 'failed'
       WHERE mission_id = ? AND lease_id = ? AND status = 'claimed'`,
      isoNow(this.clock),
      mission_id,
      lease_id,
    );
  }

  /**
   * Read-only twin of the `prepareResume` existence check: would that call
   * find a resumable mission under this id? It never flips `running` tasks to
   * `unknown`, so it is safe to ask about a mission that must not be touched.
   */
  async hasResumableMission(mission_id: string): Promise<boolean> {
    const mission = await this.first<MissionRow>('SELECT * FROM missions WHERE mission_id = ?', mission_id);
    if (!mission) return false;
    if (!(await this.getRuntime(mission_id))) return false;
    const planDocument = await this.getDocument<PlanDocument>(mission_id, 'plan', mission.current_plan);
    return Boolean(planDocument?.plan);
  }

  /**
   * Prepare a mission for restart recovery:
   *   1. any task still `running` becomes `unknown` (idempotent update) — a
   *      dead process proves nothing, so it is never silently re-executed;
   *   2. completed results are handed back for the orchestrator's existing
   *      `resumeResults` seam (they are not re-run);
   *   3. unknown tasks are reported so the caller can surface them.
   * Returns null when the mission or its plan is not stored.
   */
  async prepareResume(mission_id: string): Promise<MissionResumeData | null> {
    const runtime = await this.getRuntime(mission_id);
    if (!runtime) return null;
    const mission = await this.first<MissionRow>('SELECT * FROM missions WHERE mission_id = ?', mission_id);
    if (!mission) return null;
    const planDocument = await this.getDocument<PlanDocument>(mission_id, 'plan', mission.current_plan);
    if (!planDocument?.plan) return null;
    const plan = planDocument.plan;
    const now = isoNow(this.clock);
    await this.run(
      `UPDATE mission_task_state SET status = 'unknown', updated_at = ?
       WHERE mission_id = ? AND plan_version = ? AND status = 'running'`,
      now,
      mission_id,
      mission.current_plan,
    );
    const tasks = await this.getTasks(mission_id, mission.current_plan);
    const results = tasks
      .filter((t) => t.status === 'completed' && t.result !== null)
      .map((t) => t.result as TaskResult);
    return {
      mission_id,
      run_id: runtime.run_id ?? `resume-${mission_id}`,
      objective: mission.objective,
      plan_version: mission.current_plan,
      plan,
      plan_validation: planDocument.validation ?? null,
      brief: (await this.getDocument<MissionBrief>(mission_id, 'brief', mission.current_brief)) ?? null,
      specification: (await this.getDocument<Specification>(mission_id, 'specification', mission.current_specification)) ?? null,
      results,
      unknown_task_ids: tasks.filter((t) => t.status === 'unknown').map((t) => t.task_id),
      tool_calls_used: await this.getToolCallsUsed(mission_id),
      ...(await this.budgetSeedForResume(mission_id)),
      elapsed_ms: runtime.started_at
        ? Math.max(0, this.clock().getTime() - Date.parse(runtime.started_at))
        : 0,
      tasks,
      runtime,
    };
  }

  /**
   * Resolve a stored mission by the run it belongs to.
   *
   * The Agent Pro host launches the team engine under its own mission id, so the
   * engine's row is `mission-<runId>` while the host resumes with its own id.
   * The run id is stable across the block and the resume (`resume_run_id`), so it
   * is the identity both sides share.
   */
  async findMissionIdByRun(run_id: string): Promise<string | null> {
    if (!run_id) return null;
    const row = await this.first<{ mission_id: string }>(
      'SELECT mission_id FROM mission_runtime_state WHERE run_id = ? ORDER BY updated_at DESC LIMIT 1',
      run_id,
    );
    return row?.mission_id ?? null;
  }

  // ---- Mission tool-call budget ----------------------------------------------

  /**
   * Add one attempt's tool calls to the mission total. Monotonic by SQL
   * (`MAX`): a late or replayed write can only raise the count, so a concurrent
   * attempt or a resume can never lower what was already spent.
   */
  async recordToolCalls(mission_id: string, tool_calls_used: number): Promise<void> {
    await this.run(
      `INSERT INTO mission_budget_state (mission_id, tool_calls_used, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(mission_id) DO UPDATE
         SET tool_calls_used = MAX(mission_budget_state.tool_calls_used, excluded.tool_calls_used),
             updated_at = excluded.updated_at`,
      mission_id,
      Math.max(0, Math.floor(tool_calls_used)),
      isoNow(this.clock),
    );
  }

  async getToolCallsUsed(mission_id: string): Promise<number> {
    const row = await this.first<{ tool_calls_used: number }>(
      'SELECT tool_calls_used FROM mission_budget_state WHERE mission_id = ?',
      mission_id,
    );
    return row?.tool_calls_used ?? 0;
  }

  // ---- Mission budget ledger (Agent Pro) --------------------------------------

  /**
   * Probe the durable ledger without reading or writing a mission's counters.
   *
   * `missing` means migration 0017 was never applied (the table does not
   * exist). Any other failure — a transient D1 error, permissions, corruption —
   * is `unavailable`. Neither is ever reported as an empty ledger, so callers
   * can refuse to execute instead of silently running unmetered.
   */
  async budgetLedgerStatus(): Promise<BudgetLedgerStatus> {
    try {
      await this.first('SELECT mission_id FROM mission_budget_ledger LIMIT 1');
      return { state: 'available', detail: null };
    } catch (error) {
      const detail = errorMessage(error);
      if (isMissingTableError(error) && /mission_budget_ledger/i.test(detail)) {
        return { state: 'missing', detail };
      }
      return { state: 'unavailable', detail };
    }
  }

  /** Throw unless the durable ledger can be read and written right now. */
  async requireBudgetLedger(): Promise<void> {
    const status = await this.budgetLedgerStatus();
    if (status.state !== 'available') throw new BudgetLedgerUnavailableError(status);
  }

  /**
   * The resume seed plus the ledger state it came from. An unavailable ledger
   * yields null consumption with an explicit state — never a zero spend — and
   * the caller refuses the resume.
   */
  async budgetSeedForResume(
    mission_id: string,
  ): Promise<Pick<MissionResumeData, 'budget_consumed' | 'budget_configured' | 'budget_ledger'>> {
    const status = await this.budgetLedgerStatus();
    if (status.state !== 'available') {
      return { budget_consumed: null, budget_configured: null, budget_ledger: status.state };
    }
    try {
      const ledger = await this.getBudgetLedger(mission_id);
      return {
        budget_consumed: ledger?.consumed ?? null,
        budget_configured: ledger?.configured ?? null,
        budget_ledger: 'available',
      };
    } catch (error) {
      if (error instanceof BudgetLedgerUnavailableError) {
        return { budget_consumed: null, budget_configured: null, budget_ledger: error.status.state };
      }
      throw error;
    }
  }

  /**
   * Write the mission's spent counters. Every counter is monotonic by SQL
   * (`MAX`), so a replayed checkpoint, a duplicate event or a late write from a
   * previous segment can only raise what was already spent — never reset it and
   * never double count it. `configured` is last-writer-wins: it carries the
   * ceilings an extension raised, not the consumption.
   */
  async saveBudgetLedger(
    mission_id: string,
    usage: BudgetUsage,
    configured?: Partial<RunBudget> | null,
  ): Promise<void> {
    const configuredJson = configured && Object.keys(configured).length > 0 ? JSON.stringify(configured) : null;
    // Consumption counters stay unfenced on purpose: they are monotonic MAX
    // credits, so a stale attempt can only add real spend (S4.2 invariant: it
    // must not vanish with ownership). The ceiling is execution-owned state and
    // is fenced when an attempt fence is present.
    const guard = this.ownedGuard();
    try {
      await this.run(
        `INSERT INTO mission_budget_ledger (
           mission_id, attempted_calls, confirmed_invocations, unknown_outcomes,
           transport_failures, retries, tool_calls, prompt_tokens, completion_tokens,
           estimated_tokens, missing_usage_records, configured, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(mission_id) DO UPDATE SET
           attempted_calls = MAX(mission_budget_ledger.attempted_calls, excluded.attempted_calls),
           confirmed_invocations = MAX(mission_budget_ledger.confirmed_invocations, excluded.confirmed_invocations),
           unknown_outcomes = MAX(mission_budget_ledger.unknown_outcomes, excluded.unknown_outcomes),
           transport_failures = MAX(mission_budget_ledger.transport_failures, excluded.transport_failures),
           retries = MAX(mission_budget_ledger.retries, excluded.retries),
           tool_calls = MAX(mission_budget_ledger.tool_calls, excluded.tool_calls),
           prompt_tokens = MAX(mission_budget_ledger.prompt_tokens, excluded.prompt_tokens),
           completion_tokens = MAX(mission_budget_ledger.completion_tokens, excluded.completion_tokens),
           estimated_tokens = MAX(mission_budget_ledger.estimated_tokens, excluded.estimated_tokens),
           missing_usage_records = MAX(mission_budget_ledger.missing_usage_records, excluded.missing_usage_records),
           configured = COALESCE(excluded.configured, mission_budget_ledger.configured),
           updated_at = excluded.updated_at`,
        mission_id,
        Math.max(0, Math.floor(usage.attempted_calls)),
        Math.max(0, Math.floor(usage.confirmed_invocations)),
        Math.max(0, Math.floor(usage.unknown_outcomes)),
        Math.max(0, Math.floor(usage.transport_failures)),
        Math.max(0, Math.floor(usage.retries)),
        Math.max(0, Math.floor(usage.tool_calls)),
        Math.max(0, Math.floor(usage.prompt_tokens)),
        Math.max(0, Math.floor(usage.completion_tokens)),
        Math.max(0, Math.floor(usage.estimated_tokens)),
        Math.max(0, Math.floor(usage.missing_usage_records)),
        guard ? null : configuredJson,
        isoNow(this.clock),
      );
      if (guard && configuredJson) {
        const tail = this.guardTail(guard);
        await this.writeOwned(
          `UPDATE mission_budget_ledger SET configured = ?, updated_at = ? WHERE mission_id = ?${tail.sql}`,
          [configuredJson, isoNow(this.clock), mission_id, ...tail.bindings],
          guard,
        );
      }
    } catch (error) {
      // A write that did not land must never look like a successful checkpoint:
      // the missing table is reported as an unavailable ledger, not swallowed.
      if (isMissingTableError(error)) {
        throw new BudgetLedgerUnavailableError({ state: 'missing', detail: errorMessage(error) });
      }
      throw error;
    }
  }

  async getBudgetLedger(
    mission_id: string,
  ): Promise<{ consumed: BudgetUsage; configured: Partial<RunBudget> | null } | null> {
    let row: Record<string, unknown> | null;
    try {
      row = await this.first<Record<string, unknown>>(
        'SELECT * FROM mission_budget_ledger WHERE mission_id = ?',
        mission_id,
      );
    } catch (error) {
      // Never read as "nothing was spent": a missing ledger is an error the
      // caller must refuse on (see budgetLedgerStatus / requireBudgetLedger).
      if (isMissingTableError(error)) {
        throw new BudgetLedgerUnavailableError({ state: 'missing', detail: errorMessage(error) });
      }
      throw error;
    }
    if (!row) return null;
    const consumed = sanitizeUsage({
      attempted_calls: row.attempted_calls,
      confirmed_invocations: row.confirmed_invocations,
      unknown_outcomes: row.unknown_outcomes,
      transport_failures: row.transport_failures,
      retries: row.retries,
      tool_calls: row.tool_calls,
      prompt_tokens: row.prompt_tokens,
      completion_tokens: row.completion_tokens,
      estimated_tokens: row.estimated_tokens,
      missing_usage_records: row.missing_usage_records,
    });
    if (!consumed) return null;
    const configured = typeof row.configured === 'string' ? parseJson<unknown>(row.configured) : null;
    const patch = sanitizeBudgetPatch(configured);
    return { consumed, configured: Object.keys(patch).length > 0 ? patch : null };
  }

  // ---- Reads -----------------------------------------------------------------

  async getRuntime(mission_id: string): Promise<MissionRuntimeRecord | null> {
    const row = await this.first<RuntimeRow>('SELECT * FROM mission_runtime_state WHERE mission_id = ?', mission_id);
    return row ? this.mapRuntime(row) : null;
  }

  async getDocument<T>(mission_id: string, kind: 'brief' | 'specification' | 'plan', version: number): Promise<T | null> {
    if (version < 1) return null;
    const row = await this.first<DocumentRow>(
      'SELECT * FROM mission_documents WHERE mission_id = ? AND kind = ? AND version = ?',
      mission_id,
      kind,
      version,
    );
    return row ? parseJson<T>(row.payload) : null;
  }

  async getDocumentHistory(mission_id: string, kind: 'brief' | 'specification' | 'plan'): Promise<StoredDocument<unknown>[]> {
    const rows = await this.all<DocumentRow>(
      'SELECT * FROM mission_documents WHERE mission_id = ? AND kind = ? ORDER BY version ASC',
      mission_id,
      kind,
    );
    return rows.map((r) => ({
      kind: r.kind,
      version: r.version,
      payload: parseJson<unknown>(r.payload),
      reason: r.reason,
      created_at: r.created_at,
    }));
  }

  async getTasks(mission_id: string, plan_version?: number): Promise<MissionTaskRecord[]> {
    const rows = await (plan_version === undefined
      ? this.all<TaskRow>('SELECT * FROM mission_task_state WHERE mission_id = ? ORDER BY task_id', mission_id)
      : this.all<TaskRow>(
          'SELECT * FROM mission_task_state WHERE mission_id = ? AND plan_version = ? ORDER BY task_id',
          mission_id,
          plan_version,
        ));
    return rows.map((r) => this.mapTaskRow(r));
  }

  private mapTaskRow(r: TaskRow): MissionTaskRecord {
    return {
      mission_id: r.mission_id,
      plan_version: r.plan_version,
      task_id: r.task_id,
      agent_id: r.agent_id,
      assigned_agent: r.assigned_agent,
      status: r.status,
      attempts: r.attempts,
      tools_used: parseJson<string[]>(r.tools_used) ?? [],
      content_chars: r.content_chars,
      execution_status: r.execution_status,
      error: r.error,
      result: parseJson<TaskResult>(r.result),
      started_at: r.started_at,
      finished_at: r.finished_at,
      updated_at: r.updated_at,
    };
  }

  async getAttempts(mission_id: string, plan_version?: number): Promise<MissionAttemptRecord[]> {
    const rows = await (plan_version === undefined
      ? this.all<AttemptRow>('SELECT * FROM mission_attempts WHERE mission_id = ? ORDER BY task_id, attempt_no', mission_id)
      : this.all<AttemptRow>(
          'SELECT * FROM mission_attempts WHERE mission_id = ? AND plan_version = ? ORDER BY task_id, attempt_no',
          mission_id,
          plan_version,
        ));
    return rows.map((r) => ({ ...r }));
  }

  /** Full mission read for the resume endpoint and the round-trip tests. */
  async loadMission(mission_id: string): Promise<MissionRecord | null> {
    const mission = await this.first<MissionRow>('SELECT * FROM missions WHERE mission_id = ?', mission_id);
    if (!mission) return null;
    const [runtime, briefDoc, specDoc, planDoc] = await Promise.all([
      this.getRuntime(mission_id),
      this.first<DocumentRow>('SELECT * FROM mission_documents WHERE mission_id = ? AND kind = ? AND version = ?', mission_id, 'brief', mission.current_brief),
      this.first<DocumentRow>('SELECT * FROM mission_documents WHERE mission_id = ? AND kind = ? AND version = ?', mission_id, 'specification', mission.current_specification),
      this.first<DocumentRow>('SELECT * FROM mission_documents WHERE mission_id = ? AND kind = ? AND version = ?', mission_id, 'plan', mission.current_plan),
    ]);
    const toDoc = <T>(row: DocumentRow | null): StoredDocument<T> | null =>
      row ? { kind: row.kind, version: row.version, payload: parseJson<T>(row.payload) as T, reason: row.reason, created_at: row.created_at } : null;
    return {
      mission_id: mission.mission_id,
      objective: mission.objective,
      status: mission.status,
      revision: mission.revision,
      current_brief: mission.current_brief,
      current_specification: mission.current_specification,
      current_plan: mission.current_plan,
      created_at: mission.created_at,
      updated_at: mission.updated_at,
      runtime,
      brief: toDoc<MissionBrief>(briefDoc),
      specification: toDoc<Specification>(specDoc),
      plan: toDoc<PlanDocument>(planDoc),
      tasks: await this.getTasks(mission_id, mission.current_plan),
      attempts: await this.getAttempts(mission_id, mission.current_plan),
    };
  }

  private mapRuntime(row: RuntimeRow): MissionRuntimeRecord {
    return {
      mission_id: row.mission_id,
      run_id: row.run_id,
      lifecycle_status: row.lifecycle_status,
      legacy_status: (row.legacy_status as MissionStatus | null) ?? null,
      objective: row.objective,
      degraded: row.degraded === 1,
      degraded_reason: row.degraded_reason,
      pause_reason: row.pause_reason,
      failure_reason: row.failure_reason,
      recovery: parseJson<MissionRecoveryPlan>(row.recovery_json),
      verification: parseJson<MissionVerification>(row.verification_json),
      progress: parseJson<MissionTaskState[]>(row.progress_json),
      history: parseJson<MissionStatusChange[]>(row.history_json) ?? [],
      revision: row.revision,
      started_at: row.started_at,
      paused_at: row.paused_at,
      finished_at: row.finished_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }
}
