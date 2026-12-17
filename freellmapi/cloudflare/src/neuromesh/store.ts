/**
 * D1 persistence for the NeuroMesh host.
 *
 * One row per mission, one row per mirrored run event, one row per piece of
 * verification evidence. The mission row is the caller's request plus the
 * engine's terminal report; the source of truth for tasks and plans inside a
 * run stays the Mission Engine's own store (`mission-store.ts`).
 */
import type { AnalysisLevel } from './catalog.js';
import type { ExecutionFence } from './lease.js';
import { MissionStore, type BudgetLedgerStatus } from '../agent-core/mission-store.js';

export type MissionStatus = 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
export type ExecutionMode = 'chat' | 'light' | 'pro';

export interface MissionError {
  code: string;
  message: string;
}

export interface MissionRecord {
  id: string;
  idempotency_key: string | null;
  status: MissionStatus;
  mode: ExecutionMode;
  objective: string;
  outcomes: string[];
  acceptance_criteria: string[];
  constraints: string[];
  domains: string[];
  model_route: string;
  execution: Record<string, unknown>;
  model_assignments: Record<string, unknown>;
  max_parallel: number | null;
  plan: unknown;
  brief: unknown;
  resolution: unknown;
  result: unknown;
  error: MissionError | null;
  review: unknown;
  runner_run_id: string | null;
  pause_requested: boolean;
  cancellation_requested: boolean;
  created_at: string;
  started_at: string | null;
  updated_at: string;
  finished_at: string | null;
}

export interface MissionEvent {
  mission_id: string;
  seq: number;
  kind: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface CreateMissionRecord {
  id: string;
  idempotency_key: string | null;
  mode: ExecutionMode;
  objective: string;
  outcomes: string[];
  acceptance_criteria: string[];
  constraints: string[];
  domains: string[];
  model_route: string;
  execution: Record<string, unknown>;
  model_assignments: Record<string, unknown>;
  max_parallel: number | null;
}

interface MissionRow {
  id: string;
  idempotency_key: string | null;
  status: MissionStatus;
  mode: ExecutionMode;
  objective: string;
  outcomes: string;
  acceptance_criteria: string;
  constraints: string;
  domains: string;
  model_route: string;
  execution: string;
  model_assignments: string;
  max_parallel: number | null;
  plan: string | null;
  brief: string | null;
  resolution: string | null;
  result: string | null;
  error_code: string | null;
  error_message: string | null;
  review: string | null;
  runner_run_id: string | null;
  pause_requested: number;
  cancellation_requested: number;
  created_at: string;
  started_at: string | null;
  updated_at: string;
  finished_at: string | null;
}

function parseJson(value: string | null): unknown {
  if (value === null || value === '') return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function parseArray(value: string): string[] {
  const parsed = parseJson(value);
  return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
}

function toRecord(row: MissionRow): MissionRecord {
  return {
    id: row.id,
    idempotency_key: row.idempotency_key,
    status: row.status,
    mode: row.mode,
    objective: row.objective,
    outcomes: parseArray(row.outcomes),
    acceptance_criteria: parseArray(row.acceptance_criteria),
    constraints: parseArray(row.constraints),
    domains: parseArray(row.domains),
    model_route: row.model_route,
    execution: (parseJson(row.execution) as Record<string, unknown>) ?? {},
    model_assignments: (parseJson(row.model_assignments) as Record<string, unknown>) ?? {},
    max_parallel: row.max_parallel,
    plan: parseJson(row.plan),
    brief: parseJson(row.brief),
    resolution: parseJson(row.resolution),
    result: parseJson(row.result),
    error:
      row.error_code || row.error_message
        ? { code: row.error_code ?? 'mission_failed', message: row.error_message ?? '' }
        : null,
    review: parseJson(row.review),
    runner_run_id: row.runner_run_id,
    pause_requested: row.pause_requested === 1,
    cancellation_requested: row.cancellation_requested === 1,
    created_at: row.created_at,
    started_at: row.started_at,
    updated_at: row.updated_at,
    finished_at: row.finished_at,
  };
}

export class NeuromeshStore {
  constructor(private readonly db: D1Database) {}

  /**
   * The D1 handle the leases in `mission_execution_lease` share with the
   * mission row — same database, so a fenced write and its lease read see one
   * consistent state.
   */
  get database(): D1Database {
    return this.db;
  }

  /**
   * Availability of the durable Agent Pro budget ledger (`mission_budget_ledger`,
   * migration 0017). A launch refuses to start while it is not `available`.
   */
  budgetLedgerStatus(): Promise<BudgetLedgerStatus> {
    return new MissionStore(this.db).budgetLedgerStatus();
  }

  async findByKey(key: string): Promise<MissionRecord | null> {
    const row = await this.db
      .prepare('SELECT * FROM neuromesh_missions WHERE idempotency_key = ?')
      .bind(key)
      .first<MissionRow>();
    return row ? toRecord(row) : null;
  }

  async create(input: CreateMissionRecord, now: string): Promise<MissionRecord> {
    await this.db
      .prepare(
        `INSERT INTO neuromesh_missions
           (id, idempotency_key, status, mode, objective, outcomes, acceptance_criteria, constraints,
            domains, model_route, execution, model_assignments, max_parallel, created_at, updated_at)
         VALUES (?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        input.id,
        input.idempotency_key,
        input.mode,
        input.objective,
        JSON.stringify(input.outcomes),
        JSON.stringify(input.acceptance_criteria),
        JSON.stringify(input.constraints),
        JSON.stringify(input.domains),
        input.model_route,
        JSON.stringify(input.execution),
        JSON.stringify(input.model_assignments),
        input.max_parallel,
        now,
        now,
      )
      .run();
    const record = await this.get(input.id);
    if (!record) throw new Error(`mission ${input.id} was not persisted`);
    return record;
  }

  async get(id: string): Promise<MissionRecord | null> {
    const row = await this.db.prepare('SELECT * FROM neuromesh_missions WHERE id = ?').bind(id).first<MissionRow>();
    return row ? toRecord(row) : null;
  }

  async list(limit: number): Promise<MissionRecord[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM neuromesh_missions ORDER BY created_at DESC, id DESC LIMIT ?')
      .bind(limit)
      .all<MissionRow>();
    return (results ?? []).map(toRecord);
  }

  /**
   * The stored mode of the host mission a runner run belongs to.
   *
   * Only the two modes whose ledger contract is stated in source are named:
   * Agent Pro (`pro`) spends against the durable ledger, and Agent Lite
   * (`light`) is exempt from it. `chat` is a registered execution mode, but
   * nothing in the source or the tests states whether a chat mission's engine
   * run may resume without its durable spend checkpoints, so it answers
   * `unknown` — the fail-closed answer — rather than passing as Light. `unknown`
   * also covers an absent row and a failed lookup: neither confirms Agent Lite,
   * so no caller may read it as permission to skip the Pro requirement.
   */
  async runnerRunMode(runId: string | null): Promise<'pro' | 'light' | 'unknown'> {
    if (!runId) return 'unknown';
    try {
      const row = await this.db
        .prepare('SELECT mode FROM neuromesh_missions WHERE runner_run_id = ? LIMIT 1')
        .bind(runId)
        .first<{ mode: ExecutionMode }>();
      if (!row) return 'unknown';
      if (row.mode === 'pro') return 'pro';
      if (row.mode === 'light') return 'light';
      return 'unknown';
    } catch {
      return 'unknown';
    }
  }

  /**
   * Claim a queued mission for its runner. Returns false when another runner
   * already holds it, or when a pause or cancellation landed first: the
   * statement matches only `status='queued'` with `cancellation_requested=0`
   * and `pause_requested=0`, so an already-cancelled mission is never claimed
   * and never launched.
   */
  async claim(id: string, now: string, fence?: ExecutionFence): Promise<boolean> {
    const guard = missionRowFence(fence);
    const result = await this.db
      .prepare(
        `UPDATE neuromesh_missions
            SET status = 'running', started_at = COALESCE(started_at, ?), updated_at = ?
          WHERE id = ? AND status = 'queued' AND cancellation_requested = 0 AND pause_requested = 0${
            guard.sql ? ` AND ${guard.sql}` : ''
          }`,
      )
      .bind(now, now, id, ...guard.values)
      .run();
    return Boolean(result.meta && result.meta.changes > 0);
  }

  /**
   * Give a claim back when the launch gate refuses to execute the mission.
   * One guarded statement, so it can never overwrite a transition a caller
   * made while the gate ran: a cancellation becomes `cancelled`, a pause
   * becomes `paused`, and an untouched claim returns to `queued` with the
   * `started_at` the claim itself set removed again (a `started_at` an earlier
   * segment recorded is kept). A row another transition already moved (or
   * settled) does not match and is left alone; a repeated cancel therefore
   * cannot record a second terminal state.
   *
   * Returns the status the row now holds, or `null` when this call no longer
   * owns the claimed `running` row.
   */
  async releaseClaim(
    id: string,
    claimStartedAt: string,
    now: string,
    fence?: ExecutionFence,
  ): Promise<MissionStatus | null> {
    const guard = missionRowFence(fence);
    const row = await this.db
      .prepare(
        `UPDATE neuromesh_missions
            SET status = CASE
                  WHEN cancellation_requested = 1 THEN 'cancelled'
                  WHEN pause_requested = 1 THEN 'paused'
                  ELSE 'queued'
                END,
                started_at = CASE
                  WHEN cancellation_requested = 1 OR pause_requested = 1 THEN started_at
                  WHEN started_at = ? THEN NULL
                  ELSE started_at
                END,
                error_code = CASE WHEN cancellation_requested = 1 THEN 'cancelled' ELSE error_code END,
                error_message = CASE WHEN cancellation_requested = 1 THEN ? ELSE error_message END,
                finished_at = CASE WHEN cancellation_requested = 1 THEN ? ELSE finished_at END,
                updated_at = ?
          WHERE id = ? AND status = 'running'${
            guard.sql ? ` AND ${guard.sql}` : ''
          }
          RETURNING status`,
      )
      .bind(claimStartedAt, 'cancelled by caller', now, now, id, ...guard.values)
      .first<{ status: MissionStatus }>();
    return row?.status ?? null;
  }

  /**
   * Record the engine run that is executing this mission. Written as soon as
   * the run announces its id, so a reload or a process restart still knows
   * which run a parked approval belongs to.
   */
  async attachRun(id: string, runId: string, now: string, fence?: ExecutionFence): Promise<boolean> {
    const guard = missionRowFence(fence);
    const done = await this.db
      .prepare(
        `UPDATE neuromesh_missions SET runner_run_id = ?, updated_at = ?
          WHERE id = ? AND runner_run_id IS NOT ?${guard.sql ? ` AND ${guard.sql}` : ''}`,
      )
      .bind(runId, now, id, runId, ...guard.values)
      .run();
    return Boolean(done.meta && done.meta.changes > 0);
  }

  async setStatus(
    id: string,
    status: MissionStatus,
    patch: StatusPatch = {},
    now = new Date().toISOString(),
    fence?: ExecutionFence,
  ): Promise<boolean> {
    const { assignments, values } = statusAssignments(status, patch, now);
    const guard = missionRowFence(fence);
    values.push(id);
    const done = await this.db
      .prepare(
        `UPDATE neuromesh_missions SET ${assignments.join(', ')} WHERE id = ?${guard.sql ? ` AND ${guard.sql}` : ''}`,
      )
      .bind(...values, ...guard.values)
      .run();
    return Boolean(done.meta && done.meta.changes > 0);
  }

  /**
   * Compare-and-set status transition.
   *
   * The write applies only while the row still matches every guard, so two
   * callers racing for the same transition cannot both win: the loser gets
   * `false` and must not write its event. This is the writer for the
   * transitions whose outcome is a lifecycle fact — pause, resume, cancel,
   * paused settle, terminal settle and approval park — because a plain
   * `setStatus` would overwrite a row another transition already moved (a
   * terminal status in particular).
   *
   * Returns true only when this call made the write.
   */
  async transition(
    id: string,
    status: MissionStatus,
    patch: StatusPatch = {},
    expect: StatusExpectation = {},
    now = new Date().toISOString(),
    fence?: ExecutionFence,
  ): Promise<boolean> {
    const { assignments, values } = statusAssignments(status, patch, now);
    const where = ['id = ?'];
    const whereValues: unknown[] = [id];
    if (expect.status !== undefined) {
      const allowed = typeof expect.status === 'string' ? [expect.status] : [...expect.status];
      where.push(`status IN (${allowed.map(() => '?').join(', ')})`);
      whereValues.push(...allowed);
    }
    if (expect.notTerminal) where.push("status NOT IN ('completed', 'failed', 'cancelled')");
    if (expect.pause_requested !== undefined) {
      where.push('pause_requested = ?');
      whereValues.push(expect.pause_requested ? 1 : 0);
    }
    if (expect.cancellation_requested !== undefined) {
      where.push('cancellation_requested = ?');
      whereValues.push(expect.cancellation_requested ? 1 : 0);
    }
    if (expect.runner_run_id !== undefined) {
      where.push('runner_run_id IS ?');
      whereValues.push(expect.runner_run_id);
    }
    const guard = missionRowFence(fence);
    if (guard.sql) {
      where.push(guard.sql);
      whereValues.push(...guard.values);
    }
    const done = await this.db
      .prepare(`UPDATE neuromesh_missions SET ${assignments.join(', ')} WHERE ${where.join(' AND ')}`)
      .bind(...values, ...whereValues)
      .run();
    const changes = (done as { meta?: { changes?: number } }).meta?.changes;
    return (changes ?? 0) > 0;
  }

  async patchExecution(
    id: string,
    execution: Record<string, unknown>,
    now: string,
    fence?: ExecutionFence,
  ): Promise<boolean> {
    const guard = missionRowFence(fence);
    const done = await this.db
      .prepare(
        `UPDATE neuromesh_missions SET execution = ?, updated_at = ? WHERE id = ?${guard.sql ? ` AND ${guard.sql}` : ''}`,
      )
      .bind(JSON.stringify(execution), now, id, ...guard.values)
      .run();
    return Boolean(done.meta && done.meta.changes > 0);
  }

  /**
   * Atomically decide a parked approval.
   *
   * The write applies only while the mission is still `paused`, so a replayed,
   * duplicated or racing decision cannot apply the same transition twice — the
   * second caller gets `false` and the route answers 409. The grant (execution
   * config) and the status change land in one statement, before any resume.
   */
  async decideApproval(
    id: string,
    status: MissionStatus,
    result: unknown,
    execution: Record<string, unknown> | null,
    now: string,
    finishedAt: string | null,
  ): Promise<boolean> {
    const assignments = ['status = ?', 'updated_at = ?', 'result = ?', 'finished_at = ?'];
    const values: unknown[] = [status, now, JSON.stringify(result), finishedAt];
    if (execution) {
      assignments.push('execution = ?');
      values.push(JSON.stringify(execution));
    }
    values.push(id);
    const done = await this.db
      .prepare(`UPDATE neuromesh_missions SET ${assignments.join(', ')} WHERE id = ? AND status = 'paused'`)
      .bind(...values)
      .run();
    const changes = (done as { meta?: { changes?: number } }).meta?.changes;
    return (changes ?? 0) > 0;
  }

  async requestControl(
    id: string,
    action: 'pause' | 'resume' | 'cancel',
    now: string,
  ): Promise<void> {
    const statement =
      action === 'pause'
        ? "UPDATE neuromesh_missions SET pause_requested = 1, updated_at = ? WHERE id = ? AND status IN ('queued', 'running')"
        : action === 'resume'
          ? "UPDATE neuromesh_missions SET pause_requested = 0, updated_at = ? WHERE id = ? AND status IN ('running', 'paused')"
          : `UPDATE neuromesh_missions SET cancellation_requested = ${action === 'cancel' ? 1 : 0}, updated_at = ? WHERE id = ? AND status NOT IN ('completed', 'cancelled')`;
    await this.db.prepare(statement).bind(now, id).run();
  }

  /**
   * Append one execution event. With a fence the insert applies only while the
   * attempt still owns the mission (the guard sits in the same statement), and
   * a fenced-out attempt gets `null` instead of a fabricated event.
   */
  async appendEvent(
    missionId: string,
    kind: string,
    payload: Record<string, unknown>,
    now: string,
    fence?: ExecutionFence,
  ): Promise<MissionEvent | null> {
    const guard = missionIdFence(missionId, fence);
    const inserted = guard.sql
      ? await this.db
          .prepare(
            `INSERT INTO neuromesh_mission_events (mission_id, seq, kind, payload, created_at)
             SELECT ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM neuromesh_mission_events WHERE mission_id = ?), ?, ?, ?
              WHERE ${guard.sql}
             RETURNING seq`,
          )
          .bind(missionId, missionId, kind, JSON.stringify(payload), now, ...guard.values)
          .first<{ seq: number }>()
      : await this.db
          .prepare(
            `INSERT INTO neuromesh_mission_events (mission_id, seq, kind, payload, created_at)
             VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM neuromesh_mission_events WHERE mission_id = ?), ?, ?, ?)
             RETURNING seq`,
          )
          .bind(missionId, missionId, kind, JSON.stringify(payload), now)
          .first<{ seq: number }>();
    if (fence && !inserted) return null;
    return { mission_id: missionId, seq: inserted?.seq ?? 0, kind, payload, created_at: now };
  }

  async events(missionId: string, after: number, limit: number): Promise<MissionEvent[]> {
    const { results } = await this.db
      .prepare(
        'SELECT mission_id, seq, kind, payload, created_at FROM neuromesh_mission_events WHERE mission_id = ? AND seq > ? ORDER BY seq LIMIT ?',
      )
      .bind(missionId, after, limit)
      .all<{ mission_id: string; seq: number; kind: string; payload: string; created_at: string }>();
    return (results ?? []).map((row) => ({
      mission_id: row.mission_id,
      seq: row.seq,
      kind: row.kind,
      payload: (parseJson(row.payload) as Record<string, unknown>) ?? {},
      created_at: row.created_at,
    }));
  }

  async recordEvidence(
    missionId: string,
    entries: readonly { task_id: string; criterion?: string; status: string; detail?: string }[],
    now: string,
    fence?: ExecutionFence,
  ): Promise<boolean> {
    if (entries.length === 0) return true;
    const guard = missionIdFence(missionId, fence);
    const statements = entries.map((entry) =>
      guard.sql
        ? this.db
            .prepare(
              `INSERT INTO neuromesh_mission_evidence (mission_id, task_id, criterion, status, detail, recorded_at)
               SELECT ?, ?, ?, ?, ?, ?
                WHERE ${guard.sql}
               ON CONFLICT(mission_id, task_id, criterion) DO UPDATE SET
                 status = excluded.status, detail = excluded.detail, recorded_at = excluded.recorded_at`,
            )
            .bind(
              missionId,
              entry.task_id,
              entry.criterion ?? '',
              entry.status,
              entry.detail ?? '',
              now,
              ...guard.values,
            )
        : this.db
            .prepare(
              `INSERT INTO neuromesh_mission_evidence (mission_id, task_id, criterion, status, detail, recorded_at)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(mission_id, task_id, criterion) DO UPDATE SET
                 status = excluded.status, detail = excluded.detail, recorded_at = excluded.recorded_at`,
            )
            .bind(missionId, entry.task_id, entry.criterion ?? '', entry.status, entry.detail ?? '', now),
    );
    const results = await this.db.batch(statements);
    if (!fence) return true;
    const changes = results.reduce((total, result) => total + ((result as { meta?: { changes?: number } }).meta?.changes ?? 0), 0);
    return changes > 0;
  }

  async evidence(missionId: string): Promise<
    { task_id: string; criterion: string; status: string; detail: string; recorded_at: string }[]
  > {
    const { results } = await this.db
      .prepare(
        'SELECT task_id, criterion, status, detail, recorded_at FROM neuromesh_mission_evidence WHERE mission_id = ? ORDER BY task_id, criterion',
      )
      .bind(missionId)
      .all<{ task_id: string; criterion: string; status: string; detail: string; recorded_at: string }>();
    return results ?? [];
  }
}

/**
 * Fence condition for a write to the `neuromesh_missions` row: the statement
 * applies only while `attempt_id` still owns the mission *and* its lease is
 * still valid, so a stale attempt's write matches zero rows instead of
 * overwriting a newer attempt, a pause, a cancel or a terminal settle.
 */
function missionRowFence(fence: ExecutionFence | undefined): { sql: string; values: string[] } {
  if (!fence) return { sql: '', values: [] };
  return {
    sql: `EXISTS (SELECT 1 FROM mission_execution_lease AS execution_lease
                    WHERE execution_lease.mission_id = neuromesh_missions.id
                      AND execution_lease.attempt_id = ?
                      AND execution_lease.expires_at > ?)`,
    values: [fence.attempt_id, fence.now ?? new Date().toISOString()],
  };
}

/** The same fence for a write that does not join the mission row (inserts). */
function missionIdFence(
  missionId: string,
  fence: ExecutionFence | undefined,
): { sql: string; values: string[] } {
  if (!fence) return { sql: '', values: [] };
  return {
    sql: `EXISTS (SELECT 1 FROM mission_execution_lease AS execution_lease
                    WHERE execution_lease.mission_id = ?
                      AND execution_lease.attempt_id = ?
                      AND execution_lease.expires_at > ?)`,
    values: [missionId, fence.attempt_id, fence.now ?? new Date().toISOString()],
  };
}

/** The mutable columns a status write may carry; the caller merges first. */
export interface StatusPatch {
  plan?: unknown;
  brief?: unknown;
  resolution?: unknown;
  result?: unknown;
  review?: unknown;
  error?: MissionError | null;
  runner_run_id?: string | null;
  finished_at?: string | null;
  /** Full replacement of the execution JSON; the caller merges first. */
  execution?: Record<string, unknown>;
}

/** Which row a transition may write to; every field left out is unconstrained. */
export interface StatusExpectation {
  /** The row must currently hold one of these statuses. */
  status?: MissionStatus | readonly MissionStatus[];
  /** The row must not be terminal, whatever status it holds. */
  notTerminal?: boolean;
  pause_requested?: boolean;
  cancellation_requested?: boolean;
  /** The run id the caller observed; `null` matches a row without one. */
  runner_run_id?: string | null;
}

function statusAssignments(
  status: MissionStatus,
  patch: StatusPatch,
  now: string,
): { assignments: string[]; values: unknown[] } {
  const assignments = ['status = ?', 'updated_at = ?'];
  const values: unknown[] = [status, now];
  if (patch.plan !== undefined) {
    assignments.push('plan = ?');
    values.push(JSON.stringify(patch.plan));
  }
  if (patch.brief !== undefined) {
    assignments.push('brief = ?');
    values.push(JSON.stringify(patch.brief));
  }
  if (patch.resolution !== undefined) {
    assignments.push('resolution = ?');
    values.push(JSON.stringify(patch.resolution));
  }
  if (patch.result !== undefined) {
    assignments.push('result = ?');
    values.push(JSON.stringify(patch.result));
  }
  if (patch.review !== undefined) {
    assignments.push('review = ?');
    values.push(JSON.stringify(patch.review));
  }
  if (patch.error !== undefined) {
    assignments.push('error_code = ?', 'error_message = ?');
    values.push(patch.error?.code ?? null, patch.error?.message ?? null);
  }
  if (patch.runner_run_id !== undefined) {
    assignments.push('runner_run_id = ?');
    values.push(patch.runner_run_id);
  }
  if (patch.finished_at !== undefined) {
    assignments.push('finished_at = ?');
    values.push(patch.finished_at);
  }
  if (patch.execution !== undefined) {
    assignments.push('execution = ?');
    values.push(JSON.stringify(patch.execution));
  }
  return { assignments, values };
}

export type { AnalysisLevel };
