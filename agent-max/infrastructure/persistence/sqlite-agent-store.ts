/**
 * Durable AgentStore on SQLite — the swappable replacement for the
 * in-memory reference adapter (Phase 1 contract, unchanged). Every
 * definition version is a row; "current" is the highest version. Shares
 * the database (and transactions) with the Personal Bot store so bot +
 * definition provisioning is atomic.
 */

import { DatabaseSync } from 'node:sqlite'
import type { AgentId, OwnerId } from '../../domain/identifiers.js'
import type { AgentDefinition } from '../../domain/agents/agent-definition.js'
import { assertValidAgentDefinition } from '../../domain/agents/agent-definition.js'

interface AgentRow {
  id: unknown
  owner_id: unknown
  version: unknown
  definition_json: unknown
}

function definitionOf(row: AgentRow): AgentDefinition {
  return JSON.parse(String(row['definition_json'])) as AgentDefinition
}

export class SqliteAgentStore {
  private readonly db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.db = db
  }

  async save(definition: AgentDefinition): Promise<void> {
    assertValidAgentDefinition(definition)
    this.db.prepare(
      `INSERT INTO agent_definitions (id, owner_id, version, definition_json, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id, version) DO UPDATE SET definition_json = excluded.definition_json
       WHERE owner_id = excluded.owner_id`,
    ).run(definition.id, definition.ownerId, definition.version, JSON.stringify(definition), definition.createdAt)
  }

  async get(agentId: AgentId, ownerId: OwnerId): Promise<AgentDefinition | null> {
    const row = this.db.prepare(
      'SELECT * FROM agent_definitions WHERE id = ? AND owner_id = ? ORDER BY version DESC LIMIT 1',
    ).get(agentId, ownerId) as AgentRow | undefined
    return row ? definitionOf(row) : null
  }

  async listVersions(agentId: AgentId, ownerId: OwnerId): Promise<readonly AgentDefinition[]> {
    const rows = this.db.prepare(
      'SELECT * FROM agent_definitions WHERE id = ? AND owner_id = ? ORDER BY version ASC',
    ).all(agentId, ownerId) as unknown as AgentRow[]
    return rows.map(definitionOf)
  }

  async list(ownerId: OwnerId): Promise<readonly AgentDefinition[]> {
    const rows = this.db.prepare(
      `SELECT * FROM agent_definitions
       WHERE owner_id = ? AND version = (SELECT MAX(version) FROM agent_definitions d2 WHERE d2.id = agent_definitions.id)
       ORDER BY created_at ASC`,
    ).all(ownerId) as unknown as AgentRow[]
    return rows.map(definitionOf)
  }
}
