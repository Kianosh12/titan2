/**
 * Durable Agent Factory store on SQLite (node:sqlite).
 * Schema: migrations/0012_agent_factory.sql. All reads/writes are
 * owner-scoped; unique constraints make execution creation idempotent by
 * (owner_id, idempotency_key) and artifact persistence idempotent by
 * (execution_id, kind, subject_key, version). `claimApplication` is an
 * atomic compare-and-set used to prevent concurrent applies.
 */

import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NoraError } from '../../domain/errors.js'
import type { BotId, FactoryExecutionId, FactoryPlanId, OwnerId, ProposalId } from '../../domain/identifiers.js'
import {
  FactoryArtifactIdOf,
  FactoryExecutionIdOf,
  FactoryPlanIdOf,
  ProposalIdOf,
  BotIdOf,
} from '../../domain/identifiers.js'
import type { FactoryCapabilityAuditRecord } from '../../domain/factory/factory-capability-audit.js'
import type {
  FactoryArtifact,
  FactoryExecution,
  FactoryExecutionStatus,
  FactoryImprovementProposal,
  FactoryPlan,
} from '../../domain/factory/factory.js'
import type { FactoryStore, InsertExecutionResult, SaveArtifactResult, SavePlanResult } from '../../engine/contracts/factory-store.js'

function persistenceError(message: string): NoraError {
  return new NoraError({ category: 'persistence_error', message })
}

function wrap<T>(action: () => T): T {
  try {
    return action()
  } catch (error) {
    if (error instanceof NoraError) throw error
    throw persistenceError(error instanceof Error ? error.message : String(error))
  }
}

export class SqliteFactoryStore implements FactoryStore {
  private readonly db: DatabaseSync

  constructor(dbOrPath: DatabaseSync | string) {
    this.db = typeof dbOrPath === 'string' ? new DatabaseSync(dbOrPath) : dbOrPath
  }

  static ensureSchema(db: DatabaseSync, migrationsDir: string): void {
    db.exec(readFileSync(join(migrationsDir, '0012_agent_factory.sql'), 'utf8'))
    db.exec(readFileSync(join(migrationsDir, '0014_factory_capability_audit.sql'), 'utf8'))
  }

  static open(filePath: string, migrationsDir: string): SqliteFactoryStore {
    mkdirSync(join(filePath, '..'), { recursive: true })
    const db = new DatabaseSync(filePath)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
    SqliteFactoryStore.ensureSchema(db, migrationsDir)
    return new SqliteFactoryStore(db)
  }

  private rowToExecution(row: Record<string, unknown>): FactoryExecution {
    return {
      factoryExecutionId: FactoryExecutionIdOf.of(String(row['execution_id'])),
      ownerId: String(row['owner_id']) as OwnerId,
      idempotencyKey: String(row['idempotency_key']),
      status: String(row['status']) as FactoryExecutionStatus,
      request: JSON.parse(String(row['request_json'])) as FactoryExecution['request'],
      ...(row['plan_id'] !== null && { planId: FactoryPlanIdOf.of(String(row['plan_id'])) }),
      ...(row['error'] !== null && { error: String(row['error']) }),
      createdAt: String(row['created_at']),
      updatedAt: String(row['updated_at']),
    }
  }

  async insertExecution(execution: FactoryExecution): Promise<InsertExecutionResult> {
    return wrap(() => {
      const result = this.db
        .prepare(
          `INSERT OR IGNORE INTO factory_executions
             (execution_id, owner_id, idempotency_key, status, request_json, plan_id, error, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          execution.factoryExecutionId,
          execution.ownerId,
          execution.idempotencyKey,
          execution.status,
          JSON.stringify(execution.request),
          execution.planId ?? null,
          execution.error ?? null,
          execution.createdAt,
          execution.updatedAt,
        )
      const created = Number(result.changes) === 1
      const row = this.db
        .prepare('SELECT * FROM factory_executions WHERE owner_id = ? AND idempotency_key = ?')
        .get(execution.ownerId, execution.idempotencyKey) as Record<string, unknown> | undefined
      if (row === undefined) throw persistenceError('factory execution insert did not persist')
      return { execution: this.rowToExecution(row), created }
    })
  }

  async getExecution(executionId: FactoryExecutionId, ownerId: OwnerId): Promise<FactoryExecution | null> {
    return wrap(() => {
      const row = this.db
        .prepare('SELECT * FROM factory_executions WHERE execution_id = ? AND owner_id = ?')
        .get(executionId, ownerId) as Record<string, unknown> | undefined
      return row === undefined ? null : this.rowToExecution(row)
    })
  }

  async findExecutionByIdempotencyKey(ownerId: OwnerId, idempotencyKey: string): Promise<FactoryExecution | null> {
    return wrap(() => {
      const row = this.db
        .prepare('SELECT * FROM factory_executions WHERE owner_id = ? AND idempotency_key = ?')
        .get(ownerId, idempotencyKey) as Record<string, unknown> | undefined
      return row === undefined ? null : this.rowToExecution(row)
    })
  }

  async listExecutions(ownerId: OwnerId, limit = 50): Promise<readonly FactoryExecution[]> {
    return wrap(() => {
      const rows = this.db
        .prepare('SELECT * FROM factory_executions WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?')
        .all(ownerId, Math.max(1, Math.min(limit, 200))) as Record<string, unknown>[]
      return rows.map((row) => this.rowToExecution(row))
    })
  }

  async updateExecutionStatus(
    executionId: FactoryExecutionId,
    ownerId: OwnerId,
    status: FactoryExecutionStatus,
    patch: { readonly planId?: FactoryPlanId; readonly error?: string; readonly now: string },
  ): Promise<void> {
    wrap(() => {
      const result = this.db
        .prepare(
          `UPDATE factory_executions
             SET status = ?, plan_id = COALESCE(?, plan_id), error = ?, updated_at = ?
           WHERE execution_id = ? AND owner_id = ?`,
        )
        .run(status, patch.planId ?? null, patch.error ?? null, patch.now, executionId, ownerId)
      if (Number(result.changes) !== 1) throw persistenceError(`factory execution "${executionId}" not found for owner`)
    })
  }

  async claimApplication(
    executionId: FactoryExecutionId,
    ownerId: OwnerId,
    now: string,
    staleBefore: string,
  ): Promise<boolean> {
    return wrap(() => {
      const result = this.db
        .prepare(
          `UPDATE factory_executions SET status = 'applying', error = NULL, updated_at = ?
           WHERE execution_id = ? AND owner_id = ?
             AND (status IN ('planned', 'partially_applied', 'failed')
                  OR (status = 'applying' AND updated_at <= ?))`,
        )
        .run(now, executionId, ownerId, staleBefore)
      return Number(result.changes) === 1
    })
  }

  async savePlan(plan: FactoryPlan): Promise<SavePlanResult> {
    return wrap(() => {
      const result = this.db
        .prepare(
          `INSERT OR IGNORE INTO factory_plans
             (plan_id, execution_id, owner_id, version, status, plan_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          plan.planId,
          plan.factoryExecutionId,
          plan.ownerId,
          plan.version,
          plan.status,
          JSON.stringify(plan),
          plan.createdAt,
          plan.updatedAt,
        )
      const created = Number(result.changes) === 1
      const row = this.db
        .prepare('SELECT * FROM factory_plans WHERE execution_id = ? AND owner_id = ? AND version = ?')
        .get(plan.factoryExecutionId, plan.ownerId, plan.version) as Record<string, unknown> | undefined
      if (row === undefined) throw persistenceError('factory plan insert did not persist')
      return { plan: this.rowToPlan(row), created }
    })
  }

  private rowToPlan(row: Record<string, unknown>): FactoryPlan {
    const parsed = JSON.parse(String(row['plan_json'])) as FactoryPlan
    return {
      ...parsed,
      planId: FactoryPlanIdOf.of(String(row['plan_id'])),
      factoryExecutionId: FactoryExecutionIdOf.of(String(row['execution_id'])),
      ownerId: String(row['owner_id']) as OwnerId,
      version: Number(row['version']),
      status: String(row['status']) as FactoryPlan['status'],
      createdAt: String(row['created_at']),
      updatedAt: String(row['updated_at']),
    }
  }

  async getPlan(planId: FactoryPlanId, ownerId: OwnerId): Promise<FactoryPlan | null> {
    return wrap(() => {
      const row = this.db
        .prepare('SELECT * FROM factory_plans WHERE plan_id = ? AND owner_id = ?')
        .get(planId, ownerId) as Record<string, unknown> | undefined
      return row === undefined ? null : this.rowToPlan(row)
    })
  }

  async getLatestPlanForExecution(executionId: FactoryExecutionId, ownerId: OwnerId): Promise<FactoryPlan | null> {
    return wrap(() => {
      const row = this.db
        .prepare('SELECT * FROM factory_plans WHERE execution_id = ? AND owner_id = ? ORDER BY version DESC LIMIT 1')
        .get(executionId, ownerId) as Record<string, unknown> | undefined
      return row === undefined ? null : this.rowToPlan(row)
    })
  }

  async updatePlanStatus(planId: FactoryPlanId, ownerId: OwnerId, status: FactoryPlan['status'], now: string): Promise<void> {
    wrap(() => {
      const result = this.db
        .prepare('UPDATE factory_plans SET status = ?, updated_at = ? WHERE plan_id = ? AND owner_id = ?')
        .run(status, now, planId, ownerId)
      if (Number(result.changes) !== 1) throw persistenceError(`factory plan "${planId}" not found for owner`)
    })
  }

  async saveArtifact(artifact: FactoryArtifact, subjectKey: string): Promise<SaveArtifactResult> {
    return wrap(() => {
      const result = this.db
        .prepare(
          `INSERT OR IGNORE INTO factory_artifacts
             (artifact_id, execution_id, owner_id, kind, subject_key, blueprint_id, personal_bot_id, agent_id, group_id, version, payload_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          artifact.artifactId,
          artifact.factoryExecutionId,
          artifact.ownerId,
          artifact.kind,
          subjectKey,
          artifact.blueprintId ?? null,
          artifact.personalBotId ?? null,
          artifact.agentId ?? null,
          artifact.groupId ?? null,
          artifact.version,
          JSON.stringify(artifact.payload),
          artifact.createdAt,
        )
      const created = Number(result.changes) === 1
      const row = this.db
        .prepare(
          `SELECT * FROM factory_artifacts
           WHERE execution_id = ? AND owner_id = ? AND kind = ? AND subject_key = ? AND version = ?`,
        )
        .get(artifact.factoryExecutionId, artifact.ownerId, artifact.kind, subjectKey, artifact.version) as
        | Record<string, unknown>
        | undefined
      if (row === undefined) throw persistenceError('factory artifact insert did not persist')
      return { artifact: this.rowToArtifact(row), created }
    })
  }

  private rowToArtifact(row: Record<string, unknown>): FactoryArtifact {
    return {
      artifactId: FactoryArtifactIdOf.of(String(row['artifact_id'])),
      factoryExecutionId: FactoryExecutionIdOf.of(String(row['execution_id'])),
      ownerId: String(row['owner_id']) as OwnerId,
      kind: String(row['kind']) as FactoryArtifact['kind'],
      ...(row['blueprint_id'] !== null && { blueprintId: String(row['blueprint_id']) as FactoryArtifact['blueprintId'] & string }),
      ...(row['personal_bot_id'] !== null && { personalBotId: BotIdOf.of(String(row['personal_bot_id'])) }),
      ...(row['agent_id'] !== null && { agentId: String(row['agent_id']) }),
      ...(row['group_id'] !== null && { groupId: String(row['group_id']) }),
      version: Number(row['version']),
      payload: JSON.parse(String(row['payload_json'])) as Readonly<Record<string, unknown>>,
      createdAt: String(row['created_at']),
    }
  }

  async getArtifact(
    executionId: FactoryExecutionId,
    ownerId: OwnerId,
    kind: FactoryArtifact['kind'],
    subjectKey: string,
  ): Promise<FactoryArtifact | null> {
    return wrap(() => {
      const row = this.db
        .prepare(
          `SELECT * FROM factory_artifacts
           WHERE execution_id = ? AND owner_id = ? AND kind = ? AND subject_key = ?
           ORDER BY version DESC LIMIT 1`,
        )
        .get(executionId, ownerId, kind, subjectKey) as Record<string, unknown> | undefined
      return row === undefined ? null : this.rowToArtifact(row)
    })
  }

  async listArtifacts(executionId: FactoryExecutionId, ownerId: OwnerId): Promise<readonly FactoryArtifact[]> {
    return wrap(() => {
      const rows = this.db
        .prepare('SELECT * FROM factory_artifacts WHERE execution_id = ? AND owner_id = ? ORDER BY created_at ASC, artifact_id ASC')
        .all(executionId, ownerId) as Record<string, unknown>[]
      return rows.map((row) => this.rowToArtifact(row))
    })
  }

  private rowToProposal(row: Record<string, unknown>): FactoryImprovementProposal {
    return {
      ...(JSON.parse(String(row['proposal_json'])) as FactoryImprovementProposal),
      proposalId: ProposalIdOf.of(String(row['proposal_id'])),
      ownerId: String(row['owner_id']) as OwnerId,
      status: String(row['status']) as FactoryImprovementProposal['status'],
      createdAt: String(row['created_at']),
      updatedAt: String(row['updated_at']),
    }
  }

  async saveImprovementProposal(proposal: FactoryImprovementProposal): Promise<void> {
    wrap(() => {
      this.db
        .prepare(
          `INSERT INTO factory_improvement_proposals
             (proposal_id, owner_id, bot_id, status, proposal_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          proposal.proposalId,
          proposal.ownerId,
          proposal.botId,
          proposal.status,
          JSON.stringify(proposal),
          proposal.createdAt,
          proposal.updatedAt,
        )
    })
  }

  async getImprovementProposal(proposalId: ProposalId, ownerId: OwnerId): Promise<FactoryImprovementProposal | null> {
    return wrap(() => {
      const row = this.db
        .prepare('SELECT * FROM factory_improvement_proposals WHERE proposal_id = ? AND owner_id = ?')
        .get(proposalId, ownerId) as Record<string, unknown> | undefined
      return row === undefined ? null : this.rowToProposal(row)
    })
  }

  async updateImprovementProposal(proposal: FactoryImprovementProposal): Promise<void> {
    wrap(() => {
      const result = this.db
        .prepare(
          `UPDATE factory_improvement_proposals SET status = ?, proposal_json = ?, updated_at = ?
           WHERE proposal_id = ? AND owner_id = ?`,
        )
        .run(proposal.status, JSON.stringify(proposal), proposal.updatedAt, proposal.proposalId, proposal.ownerId)
      if (Number(result.changes) !== 1) throw persistenceError(`factory proposal "${proposal.proposalId}" not found for owner`)
    })
  }

  private rowToCapabilityAudit(row: Record<string, unknown>): FactoryCapabilityAuditRecord {
    return {
      grantId: String(row['grant_id']),
      executionId: FactoryExecutionIdOf.of(String(row['execution_id'])),
      ownerId: String(row['owner_id']) as OwnerId,
      roleKey: String(row['role_key']),
      capabilityKind: String(row['capability_kind']) as FactoryCapabilityAuditRecord['capabilityKind'],
      capabilityRef: String(row['capability_ref']),
      assigned: Number(row['assigned']) === 1,
      ...(row['permission_granted'] !== null && {
        permissionGranted: Number(row['permission_granted']) === 1,
      }),
      decision: String(row['decision']) as FactoryCapabilityAuditRecord['decision'],
      policyId: String(row['policy_id']),
      policySource: String(row['policy_source']) as FactoryCapabilityAuditRecord['policySource'],
      requestSource: String(row['request_source']) as FactoryCapabilityAuditRecord['requestSource'],
      reason: String(row['reason']),
      createdAt: String(row['created_at']),
    }
  }

  async saveCapabilityAudit(records: readonly FactoryCapabilityAuditRecord[]): Promise<void> {
    if (records.length === 0) return
    wrap(() => {
      const statement = this.db.prepare(
        `INSERT OR IGNORE INTO factory_capability_audit
           (grant_id, execution_id, owner_id, role_key, capability_kind, capability_ref, assigned,
            permission_granted, decision, policy_id, policy_source, request_source, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      this.db.exec('BEGIN IMMEDIATE')
      try {
        for (const record of records) {
          statement.run(
            record.grantId,
            record.executionId,
            record.ownerId,
            record.roleKey,
            record.capabilityKind,
            record.capabilityRef,
            record.assigned ? 1 : 0,
            record.permissionGranted === undefined ? null : record.permissionGranted ? 1 : 0,
            record.decision,
            record.policyId,
            record.policySource,
            record.requestSource,
            record.reason,
            record.createdAt,
          )
        }
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    })
  }

  async listCapabilityAudit(
    executionId: FactoryExecutionId,
    ownerId: OwnerId,
  ): Promise<readonly FactoryCapabilityAuditRecord[]> {
    return wrap(() => {
      const rows = this.db
        .prepare(
          `SELECT * FROM factory_capability_audit
           WHERE execution_id = ? AND owner_id = ?
           ORDER BY role_key ASC, capability_kind ASC, capability_ref ASC`,
        )
        .all(executionId, ownerId) as Record<string, unknown>[]
      return rows.map((row) => this.rowToCapabilityAudit(row))
    })
  }

  async listImprovementProposals(ownerId: OwnerId, botId?: string): Promise<readonly FactoryImprovementProposal[]> {
    return wrap(() => {
      const rows = (
        botId === undefined
          ? this.db
              .prepare('SELECT * FROM factory_improvement_proposals WHERE owner_id = ? ORDER BY created_at DESC')
              .all(ownerId)
          : this.db
              .prepare('SELECT * FROM factory_improvement_proposals WHERE owner_id = ? AND bot_id = ? ORDER BY created_at DESC')
              .all(ownerId, botId)
      ) as Record<string, unknown>[]
      return rows.map((row) => this.rowToProposal(row))
    })
  }
}

export type { BotId }
