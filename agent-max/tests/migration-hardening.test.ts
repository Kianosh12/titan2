import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import type { EventEnvelope } from '../domain/events/domain-events.js'
import {
  AgentIdOf,
  BotIdOf,
  EventIdOf,
  ExecutionIdOf,
  ExperienceIdOf,
  OwnerIdOf,
} from '../domain/identifiers.js'
import { toolInvocationKeyOf } from '../domain/tools/tool-invocation.js'
import { composeSqliteBackend, type ComposedSqliteBackend } from '../infrastructure/composition/compose-sqlite-backend.js'

const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url))

function migration(name: string): string {
  return readFileSync(join(MIGRATIONS, name), 'utf8')
}

function openBackend(filePath: string): ComposedSqliteBackend {
  return composeSqliteBackend({ filePath, migrationsDir: MIGRATIONS })
}

describe('Hardening migrations 0007-0010 on real SQLite', () => {
  it('upgrades legacy data idempotently: lineage backfill, experience dedupe and indexes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nora-migration-legacy-'))
    const filePath = join(dir, 'nora.sqlite')
    const owner = OwnerIdOf.create()
    const executionId = ExecutionIdOf.create()
    const botId = BotIdOf.create()
    const agentId = AgentIdOf.create()
    const older = ExperienceIdOf.create()
    const newer = ExperienceIdOf.create()
    try {
      const legacy = new DatabaseSync(filePath)
      legacy.exec(migration('0003_conversations_executions.sql'))
      legacy.exec(migration('0006_persistent_intelligence.sql'))
      legacy
        .prepare(
          `INSERT INTO executions
             (execution_id, owner_id, agent_id, status, input_json, created_at, updated_at)
           VALUES (?, ?, ?, 'completed', ?, ?, ?)`,
        )
        .run(executionId, owner, agentId, JSON.stringify({ message: 'legacy' }), '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:01.000Z')
      const insertExperience = legacy.prepare(
        `INSERT INTO nora_experiences
           (experience_id, owner_id, bot_id, execution_id, task_summary, outcome, lesson, created_at)
         VALUES (?, ?, ?, ?, ?, 'completed', ?, ?)`,
      )
      insertExperience.run(newer, owner, botId, executionId, 'newer', 'lesson-newer', '2026-01-02T00:00:00.000Z')
      insertExperience.run(older, owner, botId, executionId, 'older', 'lesson-older', '2026-01-01T00:00:00.000Z')
      legacy.close()

      let backend = openBackend(filePath)
      try {
        const legacyExecution = await backend.executionStore.get(executionId, owner)
        expect(legacyExecution).not.toBeNull()
        expect(legacyExecution?.lineageRootId).toBe(executionId)
        expect(legacyExecution?.resumeGeneration).toBe(0)

        const lineage = await backend.executionStore.listByLineageRoot?.(owner, executionId)
        expect(lineage?.map((record) => record.executionId)).toEqual([executionId])

        const experience = await backend.intelligenceStore.getExperienceByExecution(owner, executionId)
        expect(experience?.experienceId).toBe(older)
        expect(experience?.lesson).toBe('lesson-older')
        const rows = backend.db
          .prepare('SELECT experience_id FROM nora_experiences WHERE owner_id = ? AND execution_id = ?')
          .all(owner, executionId) as Record<string, unknown>[]
        expect(rows).toHaveLength(1)

        const indexes = new Set(
          (backend.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Record<string, unknown>[])
            .map((row) => String(row['name'])),
        )
        expect(indexes.has('idx_tool_invocations_owner_execution')).toBe(true)
        expect(indexes.has('idx_tool_invocations_owner_root')).toBe(true)
        expect(indexes.has('idx_execution_lineage_owner_parent')).toBe(true)
        expect(indexes.has('idx_execution_lineage_owner_root')).toBe(true)
        expect(indexes.has('idx_nora_experiences_owner_execution')).toBe(true)
        expect(indexes.has('idx_execution_events_owner_occurred')).toBe(true)
      } finally {
        backend.close()
      }

      backend = openBackend(filePath)
      try {
        const legacyExecution = await backend.executionStore.get(executionId, owner)
        expect(legacyExecution?.lineageRootId).toBe(executionId)
        const rows = backend.db
          .prepare('SELECT experience_id FROM nora_experiences WHERE owner_id = ? AND execution_id = ?')
          .all(owner, executionId) as Record<string, unknown>[]
        expect(rows).toHaveLength(1)
      } finally {
        backend.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('prunes expired events on a real SQLite file while protecting audit and active execution rows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nora-migration-retention-'))
    const filePath = join(dir, 'nora.sqlite')
    const owner = OwnerIdOf.create()
    const agentId = AgentIdOf.create()
    const activeExecutionId = ExecutionIdOf.create()
    const oldBase = Date.UTC(2020, 0, 1, 0, 0, 0)
    const event = (
      type: EventEnvelope['type'],
      occurredAt: string,
      executionId?: ReturnType<typeof ExecutionIdOf.create>,
    ): EventEnvelope =>
      ({
        eventId: EventIdOf.create(),
        type,
        occurredAt,
        schemaVersion: 1,
        ownerId: owner,
        ...(executionId !== undefined && { executionId }),
        payload: {},
      }) as EventEnvelope
    try {
      let backend = openBackend(filePath)
      try {
        await backend.executionStore.save({
          executionId: activeExecutionId,
          agentId,
          ownerId: owner,
          status: 'running',
          input: { message: 'active' },
          createdAt: '2020-01-01T00:00:00.000Z',
          updatedAt: '2020-01-01T00:00:00.000Z',
        })
        for (let i = 0; i < 12; i += 1) {
          await backend.eventRecordStore.append(event('tool.invoked', new Date(oldBase + i).toISOString()))
        }
        for (let i = 0; i < 2; i += 1) {
          await backend.eventRecordStore.append(event('execution.failed', new Date(oldBase + 100 + i).toISOString()))
        }
        await backend.eventRecordStore.append(
          event('execution.state_changed', new Date(oldBase + 200).toISOString(), activeExecutionId),
        )
        for (let i = 0; i < 2; i += 1) {
          await backend.eventRecordStore.append(
            event('tool.invoked', new Date(Date.UTC(2025, 11, 31, 23, 0, i)).toISOString()),
          )
        }
        const retention = await backend.eventRetention.applyRetention({
          ownerId: owner,
          policy: { maxAgeMs: 60 * 60 * 1000, batchSize: 5, maxBatches: 10 },
          now: () => '2026-01-01T00:00:00.000Z',
        })
        expect(retention).toMatchObject({
          scanned: 15,
          eligible: 12,
          deleted: 12,
          protectedAudit: 2,
          protectedActiveExecution: 1,
          batches: 3,
        })
        const remaining = backend.db
          .prepare('SELECT COUNT(*) AS count FROM execution_events WHERE owner_id = ?')
          .get(owner) as Record<string, unknown>
        expect(Number(remaining['count'])).toBe(5)
      } finally {
        backend.close()
      }

      backend = openBackend(filePath)
      try {
        const remaining = backend.db
          .prepare('SELECT COUNT(*) AS count FROM execution_events WHERE owner_id = ?')
          .get(owner) as Record<string, unknown>
        expect(Number(remaining['count'])).toBe(5)
      } finally {
        backend.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps a half-finished tool invocation and refuses non-idempotent replay after restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nora-migration-restart-'))
    const filePath = join(dir, 'nora.sqlite')
    const owner = OwnerIdOf.create()
    const executionId = ExecutionIdOf.create()
    const rootId = ExecutionIdOf.create()
    const key = toolInvocationKeyOf({
      lineageRootId: rootId,
      planStepId: 'step-1',
      toolId: 'charge-card',
      argsDigest: 'digest-1',
    })
    try {
      let backend = openBackend(filePath)
      let invocationId: string
      try {
        const claim = await backend.toolInvocationStore.claim({
          ownerId: owner,
          executionId,
          lineageRootId: rootId,
          planStepId: 'step-1',
          toolId: 'charge-card',
          idempotencyKey: key,
          argsDigest: 'digest-1',
          idempotent: false,
          now: '2026-01-01T00:00:00.000Z',
        })
        expect(claim.claimed).toBe(true)
        invocationId = claim.record.invocationId
      } finally {
        backend.close()
      }

      backend = openBackend(filePath)
      try {
        const restarted = await backend.toolInvocationStore.claim({
          ownerId: owner,
          executionId,
          lineageRootId: rootId,
          planStepId: 'step-1',
          toolId: 'charge-card',
          idempotencyKey: key,
          argsDigest: 'digest-1',
          idempotent: false,
          now: '2026-01-01T00:01:00.000Z',
        })
        expect(restarted.claimed).toBe(false)
        expect(restarted.record.invocationId).toBe(invocationId)
        expect(restarted.record.status).toBe('outcome_unknown')

        const otherOwner = OwnerIdOf.create()
        expect(await backend.toolInvocationStore.getByKey(owner, key)).not.toBeNull()
        expect(await backend.toolInvocationStore.getByKey(otherOwner, key)).toBeNull()
      } finally {
        backend.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
