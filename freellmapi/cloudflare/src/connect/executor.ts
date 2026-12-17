/**
 * Storm Connect — universal action executor (Phase 3B).
 *
 * One provider-agnostic path from "an agent wants to do X" to "the provider
 * really did X, and here is the evidence":
 *
 *   resolve capability -> validate arguments -> pick the connection ->
 *   run through the existing Gateway -> validate the output -> bounded
 *   recovery -> record verification evidence -> return
 *
 * It never talks to a provider directly: authorization, credential decryption,
 * scrubbing and auditing stay in the Gateway/ConnectionManager. What this layer
 * adds is the decision-making around a call — dynamic selection, argument
 * validation, idempotency, retry policy and evidence.
 *
 * Availability is honest: a capability that no connected, enabled connection
 * can serve is reported as `unavailable` instead of retried pointlessly.
 */

import { ConnectError, type ConnectorAccess, type ConnectorCapability } from './contracts';
import type { PublicConnection } from './connection-manager';
import type { GatewayCall, GatewayResult } from './gateway';
import type { CapabilityView } from './capabilities';
import type { CapabilityRiskLevel, CapabilityVerificationStatus } from './contracts';

/** The shape of a discovered capability the executor needs; `StoredCapability` satisfies it. */
export interface DiscoveredCapability {
  capability_id: string;
  description: string;
  access: ConnectorAccess;
  input_schema?: Record<string, unknown>;
  output_schema?: Record<string, unknown>;
  risk_level?: CapabilityRiskLevel;
  verification_status?: CapabilityVerificationStatus;
  availability?: 'available' | 'unavailable' | 'unknown';
}
import { adapterCapabilityFor, operationIdFor } from './discovery';
import { classifyConnectError, runWithRecovery, type RecoveryStep } from './recovery';
import { validateAgainstSchema, type SchemaProblem } from './schema';
import { effectiveVerification, type VerificationLog, type VerificationRecord } from './verification';

export interface ActionRequest {
  ownerId: string;
  agentId: string;
  capability: string;
  connectionId?: string;
  args?: Record<string, unknown>;
  approval?: boolean;
  /** Retried POSTs with the same key return the first outcome. */
  idempotencyKey?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  context?: Record<string, string | undefined>;
  maxAttempts?: number;
}

export interface ActionResult {
  ok: boolean;
  connection_id: string | null;
  capability: string;
  data?: unknown;
  attempts: number;
  duration_ms: number;
  idempotent_replay: boolean;
  steps: RecoveryStep[];
  error?: {
    code: string;
    message: string;
    category: string;
    retryable: boolean;
    action?: string;
  };
  verification: {
    status: CapabilityVerificationStatus;
    stale: boolean;
    verified_at: string | null;
    schema_matched: boolean | null;
  };
  /** Why this connection was picked, for the model/mission log. */
  selection: string | null;
}

export interface ExecutionRow {
  owner_id: string;
  idempotency_key: string;
  connection_id: string;
  capability_id: string;
  status: string;
  attempts: number;
  result_json: string | null;
  error_code: string | null;
  created_at: string;
  updated_at: string;
}

export interface LedgerDb {
  prepare(sql: string): {
    bind(...args: unknown[]): {
      run(): Promise<unknown>;
      all<T = unknown>(): Promise<{ results?: T[] }>;
      first<T = unknown>(): Promise<T | null>;
    };
  };
}

/** Idempotency + last-execution ledger. */
export class ExecutionLedger {
  constructor(private readonly db: LedgerDb) {}

  async find(ownerId: string, key: string): Promise<ExecutionRow | null> {
    return this.db
      .prepare('SELECT * FROM connect_executions WHERE owner_id = ? AND idempotency_key = ?')
      .bind(ownerId, key)
      .first<ExecutionRow>();
  }

  async record(input: {
    ownerId: string;
    key: string;
    connectionId: string;
    capabilityId: string;
    status: 'ok' | 'failed' | 'cancelled';
    attempts: number;
    result?: unknown;
    errorCode?: string | null;
  }): Promise<void> {
    const json = input.result === undefined ? null : JSON.stringify(input.result).slice(0, 20_000);
    await this.db
      .prepare(
        `INSERT INTO connect_executions
           (owner_id, idempotency_key, connection_id, capability_id, status, attempts, result_json, error_code, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(owner_id, idempotency_key) DO UPDATE SET
           status = excluded.status,
           attempts = excluded.attempts,
           result_json = excluded.result_json,
           error_code = excluded.error_code,
           updated_at = excluded.updated_at`,
      )
      .bind(
        input.ownerId,
        input.key,
        input.connectionId,
        input.capabilityId,
        input.status,
        input.attempts,
        json,
        input.errorCode ?? null,
      )
      .run();
  }

  /** The most recent real execution of a capability, for "last success" display. */
  async lastFor(ownerId: string, connectionId: string, capabilityId?: string): Promise<ExecutionRow | null> {
    const sql = capabilityId
      ? `SELECT * FROM connect_executions
          WHERE owner_id = ? AND connection_id = ? AND capability_id = ?
          ORDER BY updated_at DESC LIMIT 1`
      : `SELECT * FROM connect_executions
          WHERE owner_id = ? AND connection_id = ?
          ORDER BY updated_at DESC LIMIT 1`;
    const statement = this.db.prepare(sql);
    return (capabilityId
      ? statement.bind(ownerId, connectionId, capabilityId)
      : statement.bind(ownerId, connectionId)
    ).first<ExecutionRow>();
  }
}

export interface ExecutorDeps {
  /** Only the two calls this layer needs; the Gateway is not reimplemented. */
  gateway: { execute(call: GatewayCall): Promise<GatewayResult> };
  manager: {
    list(ownerId: string): Promise<PublicConnection[]>;
    capabilityStates(ownerId: string, connectionId: string): Promise<{ capabilities: CapabilityView[] }>;
    /** Re-runs the real connection test; used after a bootstrap capability. */
    validate?(ownerId: string, id: string, actor?: { kind: 'agent'; id: string }): Promise<PublicConnection>;
  };
  /**
   * Capabilities learned from discovery (Phase 3B). A discovered action is not
   * declared by its connector, so without this the executor can only refuse it.
   */
  discovered?: { list(ownerId: string, connectionId: string): Promise<DiscoveredCapability[]> };
  ledger: ExecutionLedger;
  verification: VerificationLog;
  /**
   * Renews a connection whose credential expired (OAuth token refresh). A
   * connector without refresh support throws `refresh_not_supported`, which is
   * reported as a re-authorization requirement rather than a silent retry.
   */
  refresh?: (ownerId: string, connectionId: string) => Promise<unknown>;
  /** Injectable for deterministic tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Upper bound for one action, guarding against a hung provider. */
  defaultTimeoutMs?: number;
  maxConcurrent?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const RANK: CapabilityVerificationStatus[] = ['discovered', 'documented', 'configured', 'tested', 'verified'];

function rank(status: CapabilityVerificationStatus | undefined): number {
  return status ? RANK.indexOf(status) : -1;
}

function withDeadline<T>(work: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const timer = setTimeout(() => {
      const error = new ConnectError('connector_error', `action timed out after ${ms}ms`, 504);
      error.name = 'TimeoutError';
      finish(() => reject(error));
    }, ms);
    const onAbort = () => finish(() => reject(new ConnectError('connector_error', 'canceled', 499)));
    if (signal?.aborted) {
      clearTimeout(timer);
      reject(new ConnectError('connector_error', 'canceled', 499));
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

/**
 * Runs one capability with dynamic connection selection, schema checks,
 * bounded recovery and evidence recording.
 */
export class UniversalActionExecutor {
  private readonly now: () => number;
  private readonly defaultTimeoutMs: number;
  private readonly maxConcurrent: number;
  private inFlight = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly deps: ExecutorDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.defaultTimeoutMs = deps.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxConcurrent = Math.max(1, deps.maxConcurrent ?? 4);
  }

  /**
   * Every real execution is recorded so "last execution" reflects ordinary
   * calls too; a caller-supplied key is reused so replays stay deduplicated.
   */
  private ledgerKey(request: ActionRequest, connectionId: string, capabilityId: string, started: number): string {
    if (request.idempotencyKey) return request.idempotencyKey;
    return `auto:${connectionId}:${capabilityId}:${started}:${Math.random().toString(36).slice(2, 10)}`;
  }

  async execute(request: ActionRequest): Promise<ActionResult> {
    const started = this.now();
    const args = request.args ?? {};

    const replay = request.idempotencyKey
      ? await this.deps.ledger.find(request.ownerId, request.idempotencyKey)
      : null;
    if (replay) {
      const decoded = replay.result_json ? safeParse(replay.result_json) : undefined;
      return {
        ok: replay.status === 'ok',
        connection_id: replay.connection_id,
        capability: replay.capability_id,
        data: decoded,
        attempts: replay.attempts,
        duration_ms: this.now() - started,
        idempotent_replay: true,
        steps: [],
        error:
          replay.status === 'ok'
            ? undefined
            : {
                code: replay.error_code ?? 'connector_error',
                message: 'replayed from an earlier execution with the same idempotency key',
                category: 'unknown',
                retryable: false,
              },
        verification: {
          status: 'configured',
          stale: false,
          verified_at: replay.updated_at,
          schema_matched: null,
        },
        selection: 'idempotent replay',
      };
    }

    const selection = await this.select(request);
    const { connection, capability } = selection;

    const validation = validateAgainstSchema(capability.input_schema, args);
    if (!validation.ok) {
      const message = describe(validation.errors);
      const verification = await this.recordEvidence(request, connection, capability, {
        status: capability.verification_status ?? 'configured',
        evidence: `arguments rejected before execution: ${message}`,
        schemaMatched: null,
      });
      return {
        ok: false,
        connection_id: connection.id,
        capability: capability.id,
        attempts: 0,
        duration_ms: this.now() - started,
        idempotent_replay: false,
        steps: [],
        error: { code: 'invalid_request', message, category: 'invalid_schema', retryable: false },
        verification,
        selection: selection.reason,
      };
    }

    const idempotent = capability.access === 'read';
    const timeoutMs = Math.max(1, Math.min(request.timeoutMs ?? this.defaultTimeoutMs, 120_000));
    const call = selection.dispatch
      ? { capability: selection.dispatch.capability, args: { ...args, ...selection.dispatch.args } }
      : { capability: capability.id, args };

    await this.acquire();
    let outcome: Awaited<ReturnType<typeof runWithRecovery<GatewayResult>>>;
    try {
      outcome = await runWithRecovery<GatewayResult>(
        async () => {
          // Re-check availability: a connection disabled mid-play must fail fast.
          const fresh = await this.deps.manager.list(request.ownerId);
          const still = fresh.find((row) => row.id === connection.id);
          if (!still || (still.status !== 'connected' && !(capability.bootstrap === true && still.status === 'pending'))) {
            throw new ConnectError('connection_not_ready', `connection '${connection.id}' is no longer connected`, 409);
          }
          return withDeadline(
            this.deps.gateway.execute({
              ownerId: request.ownerId,
              actor: { kind: 'agent', id: request.agentId },
              connectionId: connection.id,
              capability: call.capability,
              args: call.args,
              approval: request.approval,
              defaultAgentGrant: 'restricted',
              context: request.context,
            }),
            timeoutMs,
            request.signal,
          );
        },
        {
          idempotent,
          max_attempts: request.maxAttempts,
          can_refresh: !!this.deps.refresh,
          refresh: this.deps.refresh
            ? async () => {
                await this.deps.refresh!(request.ownerId, connection.id);
              }
            : undefined,
          signal: request.signal,
          sleep: this.deps.sleep,
          classify: (error) => {
            const timedOut = error instanceof Error && error.name === 'TimeoutError';
            const aborted = request.signal?.aborted === true;
            return classifyConnectError(error, { timedOut, aborted });
          },
        },
      );
    } finally {
      this.release();
    }

    const duration = this.now() - started;

    if (outcome.ok && outcome.value) {
      const data = outcome.value.data;
      const outputCheck = validateAgainstSchema(capability.output_schema, data);
      const status: CapabilityVerificationStatus = outputCheck.ok && capability.output_schema ? 'verified' : 'tested';
      const verification = await this.recordEvidence(request, connection, capability, {
        status,
        evidence: outputCheck.ok
          ? 'executed successfully; output matched the declared schema'
          : 'executed successfully; no output schema to compare',
        schemaMatched: outputCheck.ok,
      });
      await this.deps.ledger.record({
        ownerId: request.ownerId,
        key: this.ledgerKey(request, connection.id, capability.id, started),
        connectionId: connection.id,
        capabilityId: capability.id,
        status: 'ok',
        attempts: outcome.attempts,
        result: data,
      });
      // A bootstrap op that reports an authorized session is proof enough to
      // re-run the real connection test, so the row leaves `pending` on evidence.
      if (capability.bootstrap === true && connection.status === 'pending' && (data as { authorized?: unknown } | null)?.authorized === true) {
        await this.deps.manager.validate?.(request.ownerId, connection.id, { kind: 'agent', id: request.agentId }).catch(() => null);
      }
      return {
        ok: true,
        connection_id: connection.id,
        capability: capability.id,
        data,
        attempts: outcome.attempts,
        duration_ms: duration,
        idempotent_replay: false,
        steps: outcome.steps,
        verification,
        selection: selection.reason,
      };
    }

    const failure = outcome.failure;
    const cancelled = failure?.code === 'aborted';
    const verification = await this.recordEvidence(request, connection, capability, {
      status: capability.availability === 'unavailable' ? 'unavailable' : capability.verification_status ?? 'configured',
      evidence: `execution failed (${failure?.category ?? 'unknown'}): ${failure?.message ?? 'unknown error'}`,
      schemaMatched: null,
    });
    await this.deps.ledger.record({
      ownerId: request.ownerId,
      key: this.ledgerKey(request, connection.id, capability.id, started),
      connectionId: connection.id,
      capabilityId: capability.id,
      status: cancelled ? 'cancelled' : 'failed',
      attempts: outcome.attempts,
      errorCode: failure?.code ?? 'connector_error',
    });
    return {
      ok: false,
      connection_id: connection.id,
      capability: capability.id,
      attempts: outcome.attempts,
      duration_ms: duration,
      idempotent_replay: false,
      steps: outcome.steps,
      error: cancelled
        ? { code: 'aborted', message: 'the action was canceled', category: 'unknown', retryable: false, action: 'stop' }
        : {
            code: failure?.code ?? 'connector_error',
            message: failure?.message ?? 'connector call failed',
            category: failure?.category ?? 'unknown',
            retryable: failure?.retryable ?? false,
            action: outcome.steps[outcome.steps.length - 1]?.decision.action,
          },
      verification,
      selection: selection.reason,
    };
  }

  /**
   * Picks the connection for a capability. Explicit `connectionId` is honoured
   * when that connection holds the capability; otherwise every usable
   * connection is ranked by recorded verification, never by name.
   */
  async select(request: Pick<ActionRequest, 'ownerId' | 'capability' | 'connectionId'>): Promise<{
    connection: PublicConnection;
    capability: ConnectorCapability;
    reason: string;
    /** A discovered action runs through the connector's generic adapter. */
    dispatch?: { capability: string; args: Record<string, unknown> };
  }> {
    const connections = (await this.deps.manager.list(request.ownerId)).filter((row) => row.status === 'connected');
    if (connections.length === 0) {
      throw new ConnectError('connection_not_ready', 'no connected service can serve this action', 409);
    }
    const candidates: Array<{
      connection: PublicConnection;
      capability: ConnectorCapability;
      score: number;
      verified: number;
      dispatch?: { capability: string; args: Record<string, unknown> };
    }> = [];
    for (const connection of connections) {
      if (request.connectionId && connection.id !== request.connectionId) continue;
      const declared = connection.capabilities.find((cap) => cap.id === request.capability);
      const dispatch = declared ? undefined : await this.learnedDispatch(request.ownerId, connection, request.capability);
      const capability = declared ?? dispatch?.capability;
      if (!capability) continue;
      let verified = rank(capability.verification_status);
      let dispatchArgs = dispatch?.args;
      try {
        const states = await this.deps.manager.capabilityStates(request.ownerId, connection.id);
        const state = states.capabilities.find((cap) => cap.capability_id === capability.id);
        if (state) verified = Math.max(verified, rank(state.verification_status));
      } catch {
        // A state read failure must not hide a usable connection.
      }
      if (!declared && !dispatchArgs) dispatchArgs = undefined;
      candidates.push({
        connection,
        capability,
        score: verified,
        verified,
        ...(dispatch && dispatchArgs ? { dispatch: { capability: dispatch.adapter, args: dispatchArgs } } : {}),
      });
    }
    candidates.sort((a, b) => b.score - a.score || a.connection.id.localeCompare(b.connection.id));
    const best = candidates[0];
    if (best === undefined) {
      const where = request.connectionId ? `connection '${request.connectionId}'` : 'any connected service';
      throw new ConnectError('unknown_capability', `${where} does not offer '${request.capability}'`, 404);
    }
    return {
      connection: best.connection,
      capability: best.capability,
      reason:
        request.connectionId
          ? `explicit connection '${best.connection.id}'`
          : `highest recorded verification (${['discovered', 'documented', 'configured', 'tested', 'verified'][best.verified] ?? 'none'}) among ${candidates.length} candidate connection(s)`,
      ...(best.dispatch ? { dispatch: best.dispatch } : {}),
    };
  }

  /**
   * Maps a discovered action onto the connector's generic adapter. Returns
   * `undefined` when the action is unavailable, has no adapter, or the adapter
   * capability was not declared by the connector — never a guess.
   */
  private async learnedDispatch(
    ownerId: string,
    connection: PublicConnection,
    capabilityId: string,
  ): Promise<{ capability: ConnectorCapability; adapter: string; args: Record<string, unknown> } | undefined> {
    if (!this.deps.discovered) return undefined;
    let learned: DiscoveredCapability[];
    try {
      learned = await this.deps.discovered.list(ownerId, connection.id);
    } catch {
      return undefined;
    }
    const entry = learned.find((cap) => cap.capability_id === capabilityId);
    if (!entry || entry.availability === 'unavailable') return undefined;
    const adapterId = adapterCapabilityFor(capabilityId, entry.access);
    if (!adapterId) return undefined;
    const adapter = connection.capabilities.find((cap) => cap.id === adapterId);
    if (!adapter) return undefined;
    return {
      capability: {
        ...adapter,
        id: entry.capability_id,
        description: entry.description || adapter.description,
        access: entry.access,
        verification_status: entry.verification_status ?? 'documented',
        ...(entry.input_schema ? { input_schema: entry.input_schema } : {}),
        ...(entry.output_schema ? { output_schema: entry.output_schema } : {}),
        ...(entry.risk_level ? { risk_level: entry.risk_level } : {}),
      },
      args: { operation_id: operationIdFor(entry.capability_id) },
      adapter: adapterId,
    };
  }

  private async recordEvidence(
    request: ActionRequest,
    connection: PublicConnection,
    capability: { id: string; verification_status?: CapabilityVerificationStatus; availability?: 'available' | 'unavailable' | 'unknown' },
    input: { status: CapabilityVerificationStatus; evidence: string; schemaMatched: boolean | null },
  ): Promise<ActionResult['verification']> {
    const record: VerificationRecord = {
      connection_id: connection.id,
      owner_id: request.ownerId,
      capability_id: capability.id,
      verification_status: input.status,
      source: 'execution',
      evidence: input.evidence,
      verified_at: new Date(this.now()).toISOString(),
    };
    try {
      await this.deps.verification.append(record);
      const latest = effectiveVerification(record, { now: this.now() });
      return {
        status: latest.status,
        stale: latest.stale,
        verified_at: latest.verified_at,
        schema_matched: input.schemaMatched,
      };
    } catch {
      const latest = effectiveVerification(record, { now: this.now() });
      return { status: latest.status, stale: latest.stale, verified_at: latest.verified_at, schema_matched: input.schemaMatched };
    }
  }

  private async acquire(): Promise<void> {
    while (this.inFlight >= this.maxConcurrent) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.inFlight += 1;
  }

  private release(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
    const next = this.waiters.shift();
    if (next) next();
  }
}

function safeParse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

function describe(errors: SchemaProblem[]): string {
  const first = errors.slice(0, 3).map((error) => `${error.path || 'arguments'} ${error.message}`);
  return `arguments do not match the capability schema: ${first.join('; ')}`;
}
