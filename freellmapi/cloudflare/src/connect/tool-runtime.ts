/**
 * Storm Connect — agent runtime (Phase 3).
 *
 * The bridge between the Tool Registry and the Phase 1/2 Connect stack. Agents
 * discover services and capabilities from the live registries (never from a
 * hard-coded list) and execute them through the same ConnectGateway as the HTTP
 * surface, so permissions, the approval boundary, the vault and the audit log
 * are exactly the ones already proven for Phase 1/2.
 *
 * Rules kept here:
 *   - Discovery is a read-only projection: ids, labels, status and capability
 *     metadata. Configuration and credentials are never copied into a result.
 *   - Every outcome is structured ({ok, ...}); a connector failure is reported
 *     in-band and never thrown at the orchestration layer, so one failing
 *     service cannot corrupt an unrelated agent execution.
 *   - No per-agent connector allowlist. An agent that holds no grant row runs
 *     under the autonomous default ('restricted'), which lets reads and writes
 *     through but leaves destructive capabilities behind explicit approval.
 */

import {
  ConnectError,
  connectErrorStatus,
  type ConnectorCapability,
  type ConnectErrorCode,
  type ConnectionStatus,
} from './contracts';
import { ConnectionManager, type PublicConnection } from './connection-manager';
import { ConnectGateway } from './gateway';
import { ConnectionStore } from './store';
import { ConnectionRequestService, type ConnectionRequestView } from './requests';
import { discoverConnectionMethods } from './methods';
import { connectorRegistry } from './registry';
import type { GrantPermission } from './permissions';
import './connectors';

/** Attribution attached to every call so a mission can trace which step ran what. */
export interface ConnectExecutionContext {
  mission_id?: string;
  team_id?: string;
  task_id?: string;
  execution_id?: string;
  /** The team run the call belongs to — the durable link to the chat card. */
  run_id?: string;
}

export interface ConnectCapabilityView {
  id: string;
  description: string;
  access: ConnectorCapability['access'];
  args: string[];
  /** True when this call needs explicit approval in the caller's context. */
  requires_approval: boolean;
}

export interface ConnectServiceView {
  connection_id: string;
  connector_id: string;
  name: string;
  status: ConnectionStatus;
  /** 'explicit' = a grant row exists; 'autonomous_default' = no row. */
  grant_source: 'explicit' | 'autonomous_default';
  permission: GrantPermission;
  usable: boolean;
  last_error: string | null;
  capabilities: ConnectCapabilityView[];
}

export interface ConnectDiscoveryQuery {
  connectionId?: string;
  query?: string;
}

export interface ConnectExecuteRequest {
  agentId: string;
  connectionId: string;
  capability: string;
  args?: Record<string, unknown>;
  approval?: boolean;
  /**
   * Set by the autonomous mission cycle. `allow_sensitive` is not a human
   * approval, so a restricted (destructive) capability is blocked with a policy
   * code instead of being parked for one.
   */
  autonomous?: boolean;
  context?: ConnectExecutionContext;
}

export type ConnectCallResult =
  | {
      ok: true;
      connection_id: string;
      connector_id: string;
      capability: string;
      access: ConnectorCapability['access'];
      data: unknown;
    }
  | {
      ok: false;
      connection_id: string | null;
      capability: string | null;
      error: {
        code: ConnectErrorCode;
        message: string;
        status: number;
        retryable: boolean;
        /** Set when the caller can resolve it (approval, permission). */
        action?: 'request_approval' | 'choose_other_capability' | 'reconnect_service';
      };
    };

/** Codes worth retrying unchanged: transport-level failures, not request errors. */
const RETRYABLE: ReadonlySet<ConnectErrorCode> = new Set<ConnectErrorCode>([
  'connector_error',
  'connection_not_ready',
  'vault_unavailable',
]);

export function isRetryableConnectError(code: ConnectErrorCode): boolean {
  return RETRYABLE.has(code);
}

export interface ConnectToolRuntime {
  readonly ownerIdHint: string;
  /** Services and capabilities the agent can use right now. */
  discover(agentId: string, query?: ConnectDiscoveryQuery): Promise<ConnectServiceView[]>;
  /** One capability call through the real Gateway. */
  execute(request: ConnectExecuteRequest): Promise<ConnectCallResult>;
  /**
   * Sequential multi-step workflow. Every step is an independent gateway call;
   * a failing step is reported in place and execution either stops (default)
   * or continues, but never aborts the surrounding agent turn.
   */
  executeChain(request: {
    agentId: string;
    steps: Array<{ connection_id: string; capability: string; arguments?: Record<string, unknown>; approval?: boolean }>;
    approval?: boolean;
    autonomous?: boolean;
    context?: ConnectExecutionContext;
    continue_on_error?: boolean;
  }): Promise<{ ok: boolean; steps: ConnectCallResult[] }>;
  /** One-line-per-service digest for planner/supervisor prompts. */
  digest(agentId: string): Promise<string>;
  /**
   * Real connection methods for one service (read-only). The agent offers
   * these to the user; it never picks an auth method on their behalf.
   */
  discoverMethods(input: {
    query: string;
    userGoal?: string;
    requiredCapabilities?: string[];
    context?: ConnectExecutionContext;
  }): ReturnType<typeof discoverConnectionMethods>;
  /** Asks the user for a missing connector; the chat shows the card. */
  requestConnection(input: {
    agentId: string;
    connectorId: string;
    reason: string;
    permissions?: string[];
    context?: ConnectExecutionContext;
  }): Promise<{
    ok: boolean;
    already_connected: boolean;
    connection_id: string | null;
    connection_required: boolean;
    request: ConnectionRequestView | null;
  }>;
}

const RANK: Record<GrantPermission, number> = { read: 1, write: 2, restricted: 3 };

function asView(connection: PublicConnection, grant: GrantPermission | null): ConnectServiceView {
  const permission: GrantPermission = grant ?? 'restricted';
  const capabilities = connection.capabilities;
  return {
    connection_id: connection.id,
    connector_id: connection.connector_id,
    name: connection.name,
    status: connection.status,
    grant_source: grant ? 'explicit' : 'autonomous_default',
    permission,
    usable: connection.status === 'connected' && capabilities.length > 0,
    last_error: connection.last_error ?? null,
    capabilities: capabilities.map((capability) => ({
      id: capability.id,
      description: capability.description,
      access: capability.access,
      args: capability.args ?? [],
      requires_approval:
        capability.access === 'restricted' || RANK[permission] < RANK[capability.access],
    })),
  };
}

/**
 * Query words of three characters or more. An agent writes a phrase
 * ("github pending connection_request status"), not a single token, so a
 * whole-string match would hide every connection.
 */
function queryTokens(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((token) => token.length >= 3);
}

function matches(view: ConnectServiceView, query: string): boolean {
  const tokens = queryTokens(query);
  if (tokens.length === 0) return true;
  const identity = [view.connection_id, view.connector_id, view.name].join(' ').toLowerCase();
  if (tokens.some((token) => identity.includes(token))) return true;
  return view.capabilities.some((c) => tokens.some((token) => c.id.toLowerCase().includes(token)));
}

function narrowCapabilities(view: ConnectServiceView, query: string): ConnectServiceView {
  const tokens = queryTokens(query);
  const capabilities = view.capabilities.filter((c) =>
    tokens.some((token) => `${c.id} ${c.description}`.toLowerCase().includes(token)),
  );
  return { ...view, capabilities: capabilities.length > 0 ? capabilities : view.capabilities };
}

export class AgentConnectRuntime implements ConnectToolRuntime {
  readonly ownerIdHint: string;

  constructor(
    private readonly manager: ConnectionManager,
    private readonly store: ConnectionStore,
    private readonly gateway: ConnectGateway,
    ownerId: string,
    private readonly requests?: ConnectionRequestService,
  ) {
    this.ownerIdHint = ownerId;
  }

  /**
   * Read-only: which connection methods this service really has, from the
   * live registry — no auth method is chosen on the user's behalf.
   */
  discoverMethods(input: {
    query: string;
    userGoal?: string;
    requiredCapabilities?: string[];
    context?: ConnectExecutionContext;
  }): ReturnType<typeof discoverConnectionMethods> {
    return discoverConnectionMethods(
      {
        query: input.query,
        user_goal: input.userGoal ?? null,
        requested_capabilities: input.requiredCapabilities ?? [],
        mission_id: input.context?.mission_id ?? null,
        run_id: input.context?.run_id ?? null,
        context: {
          team_id: input.context?.team_id ?? null,
          task_id: input.context?.task_id ?? null,
        },
      },
      connectorRegistry,
      { has_module_runner: this.manager.hasModuleRunner() },
    );
  }

  /**
   * Asks the user, through the chat, for a connector this agent needs now.
   * Never writes a duplicate card: a live request for the same
   * (run, task, connector) is returned, and an existing usable connection
   * short-circuits with `already_connected` so the agent just proceeds.
   */
  async requestConnection(input: {
    agentId: string;
    connectorId: string;
    reason: string;
    permissions?: string[];
    context?: ConnectExecutionContext;
  }): Promise<{
    ok: boolean;
    already_connected: boolean;
    connection_id: string | null;
    connection_required: boolean;
    request: ConnectionRequestView | null;
  }> {
    if (!this.requests) throw new ConnectError('connector_error', 'connection requests are not enabled on this runtime', 503);
    const result = await this.requests.request({
      owner_id: this.ownerIdHint,
      connector_id: input.connectorId,
      agent_id: input.agentId,
      reason: input.reason,
      permissions: input.permissions,
      run_id: input.context?.run_id ?? null,
      mission_id: input.context?.mission_id ?? null,
      task_id: input.context?.task_id ?? null,
      resume_run_id: input.context?.run_id ?? null,
    });
    return {
      ok: result.already_connected,
      already_connected: result.already_connected,
      connection_id: result.connection_id,
      connection_required: !result.already_connected && result.request?.status === 'pending',
      request: result.request,
    };
  }

  async discover(agentId: string, query: ConnectDiscoveryQuery = {}): Promise<ConnectServiceView[]> {
    const connections = await this.manager.list(this.ownerIdHint);
    const views: ConnectServiceView[] = [];
    for (const connection of connections) {
      if (connection.status === 'disabled') continue;
      if (query.connectionId && connection.id !== query.connectionId) continue;
      const grant = await this.store.getGrant(this.ownerIdHint, connection.id, agentId);
      let view = asView(connection, grant?.permission ?? null);
      if (query.query) {
        if (!matches(view, query.query)) continue;
        view = narrowCapabilities(view, query.query);
      }
      views.push(view);
    }
    return views;
  }

  async execute(request: ConnectExecuteRequest): Promise<ConnectCallResult> {
    const autonomous = request.autonomous === true;
    try {
      const result = await this.gateway.execute({
        ownerId: this.ownerIdHint,
        actor: { kind: 'agent', id: request.agentId },
        connectionId: request.connectionId,
        capability: request.capability,
        args: request.args ?? {},
        // An autonomous mission never carries a human approval: restricted
        // capabilities are refused below, before they can run.
        approval: autonomous ? false : request.approval === true,
        // Autonomous policy: an explicit grant row still narrows the agent.
        defaultAgentGrant: 'restricted',
        context: request.context
          ? {
              mission_id: request.context.mission_id,
              team_id: request.context.team_id,
              task_id: request.context.task_id,
              execution_id: request.context.execution_id,
            }
          : undefined,
      });
      return {
        ok: true,
        connection_id: result.connection_id,
        connector_id: result.connector_id,
        capability: result.capability,
        access: result.access,
        data: result.data,
      };
    } catch (error) {
      const code: ConnectErrorCode = error instanceof ConnectError ? error.code : 'connector_error';
      const status = error instanceof ConnectError ? error.status : connectErrorStatus('connector_error');
      const message = error instanceof Error ? error.message : String(error);
      if (autonomous && code === 'needs_approval') {
        return {
          ok: false,
          connection_id: request.connectionId ?? null,
          capability: request.capability ?? null,
          error: {
            code: 'POLICY_DESTRUCTIVE_CAPABILITY',
            message: `'${request.capability ?? 'capability'}' is restricted (destructive); the autonomous policy blocked it and no approval is requested`,
            status: 403,
            retryable: false,
          },
        };
      }
      const action: 'request_approval' | 'choose_other_capability' | 'reconnect_service' | undefined =
        code === 'needs_approval'
          ? 'request_approval'
          : code === 'unknown_capability'
            ? 'choose_other_capability'
            : code === 'connection_not_ready'
              ? 'reconnect_service'
              : undefined;
      return {
        ok: false,
        connection_id: request.connectionId ?? null,
        capability: request.capability ?? null,
        error: {
          code,
          message,
          status,
          retryable: isRetryableConnectError(code),
          ...(action ? { action } : {}),
        },
      };
    }
  }

  async executeChain(request: {
    agentId: string;
    steps: Array<{ connection_id: string; capability: string; arguments?: Record<string, unknown>; approval?: boolean }>;
    approval?: boolean;
    autonomous?: boolean;
    context?: ConnectExecutionContext;
    continue_on_error?: boolean;
  }): Promise<{ ok: boolean; steps: ConnectCallResult[] }> {
    const results: ConnectCallResult[] = [];
    for (const step of request.steps) {
      const result = await this.execute({
        agentId: request.agentId,
        connectionId: step.connection_id,
        capability: step.capability,
        args: step.arguments ?? {},
        approval: step.approval === true || request.approval === true,
        autonomous: request.autonomous === true,
        context: request.context,
      });
      results.push(result);
      if (!result.ok && request.continue_on_error !== true) break;
    }
    return { ok: results.length > 0 && results.every((r) => r.ok), steps: results };
  }

  async digest(agentId: string): Promise<string> {
    const services = await this.discover(agentId);
    if (services.length === 0) return 'No external services are connected for this workspace.';
    return services
      .map(
        (s) =>
          `- ${s.name} (connection_id=${s.connection_id}, connector=${s.connector_id}, status=${s.status}, permission=${s.permission}): ${s.capabilities.map((c) => `${c.id}[${c.access}]`).join(', ') || 'no capabilities'}${s.usable ? '' : ' — not usable until reconnected'}`,
      )
      .join('\n');
  }
}

/** Builds the runtime from the same store/manager/gateway the HTTP surface uses. */
export function createConnectRuntime(options: {
  store: ConnectionStore;
  manager: ConnectionManager;
  gateway: ConnectGateway;
  ownerId: string;
  requests?: ConnectionRequestService;
}): AgentConnectRuntime {
  return new AgentConnectRuntime(options.manager, options.store, options.gateway, options.ownerId, options.requests);
}

/**
 * The single-tenant owner every surface falls back to. It is deliberately NOT
 * derived from a client-supplied identity header: until the public-release
 * authentication gate lands, the inference key holder is the trust boundary.
 */
export function connectOwnerIdFrom(env: { CONNECT_OWNER_ID?: string }): string {
  const configured = env.CONNECT_OWNER_ID?.trim();
  return configured && /^[a-z0-9._@-]{1,64}$/i.test(configured) ? configured.toLowerCase() : 'owner';
}
