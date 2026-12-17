/**
 * Storm Connect — Connection Manager (Phase 1).
 *
 * Owns the connection lifecycle and the only place credentials are decrypted
 * for a connector call:
 *
 *   create → validate (authenticate + testConnection) → refresh → disable →
 *   enable → delete
 *
 * Guarantees:
 *  - every operation is scoped to the caller's owner id (see ConnectionStore);
 *  - a status is only 'connected' after a real successful testConnection;
 *    failures set 'error' with a scrubbed message, never a fake success;
 *  - responses carry credential FIELD NAMES only;
 *  - connector errors are re-thrown as ConnectError with the same scrubbed
 *    message, so a provider that echoes a token cannot leak it.
 */

import type { ConnectionStatus, Connector, ConnectorCapability, ConnectionRef } from './contracts';
import { ConnectError } from './contracts';
import { ConnectorRegistry } from './registry';
import { ConnectionStore, type ConnectionRow } from './store';
import { assertNoSecretsInConfig, scrubSecrets } from './vault';
import { recordAudit } from './audit';
import type { GrantPermission } from './permissions';
import { bindFetch } from './connectors/http';
import {
  classifyFailure,
  deriveOperationalState,
  EMPTY_HEALTH,
  isRetryable,
  proactiveExpiry,
  type ActivePhase,
  type FailureKind,
  type HealthSnapshot,
  type OperationalState,
} from './lifecycle';
import {
  applyExecutionEvidence,
  capabilityView,
  configuredStates,
  matchesOutputSchema,
  type CapabilityState,
  type CapabilityView,
} from './capabilities';

export interface PublicConnection {
  id: string;
  connector_id: string;
  name: string;
  config: Record<string, unknown>;
  status: ConnectionStatus;
  credential_fields: string[];
  capabilities: ConnectorCapability[];
  expires_at: string | null;
  last_tested_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface Actor {
  kind: 'user' | 'agent';
  id: string;
}

export interface CreateConnectionRequest {
  ownerId: string;
  connectorId: string;
  name: string;
  config?: Record<string, unknown>;
  credentials?: Record<string, string>;
  expiresAt?: string | null;
  /** Run authenticate + testConnection immediately (default true). */
  validate?: boolean;
  actor?: Actor;
}

export interface ExecuteOutcome {
  capability: ConnectorCapability;
  data: unknown;
  /** The decrypted field values, for scrubbing anything derived from them. */
  secrets: string[];
}

const MAX_NAME = 80;
const MAX_CONFIG_BYTES = 16_384;
const MAX_ERROR_MESSAGE = 300;

export class ConnectionManager {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly deps: {
      store: ConnectionStore;
      registry: ConnectorRegistry;
      encryptionKey: string | undefined;
      fetchImpl?: typeof fetch;
      /** Bridge module runner for CLI/SDK/browser sources (Phase 4); optional. */
      moduleRunner?: (engine: string, op: string, args: Record<string, unknown>) => Promise<unknown>;
    },
  ) {
    // Stored on the instance, so it must not be the bare global `fetch`:
    // in Workers a detached call throws "Illegal invocation".
    this.fetchImpl = bindFetch(deps.fetchImpl ?? fetch);
  }

  private get store(): ConnectionStore {
    return this.deps.store;
  }

  private get registry(): ConnectorRegistry {
    return this.deps.registry;
  }

  async create(request: CreateConnectionRequest): Promise<PublicConnection> {
    const name = String(request.name ?? '').trim();
    if (name.length === 0 || name.length > MAX_NAME) {
      throw new ConnectError('invalid_request', `'name' is required (1-${MAX_NAME} characters)`, 400);
    }
    const connector = this.registry.require(request.connectorId);
    const config = request.config ?? {};
    if (typeof config !== 'object' || Array.isArray(config)) {
      throw new ConnectError('invalid_request', "'config' must be an object", 400);
    }
    if (JSON.stringify(config).length > MAX_CONFIG_BYTES) {
      throw new ConnectError('invalid_request', "'config' is too large", 400);
    }
    assertNoSecretsInConfig(config as Record<string, unknown>);
    if (request.expiresAt != null && Number.isNaN(Date.parse(String(request.expiresAt)))) {
      throw new ConnectError('invalid_request', "'expires_at' must be an ISO timestamp", 400);
    }

    // A create retry must land on the same row, not a second connection for the
    // same owner + connector + name (a 500 after the insert used to leave three).
    const existing = await this.store.findConnection(request.ownerId, connector.id, name);
    if (existing) {
      return this.reuseExisting(existing, request);
    }

    const row = await this.store.create(
      {
        id: `conn_${crypto.randomUUID()}`,
        owner_id: request.ownerId,
        connector_id: connector.id,
        name,
        config: config as Record<string, unknown>,
        status: 'pending',
        credentials: request.credentials,
        expires_at: request.expiresAt ?? null,
      },
      this.deps.encryptionKey,
    );

    await recordAudit(this.store, {
      ownerId: request.ownerId,
      connectionId: row.id,
      actor: request.actor ?? { kind: 'user', id: request.ownerId },
      action: 'connection.created',
      outcome: 'ok',
      detail: { connector_id: connector.id, credential_fields: this.store.credentialKeys(row) },
    });

    const shouldValidate = request.validate !== false;
    const hasCredentials = this.store.credentialKeys(row).length > 0;
    if (shouldValidate && (hasCredentials || connector.auth === 'none' || connector.auth === 'browser_session')) {
      try {
        return await this.validate(request.ownerId, row.id, request.actor);
      } catch (error) {
        // The row exists and its status is honest; the caller still gets a failure
        // (never a 201 that hides a broken connection) and the id to inspect.
        if (error instanceof ConnectError && error.code === 'connector_error') {
          throw new ConnectError(
            'connector_error',
            `connection '${row.id}' was saved with status 'error': ${error.message}`,
            502,
          );
        }
        throw error;
      }
    }
    return this.toPublic(row);
  }

  /**
   * Retry of an identical create. A live connection is returned untouched; a
   * row left `pending`/`error` by an earlier failed attempt takes the new
   * credentials and is re-validated in place, so the id stays stable and no
   * parallel record is written.
   */
  private async reuseExisting(existing: ConnectionRow, request: CreateConnectionRequest): Promise<PublicConnection> {
    const connector = this.registry.require(existing.connector_id);
    const hasNewCredentials = Object.keys(request.credentials ?? {}).length > 0;
    if (hasNewCredentials) {
      await this.store.replaceCredentials(
        request.ownerId,
        existing.id,
        request.credentials ?? {},
        this.deps.encryptionKey,
        request.expiresAt ?? null,
      );
    }
    const row = (await this.store.get(request.ownerId, existing.id)) ?? existing;

    await recordAudit(this.store, {
      ownerId: request.ownerId,
      connectionId: row.id,
      actor: request.actor ?? { kind: 'user', id: request.ownerId },
      action: 'connection.create_reused',
      outcome: 'ok',
      detail: { connector_id: connector.id, status: row.status, credentials_replaced: hasNewCredentials },
    });

    if (row.status === 'connected') return this.toPublic(row);

    const shouldValidate = request.validate !== false;
    const hasCredentials = this.store.credentialKeys(row).length > 0;
    if (shouldValidate && (hasCredentials || connector.auth === 'none' || connector.auth === 'browser_session')) {
      try {
        return await this.validate(request.ownerId, row.id, request.actor);
      } catch (error) {
        if (error instanceof ConnectError && error.code === 'connector_error') {
          throw new ConnectError(
            'connector_error',
            `connection '${row.id}' was saved with status 'error': ${error.message}`,
            502,
          );
        }
        throw error;
      }
    }
    return this.toPublic(row);
  }

  async list(ownerId: string): Promise<PublicConnection[]> {
    const rows = await this.store.list(ownerId);
    return rows.map((row) => this.toPublic(row));
  }

  async get(ownerId: string, id: string): Promise<PublicConnection | null> {
    const row = await this.store.get(ownerId, id);
    return row ? this.toPublic(row) : null;
  }

  async requireRow(ownerId: string, id: string): Promise<ConnectionRow> {
    const row = await this.store.get(ownerId, id);
    if (!row) throw new ConnectError('not_found', `connection '${id}' was not found`, 404);
    return row;
  }

  /** authenticate + testConnection against the real service; sets the status from the result. */
  async validate(ownerId: string, id: string, actor?: Actor): Promise<PublicConnection> {
    let row = await this.requireRow(ownerId, id);
    const connector = this.registry.require(row.connector_id);
    let credentials = await this.store.credentialValues(row, this.deps.encryptionKey);
    const secrets = Object.values(credentials);
    const who = actor ?? { kind: 'user' as const, id: ownerId };

    try {
      let ctx = this.context(row, credentials);
      if (connector.connect) await connector.connect(ctx);
      const auth = await connector.authenticate(ctx);
      // Credentials an authenticate step establishes (a browser session id, a
      // rotated OAuth token) must reach the one Vault before the test runs;
      // dropping them left browser_session connections unable to ever connect.
      const fresh = Object.entries(auth.credentials ?? {}).filter(([, value]) => typeof value === 'string');
      if (fresh.length > 0) {
        const merged = { ...credentials, ...Object.fromEntries(fresh) };
        await this.store.replaceCredentials(ownerId, id, merged, this.deps.encryptionKey, auth.expires_at ?? null);
        row = (await this.store.get(ownerId, id)) ?? row;
        credentials = await this.store.credentialValues(row, this.deps.encryptionKey);
        secrets.push(...fresh.map(([, value]) => value));
        ctx = this.context(row, credentials);
      }
      // A connector that establishes its session somewhere else (MTProto in the
      // bridge) answers `pending` here. That is a real lifecycle state, not a
      // failure: keep the row pending and skip the test that would mark it error.
      if (auth.status === 'pending') {
        await this.store.updateStatus(ownerId, id, 'pending', {
          last_error: auth.message ?? null,
          expires_at: auth.expires_at ?? null,
          tested: false,
        });
        await this.store.recordHealth(ownerId, id, {
          ok: false,
          failure_kind: 'authentication',
          retryable: true,
          expiry_source: null,
        });
        row = (await this.store.get(ownerId, id)) ?? row;
        return this.toPublic(row);
      }
      const test = await connector.testConnection(ctx);
      const expiresAt = auth.expires_at ?? null;
      const expiry = proactiveExpiry('pending', expiresAt, connector);
      const status: ConnectionStatus = expiry.expired ? 'expired' : test.ok ? 'connected' : 'error';
      const message = expiry.expired
        ? 'provider reports the credential has expired'
        : test.ok
          ? null
          : this.safeMessage(test.message ?? 'connection test failed', secrets);
      await this.store.updateStatus(ownerId, id, status, {
        last_error: message,
        expires_at: expiresAt,
        tested: true,
      });
      const kind: FailureKind | null = expiry.expired ? 'authentication' : test.ok ? null : this.testFailureKind(test);
      await this.store.recordHealth(ownerId, id, {
        ok: status === 'connected',
        failure_kind: kind,
        retryable: kind ? isRetryable(kind) : false,
        expiry_source: expiry.source,
      });
      if (status === 'connected') {
        await this.recordConfiguredCapabilities(ownerId, id, connector, test.details);
      }
      await recordAudit(
        this.store,
        {
          ownerId,
          connectionId: id,
          actor: who,
          action: 'connection.validated',
          outcome: test.ok ? 'ok' : 'error',
          errorCode: test.ok ? undefined : 'test_failed',
          detail: { message: test.message, details: test.details },
        },
        secrets,
      );
      return this.publicById(ownerId, id);
    } catch (error) {
      const message = this.safeMessage(error, secrets);
      const failure = this.failure(error, message);
      await this.store.updateStatus(ownerId, id, 'error', { last_error: message, tested: true });
      await this.recordFailureHealth(ownerId, id, error, message);
      await recordAudit(
        this.store,
        {
          ownerId,
          connectionId: id,
          actor: who,
          action: 'connection.validated',
          outcome: 'error',
          errorCode: failure.code,
          detail: { message },
        },
        secrets,
      );
      throw failure;
    }
  }

  /**
   * Phase 4 — updates the non-secret configuration (and optionally the
   * credentials) of an existing connection. New credentials go through the
   * same seal path as create; any change re-opens validation, so a connection
   * never stays 'connected' on unverified settings.
   */
  async update(
    ownerId: string,
    id: string,
    patch: { name?: string; config?: Record<string, unknown>; credentials?: Record<string, string> },
    actor?: Actor,
  ): Promise<PublicConnection> {
    const row = await this.requireRow(ownerId, id);
    const who = actor ?? { kind: 'user' as const, id: ownerId };

    let name = row.name;
    if (patch.name !== undefined) {
      name = String(patch.name ?? '').trim();
      if (name.length === 0 || name.length > MAX_NAME) {
        throw new ConnectError('invalid_request', `'name' is required (1-${MAX_NAME} characters)`, 400);
      }
    }
    let config = this.store.config(row);
    if (patch.config !== undefined) {
      if (typeof patch.config !== 'object' || patch.config === null || Array.isArray(patch.config)) {
        throw new ConnectError('invalid_request', "'config' must be an object", 400);
      }
      if (JSON.stringify(patch.config).length > MAX_CONFIG_BYTES) {
        throw new ConnectError('invalid_request', "'config' is too large", 400);
      }
      assertNoSecretsInConfig(patch.config as Record<string, unknown>);
      config = patch.config as Record<string, unknown>;
    }
    await this.store.updateConnection(ownerId, id, { name, config });

    if (patch.credentials && Object.keys(patch.credentials).length > 0) {
      await this.store.replaceCredentials(ownerId, id, patch.credentials, this.deps.encryptionKey);
      // New secrets are unproven until a real test: back to pending.
      await this.store.updateStatus(ownerId, id, 'pending', { last_error: null });
    }
    await recordAudit(this.store, {
      ownerId,
      connectionId: id,
      actor: who,
      action: 'connection.updated',
      outcome: 'ok',
      detail: { fields: ['name', 'config', patch.credentials ? 'credentials' : null].filter(Boolean) },
    });
    return this.publicById(ownerId, id);
  }

  /**
   * Phase 4 — one manual health check. Prefers the connector's own getStatus
   * (a cheap live probe) and falls back to the full validate() when the
   * connector has none. A failing probe is reported, never thrown, so the UI
   * can render the real failure state.
   */
  async health(
    ownerId: string,
    id: string,
    actor?: Actor,
  ): Promise<{
    status: ConnectionStatus;
    operational_state: OperationalState;
    health: HealthSnapshot;
    checked_at: string;
    message: string | null;
    connection: PublicConnection;
  }> {
    const row = await this.requireRow(ownerId, id);
    const connector = this.registry.require(row.connector_id);
    const credentials = await this.store.credentialValues(row, this.deps.encryptionKey);
    const secrets = Object.values(credentials);
    const who = actor ?? { kind: 'user' as const, id: ownerId };

    if (typeof connector.getStatus !== 'function') {
      try {
        const validated = await this.validate(ownerId, id, who);
        const snapshot = await this.readHealth(ownerId, id);
        return {
          status: validated.status,
          operational_state: deriveOperationalState(validated.status, snapshot),
          health: snapshot,
          checked_at: new Date().toISOString(),
          message: validated.last_error,
          connection: validated,
        };
      } catch (error) {
        // validate() already recorded the honest 'error' status + audit row.
        const msg = error instanceof Error ? error.message : String(error ?? 'health check failed');
        const connection = await this.publicById(ownerId, id);
        const snapshot = await this.readHealth(ownerId, id);
        return {
          status: 'error',
          operational_state: deriveOperationalState('error', snapshot),
          health: snapshot,
          checked_at: new Date().toISOString(),
          message: msg,
          connection,
        };
      }
    }
    let status: ConnectionStatus;
    let message: string | null = null;
    let failure: FailureKind | null = null;
    try {
      const result = await connector.getStatus(this.context(row, credentials));
      status = result.status;
      message = result.message ?? null;
      if (status !== 'connected') failure = classifyFailure({ message: message ?? '', details: result.details });
    } catch (error) {
      status = 'error';
      message = this.safeMessage(error, secrets);
      failure = classifyFailure({ message, name: error instanceof Error ? error.name : undefined });
    }
    await this.store.updateStatus(ownerId, id, status, {
      last_error: status === 'error' ? this.safeMessage(message ?? 'health check failed', secrets) : null,
      tested: true,
    });
    await this.store.recordHealth(ownerId, id, {
      ok: status === 'connected',
      failure_kind: failure,
      retryable: failure ? isRetryable(failure) : false,
    });
    await recordAudit(
      this.store,
      {
        ownerId,
        connectionId: id,
        actor: who,
        action: 'connection.health_checked',
        outcome: status === 'error' ? 'error' : 'ok',
        errorCode: status === 'error' ? 'health_check_failed' : undefined,
        detail: { status, message },
      },
      secrets,
    );
    const snapshot = await this.readHealth(ownerId, id);
    return {
      status,
      operational_state: deriveOperationalState(status, snapshot),
      health: snapshot,
      checked_at: new Date().toISOString(),
      message,
      connection: await this.publicById(ownerId, id),
    };
  }

  /** Persisted health evidence only — no live call (read model for GET /health). */
  async healthSnapshot(
    ownerId: string,
    id: string,
    phase?: ActivePhase,
  ): Promise<{
    status: ConnectionStatus;
    connection: PublicConnection;
    operational_state: OperationalState;
    health: HealthSnapshot;
  }> {
    const row = await this.requireRow(ownerId, id);
    const snapshot = await this.readHealth(ownerId, id);
    // Persisted status only — a proactive-expiry claim is checked by the
    // manager's live paths, never invented by a read route.
    return {
      status: row.status,
      connection: this.toPublic(row),
      operational_state: deriveOperationalState(row.status, snapshot, phase),
      health: snapshot,
    };
  }

  /** Merged capability registry for one connection: declaration + observed evidence. */
  async capabilityStates(
    ownerId: string,
    id: string,
  ): Promise<{ connection_id: string; connector_id: string; capabilities: CapabilityView[] }> {
    const row = await this.requireRow(ownerId, id);
    const connector = this.registry.require(row.connector_id);
    const stored = await this.store.listCapabilityStates(ownerId, id);
    const byId = new Map<string, CapabilityState>(
      stored.map((state) => [
        state.capability_id,
        {
          capability_id: state.capability_id,
          verification_status: state.verification_status,
          source: state.source,
          detail: state.detail,
          updated_at: state.updated_at,
        },
      ]),
    );
    return {
      connection_id: row.id,
      connector_id: row.connector_id,
      capabilities: connector
        .getCapabilities()
        .map((capability) => capabilityView(capability, row.connector_id, row.id, byId.get(capability.id) ?? null)),
    };
  }

  /**
   * Keeps a connector's own error code (invalid_request, forbidden, …) so the
   * caller sees what actually went wrong, and folds anything else into
   * connector_error. The message is always already scrubbed.
   */
  private failure(error: unknown, message: string): ConnectError {
    return error instanceof ConnectError
      ? new ConnectError(error.code, message, error.status)
      : new ConnectError('connector_error', message, 502);
  }

  /** Refreshes stored credentials through the connector (OAuth token refresh, session renewal). */
  async refresh(ownerId: string, id: string, actor?: Actor): Promise<PublicConnection> {
    const row = await this.requireRow(ownerId, id);
    const connector = this.registry.require(row.connector_id);
    if (typeof connector.refresh !== 'function') {
      throw new ConnectError('refresh_not_supported', `connector '${connector.id}' does not support refresh`, 400);
    }
    const credentials = await this.store.credentialValues(row, this.deps.encryptionKey);
    const secrets = Object.values(credentials);
    try {
      const result = await connector.refresh(this.context(row, credentials));
      if (result.credentials && Object.keys(result.credentials).length > 0) {
        await this.store.replaceCredentials(ownerId, id, result.credentials, this.deps.encryptionKey, result.expires_at ?? null);
      }
      await recordAudit(this.store, {
        ownerId,
        connectionId: id,
        actor: actor ?? { kind: 'user', id: ownerId },
        action: 'connection.refreshed',
        outcome: result.status === 'error' ? 'error' : 'ok',
        detail: { status: result.status, message: result.message },
      });
      if (result.status === 'connected') {
        // A refresh may only claim validity; 'connected' is still earned by the
        // real authenticate + testConnection in validate(), never from this flag.
        return await this.validate(ownerId, id, actor);
      }
      await this.store.updateStatus(ownerId, id, result.status, {
        last_error: result.status === 'error' ? this.safeMessage(result.message ?? 'refresh failed', secrets) : null,
        expires_at: result.expires_at ?? null,
      });
      return this.publicById(ownerId, id);
    } catch (error) {
      const message = this.safeMessage(error, secrets);
      const failure = this.failure(error, message);
      await this.store.updateStatus(ownerId, id, 'error', { last_error: message });
      await recordAudit(
        this.store,
        {
          ownerId,
          connectionId: id,
          actor: actor ?? { kind: 'user', id: ownerId },
          action: 'connection.refreshed',
          outcome: 'error',
          errorCode: failure.code,
          detail: { message },
        },
        secrets,
      );
      throw failure;
    }
  }

  async disable(ownerId: string, id: string, actor?: Actor): Promise<PublicConnection> {
    await this.requireRow(ownerId, id);
    await this.store.updateStatus(ownerId, id, 'disabled', { last_error: null });
    await recordAudit(this.store, {
      ownerId,
      connectionId: id,
      actor: actor ?? { kind: 'user', id: ownerId },
      action: 'connection.disabled',
      outcome: 'ok',
    });
    return this.publicById(ownerId, id);
  }

  async enable(ownerId: string, id: string, actor?: Actor): Promise<PublicConnection> {
    await this.requireRow(ownerId, id);
    await this.store.updateStatus(ownerId, id, 'pending', { last_error: null });
    await recordAudit(this.store, {
      ownerId,
      connectionId: id,
      actor: actor ?? { kind: 'user', id: ownerId },
      action: 'connection.enabled',
      outcome: 'ok',
    });
    // Re-validating is what makes 'enabled' mean something after credentials expired.
    return this.validate(ownerId, id, actor).catch(() => this.publicById(ownerId, id));
  }

  async remove(ownerId: string, id: string, actor?: Actor): Promise<boolean> {
    const row = await this.store.get(ownerId, id);
    if (!row) return false;
    const connector = this.registry.get(row.connector_id);
    if (connector?.disconnect) {
      try {
        await connector.disconnect(this.context(row, await this.store.credentialValues(row, this.deps.encryptionKey)));
      } catch {
        // A best-effort disconnect must not keep a revoked credential alive in D1.
      }
    }
    const deleted = await this.store.remove(ownerId, id);
    if (deleted) {
      await recordAudit(this.store, {
        ownerId,
        connectionId: id,
        actor: actor ?? { kind: 'user', id: ownerId },
        action: 'connection.deleted',
        outcome: 'ok',
      });
    }
    return deleted;
  }

  /** Resolves one capability of the connection's connector (unknown id → ConnectError). */
  capabilityOf(connectorId: string, capabilityId: string): ConnectorCapability {
    return this.registry.capabilityOf(connectorId, capabilityId);
  }

  /** Resolves a capability and runs it with decrypted credentials (permission already checked by the gateway). */
  async executeCapability(
    ownerId: string,
    id: string,
    capabilityId: string,
    args: Record<string, unknown>,
  ): Promise<ExecuteOutcome> {
    const row = await this.requireRow(ownerId, id);
    const capability = this.registry.capabilityOf(row.connector_id, capabilityId);
    // A bootstrap capability (session.login_start …) is how a pending connection
    // becomes connected, so it must be runnable before the status flips — the
    // same rule the executor applies when it promotes the connection afterwards.
    const bootstrapOnPending = capability.bootstrap === true && row.status === 'pending';
    if (row.status !== 'connected' && !bootstrapOnPending) {
      throw new ConnectError(
        'connection_not_ready',
        `connection '${id}' is '${row.status}'; validate or enable it before executing capabilities`,
        409,
      );
    }
    const connector = this.registry.require(row.connector_id);
    const credentials = await this.store.credentialValues(row, this.deps.encryptionKey);
    const secrets = Object.values(credentials);
    try {
      const data = await connector.execute(capabilityId, args, this.context(row, credentials));
      const scrubbed = scrubSecrets(data, secrets);
      const schemaMatched =
        capability.output_schema !== undefined && matchesOutputSchema(scrubbed, capability.output_schema);
      const previous = await this.storedCapability(ownerId, id, capability.id);
      const evidence = applyExecutionEvidence(previous, {
        ok: true,
        schemaMatched,
        detail: schemaMatched ? 'output matched the declared schema' : null,
      });
      await this.store.upsertCapabilityState(ownerId, id, {
        capability_id: capability.id,
        verification_status: evidence.verification_status,
        source: evidence.source,
        detail: evidence.detail,
      });
      return { capability, data: scrubbed, secrets };
    } catch (error) {
      const message = this.safeMessage(error, secrets);
      const status = error instanceof ConnectError ? error.status : undefined;
      const code = error instanceof ConnectError ? error.code : undefined;
      const kind = classifyFailure({
        code,
        message,
        name: error instanceof Error ? error.name : undefined,
      });
      const previous = await this.storedCapability(ownerId, id, capability.id);
      const evidence = applyExecutionEvidence(previous, {
        ok: false,
        failureKind: kind,
        unavailable: status === 404,
        detail: message,
      });
      await this.store.upsertCapabilityState(ownerId, id, {
        capability_id: capability.id,
        verification_status: evidence.verification_status,
        source: evidence.source,
        detail: evidence.detail,
      });
      await this.store.recordHealth(ownerId, id, {
        ok: false,
        failure_kind: kind,
        retryable: isRetryable(kind),
      });
      throw this.failure(error, message);
    }
  }

  /** Reference-only view for agents: what they may ask for, with no secrets and no config. */
  async refsForAgent(ownerId: string, agentId: string): Promise<Array<ConnectionRef & { permission: GrantPermission }>> {
    const grants = await this.store.grantsForAgent(ownerId, agentId);
    const refs: Array<ConnectionRef & { permission: GrantPermission }> = [];
    for (const grant of grants) {
      const row = await this.store.get(ownerId, grant.connection_id);
      if (!row || row.status === 'disabled') continue;
      const connector = this.registry.get(row.connector_id);
      if (!connector) continue;
      const capabilities = connector
        .getCapabilities()
        .filter((capability) => this.capabilityVisible(capability, grant.permission));
      refs.push({
        connection_id: row.id,
        connector_id: row.connector_id,
        name: row.name,
        status: row.status,
        capabilities,
        permission: grant.permission,
      });
    }
    return refs;
  }

  capabilityVisible(capability: ConnectorCapability, grant: GrantPermission): boolean {
    if (capability.access === 'restricted') return grant === 'restricted';
    if (capability.access === 'write') return grant === 'write' || grant === 'restricted';
    return true;
  }

  private publicById(ownerId: string, id: string): Promise<PublicConnection> {
    return this.requireRow(ownerId, id).then((row) => this.toPublic(row));
  }

  private toPublic(row: ConnectionRow): PublicConnection {
    const connector = this.registry.get(row.connector_id);
    const config = scrubSecrets(this.store.config(row));
    return {
      id: row.id,
      connector_id: row.connector_id,
      name: row.name,
      config,
      status: row.status,
      credential_fields: this.store.credentialKeys(row),
      capabilities: connector ? connector.getCapabilities() : [],
      expires_at: row.expires_at,
      last_tested_at: row.last_tested_at,
      last_error: row.last_error,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  /** Whether browser/CLI executions can run here (a bridge module runner is wired). */
  hasModuleRunner(): boolean {
    return Boolean(this.deps.moduleRunner);
  }

  private context(row: ConnectionRow, credentials: Record<string, string>): Parameters<Connector['execute']>[2] {    return {
      connection_id: row.id,
      config: this.store.config(row),
      credentials,
      fetchImpl: this.fetchImpl,
      ...(this.deps.moduleRunner ? { module: this.deps.moduleRunner } : {}),
    };
  }

  private safeMessage(error: unknown, secrets: readonly string[]): string {
    const raw = error instanceof Error ? error.message : String(error ?? 'unknown error');
    const scrubbed = scrubSecrets(raw, secrets);
    return scrubbed.length > MAX_ERROR_MESSAGE ? `${scrubbed.slice(0, MAX_ERROR_MESSAGE)}…` : scrubbed;
  }

  /** Health row as the read model; a missing row is "never checked", not a failure. */
  private async readHealth(ownerId: string, id: string): Promise<HealthSnapshot> {
    const row = await this.store.getHealth(ownerId, id);
    if (!row) return { ...EMPTY_HEALTH };
    return {
      last_checked_at: row.last_checked_at,
      last_ok_at: row.last_ok_at,
      failure_kind: row.failure_kind,
      retryable: Boolean(row.retryable),
      consecutive_failures: row.consecutive_failures,
      expiry_source: row.expiry_source,
    };
  }

  private async storedCapability(
    ownerId: string,
    connectionId: string,
    capabilityId: string,
  ): Promise<CapabilityState | null> {
    const states = await this.store.listCapabilityStates(ownerId, connectionId);
    const row = states.find((state) => state.capability_id === capabilityId);
    if (!row) return null;
    return {
      capability_id: row.capability_id,
      verification_status: row.verification_status,
      source: row.source,
      detail: row.detail,
      updated_at: row.updated_at,
    };
  }

  /** A failed validation records classified evidence; it never invents a state. */
  private async recordFailureHealth(
    ownerId: string,
    id: string,
    error: unknown,
    message: string,
  ): Promise<void> {
    const kind = classifyFailure({
      code: error instanceof ConnectError ? error.code : undefined,
      httpStatus: error instanceof ConnectError ? error.status : undefined,
      message,
      name: error instanceof Error ? error.name : undefined,
    });
    await this.store.recordHealth(ownerId, id, {
      ok: false,
      failure_kind: kind,
      retryable: isRetryable(kind),
    });
  }

  private testFailureKind(test: { message?: string; details?: Record<string, unknown> }): FailureKind {
    const status = typeof test.details?.http_status === 'number' ? test.details.http_status : undefined;
    const code = typeof test.details?.code === 'string' ? test.details.code : undefined;
    return classifyFailure({ httpStatus: status, code, message: test.message ?? '', details: test.details });
  }

  /** Only scopes the connector reports as granted are accepted as evidence. */
  private async recordConfiguredCapabilities(
    ownerId: string,
    id: string,
    connector: Connector,
    details?: Record<string, unknown>,
  ): Promise<void> {
    const granted = Array.isArray(details?.granted_scopes)
      ? details.granted_scopes.filter((scope): scope is string => typeof scope === 'string')
      : [];
    if (granted.length === 0) return;
    for (const state of configuredStates(connector.getCapabilities(), granted)) {
      if (state.verification_status !== 'configured') continue;
      await this.store.upsertCapabilityState(ownerId, id, {
        capability_id: state.capability_id,
        verification_status: state.verification_status,
        source: state.source,
        detail: state.detail,
      });
    }
  }
}

export type { ConnectionStatus };
