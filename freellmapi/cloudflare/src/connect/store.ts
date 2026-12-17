/**
 * Storm Connect — D1 repository (Phase 1).
 *
 * The only store for connections, per-agent grants and the audit log; tables
 * live in d1/migrations/0004_storm_connect.sql. Every read and write is scoped
 * by `owner_id`, so one user's connection id is invisible to another user (a
 * lookup by id alone returns null, not a permission error that would leak the
 * row's existence).
 *
 * Placeholders are plain `?` and bindings are supplied in the order they appear
 * in the SQL: the Worker's D1 and the SQLite-backed test adapter must agree,
 * and only positional order does that (`?1` is clause-order independent in D1
 * but rewritten positionally by SQLite).
 *
 * Nothing here decrypts credentials: the sealed envelope is passed through to
 * the Credential Vault (vault.ts).
 */

import type {
  CapabilitySource,
  CapabilityVerificationStatus,
  ConnectionStatus,
} from './contracts';
import { assertTransition, type FailureKind } from './lifecycle';
import { sealCredentials, openCredentials } from './vault';

export interface ConnectionRow {
  id: string;
  owner_id: string;
  connector_id: string;
  name: string;
  config: string;
  status: ConnectionStatus;
  credential_keys: string;
  credential_encrypted_key: string | null;
  credential_iv: string | null;
  credential_auth_tag: string | null;
  key_version: number;
  expires_at: string | null;
  last_tested_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface GrantRow {
  connection_id: string;
  owner_id: string;
  agent_id: string;
  permission: 'read' | 'write' | 'restricted';
  created_at: string;
}

export type AuditOutcome = 'ok' | 'denied' | 'error';

/** Read model of `connect_health_state` (Phase 3A). */
export interface HealthRow {
  connection_id: string;
  owner_id: string;
  last_checked_at: string | null;
  last_ok_at: string | null;
  failure_kind: FailureKind | null;
  retryable: number;
  consecutive_failures: number;
  expiry_source: string | null;
  updated_at: string;
}

export interface HealthInput {
  ok: boolean;
  failure_kind?: FailureKind | null;
  retryable?: boolean;
  expiry_source?: string | null;
  checked_at?: string | null;
}

/** Read model of `connect_capability_state` (Phase 3A). */
export interface CapabilityStateRow {
  connection_id: string;
  owner_id: string;
  capability_id: string;
  verification_status: CapabilityVerificationStatus;
  source: CapabilitySource;
  detail: string | null;
  updated_at: string;
}

export interface CapabilityStateInput {
  capability_id: string;
  verification_status: CapabilityVerificationStatus;
  source: CapabilitySource;
  detail?: string | null;
}

export interface AuditInput {
  owner_id: string;
  connection_id: string;
  actor_kind: 'user' | 'agent';
  actor_id: string;
  action: string;
  capability?: string;
  outcome: AuditOutcome;
  error_code?: string;
  detail?: Record<string, unknown>;
}

export interface AuditRow extends Omit<AuditInput, 'detail'> {
  id: number;
  detail: string | null;
  created_at: string;
}

export type RequestStatus = 'pending' | 'connected' | 'denied' | 'expired';

export interface ConnectionRequestRow {
  id: string;
  owner_id: string;
  connector_id: string;
  connection_id: string | null;
  agent_id: string;
  run_id: string | null;
  mission_id: string | null;
  task_id: string | null;
  reason: string;
  permissions: string;
  status: RequestStatus;
  requested_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  resume_run_id: string | null;
}

export interface CreateRequestInput {
  id: string;
  owner_id: string;
  connector_id: string;
  agent_id: string;
  run_id?: string | null;
  mission_id?: string | null;
  task_id?: string | null;
  reason: string;
  permissions?: string[];
  resume_run_id?: string | null;
}

export interface CreateConnectionInput {
  id: string;
  owner_id: string;
  connector_id: string;
  name: string;
  config: Record<string, unknown>;
  status: ConnectionStatus;
  credentials?: Record<string, string>;
  expires_at?: string | null;
}

function jsonArray(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export class ConnectionStore {
  constructor(private readonly db: D1Database) {}

  async create(input: CreateConnectionInput, encryptionKey: string | undefined): Promise<ConnectionRow> {
    const sealed = input.credentials && Object.keys(input.credentials).length > 0
      ? await sealCredentials(input.credentials, encryptionKey)
      : null;
    await this.db
      .prepare(
        `INSERT INTO connect_connections
           (id, owner_id, connector_id, name, config, status, credential_keys,
            credential_encrypted_key, credential_iv, credential_auth_tag, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        input.id,
        input.owner_id,
        input.connector_id,
        input.name,
        JSON.stringify(input.config),
        input.status,
        JSON.stringify(sealed?.keys ?? []),
        sealed?.sealed.encrypted_key ?? null,
        sealed?.sealed.iv ?? null,
        sealed?.sealed.auth_tag ?? null,
        input.expires_at ?? null,
      )
      .run();
    const row = await this.get(input.owner_id, input.id);
    if (!row) throw new Error('connection row disappeared immediately after insert');
    return row;
  }

  async get(ownerId: string, id: string): Promise<ConnectionRow | null> {
    const row = await this.db
      .prepare('SELECT * FROM connect_connections WHERE id = ? AND owner_id = ?')
      .bind(id, ownerId)
      .first<ConnectionRow>();
    return row ?? null;
  }

  async list(ownerId: string): Promise<ConnectionRow[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM connect_connections WHERE owner_id = ? ORDER BY created_at DESC, id LIMIT 200')
      .bind(ownerId)
      .all<ConnectionRow>();
    return results ?? [];
  }

  /**
   * The one row a create retry is allowed to land on: same owner, connector and
   * name. Ordered by age so a retry always resolves to the original row.
   */
  async findConnection(ownerId: string, connectorId: string, name: string): Promise<ConnectionRow | null> {
    const row = await this.db
      .prepare(
        'SELECT * FROM connect_connections WHERE owner_id = ? AND connector_id = ? AND name = ? ORDER BY created_at ASC, id LIMIT 1',
      )
      .bind(ownerId, connectorId, name)
      .first<ConnectionRow>();
    return row ?? null;
  }

  async updateStatus(
    ownerId: string,
    id: string,
    status: ConnectionStatus,
    patch: { last_error?: string | null; expires_at?: string | null; tested?: boolean } = {},
  ): Promise<void> {
    // Phase 3A — the lifecycle table is the only gate for persisted status.
    // Reading the row costs one query and keeps `status` a single source of
    // truth instead of duplicating state in the caller.
    const current = await this.get(ownerId, id);
    if (current && current.status !== status) {
      assertTransition(current.status, status);
    }
    await this.db
      .prepare(
        `UPDATE connect_connections
            SET status = ?,
                last_error = ?,
                expires_at = COALESCE(?, expires_at),
                last_tested_at = CASE WHEN ? = 1 THEN datetime('now') ELSE last_tested_at END,
                updated_at = datetime('now')
          WHERE id = ? AND owner_id = ?`,
      )
      .bind(status, patch.last_error ?? null, patch.expires_at ?? null, patch.tested ? 1 : 0, id, ownerId)
      .run();
  }

  /** Phase 3A — records one health observation for a connection (upsert). */
  async recordHealth(ownerId: string, connectionId: string, input: HealthInput): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO connect_health_state
             (connection_id, owner_id, last_checked_at, last_ok_at, failure_kind, retryable, consecutive_failures, expiry_source, updated_at)
         VALUES (?, ?, COALESCE(?, datetime('now')), CASE WHEN ? = 1 THEN COALESCE(?, datetime('now')) ELSE NULL END, ?, ?, 0, ?, datetime('now'))
         ON CONFLICT(connection_id) DO UPDATE SET
             last_checked_at = excluded.last_checked_at,
             last_ok_at = COALESCE(excluded.last_ok_at, connect_health_state.last_ok_at),
             failure_kind = excluded.failure_kind,
             retryable = excluded.retryable,
             consecutive_failures = CASE WHEN excluded.failure_kind IS NULL THEN 0 ELSE connect_health_state.consecutive_failures + 1 END,
             expiry_source = COALESCE(excluded.expiry_source, connect_health_state.expiry_source),
             updated_at = datetime('now')`,
      )
      .bind(
        connectionId,
        ownerId,
        input.checked_at ?? null,
        input.ok ? 1 : 0,
        input.checked_at ?? null,
        input.ok ? null : input.failure_kind ?? 'unknown',
        input.ok ? 0 : input.retryable ? 1 : 0,
        input.expiry_source ?? null,
      )
      .run();
  }

  async getHealth(ownerId: string, connectionId: string): Promise<HealthRow | null> {
    const row = await this.db
      .prepare('SELECT * FROM connect_health_state WHERE connection_id = ? AND owner_id = ?')
      .bind(connectionId, ownerId)
      .first<HealthRow>();
    return row ?? null;
  }

  async listCapabilityStates(ownerId: string, connectionId: string): Promise<CapabilityStateRow[]> {
    const { results } = await this.db
      .prepare(
        'SELECT * FROM connect_capability_state WHERE owner_id = ? AND connection_id = ? ORDER BY capability_id ASC',
      )
      .bind(ownerId, connectionId)
      .all<CapabilityStateRow>();
    return results ?? [];
  }

  /** One evidence row per (connection, capability); re-observation updates it. */
  async upsertCapabilityState(
    ownerId: string,
    connectionId: string,
    state: CapabilityStateInput,
  ): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO connect_capability_state
             (connection_id, owner_id, capability_id, verification_status, source, detail, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(connection_id, capability_id) DO UPDATE SET
             verification_status = excluded.verification_status,
             source = excluded.source,
             detail = excluded.detail,
             updated_at = datetime('now')`,
      )
      .bind(
        connectionId,
        ownerId,
        state.capability_id,
        state.verification_status,
        state.source,
        state.detail ?? null,
      )
      .run();
  }

  /** Re-seals a new credential set (a refresh token or a corrected secret). */
  async replaceCredentials(
    ownerId: string,
    id: string,
    credentials: Record<string, string>,
    encryptionKey: string | undefined,
    expiresAt?: string | null,
  ): Promise<void> {
    const sealed = await sealCredentials(credentials, encryptionKey);
    await this.db
      .prepare(
        `UPDATE connect_connections
            SET credential_keys = ?,
                credential_encrypted_key = ?,
                credential_iv = ?,
                credential_auth_tag = ?,
                expires_at = COALESCE(?, expires_at),
                updated_at = datetime('now')
          WHERE id = ? AND owner_id = ?`,
      )
      .bind(
        JSON.stringify(sealed.keys),
        sealed.sealed.encrypted_key,
        sealed.sealed.iv,
        sealed.sealed.auth_tag,
        expiresAt ?? null,
        id,
        ownerId,
      )
      .run();
  }

  /** Phase 4 — non-secret rename / reconfig of an existing connection. */
  async updateConnection(
    ownerId: string,
    id: string,
    patch: { name?: string; config?: Record<string, unknown> },
  ): Promise<void> {
    await this.db
      .prepare(
        `UPDATE connect_connections
            SET name = COALESCE(?, name),
                config = COALESCE(?, config),
                updated_at = datetime('now')
          WHERE id = ? AND owner_id = ?`,
      )
      .bind(patch.name ?? null, patch.config === undefined ? null : JSON.stringify(patch.config), id, ownerId)
      .run();
  }

  async remove(ownerId: string, id: string): Promise<boolean> {
    const res = await this.db
      .prepare('DELETE FROM connect_connections WHERE id = ? AND owner_id = ?')
      .bind(id, ownerId)
      .run();
    if ((res.meta?.changes ?? 0) === 0) return false;
    await this.db
      .prepare('DELETE FROM connect_grants WHERE connection_id = ? AND owner_id = ?')
      .bind(id, ownerId)
      .run();
    await this.db
      .prepare('DELETE FROM connect_health_state WHERE connection_id = ? AND owner_id = ?')
      .bind(id, ownerId)
      .run();
    await this.db
      .prepare('DELETE FROM connect_capability_state WHERE connection_id = ? AND owner_id = ?')
      .bind(id, ownerId)
      .run();
    return true;
  }

  /** Field names of the sealed credentials — never the values. */
  credentialKeys(row: ConnectionRow): string[] {
    return jsonArray(row.credential_keys);
  }

  /** Decrypts this row's credentials for one connector call. */
  async credentialValues(row: ConnectionRow, encryptionKey: string | undefined): Promise<Record<string, string>> {
    return openCredentials(row, encryptionKey);
  }

  config(row: ConnectionRow): Record<string, unknown> {
    try {
      const parsed = JSON.parse(row.config);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  async setGrant(
    ownerId: string,
    connectionId: string,
    agentId: string,
    permission: GrantRow['permission'],
  ): Promise<GrantRow> {
    await this.db
      .prepare(
        `INSERT INTO connect_grants (connection_id, owner_id, agent_id, permission)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(connection_id, agent_id)
         DO UPDATE SET permission = excluded.permission`,
      )
      .bind(connectionId, ownerId, agentId, permission)
      .run();
    const grant = await this.getGrant(ownerId, connectionId, agentId);
    if (!grant) throw new Error('grant row disappeared immediately after upsert');
    return grant;
  }

  async getGrant(ownerId: string, connectionId: string, agentId: string): Promise<GrantRow | null> {
    const row = await this.db
      .prepare('SELECT * FROM connect_grants WHERE connection_id = ? AND owner_id = ? AND agent_id = ?')
      .bind(connectionId, ownerId, agentId)
      .first<GrantRow>();
    return row ?? null;
  }

  async listGrants(ownerId: string, connectionId: string): Promise<GrantRow[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM connect_grants WHERE connection_id = ? AND owner_id = ? ORDER BY agent_id LIMIT 200')
      .bind(connectionId, ownerId)
      .all<GrantRow>();
    return results ?? [];
  }

  /** Every connection this agent holds any grant on, for one owner. */
  async grantsForAgent(ownerId: string, agentId: string): Promise<GrantRow[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM connect_grants WHERE owner_id = ? AND agent_id = ? ORDER BY connection_id LIMIT 200')
      .bind(ownerId, agentId)
      .all<GrantRow>();
    return results ?? [];
  }

  async revokeGrant(ownerId: string, connectionId: string, agentId: string): Promise<boolean> {
    const res = await this.db
      .prepare('DELETE FROM connect_grants WHERE connection_id = ? AND owner_id = ? AND agent_id = ?')
      .bind(connectionId, ownerId, agentId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  /**
   * The user's auth-method choice for one connection request. It lives in the
   * existing audit ledger under the request id, so it is durable and tied to
   * the real request without a new table (the request row itself is immutable
   * once written). The latest `request.method_selected` row wins.
   */
  async recordRequestMethod(ownerId: string, requestId: string, method: string, actorId: string): Promise<void> {
    await this.appendAudit({
      owner_id: ownerId,
      connection_id: requestId,
      actor_kind: 'user',
      actor_id: actorId,
      action: 'request.method_selected',
      outcome: 'ok',
      detail: { method },
    });
  }

  async requestMethod(ownerId: string, requestId: string): Promise<{ method: string; selected_at: string } | null> {
    const row = await this.db
      .prepare(
        `SELECT detail, created_at FROM connect_audit
          WHERE owner_id = ? AND connection_id = ? AND action = 'request.method_selected'
          ORDER BY id DESC LIMIT 1`,
      )
      .bind(ownerId, requestId)
      .first<{ detail: string | null; created_at: string }>();
    if (!row || !row.detail) return null;
    try {
      const parsed = JSON.parse(row.detail) as { method?: unknown };
      if (typeof parsed.method !== 'string' || parsed.method.length === 0) return null;
      return { method: parsed.method, selected_at: row.created_at };
    } catch {
      return null;
    }
  }

  async appendAudit(entry: AuditInput): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO connect_audit
           (owner_id, connection_id, actor_kind, actor_id, action, capability, outcome, error_code, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        entry.owner_id,
        entry.connection_id,
        entry.actor_kind,
        entry.actor_id,
        entry.action,
        entry.capability ?? null,
        entry.outcome,
        entry.error_code ?? null,
        entry.detail ? JSON.stringify(entry.detail) : null,
      )
      .run();
  }

  async listAudit(ownerId: string, connectionId: string, limit = 100): Promise<AuditRow[]> {
    const bounded = Math.max(1, Math.min(500, Math.trunc(limit)));
    const { results } = await this.db
      .prepare(
        `SELECT * FROM connect_audit
          WHERE owner_id = ? AND connection_id = ?
          ORDER BY id DESC LIMIT ?`,
      )
      .bind(ownerId, connectionId, bounded)
      .all<AuditRow>();
    return results ?? [];
  }

  /**
   * Cross-connection audit query for the Phase 4 Activity & Audit Center.
   * Every filter is optional and AND-ed; pagination is keyset on `id`
   * (`after_id` = the smallest id of the previous page) so new rows never
   * shift a page. All rows stay scoped to the owner.
   */
  async queryAudit(
    ownerId: string,
    query: {
      connectorId?: string;
      agentId?: string;
      outcome?: AuditOutcome;
      action?: string;
      capability?: string;
      since?: string;
      until?: string;
      limit?: number;
      afterId?: number;
    } = {},
  ): Promise<AuditRow[]> {
    const where = ['a.owner_id = ?'];
    const binds: Array<string | number> = [ownerId];
    if (query.connectorId) {
      where.push('c.connector_id = ?');
      binds.push(query.connectorId);
    }
    if (query.agentId) {
      where.push("a.actor_kind = 'agent'");
      where.push('a.actor_id = ?');
      binds.push(query.agentId);
    }
    if (query.outcome) {
      where.push('a.outcome = ?');
      binds.push(query.outcome);
    }
    if (query.action) {
      where.push('a.action = ?');
      binds.push(query.action);
    }
    if (query.capability) {
      where.push('a.capability = ?');
      binds.push(query.capability);
    }
    if (query.since) {
      where.push("a.created_at >= ?");
      binds.push(query.since);
    }
    if (query.until) {
      where.push("a.created_at <= ?");
      binds.push(query.until);
    }
    if (query.afterId != null) {
      where.push('a.id < ?');
      binds.push(query.afterId);
    }
    const bounded = Math.max(1, Math.min(200, Math.trunc(query.limit ?? 50)));
    binds.push(bounded);
    const { results } = await this.db
      .prepare(
        `SELECT a.* FROM connect_audit a
           LEFT JOIN connect_connections c ON c.id = a.connection_id AND c.owner_id = a.owner_id
          WHERE ${where.join(' AND ')}
          ORDER BY a.id DESC LIMIT ?`,
      )
      .bind(...binds)
      .all<AuditRow>();
    return results ?? [];
  }

  /**
   * Re-seals every connection from the old master key to the new one.
   * Runs row by row; a row that cannot be opened with `oldKey` aborts the
   * rotation (returned count stays honest — never a partial silent loss).
   */
  async rotateVaultKey(oldKey: string | undefined, newKey: string | undefined): Promise<number> {
    if (!oldKey || !newKey) throw new Error('both the current and the new ENCRYPTION_KEY are required');
    const { results } = await this.db
      .prepare('SELECT * FROM connect_connections WHERE credential_encrypted_key IS NOT NULL LIMIT 1000')
      .all<ConnectionRow>();
    let rotated = 0;
    for (const row of results ?? []) {
      const plain = await openCredentials(row, oldKey);
      const sealed = await sealCredentials(plain, newKey);
      await this.db
        .prepare(
          `UPDATE connect_connections
              SET credential_encrypted_key = ?,
                  credential_iv = ?,
                  credential_auth_tag = ?,
                  key_version = key_version + 1,
                  updated_at = datetime('now')
            WHERE id = ? AND owner_id = ?`,
        )
        .bind(sealed.sealed.encrypted_key, sealed.sealed.iv, sealed.sealed.auth_tag, row.id, row.owner_id)
        .run();
      rotated++;
    }
    return rotated;
  }

  /**
   * Phase 5 — inline connection requests. One live row per
   * (owner, run, task, connector): a retried attempt finds the request its
   * previous attempt made instead of stacking a second card in the chat.
   */
  async upsertRequest(input: CreateRequestInput): Promise<ConnectionRequestRow> {
    const existing = await this.findLiveRequest(input);
    if (existing) return existing;
    await this.db
      .prepare(
        `INSERT INTO connect_requests
           (id, owner_id, connector_id, agent_id, run_id, mission_id, task_id,
            reason, permissions, status, resume_run_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .bind(
        input.id,
        input.owner_id,
        input.connector_id,
        input.agent_id,
        input.run_id ?? null,
        input.mission_id ?? null,
        input.task_id ?? null,
        input.reason,
        JSON.stringify(input.permissions ?? []),
        input.resume_run_id ?? null,
      )
      .run();
    const row = await this.getRequest(input.owner_id, input.id);
    if (!row) throw new Error('connection request row disappeared immediately after insert');
    return row;
  }

  async findLiveRequest(input: {
    owner_id: string;
    run_id?: string | null;
    task_id?: string | null;
    connector_id: string;
  }): Promise<ConnectionRequestRow | null> {
    if (!input.run_id || !input.task_id) return null;
    const row = await this.db
      .prepare(
        `SELECT * FROM connect_requests
          WHERE owner_id = ? AND run_id = ? AND task_id = ? AND connector_id = ? AND status = 'pending'
          LIMIT 1`,
      )
      .bind(input.owner_id, input.run_id, input.task_id, input.connector_id)
      .first<ConnectionRequestRow>();
    return row ?? null;
  }

  async getRequest(ownerId: string, id: string): Promise<ConnectionRequestRow | null> {
    const row = await this.db
      .prepare('SELECT * FROM connect_requests WHERE id = ? AND owner_id = ?')
      .bind(id, ownerId)
      .first<ConnectionRequestRow>();
    return row ?? null;
  }

  async listRequests(
    ownerId: string,
    filter: { run_id?: string; mission_id?: string; status?: RequestStatus; limit?: number } = {},
  ): Promise<ConnectionRequestRow[]> {
    const where = ['owner_id = ?'];
    const binds: unknown[] = [ownerId];
    if (filter.run_id) {
      where.push('run_id = ?');
      binds.push(filter.run_id);
    }
    if (filter.mission_id) {
      where.push('mission_id = ?');
      binds.push(filter.mission_id);
    }
    if (filter.status) {
      where.push('status = ?');
      binds.push(filter.status);
    }
    const bounded = Math.max(1, Math.min(200, Math.trunc(filter.limit ?? 50)));
    binds.push(bounded);
    const { results } = await this.db
      .prepare(`SELECT * FROM connect_requests WHERE ${where.join(' AND ')} ORDER BY requested_at DESC, id LIMIT ?`)
      .bind(...binds)
      .all<ConnectionRequestRow>();
    return results ?? [];
  }

  async resolveRequest(
    ownerId: string,
    id: string,
    status: Exclude<RequestStatus, 'pending'>,
    patch: { connection_id?: string | null; resolved_by?: string } = {},
  ): Promise<boolean> {
    const res = await this.db
      .prepare(
        `UPDATE connect_requests
            SET status = ?,
                connection_id = COALESCE(?, connection_id),
                resolved_at = datetime('now'),
                resolved_by = ?
          WHERE id = ? AND owner_id = ? AND status = 'pending'`,
      )
      .bind(status, patch.connection_id ?? null, patch.resolved_by ?? null, id, ownerId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  /**
   * Marks every pending request for a connector as connected (one write).
   *
   * Only a connection the provider actually accepted may satisfy a request: a
   * row created with a rejected credential sits at `error` and must leave the
   * card pending, or the agent resumes believing the service is reachable.
   */
  async resolveRequestsForConnector(
    ownerId: string,
    connectorId: string,
    connectionId: string,
    resolvedBy: string,
  ): Promise<number> {
    const res = await this.db
      .prepare(
        `UPDATE connect_requests
            SET status = 'connected',
                connection_id = ?,
                resolved_at = datetime('now'),
                resolved_by = ?
          WHERE owner_id = ? AND connector_id = ? AND status = 'pending'
            AND EXISTS (
              SELECT 1 FROM connect_connections c
               WHERE c.id = ? AND c.owner_id = ? AND c.status = 'connected'
            )`,
      )
      .bind(connectionId, resolvedBy, ownerId, connectorId, connectionId, ownerId)
      .run();
    return res.meta?.changes ?? 0;
  }
}
