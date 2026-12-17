/**
 * Stage 5 P4 — activation persistence.
 *
 * One repository on the existing D1 database, next to the P3 simulation store
 * and with the same conventions: a guard before every write, a deterministic
 * primary key, and a `migration_not_applied` outcome instead of a raw D1 error
 * when 0015 has not been applied here.
 *
 * The active pointer is the P1 table `neuromesh_organization_active`. An
 * activation never writes it outside `activate()`, and `activate()` moves the
 * pointer, the record and the request in one `batch()`, which D1 runs as a
 * transaction. A competing activation therefore loses the guarded update
 * instead of producing a second active version.
 */
import type {
  ActivationAuthorization,
  ActivationRecord,
  ActivationRequest,
  ActivationStatus,
  ActivationTransition,
  HealthObservation,
  RetainedVersionRef,
  RollbackDecision,
  RollbackRecord,
  RolloutPolicy,
} from '../../../../neuromesh/src/activation/index.js';
import { assertActivationTransition, isActivationStatus } from '../../../../neuromesh/src/activation/index.js';
import type { D1DatabaseLike } from './evolution-store.js';

export type { D1DatabaseLike };

export type ActivationStoreOutcome<T> =
  | { status: 'ok'; value: T }
  | { status: 'duplicate'; value: T }
  | { status: 'migration_not_applied' }
  | { status: 'not_found' }
  | { status: 'conflict'; message: string }
  | { status: 'revision_conflict'; current_revision: number; current_status: ActivationStatus | null };

export interface CandidateVersionRow {
  version_id: string;
  revision: number;
  digest: string;
  teams: string;
  specialty_count: number;
  payload: string;
}

export interface RolloutRoute {
  activation_id: string;
  stage_index: number;
  cohort_percent: number;
  parent_version_id: string;
  candidate_version_id: string;
  status: 'open' | 'paused';
  updated_at: string;
}

export interface RolloutStageRow {
  stage_id: string;
  activation_id: string;
  stage_index: number;
  name: string;
  status: 'open' | 'passed' | 'failed' | 'paused' | 'cancelled';
  cohort_percent: number;
  parent_version_id: string;
  candidate_version_id: string;
  opened_at: string;
  closed_at: string | null;
  decision: string | null;
}

export interface ActivationAssignment {
  assignment_id: string;
  activation_id: string;
  mission_id: string;
  cohort: 'baseline' | 'candidate';
  stage_index: number;
  pinned_version_id: string;
  pinned_revision: number;
  assigned_at: string;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || raw.length === 0) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Rows from one batch result, whatever envelope the engine used. */
function rowsOf(result: unknown): unknown[] {
  if (Array.isArray(result)) return result;
  if (result && typeof result === 'object') {
    const record = result as { results?: unknown; rows?: unknown };
    if (Array.isArray(record.results)) return record.results;
    if (Array.isArray(record.rows)) return record.rows;
  }
  return [];
}

interface RequestRow {
  activation_id: string;
  idempotency_key: string;
  status: string;
  payload: string;
  plan: string;
  activated_revision: number | null;
}

interface RecordRow {
  activation_id: string;
  status: string;
  revision: number;
  payload: string;
}

interface VersionRow {
  version_id: string;
  revision: number | null;
  source: string;
  schema_version: number;
  digest: string;
  teams: string;
  specialty_count: number;
  payload: string;
  activated_at: string;
}

interface PointerRow {
  version_id: string;
  revision: number;
}

export class ActivationStore {
  constructor(
    readonly db: D1DatabaseLike,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  /** Whether migration 0015 has been applied here. Read-only, never creates. */
  async available(): Promise<boolean> {
    try {
      const row = await this.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'neuromesh_activation_requests'")
        .bind()
        .first<{ name: string }>();
      return row !== null;
    } catch {
      return false;
    }
  }

  // -------------------------------------------------------------------------
  // Authorizations
  // -------------------------------------------------------------------------

  /**
   * Record a grant. The same id with different bytes is a conflict, not an
   * update: a grant that already exists cannot be widened.
   */
  async saveAuthorization(authorization: ActivationAuthorization): Promise<ActivationStoreOutcome<ActivationAuthorization>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const payload = JSON.stringify(authorization);
    const inserted = await this.db
      .prepare(`INSERT INTO neuromesh_activation_authorizations
        (authorization_id, proposal_id, proposal_version, candidate_digest, candidate_version_id,
         parent_organization_version, validation_report_id, actor_kind, actor_id, scope,
         granted_at, expires_at, reason, consumed_at, consumed_by, payload)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)
        ON CONFLICT (authorization_id) DO NOTHING`)
      .bind(
        authorization.authorization_id,
        authorization.proposal_id,
        authorization.proposal_version,
        authorization.candidate_digest,
        authorization.candidate_version_id,
        authorization.parent_organization_version,
        authorization.validation_report_id,
        authorization.actor.kind,
        authorization.actor.id,
        authorization.scope,
        authorization.granted_at,
        authorization.expires_at,
        authorization.reason,
        payload,
      )
      .run();
    const changes = (inserted as { meta?: { changes?: number } }).meta?.changes;
    const existing = await this.getAuthorization(authorization.authorization_id);
    if (!existing) return { status: 'conflict', message: 'the authorization could not be stored' };
    if (changes === 0 && JSON.stringify(existing) !== payload) {
      return { status: 'conflict', message: 'the authorization id already covers a different binding' };
    }
    return { status: changes === 0 ? 'duplicate' : 'ok', value: existing };
  }

  async getAuthorization(authorizationId: string): Promise<ActivationAuthorization | null> {
    if (!(await this.available())) return null;
    const row = await this.db
      .prepare('SELECT payload FROM neuromesh_activation_authorizations WHERE authorization_id = ?')
      .bind(authorizationId)
      .first<{ payload: string }>();
    return row ? parseJson<ActivationAuthorization | null>(row.payload, null) : null;
  }

  async isAuthorizationConsumed(authorizationId: string): Promise<boolean> {
    if (!(await this.available())) return false;
    const row = await this.db
      .prepare('SELECT consumed_at FROM neuromesh_activation_authorizations WHERE authorization_id = ?')
      .bind(authorizationId)
      .first<{ consumed_at: string | null }>();
    return row !== null && row.consumed_at !== null;
  }

  /**
   * Single use. The guarded update is the gate: two requests holding the same
   * grant cannot both consume it, and the loser gets `conflict`.
   */
  async consumeAuthorization(authorizationId: string, activationId: string): Promise<ActivationStoreOutcome<string>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const consumed = await this.db
      .prepare(`UPDATE neuromesh_activation_authorizations
          SET consumed_at = ?, consumed_by = ?
        WHERE authorization_id = ? AND consumed_at IS NULL
        RETURNING authorization_id`)
      .bind(this.now(), activationId, authorizationId)
      .first<{ authorization_id: string }>();
    if (!consumed) {
      const existing = await this.getAuthorization(authorizationId);
      if (!existing) return { status: 'not_found' };
      return { status: 'conflict', message: 'the authorization was already consumed by another activation' };
    }
    return { status: 'ok', value: consumed.authorization_id };
  }

  // -------------------------------------------------------------------------
  // Requests and records
  // -------------------------------------------------------------------------

  async createRequest(request: ActivationRequest, record: ActivationRecord): Promise<ActivationStoreOutcome<ActivationRecord>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const plan = JSON.stringify(request.policy);
    const result = await this.db
      .prepare(`INSERT INTO neuromesh_activation_requests
        (activation_id, idempotency_key, proposal_id, proposal_version, candidate_digest, candidate_version_id,
         parent_organization_version, parent_revision, validation_report_id, simulation_run_id, authorization_id,
         requested_by_kind, requested_by_id, requested_at, status, plan, activated_revision, updated_at, payload)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
        ON CONFLICT (activation_id) DO NOTHING`)
      .bind(
        request.activation_id,
        request.idempotency_key,
        request.proposal_id,
        request.proposal_version,
        request.candidate_digest,
        request.candidate_version_id,
        request.parent_organization_version,
        request.parent_revision,
        request.validation_report_id,
        request.simulation_run_id,
        request.authorization_id,
        request.requested_by.kind,
        request.requested_by.id,
        request.requested_at,
        'pending',
        plan,
        request.requested_at,
        JSON.stringify(request),
      )
      .run()
      .catch((error: unknown): never => {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('UNIQUE') && message.includes('idempotency_key')) {
          throw new ActivationIdempotencyCollision(message);
        }
        throw error;
      });
    const changes = (result as { meta?: { changes?: number } }).meta?.changes;
    if (changes === 0) {
      const existing = await this.getRecord(request.activation_id);
      if (existing) return { status: 'duplicate', value: existing };
    }

    const inserted = await this.db
      .prepare(`INSERT INTO neuromesh_activation_records
        (activation_id, status, stage_index, revision, proposal_id, proposal_version, candidate_version_id,
         candidate_revision, candidate_digest, parent_version_id, parent_revision, validation_report_id,
         simulation_run_id, authorization_id, approved_by_kind, approved_by_id, plan_id, plan_digest,
         activated_at, updated_at, payload)
        VALUES (?, 'pending', 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
        ON CONFLICT (activation_id) DO NOTHING`)
      .bind(
        record.activation_id,
        record.proposal_id,
        record.proposal_version,
        record.candidate_version_id,
        record.candidate_revision,
        record.candidate_digest,
        record.parent_version_id,
        record.parent_revision,
        record.validation_report_id,
        record.simulation_run_id,
        record.authorization_id,
        record.approved_by.kind,
        record.approved_by.id,
        record.plan_id,
        record.plan_digest,
        record.updated_at,
        JSON.stringify(record),
      )
      .run();
    void inserted;
    const stored = await this.getRecord(request.activation_id);
    if (!stored) return { status: 'conflict', message: 'the activation request could not be stored' };
    return { status: changes === 0 ? 'duplicate' : 'ok', value: stored };
  }

  async getRequest(activationId: string): Promise<ActivationRequest | null> {
    if (!(await this.available())) return null;
    const row = await this.db
      .prepare('SELECT payload FROM neuromesh_activation_requests WHERE activation_id = ?')
      .bind(activationId)
      .first<{ payload: string }>();
    return row ? parseJson<ActivationRequest | null>(row.payload, null) : null;
  }

  async getRequestByKey(idempotencyKey: string): Promise<ActivationRequest | null> {
    if (!(await this.available())) return null;
    const row = await this.db
      .prepare('SELECT payload FROM neuromesh_activation_requests WHERE idempotency_key = ?')
      .bind(idempotencyKey)
      .first<{ payload: string }>();
    return row ? parseJson<ActivationRequest | null>(row.payload, null) : null;
  }

  async getRecord(activationId: string): Promise<ActivationRecord | null> {
    if (!(await this.available())) return null;
    const row = await this.db
      .prepare('SELECT payload, status, revision FROM neuromesh_activation_records WHERE activation_id = ?')
      .bind(activationId)
      .first<RecordRow>();
    if (!row) return null;
    const record = parseJson<ActivationRecord | null>(row.payload, null);
    if (!record) return null;
    return { ...record, status: (isActivationStatus(row.status) ? row.status : record.status), revision: row.revision };
  }

  /** Status of the durable request row, which is what recovery reads. */
  async requestStatus(activationId: string): Promise<string | null> {
    if (!(await this.available())) return null;
    const row = await this.db
      .prepare('SELECT status FROM neuromesh_activation_requests WHERE activation_id = ?')
      .bind(activationId)
      .first<{ status: string }>();
    return row?.status ?? null;
  }

  async listPendingRequests(): Promise<ActivationRequest[]> {
    if (!(await this.available())) return [];
    const rows = await this.db
      .prepare("SELECT payload FROM neuromesh_activation_requests WHERE status = 'pending' ORDER BY requested_at")
      .bind()
      .all<{ payload: string }>();
    return (rows.results ?? []).map((row) => parseJson<ActivationRequest | null>(row.payload, null)).filter((value): value is ActivationRequest => value !== null);
  }

  async listRecords(limit = 50): Promise<ActivationRecord[]> {
    if (!(await this.available())) return [];
    const rows = await this.db
      .prepare('SELECT payload, status, revision FROM neuromesh_activation_records ORDER BY updated_at DESC LIMIT ?')
      .bind(Math.max(1, Math.min(500, limit)))
      .all<RecordRow>();
    return (rows.results ?? [])
      .map((row) => {
        const record = parseJson<ActivationRecord | null>(row.payload, null);
        return record ? { ...record, status: isActivationStatus(row.status) ? row.status : record.status, revision: row.revision } : null;
      })
      .filter((value): value is ActivationRecord => value !== null);
  }

  async markRequest(activationId: string, status: 'blocked' | 'conflict' | 'cancelled' | 'active', reason: string): Promise<void> {
    if (!(await this.available())) return;
    await this.db
      .prepare(`UPDATE neuromesh_activation_requests SET status = ?, updated_at = ? WHERE activation_id = ? AND status = 'pending'`)
      .bind(status, this.now(), activationId)
      .run();
    void reason;
  }

  // -------------------------------------------------------------------------
  // Activation (the guarded swap)
  // -------------------------------------------------------------------------

  /**
   * The only writer of the active pointer in P4.
   *
   * One batch: the candidate version row, the guarded pointer swap, the record
   * and request status, the opening route and stage, and the first transition.
   * Every dependent statement is conditioned on the pointer actually having
   * moved, so a lost race leaves a `pending` request with a conflict marker and
   * never a second active version.
   */
  async activate(input: {
    candidate: CandidateVersionRow;
    request: ActivationRequest;
    record: ActivationRecord;
    policy: RolloutPolicy;
    approved_at: string;
    transition: ActivationTransition;
  }): Promise<ActivationStoreOutcome<{ revision: number }>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const pointer = await this.pointer();
    if (!pointer) return { status: 'conflict', message: 'the active organization pointer is missing' };
    if (pointer.revision !== input.request.parent_revision) {
      return { status: 'revision_conflict', current_revision: pointer.revision, current_status: null };
    }
    const expectedRevision = input.request.parent_revision;
    const nextRevision = expectedRevision + 1;
    const stage = input.policy.stages[0];
    if (!stage) return { status: 'conflict', message: 'the stored policy has no stages' };
    const updatedRecord: ActivationRecord = {
      ...input.record,
      status: 'active',
      revision: input.record.revision + 1,
      activated_at: input.approved_at,
      updated_at: input.approved_at,
    };

    const results = await this.db.batch([
      this.db
        .prepare(`INSERT INTO neuromesh_organization_versions
          (version_id, revision, source, schema_version, digest, teams, specialty_count, payload, activated_at)
          VALUES (?, ?, 'persisted', 1, ?, ?, ?, ?, ?)
          ON CONFLICT (version_id) DO NOTHING`)
        .bind(input.candidate.version_id, input.candidate.revision, input.candidate.digest, input.candidate.teams, input.candidate.specialty_count, input.candidate.payload, input.approved_at),
      this.db
        .prepare(`UPDATE neuromesh_organization_active
            SET version_id = ?, revision = ?, updated_at = ?
          WHERE id = 1 AND revision = ?
          RETURNING version_id, revision`)
        .bind(input.candidate.version_id, nextRevision, input.approved_at, expectedRevision),
      this.db
        .prepare(`UPDATE neuromesh_activation_requests
            SET status = 'active', activated_revision = ?, updated_at = ?
          WHERE activation_id = ? AND status = 'pending'
            AND EXISTS (SELECT 1 FROM neuromesh_organization_active WHERE id = 1 AND revision = ?)
          RETURNING activation_id`)
        .bind(nextRevision, input.approved_at, input.request.activation_id, nextRevision),
      this.db
        .prepare(`UPDATE neuromesh_activation_records
            SET status = 'active', revision = revision + 1, activated_at = ?, updated_at = ?, payload = ?
          WHERE activation_id = ? AND status = 'pending'
            AND EXISTS (SELECT 1 FROM neuromesh_organization_active WHERE id = 1 AND revision = ?)
          RETURNING activation_id`)
        .bind(input.approved_at, input.approved_at, JSON.stringify(updatedRecord), input.request.activation_id, nextRevision),
      this.db
        .prepare(`INSERT INTO neuromesh_rollout_routes
          (activation_id, stage_index, cohort_percent, parent_version_id, candidate_version_id, status, updated_at)
          SELECT ?, ?, ?, ?, ?, 'open', ?
          WHERE EXISTS (SELECT 1 FROM neuromesh_activation_records WHERE activation_id = ? AND status = 'active')
          ON CONFLICT (activation_id) DO NOTHING`)
        .bind(input.request.activation_id, stage.index, stage.cohort_percent, input.request.parent_organization_version, input.candidate.version_id, input.approved_at, input.request.activation_id),
      this.db
        .prepare(`INSERT INTO neuromesh_rollout_stages
          (stage_id, activation_id, stage_index, name, status, cohort_percent, parent_version_id, candidate_version_id, opened_at, closed_at, decision)
          SELECT ?, ?, ?, ?, 'open', ?, ?, ?, ?, NULL, NULL
          WHERE EXISTS (SELECT 1 FROM neuromesh_activation_records WHERE activation_id = ? AND status = 'active')
          ON CONFLICT (activation_id, stage_index) DO NOTHING`)
        .bind(`stage_${input.request.activation_id}_${stage.index}`, input.request.activation_id, stage.index, stage.name, stage.cohort_percent, input.request.parent_organization_version, input.candidate.version_id, input.approved_at, input.request.activation_id),
      this.db
        .prepare(`INSERT INTO neuromesh_activation_transitions
          (transition_id, activation_id, from_status, to_status, actor_kind, actor_id, at, reason, evidence, idempotency_key)
          SELECT ?, ?, 'pending', 'active', ?, ?, ?, ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM neuromesh_organization_active WHERE id = 1 AND revision = ?)
          ON CONFLICT (transition_id) DO NOTHING`)
        .bind(
          input.transition.transition_id,
          input.request.activation_id,
          input.transition.actor.kind,
          input.transition.actor.id,
          input.transition.at,
          input.transition.reason,
          JSON.stringify(input.transition.evidence),
          input.transition.idempotency_key,
          nextRevision,
        ),
    ]);

    const swapped = rowsOf(results[1]).length > 0;
    if (!swapped) {
      const after = await this.pointer();
      await this.markRequest(input.request.activation_id, 'conflict', 'another activation moved the active pointer first');
      return { status: 'revision_conflict', current_revision: after?.revision ?? 0, current_status: null };
    }
    return { status: 'ok', value: { revision: nextRevision } };
  }

  /**
   * Move a record forward with a revision guard. The status is validated
   * against the activation state machine before the write, so a retried or
   * out-of-order transition loses the guarded update instead of rewriting.
   */
  async transitionRecord(input: {
    activationId: string;
    from: ActivationStatus;
    to: ActivationStatus;
    expectedRevision: number;
    transition: ActivationTransition;
    patch?: Partial<ActivationRecord>;
  }): Promise<ActivationStoreOutcome<ActivationRecord>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    assertActivationTransition(input.from, input.to);
    const current = await this.getRecord(input.activationId);
    if (!current) return { status: 'not_found' };
    const next: ActivationRecord = {
      ...current,
      ...(input.patch ?? {}),
      status: input.to,
      revision: input.expectedRevision + 1,
      updated_at: input.transition.at,
    };
    const moved = await this.db
      .prepare(`UPDATE neuromesh_activation_records
          SET status = ?, revision = ?, stage_index = ?, updated_at = ?, payload = ?
        WHERE activation_id = ? AND status = ? AND revision = ?
        RETURNING activation_id`)
      .bind(next.status, next.revision, next.stage_index, next.updated_at, JSON.stringify(next), input.activationId, input.from, input.expectedRevision)
      .first<{ activation_id: string }>();
    if (!moved) {
      const latest = await this.getRecord(input.activationId);
      return { status: 'revision_conflict', current_revision: latest?.revision ?? 0, current_status: latest?.status ?? null };
    }
    await this.appendTransition(input.transition);
    return { status: 'ok', value: next };
  }

  async appendTransition(transition: ActivationTransition): Promise<'ok' | 'duplicate'> {
    if (!(await this.available())) return 'duplicate';
    const inserted = await this.db
      .prepare(`INSERT INTO neuromesh_activation_transitions
        (transition_id, activation_id, from_status, to_status, actor_kind, actor_id, at, reason, evidence, idempotency_key)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (transition_id) DO NOTHING`)
      .bind(
        transition.transition_id,
        transition.activation_id,
        transition.from_status,
        transition.to_status,
        transition.actor.kind,
        transition.actor.id,
        transition.at,
        transition.reason,
        JSON.stringify(transition.evidence),
        transition.idempotency_key,
      )
      .run();
    return ((inserted as { meta?: { changes?: number } }).meta?.changes ?? 1) === 0 ? 'duplicate' : 'ok';
  }

  // -------------------------------------------------------------------------
  // Rollout
  // -------------------------------------------------------------------------

  async openRoute(): Promise<RolloutRoute | null> {
    if (!(await this.available())) return null;
    const row = await this.db
      .prepare(`SELECT activation_id, stage_index, cohort_percent, parent_version_id, candidate_version_id, status, updated_at
                  FROM neuromesh_rollout_routes WHERE status IN ('open', 'paused') LIMIT 1`)
      .bind()
      .first<RolloutRoute>();
    return row ?? null;
  }

  async currentStage(activationId: string): Promise<RolloutStageRow | null> {
    if (!(await this.available())) return null;
    const row = await this.db
      .prepare(`SELECT stage_id, activation_id, stage_index, name, status, cohort_percent, parent_version_id,
                       candidate_version_id, opened_at, closed_at, decision
                  FROM neuromesh_rollout_stages WHERE activation_id = ? AND status IN ('open', 'paused')
                  ORDER BY stage_index DESC LIMIT 1`)
      .bind(activationId)
      .first<RolloutStageRow>();
    return row ?? null;
  }

  /**
   * Open the next stage and move the route in one batch. The stage row is
   * guarded on the record's revision, so two advances cannot both win.
   */
  async openNextStage(input: {
    activationId: string;
    stageIndex: number;
    name: string;
    cohortPercent: number;
    parentVersionId: string;
    candidateVersionId: string;
    expectedRevision: number;
    at: string;
  }): Promise<ActivationStoreOutcome<{ stageIndex: number }>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const result = await this.db.batch([
      this.db
        .prepare(`UPDATE neuromesh_rollout_stages SET status = 'passed', closed_at = ?, decision = 'advanced'
                  WHERE activation_id = ? AND status = 'open'`)
        .bind(input.at, input.activationId),
      this.db
        .prepare(`UPDATE neuromesh_activation_records SET status = 'rollout_progressing', stage_index = ?, revision = revision + 1, updated_at = ?, payload = json_set(payload, '$.status', 'rollout_progressing', '$.stage_index', ?, '$.revision', revision + 1, '$.updated_at', ?)
                  WHERE activation_id = ? AND revision = ?`)
        .bind(input.stageIndex, input.at, input.stageIndex, input.at, input.activationId, input.expectedRevision),
      this.db
        .prepare(`INSERT INTO neuromesh_rollout_stages
          (stage_id, activation_id, stage_index, name, status, cohort_percent, parent_version_id, candidate_version_id, opened_at, closed_at, decision)
          SELECT ?, ?, ?, ?, 'open', ?, ?, ?, ?, NULL, NULL
          WHERE EXISTS (SELECT 1 FROM neuromesh_activation_records WHERE activation_id = ? AND stage_index = ?)
          ON CONFLICT (activation_id, stage_index) DO NOTHING`)
        .bind(`stage_${input.activationId}_${input.stageIndex}`, input.activationId, input.stageIndex, input.name, input.cohortPercent, input.parentVersionId, input.candidateVersionId, input.at, input.activationId, input.stageIndex),
      this.db
        .prepare(`UPDATE neuromesh_rollout_routes SET stage_index = ?, cohort_percent = ?, updated_at = ?
                  WHERE activation_id = ? AND stage_index = ?`)
        .bind(input.stageIndex, input.cohortPercent, input.at, input.activationId, input.stageIndex - 1),
    ]);
    void result;
    const route = await this.openRoute();
    if (!route || route.activation_id !== input.activationId || route.stage_index !== input.stageIndex) {
      const current = await this.getRecord(input.activationId);
      return { status: 'revision_conflict', current_revision: current?.revision ?? 0, current_status: current?.status ?? null };
    }
    return { status: 'ok', value: { stageIndex: input.stageIndex } };
  }

  async setRoutePaused(activationId: string, paused: boolean): Promise<void> {
    if (!(await this.available())) return;
    await this.db
      .prepare(`UPDATE neuromesh_rollout_routes SET status = ?, updated_at = ? WHERE activation_id = ?`)
      .bind(paused ? 'paused' : 'open', this.now(), activationId)
      .run();
    if (paused) {
      await this.db.prepare(`UPDATE neuromesh_rollout_stages SET status = 'paused' WHERE activation_id = ? AND status = 'open'`).bind(activationId).run();
    } else {
      await this.db.prepare(`UPDATE neuromesh_rollout_stages SET status = 'open' WHERE activation_id = ? AND status = 'paused'`).bind(activationId).run();
    }
  }

  async closeRollout(activationId: string, outcome: 'passed' | 'failed' | 'cancelled', at: string): Promise<void> {
    if (!(await this.available())) return;
    await this.db.batch([
      this.db
        .prepare(`UPDATE neuromesh_rollout_stages SET status = ?, closed_at = ?, decision = ? WHERE activation_id = ? AND status IN ('open', 'paused')`)
        .bind(outcome, at, outcome, activationId),
      this.db.prepare('DELETE FROM neuromesh_rollout_routes WHERE activation_id = ?').bind(activationId),
    ]);
  }

  // -------------------------------------------------------------------------
  // Cohorts, observations, pinned missions
  // -------------------------------------------------------------------------

  /**
   * Assign a mission to a cohort once. A repeated call returns the stored row,
   * so a mission that was pinned to the parent stays pinned to it when the
   * rollout advances underneath it.
   */
  async assignMission(input: ActivationAssignment): Promise<ActivationStoreOutcome<ActivationAssignment>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const inserted = await this.db
      .prepare(`INSERT INTO neuromesh_rollout_assignments
        (assignment_id, activation_id, mission_id, cohort, stage_index, pinned_version_id, pinned_revision, assigned_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (activation_id, mission_id) DO NOTHING`)
      .bind(input.assignment_id, input.activation_id, input.mission_id, input.cohort, input.stage_index, input.pinned_version_id, input.pinned_revision, input.assigned_at)
      .run();
    void inserted;
    const row = await this.db
      .prepare(`SELECT assignment_id, activation_id, mission_id, cohort, stage_index, pinned_version_id, pinned_revision, assigned_at
                  FROM neuromesh_rollout_assignments WHERE activation_id = ? AND mission_id = ?`)
      .bind(input.activation_id, input.mission_id)
      .first<ActivationAssignment>();
    if (!row) return { status: 'conflict', message: 'the assignment could not be stored' };
    return { status: 'ok', value: row };
  }

  async assignmentsForMission(missionId: string): Promise<ActivationAssignment[]> {
    if (!(await this.available())) return [];
    const rows = await this.db
      .prepare(`SELECT assignment_id, activation_id, mission_id, cohort, stage_index, pinned_version_id, pinned_revision, assigned_at
                  FROM neuromesh_rollout_assignments WHERE mission_id = ? ORDER BY assigned_at`)
      .bind(missionId)
      .all<ActivationAssignment>();
    return rows.results ?? [];
  }

  async appendObservation(observation: HealthObservation): Promise<ActivationStoreOutcome<HealthObservation>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const inserted = await this.db
      .prepare(`INSERT INTO neuromesh_rollout_observations
        (observation_id, activation_id, stage_index, mission_id, organization_version_id, cohort, success, verified,
         latency_ms, cost_usd, retries, regression_severity, evidence_integrity, observed_at, payload)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (observation_id) DO NOTHING`)
      .bind(
        observation.observation_id,
        observation.activation_id,
        observation.stage_index,
        observation.mission_id,
        observation.organization_version_id,
        observation.cohort,
        observation.success ? 1 : 0,
        observation.verified ? 1 : 0,
        observation.latency_ms,
        observation.cost_usd ?? null,
        observation.retries ?? 0,
        observation.regression_severity,
        observation.evidence_integrity,
        observation.observed_at,
        JSON.stringify(observation),
      )
      .run();
    const changes = (inserted as { meta?: { changes?: number } }).meta?.changes;
    return { status: changes === 0 ? 'duplicate' : 'ok', value: observation };
  }

  async listObservations(activationId: string): Promise<HealthObservation[]> {
    if (!(await this.available())) return [];
    const rows = await this.db
      .prepare('SELECT payload FROM neuromesh_rollout_observations WHERE activation_id = ? ORDER BY observed_at')
      .bind(activationId)
      .all<{ payload: string }>();
    return (rows.results ?? []).map((row) => parseJson<HealthObservation | null>(row.payload, null)).filter((value): value is HealthObservation => value !== null);
  }

  // -------------------------------------------------------------------------
  // Rollback
  // -------------------------------------------------------------------------

  async saveRollbackDecision(decision: RollbackDecision): Promise<ActivationStoreOutcome<RollbackDecision>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const inserted = await this.db
      .prepare(`INSERT INTO neuromesh_rollback_decisions
        (decision_id, activation_id, target_version_id, target_revision, reason_code, automatic, within_policy_scope,
         actor_kind, actor_id, decided_at, rationale, payload)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (decision_id) DO NOTHING`)
      .bind(
        decision.decision_id,
        decision.activation_id,
        decision.target_version_id,
        decision.target_revision,
        decision.reason_code,
        decision.automatic ? 1 : 0,
        decision.within_policy_scope ? 1 : 0,
        decision.actor.kind,
        decision.actor.id,
        decision.decided_at,
        decision.rationale,
        JSON.stringify(decision),
      )
      .run();
    const changes = (inserted as { meta?: { changes?: number } }).meta?.changes;
    return { status: changes === 0 ? 'duplicate' : 'ok', value: decision };
  }

  /**
   * The guarded rollback: pointer back to the retained target, rollback record,
   * record status and route removal in one batch. A lost race leaves the
   * pointer where it is and the caller sees a revision conflict.
   */
  async applyRollback(input: {
    activationId: string;
    record: ActivationRecord;
    target: RetainedVersionRef;
    decision: RollbackDecision;
    rollback: RollbackRecord;
    expectedRevision: number;
    at: string;
  }): Promise<ActivationStoreOutcome<{ revision: number }>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const pointer = await this.pointer();
    if (!pointer) return { status: 'conflict', message: 'the active organization pointer is missing' };
    // The pointer and the activation record keep separate revision counters: the
    // pointer must still sit on the revision this activation produced.
    if (pointer.revision !== input.record.candidate_revision) {
      return { status: 'revision_conflict', current_revision: pointer.revision, current_status: input.record.status };
    }
    const nextRevision = pointer.revision + 1;
    const rolledBack: ActivationRecord = {
      ...input.record,
      status: 'rolled_back',
      revision: input.record.revision + 1,
      updated_at: input.at,
    };
    const results = await this.db.batch([
      this.db
        .prepare(`UPDATE neuromesh_organization_active SET version_id = ?, revision = ?, updated_at = ?
                  WHERE id = 1 AND revision = ? AND version_id = ?`)
        .bind(input.target.version_id, nextRevision, input.at, pointer.revision, input.record.candidate_version_id),
      this.db
        .prepare(`INSERT INTO neuromesh_rollback_decisions
          (decision_id, activation_id, target_version_id, target_revision, reason_code, automatic, within_policy_scope,
           actor_kind, actor_id, decided_at, rationale, payload)
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE (SELECT revision FROM neuromesh_organization_active WHERE id = 1) = ?
          ON CONFLICT (decision_id) DO NOTHING`)
        .bind(
          input.decision.decision_id,
          input.decision.activation_id,
          input.decision.target_version_id,
          input.decision.target_revision,
          input.decision.reason_code,
          input.decision.automatic ? 1 : 0,
          input.decision.within_policy_scope ? 1 : 0,
          input.decision.actor.kind,
          input.decision.actor.id,
          input.decision.decided_at,
          input.decision.rationale,
          JSON.stringify(input.decision),
          nextRevision,
        ),
      this.db
        .prepare(`INSERT INTO neuromesh_rollback_records
          (rollback_id, activation_id, from_version_id, to_version_id, decision_id, applied_revision, applied_at, idempotency_key, payload)
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE (SELECT revision FROM neuromesh_organization_active WHERE id = 1) = ?
          ON CONFLICT (rollback_id) DO NOTHING`)
        .bind(
          input.rollback.rollback_id,
          input.rollback.activation_id,
          input.rollback.from_version_id,
          input.rollback.to_version_id,
          input.rollback.decision_id,
          nextRevision,
          input.rollback.applied_at,
          input.rollback.idempotency_key,
          JSON.stringify({ ...input.rollback, applied_revision: nextRevision, applied_at: input.at }),
          nextRevision,
        ),
      this.db
        .prepare(`UPDATE neuromesh_activation_records
            SET status = 'rolled_back', revision = revision + 1, updated_at = ?, payload = ?
          WHERE activation_id = ? AND status = 'rollback_pending' AND revision = ?
            AND (SELECT version_id FROM neuromesh_organization_active WHERE id = 1) = ?
          RETURNING activation_id`)
        .bind(input.at, JSON.stringify(rolledBack), input.activationId, input.expectedRevision, input.target.version_id),
      this.db
        .prepare(`UPDATE neuromesh_rollout_stages SET status = 'cancelled', closed_at = ?, decision = 'rolled_back'
                  WHERE activation_id = ? AND status IN ('open', 'paused')`)
        .bind(input.at, input.activationId),
      this.db.prepare('DELETE FROM neuromesh_rollout_routes WHERE activation_id = ?').bind(input.activationId),
    ]);
    const moved = rowsOf(results[3]).length > 0;
    if (!moved) {
      const after = await this.pointer();
      return { status: 'revision_conflict', current_revision: after?.revision ?? 0, current_status: input.record.status };
    }
    return { status: 'ok', value: { revision: nextRevision } };
  }

  async getRollbackRecord(activationId: string): Promise<RollbackRecord | null> {
    if (!(await this.available())) return null;
    const row = await this.db
      .prepare('SELECT payload FROM neuromesh_rollback_records WHERE activation_id = ? ORDER BY applied_at DESC LIMIT 1')
      .bind(activationId)
      .first<{ payload: string }>();
    return row ? parseJson<RollbackRecord | null>(row.payload, null) : null;
  }

  async listRollbackDecisions(activationId: string): Promise<RollbackDecision[]> {
    if (!(await this.available())) return [];
    const rows = await this.db
      .prepare('SELECT payload FROM neuromesh_rollback_decisions WHERE activation_id = ? ORDER BY decided_at')
      .bind(activationId)
      .all<{ payload: string }>();
    return (rows.results ?? []).map((row) => parseJson<RollbackDecision | null>(row.payload, null)).filter((value): value is RollbackDecision => value !== null);
  }

  // -------------------------------------------------------------------------
  // Versions and recovery
  // -------------------------------------------------------------------------

  async pointer(): Promise<PointerRow | null> {
    if (!(await this.available())) return null;
    const row = await this.db
      .prepare('SELECT version_id, revision FROM neuromesh_organization_active WHERE id = 1')
      .bind()
      .first<PointerRow>();
    return row ?? null;
  }

  async versionRow(versionId: string): Promise<VersionRow | null> {
    if (!(await this.available())) return null;
    const row = await this.db
      .prepare('SELECT version_id, revision, source, schema_version, digest, teams, specialty_count, payload, activated_at FROM neuromesh_organization_versions WHERE version_id = ?')
      .bind(versionId)
      .first<VersionRow>();
    return row ?? null;
  }

  async listVersions(limit = 50): Promise<Array<{ version_id: string; revision: number; digest: string; activated_at: string }>> {
    if (!(await this.available())) return [];
    const rows = await this.db
      .prepare('SELECT version_id, revision, digest, activated_at FROM neuromesh_organization_versions ORDER BY revision DESC LIMIT ?')
      .bind(Math.max(1, Math.min(500, limit)))
      .all<{ version_id: string; revision: number; digest: string; activated_at: string }>();
    return rows.results ?? [];
  }

  async appendRecovery(input: { recovery_id: string; activation_id: string; kind: string; outcome: string; payload: string }): Promise<void> {
    if (!(await this.available())) return;
    await this.db
      .prepare(`INSERT INTO neuromesh_activation_recovery (recovery_id, activation_id, kind, outcome, at, payload)
                VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (recovery_id) DO NOTHING`)
      .bind(input.recovery_id, input.activation_id, input.kind, input.outcome, this.now(), input.payload)
      .run();
  }

  async listRecovery(activationId: string): Promise<Array<{ recovery_id: string; kind: string; outcome: string; at: string }>> {
    if (!(await this.available())) return [];
    const rows = await this.db
      .prepare('SELECT recovery_id, kind, outcome, at FROM neuromesh_activation_recovery WHERE activation_id = ? ORDER BY at')
      .bind(activationId)
      .all<{ recovery_id: string; kind: string; outcome: string; at: string }>();
    return rows.results ?? [];
  }

  async listTransitions(activationId: string): Promise<ActivationTransition[]> {
    if (!(await this.available())) return [];
    const rows = await this.db
      .prepare('SELECT transition_id, activation_id, from_status, to_status, actor_kind, actor_id, at, reason, evidence, idempotency_key FROM neuromesh_activation_transitions WHERE activation_id = ? ORDER BY at')
      .bind(activationId)
      .all<{
        transition_id: string;
        activation_id: string;
        from_status: string;
        to_status: string;
        actor_kind: string;
        actor_id: string;
        at: string;
        reason: string;
        evidence: string;
        idempotency_key: string | null;
      }>();
    return (rows.results ?? [])
      .filter((row) => isActivationStatus(row.from_status) && isActivationStatus(row.to_status))
      .map((row) => ({
        transition_id: row.transition_id,
        activation_id: row.activation_id,
        from_status: row.from_status as ActivationStatus,
        to_status: row.to_status as ActivationStatus,
        actor: { kind: row.actor_kind as ActivationTransition['actor']['kind'], id: row.actor_id },
        at: row.at,
        reason: row.reason,
        evidence: parseJson<ActivationTransition['evidence']>(row.evidence, []),
        idempotency_key: row.idempotency_key,
      }));
  }
}

/** A second activation reusing an idempotency key for different bytes. */
export class ActivationIdempotencyCollision extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ActivationIdempotencyCollision';
  }
}
