/**
 * Durable PlanStore + CheckpointStore on SQLite (node:sqlite).
 * Schema: migrations/0004_phase4_intelligence.sql. Every query is
 * owner-scoped; plan identity is unique per (owner, execution).
 */

import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NoraError } from '../../domain/errors.js'
import type { AgentId, ExecutionId, OwnerId, PlanId, TaskId } from '../../domain/identifiers.js'
import { AgentIdOf, ExecutionIdOf, OwnerIdOf, PlanIdOf, TaskIdOf } from '../../domain/identifiers.js'
import type { ExecutionPlan, PlanIntent, PlanStatus } from '../../domain/intelligence/plan.js'
import { validateExecutionPlan } from '../../domain/intelligence/plan.js'
import type { ExecutionCheckpoint } from '../../domain/intelligence/checkpoint.js'
import { validateCheckpoint } from '../../domain/intelligence/checkpoint.js'
import type { CheckpointStore, PlanStore } from '../../engine/contracts/intelligence-stores.js'

export class SqlitePlanStore implements PlanStore, CheckpointStore {
  static ensureSchema(db: DatabaseSync, migrationsDir: string): void {
    db.exec(readFileSync(join(migrationsDir, '0004_phase4_intelligence.sql'), 'utf8'))
  }

  static open(filePath: string, migrationsDir: string): SqlitePlanStore {
    mkdirSync(join(filePath, '..'), { recursive: true })
    const db = new DatabaseSync(filePath)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    SqlitePlanStore.ensureSchema(db, migrationsDir)
    return new SqlitePlanStore(db)
  }

  constructor(private readonly db: DatabaseSync) {}

  private static rowToPlan(row: Record<string, unknown>): ExecutionPlan {
    const plan: ExecutionPlan = {
      id: PlanIdOf.of(String(row['id'])),
      ownerId: OwnerIdOf.of(String(row['owner_id'])),
      executionId: ExecutionIdOf.of(String(row['execution_id'])),
      agentId: AgentIdOf.of(String(row['agent_id'])),
      goal: String(row['goal']),
      intent: String(row['intent']) as PlanIntent,
      status: String(row['status']) as PlanStatus,
      revision: Number(row['revision']),
      steps: JSON.parse(String(row['steps_json'])) as ExecutionPlan['steps'],
      decisions: JSON.parse(String(row['decisions_json'])) as ExecutionPlan['decisions'],
      budget: JSON.parse(String(row['budget_json'])) as ExecutionPlan['budget'],
      usage: JSON.parse(String(row['usage_json'])) as ExecutionPlan['usage'],
      createdAt: String(row['created_at']),
      updatedAt: String(row['updated_at']),
    }
    validateExecutionPlan(plan)
    return plan
  }

  async save(plan: ExecutionPlan): Promise<void> {
    validateExecutionPlan(plan)
    this.db
      .prepare(
        `INSERT INTO execution_plans
           (id, owner_id, execution_id, agent_id, goal, intent, status, revision, steps_json,
            decisions_json, budget_json, usage_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (owner_id, execution_id) DO UPDATE SET
           agent_id = excluded.agent_id,
           goal = excluded.goal,
           intent = excluded.intent,
           status = excluded.status,
           revision = excluded.revision,
           steps_json = excluded.steps_json,
           decisions_json = excluded.decisions_json,
           budget_json = excluded.budget_json,
           usage_json = excluded.usage_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        plan.id,
        plan.ownerId,
        plan.executionId,
        plan.agentId,
        plan.goal,
        plan.intent,
        plan.status,
        plan.revision,
        JSON.stringify(plan.steps),
        JSON.stringify(plan.decisions),
        JSON.stringify(plan.budget),
        JSON.stringify(plan.usage),
        plan.createdAt,
        plan.updatedAt,
      )
  }

  async getByExecution(ownerId: OwnerId, executionId: ExecutionId): Promise<ExecutionPlan | null> {
    const row = this.db
      .prepare('SELECT * FROM execution_plans WHERE owner_id = ? AND execution_id = ?')
      .get(ownerId, executionId) as Record<string, unknown> | undefined
    if (row === undefined) return null
    return SqlitePlanStore.rowToPlan(row)
  }

  async listByOwner(ownerId: OwnerId, limit = 50): Promise<readonly ExecutionPlan[]> {
    const rows = this.db
      .prepare('SELECT * FROM execution_plans WHERE owner_id = ? ORDER BY updated_at DESC LIMIT ?')
      .all(ownerId, limit) as Record<string, unknown>[]
    return rows.map(SqlitePlanStore.rowToPlan)
  }

  async saveCheckpoint(checkpoint: ExecutionCheckpoint): Promise<void> {
    validateCheckpoint(checkpoint)
    this.db
      .prepare(
        `INSERT INTO execution_checkpoints
           (execution_id, owner_id, plan_id, completed_step_ids_json, messages_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (execution_id) DO UPDATE SET
           plan_id = excluded.plan_id,
           completed_step_ids_json = excluded.completed_step_ids_json,
           messages_json = excluded.messages_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        checkpoint.executionId,
        checkpoint.ownerId,
        checkpoint.planId,
        JSON.stringify(checkpoint.completedStepIds),
        JSON.stringify(checkpoint.messages),
        checkpoint.createdAt,
        checkpoint.updatedAt,
      )
  }

  async getCheckpoint(ownerId: OwnerId, executionId: ExecutionId): Promise<ExecutionCheckpoint | null> {
    const row = this.db
      .prepare('SELECT * FROM execution_checkpoints WHERE owner_id = ? AND execution_id = ?')
      .get(ownerId, executionId) as Record<string, unknown> | undefined
    if (row === undefined) return null
    const checkpoint: ExecutionCheckpoint = {
      executionId: ExecutionIdOf.of(String(row['execution_id'])),
      ownerId: OwnerIdOf.of(String(row['owner_id'])),
      planId: PlanIdOf.of(String(row['plan_id'])),
      completedStepIds: (JSON.parse(String(row['completed_step_ids_json'])) as string[]).map((id) => TaskIdOf.of(id)) as TaskId[],
      messages: JSON.parse(String(row['messages_json'])) as ExecutionCheckpoint['messages'],
      createdAt: String(row['created_at']),
      updatedAt: String(row['updated_at']),
    }
    validateCheckpoint(checkpoint)
    return checkpoint
  }

  async listCheckpointsByOwner(ownerId: OwnerId): Promise<readonly ExecutionCheckpoint[]> {
    const rows = this.db
      .prepare('SELECT * FROM execution_checkpoints WHERE owner_id = ? ORDER BY updated_at DESC')
      .all(ownerId) as Record<string, unknown>[]
    return rows.map((row) => ({
      executionId: ExecutionIdOf.of(String(row['execution_id'])),
      ownerId: OwnerIdOf.of(String(row['owner_id'])),
      planId: PlanIdOf.of(String(row['plan_id'])),
      completedStepIds: (JSON.parse(String(row['completed_step_ids_json'])) as string[]).map((id) => TaskIdOf.of(id)) as TaskId[],
      messages: JSON.parse(String(row['messages_json'])) as ExecutionCheckpoint['messages'],
      createdAt: String(row['created_at']),
      updatedAt: String(row['updated_at']),
    }))
  }

  /** Throws a safe not-found error helper used by services. */
  static notFound(kind: string, id: string): NoraError {
    return new NoraError({ category: 'validation', message: `${kind} "${id}" is not available for this owner` })
  }
}
