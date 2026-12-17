/**
 * Storm Connect — HTTP surface (Phase 1).
 *
 * All routes sit under /v1/connect and require the same inference key as the
 * rest of the API (the key holder is the trust boundary). The acting principal
 * comes from `x-storm-user`; without it the deployment's default principal is
 * `owner`. Every query is scoped to that principal, so two principals never
 * see each other's connections, grants or audit rows.
 *
 * Routes
 *   GET    /v1/connect/connectors                  registered connector kinds
 *   GET    /v1/connect/connections                 caller's connections
 *   POST   /v1/connect/connections                 create (+ validate)
 *   GET    /v1/connect/connections/:id             one connection (ref view)
 *   DELETE /v1/connect/connections/:id             disconnect + forget
 *   POST   /v1/connect/connections/:id/test        authenticate + testConnection
 *   POST   /v1/connect/connections/:id/refresh     refresh stored credentials
 *   POST   /v1/connect/connections/:id/disable     stop all calls
 *   POST   /v1/connect/connections/:id/enable      re-validate and resume
 *   GET    /v1/connect/connections/:id/audit       audit trail
 *   GET    /v1/connect/connections/:id/grants      per-agent grants
 *   POST   /v1/connect/connections/:id/grants      grant read|write|restricted
 *   DELETE /v1/connect/connections/:id/grants/:a   revoke
 *   POST   /v1/connect/execute                     Tool Gateway call
 *   GET    /v1/connect/agents/:agentId/connections reference-only handoff for agents
 */

import { requireInferenceAuth, apiErrorResponse, type Env } from '../chat';
import { ConnectError } from './contracts';
import { ConnectionRequestService } from './requests';
import { connectorRegistry } from './registry';
import { ConnectionStore } from './store';
import { ConnectionManager } from './connection-manager';
import { ConnectGateway } from './gateway';
import { isGrantPermission } from './permissions';
import { recordAudit } from './audit';
import { CapabilityDiscoveryService, parseMcpTools, parseOpenApiSpec, type DiscoveryDb } from './discovery';
import { VerificationLog, type VerificationDb } from './verification';
import { ExecutionLedger, UniversalActionExecutor, type LedgerDb } from './executor';
import { ConnectorIntelligence, MultiConnectorOrchestrator, type PlanStep } from './intelligence';
import { discoverConnectionMethods, selectConnectionMethod } from './methods';

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, x-storm-user',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
};

const JSON_HEADERS = { ...CORS_HEADERS, 'content-type': 'application/json; charset=utf-8' };
const MAX_BODY_BYTES = 65_536;
const OWNER_HEADER = 'x-storm-user';
const AGENT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function errorFrom(error: unknown): Response {
  if (error instanceof ConnectError) {
    const type = error.code === 'needs_approval' ? 'approval_required' : error.code;
    return json({ error: { message: error.message, type, code: error.code } }, error.status);
  }
  console.error(`[connect] unhandled: ${error instanceof Error ? error.message : String(error)}`);
  return json({ error: { message: 'internal error', type: 'internal_error', code: 'internal_error' } }, 500);
}

/** The acting principal. The authenticated key holder is the trust boundary. */
export function resolveOwner(request: Request): string {
  const raw = request.headers.get(OWNER_HEADER)?.trim();
  if (!raw) return 'owner';
  if (!/^[a-zA-Z0-9._@-]{1,64}$/.test(raw)) {
    throw new ConnectError('invalid_request', `'${OWNER_HEADER}' must match [a-zA-Z0-9._@-] (1-64 characters)`, 400);
  }
  return raw.toLowerCase();
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new ConnectError('invalid_request', 'request body is too large', 413);
  if (text.trim().length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ConnectError('invalid_request', 'request body must be valid JSON', 400);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ConnectError('invalid_request', 'request body must be a JSON object', 400);
  }
  return parsed as Record<string, unknown>;
}

function requireAgentId(value: unknown): string {
  const id = String(value ?? '').trim();
  if (!AGENT_ID_RE.test(id)) throw new ConnectError('invalid_request', "'agent_id' is invalid", 400);
  return id;
}

function requirePermission(value: unknown) {
  if (!isGrantPermission(value)) {
    throw new ConnectError('invalid_request', "'permission' must be one of read, write, restricted", 400);
  }
  return value;
}

function stringRecord(value: unknown, field: string): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ConnectError('invalid_request', `'${field}' must be an object of strings`, 400);
  }
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item !== 'string') throw new ConnectError('invalid_request', `'${field}.${key}' must be a string`, 400);
    out[key] = item;
  }
  return out;
}

function missionSteps(raw: unknown): PlanStep[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20) {
    throw new ConnectError('invalid_request', "'steps' must contain 1 to 20 actions", 400);
  }
  return raw.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new ConnectError('invalid_request', `steps[${index}] must be an object`, 400);
    }
    const step = entry as Record<string, unknown>;
    const capability = String(step.capability ?? '').trim();
    if (!capability) throw new ConnectError('invalid_request', `steps[${index}].capability is required`, 400);
    const id = String(step.id ?? `s${index + 1}`);
    return {
      id,
      capability,
      connection_id: step.connection_id ? String(step.connection_id) : undefined,
      args: step.args && typeof step.args === 'object' && !Array.isArray(step.args) ? (step.args as Record<string, unknown>) : {},
      approval: step.approval === true,
      optional: step.optional === true,
    };
  });
}

interface Runtime {
  store: ConnectionStore;
  manager: ConnectionManager;
  gateway: ConnectGateway;
  discovery: CapabilityDiscoveryService;
  verification: VerificationLog;
  ledger: ExecutionLedger;
  executor: UniversalActionExecutor;
  intelligence: ConnectorIntelligence;
  orchestrator: MultiConnectorOrchestrator;
}

export interface ConnectRouteDeps {
  /** Bridge module runner: CLI/SDK/browser capabilities execute through it. */
  moduleRunner?: (engine: string, op: string, args: Record<string, unknown>) => Promise<unknown>;
}

function runtimeFor(env: Env, deps: ConnectRouteDeps = {}): Runtime {
  if (!env.DB) {
    throw new ConnectError('vault_unavailable', 'D1 database binding is not configured on this Worker', 503);
  }
  const store = new ConnectionStore(env.DB);
  const manager = new ConnectionManager({
    store,
    registry: connectorRegistry,
    encryptionKey: env.ENCRYPTION_KEY,
    ...(deps.moduleRunner ? { moduleRunner: deps.moduleRunner } : {}),
  });
  const gateway = new ConnectGateway(manager, store);
  // D1 is structurally the three narrow interfaces below; the cast keeps each
  // module's dependency surface small instead of importing the Worker types.
  const discovery = new CapabilityDiscoveryService(env.DB as unknown as DiscoveryDb);
  const verification = new VerificationLog(env.DB as unknown as VerificationDb);
  const ledger = new ExecutionLedger(env.DB as unknown as LedgerDb);
  const executor = new UniversalActionExecutor({
    gateway,
    manager,
    ledger,
    verification,
    discovered: discovery,
    refresh: (ownerId, connectionId) => manager.refresh(ownerId, connectionId, { kind: 'agent', id: 'connect-executor' }),
  });
  const intelligence = new ConnectorIntelligence({ manager, executor, verification, ledger, discovered: discovery });
  return {
    store,
    manager,
    gateway,
    discovery,
    verification,
    ledger,
    executor,
    intelligence,
    orchestrator: new MultiConnectorOrchestrator(intelligence),
  };
}

export async function handleConnectRoute(request: Request, env: Env, url: URL, deps: ConnectRouteDeps = {}): Promise<Response> {
  const denied = requireInferenceAuth(request, env);
  if (denied) return denied;
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });

  const path = url.pathname.slice('/v1/connect'.length) || '/';

  try {
    const ownerId = resolveOwner(request);
    const runtime = runtimeFor(env, deps);
    const { store, manager, gateway } = runtime;
    const actor = { kind: 'user' as const, id: ownerId };

    if (path === '/connectors' && request.method === 'GET') {
      return json({ object: 'list', data: connectorRegistry.list() });
    }

    if (path === '/overview' && request.method === 'GET') {
      const [connections, recent] = await Promise.all([
        manager.list(ownerId),
        store.queryAudit(ownerId, { limit: 20 }),
      ]);
      const counts = { total: connections.length, connected: 0, disconnected: 0, failed: 0, expired: 0, pending: 0, disabled: 0 };
      for (const c of connections) {
        if (c.status === 'connected') counts.connected += 1;
        else if (c.status === 'error') counts.failed += 1;
        else if (c.status === 'expired') counts.expired += 1;
        else if (c.status === 'disabled') counts.disabled += 1;
        else counts.pending += 1;
      }
      return json({
        object: 'overview',
        connectors_available: connectorRegistry.list().length,
        connections: counts,
        // "Disconnected" = the connection exists but is not usable right now.
        disconnected: counts.pending + counts.disabled + counts.expired,
        recent_activity: recent,
      });
    }

    if (path === '/audit' && request.method === 'GET') {
      const sp = url.searchParams;
      const num = (key: string) => {
        const raw = sp.get(key);
        if (raw == null || raw === '') return undefined;
        const n = Number(raw);
        return Number.isFinite(n) ? n : undefined;
      };
      const str = (key: string) => sp.get(key) ?? undefined;
      const outcome = str('outcome');
      if (outcome && outcome !== 'ok' && outcome !== 'denied' && outcome !== 'error') {
        throw new ConnectError('invalid_request', "'outcome' must be one of ok, denied, error", 400);
      }
      const entries = await store.queryAudit(ownerId, {
        connectorId: str('connector'),
        agentId: str('agent'),
        outcome: outcome as 'ok' | 'denied' | 'error' | undefined,
        action: str('action'),
        capability: str('capability'),
        since: str('since'),
        until: str('until'),
        limit: num('limit'),
        afterId: num('after_id'),
      });
      return json({ object: 'list', data: entries, next_after_id: entries.length ? entries[entries.length - 1]!.id : null });
    }

    if (path === '/connections' && request.method === 'GET') {
      return json({ object: 'list', data: await manager.list(ownerId) });
    }

    if (path === '/connections' && request.method === 'POST') {
      const body = await readJsonBody(request);
      const connection = await manager.create({
        ownerId,
        connectorId: String(body.connector_id ?? ''),
        name: String(body.name ?? ''),
        config: (body.config ?? {}) as Record<string, unknown>,
        credentials: stringRecord(body.credentials, 'credentials'),
        expiresAt: body.expires_at == null ? null : String(body.expires_at),
        validate: body.validate === undefined ? true : body.validate !== false,
        actor,
      });
      // Every chat card waiting on this connector flips to connected now. A
      // failure here must not undo or hide the created connection (and must not
      // return a 500 that invites a duplicate retry): reads reconcile from the
      // live connection anyway.
      try {
        await new ConnectionRequestService(store, manager, connectorRegistry).onConnectionCreated(
          ownerId,
          connection.connector_id,
          connection.id,
          ownerId,
        );
      } catch (error) {
        console.error(
          JSON.stringify({
            level: 'error',
            event: 'connect.request_sync_failed',
            connection_id: connection.id,
            connector_id: connection.connector_id,
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      }
      return json({ object: 'connection', connection }, 201);
    }

    // Phase 3B — live capability catalog and universal action execution.
    if (path === '/catalog' && request.method === 'GET') {
      const offers = await runtime.intelligence.catalog(ownerId, url.searchParams.get('q') ?? '');
      return json({ object: 'catalog', count: offers.length, data: offers });
    }

    if (path === '/actions/execute' && request.method === 'POST') {
      const body = await readJsonBody(request);
      const capability = String(body.capability ?? '').trim();
      if (!capability) throw new ConnectError('invalid_request', "'capability' is required", 400);
      const result = await runtime.executor.execute({
        ownerId,
        agentId: String(body.agent_id ?? `user:${ownerId}`),
        connectionId: body.connection_id ? String(body.connection_id) : undefined,
        capability,
        args: (body.arguments ?? {}) as Record<string, unknown>,
        approval: body.approval === true,
        idempotencyKey: body.idempotency_key ? String(body.idempotency_key) : undefined,
        timeoutMs: typeof body.timeout_ms === 'number' ? body.timeout_ms : undefined,
        maxAttempts: typeof body.max_attempts === 'number' ? body.max_attempts : undefined,
      });
      return json({ object: 'action_result', ...result }, result.ok ? 200 : 409);
    }

    if (path === '/missions/plan' && request.method === 'POST') {
      const body = await readJsonBody(request);
      const steps = missionSteps(body.steps);
      return json({ object: 'mission_plan', ...(await runtime.orchestrator.plan(ownerId, steps)) });
    }

    if (path === '/missions/run' && request.method === 'POST') {
      const body = await readJsonBody(request);
      const steps = missionSteps(body.steps);
      const planId = body.plan_id ? String(body.plan_id) : undefined;
      const result = await runtime.orchestrator.run(ownerId, String(body.agent_id ?? `user:${ownerId}`), steps, { planId });
      return json({ object: 'mission_run', ...result }, result.ok ? 200 : 409);
    }

    const historyPath = path.match(/^\/connections\/([^/]+)\/history\/([^/]+)$/);
    if (historyPath && request.method === 'GET') {
      const connectionId = decodeURIComponent(historyPath[1]!);
      const capabilityId = decodeURIComponent(historyPath[2]!);
      const [history, latestExecution] = await Promise.all([
        runtime.verification.history(ownerId, connectionId, capabilityId, 20),
        runtime.ledger.lastFor(ownerId, connectionId, capabilityId),
      ]);
      return json({ object: 'capability_history', connection_id: connectionId, capability_id: capabilityId, history, last_execution: latestExecution });
    }

    const connectionPath = path.match(
      /^\/connections\/([^/]+)(?:\/(test|refresh|disable|enable|audit|grants|health|capabilities|discover|history))?$/,
    );
    if (connectionPath) {
      const id = decodeURIComponent(connectionPath[1]!);
      const action = connectionPath[2];

      if (!action && request.method === 'PATCH') {
        const body = await readJsonBody(request);
        const connection = await manager.update(
          ownerId,
          id,
          {
            name: body.name === undefined ? undefined : String(body.name),
            config: body.config as Record<string, unknown> | undefined,
            credentials: stringRecord(body.credentials, 'credentials'),
          },
          actor,
        );
        return json({ object: 'connection', connection });
      }

      if (action === 'health' && request.method === 'POST') {
        return json({ object: 'health', ...(await manager.health(ownerId, id, actor)) });
      }

      // Phase 3A — persisted evidence only; POST /health runs a live check.
      if (action === 'health' && request.method === 'GET') {
        const snapshot = await manager.healthSnapshot(ownerId, id);
        return json({ object: 'health', ...snapshot });
      }

      if (action === 'capabilities' && request.method === 'GET') {
        return json({ object: 'capabilities', ...(await manager.capabilityStates(ownerId, id)) });
      }

      // Phase 3B — discovery from a live source the agent already fetched
      // (an OpenAPI/Swagger document or an MCP tools/list result). Parsing and
      // registry sync happen here; fetching stays with the engines.
      if (action === 'discover' && request.method === 'POST') {
        const body = await readJsonBody(request);
        const connection = await manager.get(ownerId, id);
        if (!connection) throw new ConnectError('not_found', `connection '${id}' was not found`, 404);
        const providerId = connection.connector_id;
        const source = typeof body.source === 'string' && body.source.trim() ? body.source.trim() : `discovery for '${providerId}' (connection ${id})`;
        let discovered;
        if (body.openapi !== undefined) {
          discovered = parseOpenApiSpec(body.openapi, { provider_id: providerId, source_evidence: source });
        } else if (Array.isArray(body.mcp_tools)) {
          discovered = parseMcpTools(body.mcp_tools as Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>, {
            provider_id: providerId,
            source_evidence: source,
          });
        } else {
          throw new ConnectError('invalid_request', "provide 'openapi' (a parsed JSON document) or 'mcp_tools' (tools/list entries)", 400);
        }
        const { diff, stored } = await runtime.discovery.sync(ownerId, id, discovered);
        return json({
          object: 'discovery',
          connection_id: id,
          provider_id: providerId,
          added: diff.added.length,
          changed: diff.changed.length,
          removed: diff.removed,
          capabilities: stored,
        });
      }

      if (!action && request.method === 'GET') {
        const connection = await manager.get(ownerId, id);
        if (!connection) throw new ConnectError('not_found', `connection '${id}' was not found`, 404);
        return json({ object: 'connection', connection });
      }

      if (!action && request.method === 'DELETE') {
        const deleted = await manager.remove(ownerId, id, actor);
        if (!deleted) throw new ConnectError('not_found', `connection '${id}' was not found`, 404);
        return json({ object: 'connection', id, deleted: true });
      }

      if (action === 'test' && request.method === 'POST') {
        return json({ object: 'connection', connection: await manager.validate(ownerId, id, actor) });
      }

      if (action === 'refresh' && request.method === 'POST') {
        return json({ object: 'connection', connection: await manager.refresh(ownerId, id, actor) });
      }

      if (action === 'disable' && request.method === 'POST') {
        return json({ object: 'connection', connection: await manager.disable(ownerId, id, actor) });
      }

      if (action === 'enable' && request.method === 'POST') {
        return json({ object: 'connection', connection: await manager.enable(ownerId, id, actor) });
      }

      if (action === 'audit' && request.method === 'GET') {
        await manager.requireRow(ownerId, id);
        const limit = Number(url.searchParams.get('limit') ?? '100');
        const entries = await store.listAudit(ownerId, id, Number.isFinite(limit) ? limit : 100);
        return json({ object: 'list', data: entries });
      }

      if (action === 'grants' && request.method === 'GET') {
        await manager.requireRow(ownerId, id);
        return json({ object: 'list', data: await store.listGrants(ownerId, id) });
      }

      if (action === 'grants' && request.method === 'POST') {
        const body = await readJsonBody(request);
        await manager.requireRow(ownerId, id);
        const agentId = requireAgentId(body.agent_id);
        const permission = requirePermission(body.permission);
        const grant = await store.setGrant(ownerId, id, agentId, permission);
        await recordAudit(store, {
          ownerId,
          connectionId: id,
          actor,
          action: 'grant.created',
          outcome: 'ok',
          detail: { agent_id: agentId, permission },
        });
        return json({ object: 'grant', grant }, 201);
      }
    }

    const grantPath = path.match(/^\/connections\/([^/]+)\/grants\/([^/]+)$/);
    if (grantPath && request.method === 'DELETE') {
      const id = decodeURIComponent(grantPath[1]!);
      const agentId = requireAgentId(decodeURIComponent(grantPath[2]!));
      await manager.requireRow(ownerId, id);
      const revoked = await store.revokeGrant(ownerId, id, agentId);
      if (!revoked) throw new ConnectError('not_found', `agent '${agentId}' holds no grant on '${id}'`, 404);
      await recordAudit(store, {
        ownerId,
        connectionId: id,
        actor,
        action: 'grant.revoked',
        outcome: 'ok',
        detail: { agent_id: agentId },
      });
      return json({ object: 'grant', connection_id: id, agent_id: agentId, revoked: true });
    }

    if (path === '/discovery' && request.method === 'POST') {
      const body = await readJsonBody(request);
      const query = String(body.query ?? body.service ?? body.connector_id ?? '').trim();
      if (query.length === 0) throw new ConnectError('invalid_request', "'query' or 'service' is required", 400);
      const hasModuleRunner = Boolean(deps.moduleRunner);
      const result = discoverConnectionMethods(
        {
          query,
          connector_id: body.connector_id == null ? null : String(body.connector_id),
          user_goal: body.user_goal == null ? null : String(body.user_goal),
          requested_capabilities: Array.isArray(body.requested_capabilities) ? body.requested_capabilities.map(String) : [],
          mission_id: body.mission_id == null ? null : String(body.mission_id),
          run_id: body.run_id == null ? null : String(body.run_id),
        },
        connectorRegistry,
        { has_module_runner: hasModuleRunner },
      );
      return json(result);
    }

    if (path === '/discovery/select' && request.method === 'POST') {
      const body = await readJsonBody(request);
      const query = String(body.query ?? body.service ?? body.connector_id ?? '').trim();
      const method = String(body.method ?? '').trim();
      if (query.length === 0) throw new ConnectError('invalid_request', "'service' is required", 400);
      if (method.length === 0) throw new ConnectError('invalid_request', "'method' is required", 400);
      const discovery = discoverConnectionMethods(
        {
          query,
          connector_id: body.connector_id == null ? null : String(body.connector_id),
          user_goal: body.user_goal == null ? null : String(body.user_goal),
          requested_capabilities: Array.isArray(body.requested_capabilities) ? body.requested_capabilities.map(String) : [],
        },
        connectorRegistry,
        { has_module_runner: Boolean(deps.moduleRunner) },
      );
      if (discovery.needs_clarification) {
        throw new ConnectError('invalid_request', discovery.question ?? 'the service is ambiguous', 400);
      }
      const option = selectConnectionMethod(discovery, method);
      const requestId = body.request_id == null ? null : String(body.request_id);
      if (requestId) {
        // Tie the choice to the real request and keep it server-side, so a
        // reload (or another device) re-opens the card on the same method.
        const view = await new ConnectionRequestService(store, manager, connectorRegistry).get(ownerId, requestId);
        if (!view) throw new ConnectError('not_found', `connection request '${requestId}' was not found`, 404);
        await store.recordRequestMethod(ownerId, requestId, option.id, actor.id);
      }
      return json({
        object: 'connection_method_selection',
        request_id: requestId,
        connector_id: discovery.connector_id,
        connector_label: discovery.connector_label,
        method: option.id,
        implemented: option.implemented,
        runnable_now: option.runnable_now,
        credential_fields: option.credential_fields,
        capabilities: option.capabilities,
        authorization: {
          method: option.id === 'ssh' ? 'ssh' : option.id === 'browser_session' ? 'browser_session' : option.id === 'oauth2' ? 'oauth2' : 'api_token',
          authorization_url: null,
          fields: option.credential_fields,
        },
        selected_at: new Date().toISOString(),
      });
    }

    if (path === '/requests' && request.method === 'POST') {
      const body = await readJsonBody(request);
      const agentId = requireAgentId(body.agent_id);
      const reason = String(body.reason ?? '').trim();
      if (reason.length === 0) throw new ConnectError('invalid_request', "'reason' is required", 400);
      const result = await new ConnectionRequestService(store, manager, connectorRegistry).request({
        owner_id: ownerId,
        connector_id: String(body.connector_id ?? ''),
        agent_id: agentId,
        reason,
        permissions: Array.isArray(body.permissions) ? body.permissions.map(String) : [],
        run_id: body.run_id == null ? null : String(body.run_id),
        mission_id: body.mission_id == null ? null : String(body.mission_id),
        task_id: body.task_id == null ? null : String(body.task_id),
        resume_run_id: body.resume_run_id == null ? null : String(body.resume_run_id),
      });
      return json({ object: 'connection_request_result', ...result }, result.already_connected ? 200 : 201);
    }

    if (path === '/requests' && request.method === 'GET') {
      const status = url.searchParams.get('status') ?? undefined;
      if (status && !['pending', 'connected', 'denied', 'expired'].includes(status)) {
        throw new ConnectError('invalid_request', "'status' must be one of pending, connected, denied, expired", 400);
      }
      const data = await new ConnectionRequestService(store, manager, connectorRegistry).list(ownerId, {
        run_id: url.searchParams.get('run_id') ?? undefined,
        mission_id: url.searchParams.get('mission_id') ?? undefined,
        status: status as 'pending' | 'connected' | 'denied' | 'expired' | undefined,
      });
      return json({ object: 'list', data });
    }

    const requestPath = path.match(/^\/requests\/([^/]+)(?:\/(deny|discovery))?$/);
    if (requestPath) {
      const id = decodeURIComponent(requestPath[1]!);
      const action = requestPath[2];
      const requests = new ConnectionRequestService(store, manager, connectorRegistry);
      if (!action && request.method === 'GET') {
        const data = await requests.get(ownerId, id);
        if (!data) throw new ConnectError('not_found', `connection request '${id}' was not found`, 404);
        const chosen = await store.requestMethod(ownerId, id);
        return json({ ...data, selected_method: chosen?.method ?? null });
      }
      if (action === 'discovery' && request.method === 'GET') {
        const view = await requests.get(ownerId, id);
        if (!view) throw new ConnectError('not_found', `connection request '${id}' was not found`, 404);
        const discovery = discoverConnectionMethods(
          {
            query: view.connector_id,
            user_goal: view.reason,
            requested_capabilities: view.permissions,
            mission_id: view.mission_id,
            run_id: view.run_id,
          },
          connectorRegistry,
          { has_module_runner: Boolean(deps.moduleRunner) },
        );
        return json({ ...discovery, request_id: view.id, status: view.status });
      }
      if (action === 'deny' && request.method === 'POST') {
        const view = await requests.deny(ownerId, id, ownerId);
        // The refusal is durable and resumable: the caller resumes the same run
        // id and the orchestrator hands the denial to the agent that asked.
        return json({
          ...view,
          resume: view.run_id
            ? { run_id: view.run_id, request_id: view.id, connector_id: view.connector_id, status: view.status }
            : null,
        });
      }
    }

    if (path === '/execute' && request.method === 'POST') {
      const body = await readJsonBody(request);
      const agentId = body.agent_id == null ? null : requireAgentId(body.agent_id);
      const result = await gateway.execute({
        ownerId,
        actor: agentId ? { kind: 'agent', id: agentId } : actor,
        connectionId: String(body.connection_id ?? ''),
        capability: String(body.capability ?? ''),
        args: (body.args ?? {}) as Record<string, unknown>,
        approval: body.approval === true,
      });
      return json({ object: 'execution', ...result });
    }

    const agentPath = path.match(/^\/agents\/([^/]+)\/connections$/);
    if (agentPath && request.method === 'GET') {
      const agentId = requireAgentId(decodeURIComponent(agentPath[1]!));
      return json({ object: 'list', data: await gateway.refsForAgent(ownerId, agentId) });
    }

    return json({ error: { message: `no Storm Connect route for ${request.method} ${url.pathname}`, type: 'not_found' } }, 404);
  } catch (error) {
    return errorFrom(error);
  }
}
