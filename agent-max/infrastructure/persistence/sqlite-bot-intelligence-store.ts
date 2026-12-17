/**
 * Durable BotIntelligenceStore on SQLite (node:sqlite).
 * Schema: migrations/0013_bot_intelligence.sql. Profiles are versioned
 * per (owner_id, bot_id, version); evaluations are unique per
 * (owner_id, bot_id, execution_id, rubric_version) so duplicate recording
 * is idempotent. Every query is owner-scoped.
 */

import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NoraError } from '../../domain/errors.js'
import type { BotId, EvaluationId, OwnerId, ProposalId } from '../../domain/identifiers.js'
import { EvaluationIdOf, ProfileIdOf, ProposalIdOf } from '../../domain/identifiers.js'
import type { BotIntelligenceProfile } from '../../domain/intelligence/bot-intelligence-profile.js'
import type { BotEvaluationRecord, BotImprovementProposal } from '../../domain/intelligence/bot-evaluation.js'
import type {
  BotIntelligenceStore,
  SaveEvaluationResult,
  SaveProfileResult,
} from '../../engine/contracts/bot-intelligence-store.js'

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

export class SqliteBotIntelligenceStore implements BotIntelligenceStore {
  private readonly db: DatabaseSync

  constructor(dbOrPath: DatabaseSync | string) {
    this.db = typeof dbOrPath === 'string' ? new DatabaseSync(dbOrPath) : dbOrPath
  }

  static ensureSchema(db: DatabaseSync, migrationsDir: string): void {
    db.exec(readFileSync(join(migrationsDir, '0013_bot_intelligence.sql'), 'utf8'))
  }

  static open(filePath: string, migrationsDir: string): SqliteBotIntelligenceStore {
    mkdirSync(join(filePath, '..'), { recursive: true })
    const db = new DatabaseSync(filePath)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
    SqliteBotIntelligenceStore.ensureSchema(db, migrationsDir)
    return new SqliteBotIntelligenceStore(db)
  }

  private rowToProfile(row: Record<string, unknown>): BotIntelligenceProfile {
    return {
      ...(JSON.parse(String(row['profile_json'])) as BotIntelligenceProfile),
      profileId: ProfileIdOf.of(String(row['profile_id'])),
      ownerId: String(row['owner_id']) as OwnerId,
      botId: String(row['bot_id']) as BotId,
      version: Number(row['version']),
      createdAt: String(row['created_at']),
      updatedAt: String(row['updated_at']),
    }
  }

  async saveProfileVersion(profile: BotIntelligenceProfile): Promise<SaveProfileResult> {
    return wrap(() => {
      const result = this.db
        .prepare(
          `INSERT OR IGNORE INTO bot_intelligence_profiles
             (profile_id, owner_id, bot_id, version, profile_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          profile.profileId,
          profile.ownerId,
          profile.botId,
          profile.version,
          JSON.stringify(profile),
          profile.createdAt,
          profile.updatedAt,
        )
      const created = Number(result.changes) === 1
      const row = this.db
        .prepare('SELECT * FROM bot_intelligence_profiles WHERE owner_id = ? AND bot_id = ? AND version = ?')
        .get(profile.ownerId, profile.botId, profile.version) as Record<string, unknown> | undefined
      if (row === undefined) throw persistenceError('bot intelligence profile insert did not persist')
      return { profile: this.rowToProfile(row), created }
    })
  }

  async getLatestProfile(ownerId: OwnerId, botId: BotId): Promise<BotIntelligenceProfile | null> {
    return wrap(() => {
      const row = this.db
        .prepare('SELECT * FROM bot_intelligence_profiles WHERE owner_id = ? AND bot_id = ? ORDER BY version DESC LIMIT 1')
        .get(ownerId, botId) as Record<string, unknown> | undefined
      return row === undefined ? null : this.rowToProfile(row)
    })
  }

  async getProfileVersion(ownerId: OwnerId, botId: BotId, version: number): Promise<BotIntelligenceProfile | null> {
    return wrap(() => {
      const row = this.db
        .prepare('SELECT * FROM bot_intelligence_profiles WHERE owner_id = ? AND bot_id = ? AND version = ?')
        .get(ownerId, botId, version) as Record<string, unknown> | undefined
      return row === undefined ? null : this.rowToProfile(row)
    })
  }

  async listProfileVersions(ownerId: OwnerId, botId: BotId): Promise<readonly BotIntelligenceProfile[]> {
    return wrap(() => {
      const rows = this.db
        .prepare('SELECT * FROM bot_intelligence_profiles WHERE owner_id = ? AND bot_id = ? ORDER BY version ASC')
        .all(ownerId, botId) as Record<string, unknown>[]
      return rows.map((row) => this.rowToProfile(row))
    })
  }

  async listLatestProfiles(ownerId: OwnerId): Promise<readonly BotIntelligenceProfile[]> {
    return wrap(() => {
      const rows = this.db
        .prepare(
          `SELECT p.* FROM bot_intelligence_profiles p
           JOIN (
             SELECT bot_id, MAX(version) AS max_version FROM bot_intelligence_profiles
             WHERE owner_id = ? GROUP BY bot_id
           ) latest ON latest.bot_id = p.bot_id AND latest.max_version = p.version
           WHERE p.owner_id = ? ORDER BY p.bot_id`,
        )
        .all(ownerId, ownerId) as Record<string, unknown>[]
      return rows.map((row) => this.rowToProfile(row))
    })
  }

  private rowToEvaluation(row: Record<string, unknown>): BotEvaluationRecord {
    return {
      ...(JSON.parse(String(row['evaluation_json'])) as BotEvaluationRecord),
      evaluationId: EvaluationIdOf.of(String(row['evaluation_id'])),
      ownerId: String(row['owner_id']) as OwnerId,
      botId: String(row['bot_id']) as BotId,
      rubricVersion: Number(row['rubric_version']),
      createdAt: String(row['created_at']),
    }
  }

  async saveEvaluation(record: BotEvaluationRecord): Promise<SaveEvaluationResult> {
    return wrap(() => {
      const result = this.db
        .prepare(
          `INSERT OR IGNORE INTO bot_intelligence_evaluations
             (evaluation_id, owner_id, bot_id, execution_id, rubric_version, evaluation_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.evaluationId,
          record.ownerId,
          record.botId,
          record.executionId,
          record.rubricVersion,
          JSON.stringify(record),
          record.createdAt,
        )
      const created = Number(result.changes) === 1
      const row = this.db
        .prepare(
          `SELECT * FROM bot_intelligence_evaluations
           WHERE owner_id = ? AND bot_id = ? AND execution_id = ? AND rubric_version = ?`,
        )
        .get(record.ownerId, record.botId, record.executionId, record.rubricVersion) as
        | Record<string, unknown>
        | undefined
      if (row === undefined) throw persistenceError('bot evaluation insert did not persist')
      return { evaluation: this.rowToEvaluation(row), created }
    })
  }

  async getEvaluation(evaluationId: EvaluationId, ownerId: OwnerId): Promise<BotEvaluationRecord | null> {
    return wrap(() => {
      const row = this.db
        .prepare('SELECT * FROM bot_intelligence_evaluations WHERE evaluation_id = ? AND owner_id = ?')
        .get(evaluationId, ownerId) as Record<string, unknown> | undefined
      return row === undefined ? null : this.rowToEvaluation(row)
    })
  }

  async findEvaluationByExecution(
    ownerId: OwnerId,
    botId: BotId,
    executionId: string,
  ): Promise<BotEvaluationRecord | null> {
    return wrap(() => {
      const row = this.db
        .prepare(
          'SELECT * FROM bot_intelligence_evaluations WHERE owner_id = ? AND bot_id = ? AND execution_id = ? ORDER BY rubric_version DESC LIMIT 1',
        )
        .get(ownerId, botId, executionId) as Record<string, unknown> | undefined
      return row === undefined ? null : this.rowToEvaluation(row)
    })
  }

  async listEvaluations(
    ownerId: OwnerId,
    filter?: { readonly botId?: BotId; readonly limit?: number },
  ): Promise<readonly BotEvaluationRecord[]> {
    return wrap(() => {
      const limit = Math.max(1, Math.min(filter?.limit ?? 200, 1000))
      const rows = (
        filter?.botId === undefined
          ? this.db
              .prepare('SELECT * FROM bot_intelligence_evaluations WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?')
              .all(ownerId, limit)
          : this.db
              .prepare(
                'SELECT * FROM bot_intelligence_evaluations WHERE owner_id = ? AND bot_id = ? ORDER BY created_at DESC LIMIT ?',
              )
              .all(ownerId, filter.botId, limit)
      ) as Record<string, unknown>[]
      return rows.map((row) => this.rowToEvaluation(row))
    })
  }

  private rowToImprovement(row: Record<string, unknown>): BotImprovementProposal {
    return {
      ...(JSON.parse(String(row['proposal_json'])) as BotImprovementProposal),
      proposalId: ProposalIdOf.of(String(row['proposal_id'])),
      ownerId: String(row['owner_id']) as OwnerId,
      status: String(row['status']) as BotImprovementProposal['status'],
      createdAt: String(row['created_at']),
      updatedAt: String(row['updated_at']),
    }
  }

  async saveImprovementProposal(proposal: BotImprovementProposal): Promise<void> {
    wrap(() => {
      this.db
        .prepare(
          `INSERT INTO bot_intelligence_improvements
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

  async getImprovementProposal(proposalId: ProposalId, ownerId: OwnerId): Promise<BotImprovementProposal | null> {
    return wrap(() => {
      const row = this.db
        .prepare('SELECT * FROM bot_intelligence_improvements WHERE proposal_id = ? AND owner_id = ?')
        .get(proposalId, ownerId) as Record<string, unknown> | undefined
      return row === undefined ? null : this.rowToImprovement(row)
    })
  }

  async updateImprovementProposal(proposal: BotImprovementProposal): Promise<void> {
    wrap(() => {
      const result = this.db
        .prepare(
          `UPDATE bot_intelligence_improvements SET status = ?, proposal_json = ?, updated_at = ?
           WHERE proposal_id = ? AND owner_id = ?`,
        )
        .run(proposal.status, JSON.stringify(proposal), proposal.updatedAt, proposal.proposalId, proposal.ownerId)
      if (Number(result.changes) !== 1) throw persistenceError(`bot improvement proposal "${proposal.proposalId}" not found for owner`)
    })
  }

  async listImprovementProposals(
    ownerId: OwnerId,
    filter?: { readonly botId?: BotId; readonly limit?: number },
  ): Promise<readonly BotImprovementProposal[]> {
    return wrap(() => {
      const limit = Math.max(1, Math.min(filter?.limit ?? 100, 500))
      const rows = (
        filter?.botId === undefined
          ? this.db
              .prepare('SELECT * FROM bot_intelligence_improvements WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?')
              .all(ownerId, limit)
          : this.db
              .prepare(
                'SELECT * FROM bot_intelligence_improvements WHERE owner_id = ? AND bot_id = ? ORDER BY created_at DESC LIMIT ?',
              )
              .all(ownerId, filter.botId, limit)
      ) as Record<string, unknown>[]
      return rows.map((row) => this.rowToImprovement(row))
    })
  }
}
