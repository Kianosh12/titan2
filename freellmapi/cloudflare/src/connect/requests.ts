/**
 * Storm Connect — inline connection requests (Phase 5).
 *
 * An agent asks for a connector it needs while a mission is running; the chat
 * shows one card per request and the run waits. This service is the only place
 * that creates, reconciles and denies those requests, and every answer is the
 * same public shape the chat card renders, so the UI never reads the D1 row.
 *
 * Reuse, never a parallel stack: resolution goes through the live
 * ConnectionManager (a real `connected` connection for the same connector_id),
 * the audit log is the Phase 1 one, and credentials stay in the Vault.
 */

import { ConnectError } from './contracts';
import type { ConnectorAuthMethod } from './contracts';
import type { ConnectorRegistry } from './registry';
import type { ConnectionManager } from './connection-manager';
import type { ConnectionRequestRow, ConnectionStore } from './store';

/**
 * Credential field the connection-create API expects for each auth method. The
 * same mapping the Connections Center form uses, kept here so the inline card
 * no longer has to guess from the connector summary.
 */
const CREDENTIAL_FIELDS: Record<ConnectorAuthMethod, string[]> = {
  api_token: ['token'],
  oauth2: ['access_token'],
  ssh: ['private_key'],
  browser_session: [],
  none: [],
  generic: ['token'],
};

/**
 * How the user authorizes a connector, taken from the live registry entry —
 * never from a hardcoded per-service list. `authorization_url` is non-null only
 * when the connector itself performs a provider-side authorization redirect.
 */
export interface ConnectionAuthorization {
  method: ConnectorAuthMethod;
  authorization_url: string | null;
  fields: string[];
}

export const MAX_REASON = 600;

export interface ConnectionRequestView {
  object: 'connection_request';
  id: string;
  connector_id: string;
  connector_label: string;
  agent_id: string;
  run_id: string | null;
  mission_id: string | null;
  task_id: string | null;
  reason: string;
  /** Capability ids the agent asked for; `requested_permissions` is the UI name. */
  permissions: string[];
  status: 'pending' | 'connected' | 'denied' | 'expired';
  connection_id: string | null;
  requested_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  resume_run_id: string | null;
  /** Auth method the user picked for this request, read back from the ledger. */
  selected_method?: string | null;
  /**
   * Shared connection protocol (Phase 6). These are aliases of the fields
   * above under the names the agent, the SSE event and every connector-agnostic
   * UI consumer use, so one card renders any registered connector.
   */
  request_id: string;
  service: string;
  provider: string;
  required_capabilities: string[];
  authorization: ConnectionAuthorization;
  created_at: string;
}

export interface DenialNote {
  request_id: string;
  connector_id: string;
  connector_label: string;
  agent_id: string;
  task_id: string | null;
  permissions: string[];
  reason: string;
  run_id: string | null;
}

export interface RequestConnectionInput {
  owner_id: string;
  connector_id: string;
  agent_id: string;
  reason: string;
  permissions?: string[];
  run_id?: string | null;
  mission_id?: string | null;
  task_id?: string | null;
  resume_run_id?: string | null;
}

export interface RequestConnectionResult {
  /** True when a usable connection already existed, so no card is shown. */
  already_connected: boolean;
  request: ConnectionRequestView | null;
  connection_id: string | null;
}

const PERMISSION_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const AGENT_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/**
 * An agent writes "project.list" for "projects.list". Accept only a variant
 * that names exactly one declared capability, so an ambiguous guess is still
 * refused rather than silently widened.
 */
function pluralTolerantMatch<T>(id: string, byId: Map<string, T>): string | null {
  if (byId.has(id)) return id;
  const segments = id.split('.');
  const variants: string[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i]!;
    const swapped = segment.endsWith('s') ? segment.slice(0, -1) : `${segment}s`;
    variants.push([...segments.slice(0, i), swapped, ...segments.slice(i + 1)].join('.'));
  }
  const hits = [...new Set(variants.filter((v) => byId.has(v)))];
  return hits.length === 1 ? hits[0]! : null;
}

function parsePermissions(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export class ConnectionRequestService {
  constructor(
    private readonly store: ConnectionStore,
    private readonly manager: ConnectionManager,
    private readonly registry: ConnectorRegistry,
    private readonly newId: () => string = () => `crq_${crypto.randomUUID()}`,
  ) {}

  private label(connectorId: string): string {
    return this.registry.get(connectorId)?.label ?? connectorId;
  }

  toView(row: ConnectionRequestRow): ConnectionRequestView {
    const permissions = parsePermissions(row.permissions);
    const label = this.label(row.connector_id);
    const auth = this.registry.get(row.connector_id)?.auth ?? 'generic';
    return {
      object: 'connection_request',
      id: row.id,
      connector_id: row.connector_id,
      connector_label: label,
      agent_id: row.agent_id,
      run_id: row.run_id,
      mission_id: row.mission_id,
      task_id: row.task_id,
      reason: row.reason,
      permissions,
      status: row.status,
      connection_id: row.connection_id,
      requested_at: row.requested_at,
      resolved_at: row.resolved_at,
      resolved_by: row.resolved_by,
      resume_run_id: row.resume_run_id,
      request_id: row.id,
      service: row.connector_id,
      provider: label,
      required_capabilities: permissions,
      authorization: {
        method: auth,
        // No shipped connector performs a provider-side authorization redirect;
        // when one does, it must supply the URL itself rather than the UI guess.
        authorization_url: null,
        fields: CREDENTIAL_FIELDS[auth],
      },
      created_at: row.requested_at,
    };
  }

  /**
   * Creates (or returns) the live request. If a connected connection for the
   * connector already exists nothing is written: the agent is told to use it
   * and the chat shows no card (acceptance: no card when already connected).
   */
  async request(input: RequestConnectionInput): Promise<RequestConnectionResult> {
    const connectorId = String(input.connector_id ?? '').trim().toLowerCase();
    if (!this.registry.get(connectorId)) {
      throw new ConnectError('unknown_connector', `connector '${connectorId}' is not registered`, 404);
    }
    if (!AGENT_RE.test(input.agent_id)) {
      throw new ConnectError('invalid_request', "'agent_id' is not a valid agent id", 400);
    }
    const reason = String(input.reason ?? '').trim();
    if (reason.length === 0 || reason.length > MAX_REASON) {
      throw new ConnectError('invalid_request', `'reason' must be 1-${MAX_REASON} characters`, 400);
    }
    const capabilities = this.registry.get(connectorId)!.getCapabilities();
    const byId = new Map(capabilities.map((c) => [c.id, c]));
    const permissions: string[] = [];
    for (const raw of input.permissions ?? []) {
      const id = String(raw ?? '').trim();
      if (!PERMISSION_RE.test(id)) {
        throw new ConnectError('invalid_request', `'permissions' contains '${id}', which is not a capability id`, 400);
      }
      const resolved = pluralTolerantMatch(id.toLowerCase(), byId);
      if (!resolved) {
        const available = [...byId.keys()].slice(0, 12).join(', ');
        throw new ConnectError(
          'invalid_request',
          `'permissions' contains '${id}', which connector '${connectorId}' does not expose (valid ids: ${available})`,
          400,
        );
      }
      if (!permissions.includes(resolved)) permissions.push(resolved);
    }

    const live = await this.connectedConnectionId(input.owner_id, connectorId);
    if (live) return { already_connected: true, request: null, connection_id: live };

    // Asking for the same unmet connector twice in one run is one request: an
    // agent can re-issue the tool call, and a second card (with a second id)
    // would duplicate an action the user has not even seen yet.
    if (input.run_id) {
      const pending = await this.store.listRequests(input.owner_id, {
        run_id: input.run_id,
        status: 'pending',
      });
      const existing = pending.find(
        (r) =>
          r.connector_id === connectorId &&
          r.agent_id === input.agent_id &&
          (r.task_id ?? null) === (input.task_id ?? null),
      );
      if (existing) {
        return { already_connected: false, request: this.toView(existing), connection_id: existing.connection_id };
      }
    }

    const row = await this.store.upsertRequest({
      id: this.newId(),
      owner_id: input.owner_id,
      connector_id: connectorId,
      agent_id: input.agent_id,
      run_id: input.run_id ?? null,
      mission_id: input.mission_id ?? null,
      task_id: input.task_id ?? null,
      reason,
      permissions,
      resume_run_id: input.resume_run_id ?? null,
    });
    return { already_connected: row.status === 'connected', request: this.toView(row), connection_id: row.connection_id };
  }

  /** Reads one request, first reconciling a pending one against live state. */
  async get(ownerId: string, id: string): Promise<ConnectionRequestView | null> {
    const row = await this.store.getRequest(ownerId, id);
    if (!row) return null;
    return this.toView(await this.reconcile(ownerId, row));
  }

  async list(
    ownerId: string,
    filter: { run_id?: string; mission_id?: string; status?: 'pending' | 'connected' | 'denied' | 'expired' } = {},
  ): Promise<ConnectionRequestView[]> {
    const rows = await this.store.listRequests(ownerId, filter);
    const out: ConnectionRequestView[] = [];
    for (const row of rows) out.push(this.toView(await this.reconcile(ownerId, row)));
    return out;
  }

  /**
   * A pending request whose connector is now connected flips to `connected`
   * and remembers which connection satisfied it. Idempotent.
   */
  async reconcile(ownerId: string, row: ConnectionRequestRow): Promise<ConnectionRequestRow> {
    if (row.status !== 'pending') return row;
    const connectionId = await this.connectedConnectionId(ownerId, row.connector_id);
    if (!connectionId) return row;
    await this.store.resolveRequest(ownerId, row.id, 'connected', {
      connection_id: connectionId,
      resolved_by: 'system',
    });
    return (await this.store.getRequest(ownerId, row.id)) ?? row;
  }

  /** User refused the request: the agent gets `denied` and must adapt. */
  async deny(ownerId: string, id: string, actorId: string): Promise<ConnectionRequestView> {
    const row = await this.store.getRequest(ownerId, id);
    if (!row) throw new ConnectError('not_found', `connection request '${id}' was not found`, 404);
    if (row.status === 'pending') {
      await this.store.resolveRequest(ownerId, id, 'denied', { resolved_by: actorId });
    }
    const after = await this.store.getRequest(ownerId, id);
    return this.toView(after ?? row);
  }

  /** Called by the connection-create route so every waiting card flips at once. */
  async onConnectionCreated(ownerId: string, connectorId: string, connectionId: string, actorId: string): Promise<number> {
    return this.store.resolveRequestsForConnector(ownerId, connectorId, connectionId, actorId);
  }

  /**
   * The refusals a resumed run has to hear about: one note per denied request,
   * so the orchestrator can tell that agent that the connector is off limits,
   * at the same run id, without issuing any grant.
   */
  async deniedNotes(ownerId: string, runId: string): Promise<DenialNote[]> {
    return deniedNotesForRun(this.store, this.registry, ownerId, runId);
  }

  private async connectedConnectionId(ownerId: string, connectorId: string): Promise<string | null> {
    const connections = await this.manager.list(ownerId);
    const usable = connections.find((c) => c.connector_id === connectorId && c.status === 'connected');
    return usable?.id ?? null;
  }
}

/**
 * The refusals a resumed run has to hear about: one note per denied request, so
 * the orchestrator can tell that agent the connector is off limits — at the same
 * run id and without issuing any grant. Module-level so the worker can load it
 * without building a connection manager.
 */
export async function deniedNotesForRun(
  store: ConnectionStore,
  registry: ConnectorRegistry,
  ownerId: string,
  runId: string,
): Promise<DenialNote[]> {
  const rows = await store.listRequests(ownerId, { run_id: runId, status: 'denied', limit: 200 });
  return rows.map((row) => ({
    request_id: row.id,
    connector_id: row.connector_id,
    connector_label: registry.get(row.connector_id)?.label ?? row.connector_id,
    agent_id: row.agent_id,
    task_id: row.task_id,
    permissions: parsePermissions(row.permissions),
    reason: row.reason,
    run_id: row.run_id,
  }));
}
