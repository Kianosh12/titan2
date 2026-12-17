import { ORCHESTRATOR_URL, UNIFIED_API_KEY } from "../data/mock";

/**
 * Client for the Storm Connect Connections Center (Phase 4). Every type mirrors
 * the real backend contracts in `freellmapi/cloudflare/src/connect/*` — the UI
 * renders only what the server returns and never sees credential values.
 */

export type ConnectionStatus = "pending" | "connected" | "expired" | "disabled" | "error";
export type ConnectorAccess = "read" | "write" | "restricted";

export interface ConnectorCapabilityMeta {
  id: string;
  description: string;
  access: ConnectorAccess;
  input_schema?: Record<string, unknown> | null;
}

export interface ConnectorSummary {
  id: string;
  label: string;
  description: string;
  auth: string;
  credential_fields?: string[];
  capabilities: ConnectorCapabilityMeta[];
  supports: Record<string, unknown>;
}

export interface PublicConnection {
  id: string;
  connector_id: string;
  name: string;
  config: Record<string, unknown>;
  status: ConnectionStatus;
  credential_fields: string[];
  owner_id: string;
  last_error: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuditEntry {
  id: number;
  owner_id: string;
  connection_id: string | null;
  actor_kind: string;
  actor_id: string | null;
  action: string;
  capability: string | null;
  outcome: "ok" | "denied" | "error";
  error_code: string | null;
  error_message: string | null;
  duration_ms: number | null;
  mission_id: string | null;
  team_id: string | null;
  detail: Record<string, unknown> | null;
  created_at: string;
}

export interface ConnectionsOverview {
  object: "overview";
  connectors_available: number;
  connections: {
    total: number;
    connected: number;
    disconnected: number;
    failed: number;
    expired: number;
    pending: number;
    disabled: number;
  };
  recent_activity: AuditEntry[];
}

export interface ConnectApiError extends Error {
  status: number;
  type: string;
}

/** Phase 3B read models, mirroring `src/connect/lifecycle.ts` and `verification.ts`. */
export type OperationalState =
  | "unconfigured"
  | "discovering"
  | "auth_required"
  | "testing"
  | "degraded"
  | "recovering"
  | "ready";

export type CapabilityVerificationStatus =
  | "discovered"
  | "documented"
  | "configured"
  | "tested"
  | "verified"
  | "unavailable";

export interface HealthSnapshotView {
  last_checked_at: string | null;
  last_ok_at: string | null;
  failure_kind: string | null;
  last_message: string | null;
  consecutive_failures: number;
}

export interface HealthView {
  object: "health";
  status: ConnectionStatus;
  connection: PublicConnection;
  operational_state: OperationalState;
  health: HealthSnapshotView;
}

export interface CapabilityOffer {
  connection_id: string;
  connector_id: string;
  connection_status: string;
  capability_id: string;
  description: string;
  access: ConnectorAccess;
  risk_level: string;
  verification_status: CapabilityVerificationStatus;
  stale: boolean;
  last_verified_at: string | null;
  score: number;
}

export interface ConnectionCapabilityView {
  provider: string;
  connection_id: string;
  capability_id: string;
  action: string | null;
  description: string;
  access: ConnectorAccess;
  required_scopes: string[];
  input_schema: Record<string, unknown> | null;
  output_schema: Record<string, unknown> | null;
  risk_level: string | null;
  availability: "available" | "unavailable" | "unknown";
  verification_status: CapabilityVerificationStatus;
  source: string;
  detail: string | null;
  updated_at: string | null;
}

export interface VerificationRecord {
  connection_id: string;
  owner_id: string;
  capability_id: string;
  verification_status: CapabilityVerificationStatus;
  source: "execution" | "recovery" | "health" | "discovery";
  evidence: string;
  verified_at: string;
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

export interface CapabilityHistoryView {
  object: "capability_history";
  connection_id: string;
  capability_id: string;
  history: VerificationRecord[];
  last_execution: ExecutionRow | null;
}

export interface RecoveryStepView {  attempt: number;
  delay_ms: number;
  decision: { action: string; reason?: string };
  failure?: { category: string; retryable: boolean; message?: string } | null;
}

export interface ActionExecutionView {
  object: "action_result";
  ok: boolean;
  connection_id: string | null;
  capability: string;
  data?: unknown;
  attempts: number;
  duration_ms: number;
  idempotent_replay: boolean;
  steps: RecoveryStepView[];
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
  selection: string | null;
}

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${ORCHESTRATOR_URL}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(UNIFIED_API_KEY ? { authorization: `Bearer ${UNIFIED_API_KEY}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") throw err;
    throw Object.assign(new Error("backend not reachable"), { status: 0, type: "network_error" }) as ConnectApiError;
  }
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    const error = (parsed as { error?: { message?: string; type?: string } } | null)?.error;
    throw Object.assign(new Error(error?.message ?? `HTTP ${res.status}`), {
      status: res.status,
      type: error?.type ?? "unknown_error",
    }) as ConnectApiError;
  }
  return parsed as T;
}

function qs(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const s = search.toString();
  return s ? `?${s}` : "";
}

export type ConnectionMethodKind = "oauth2" | "api_token" | "ssh" | "browser_session" | "none";

/** One real, discoverable way to connect a service (Phase 7). */
export interface ConnectionMethodOption {
  id: ConnectionMethodKind;
  label: string;
  description: string;
  implemented: boolean;
  runnable_now: boolean;
  requires_credential: boolean;
  requires_provider_setup: boolean;
  prerequisites: string[];
  credential_fields: string[];
  capabilities: string[];
  limitations: string[];
  requires_user_action: boolean;
  security: "high" | "medium" | "low";
  score: number;
  recommended: boolean;
  unavailable_reason: string | null;
}

export interface ConnectionDiscovery {
  object: "connection_discovery";
  intent: {
    intent_id: string;
    connector_id: string;
    provider: string;
    user_goal: string;
    requested_capabilities: string[];
    mission_id: string | null;
    run_id: string | null;
    confidence: number;
  } | null;
  connector_id: string | null;
  connector_label: string | null;
  needs_clarification: boolean;
  question: string | null;
  candidates: { connector_id: string; label: string }[];
  methods: ConnectionMethodOption[];
  recommended_method: ConnectionMethodKind | null;
  sources: string[];
  generated_at: string;
  /** Present on the per-request view: the request this discovery belongs to. */
  request_id?: string;
  status?: ConnectionRequestStatus;
}

export interface ConnectionMethodSelection {
  object: "connection_method_selection";
  request_id: string | null;
  connector_id: string | null;
  connector_label: string | null;
  method: ConnectionMethodKind;
  implemented: boolean;
  runnable_now: boolean;
  credential_fields: string[];
  capabilities: string[];
  authorization: { method: string; authorization_url: string | null; fields: string[] };
  selected_at: string;
}

export const connectionsApi = {
  listConnectors: (signal?: AbortSignal) =>
    request<{ object: "list"; data: ConnectorSummary[] }>("GET", "/v1/connect/connectors", undefined, signal),

  overview: (signal?: AbortSignal) =>
    request<ConnectionsOverview>("GET", "/v1/connect/overview", undefined, signal),

  listConnections: (signal?: AbortSignal) =>
    request<{ object: "list"; data: PublicConnection[] }>("GET", "/v1/connect/connections", undefined, signal),

  getConnection: (id: string, signal?: AbortSignal) =>
    request<{ object: "connection"; connection: PublicConnection }>(
      "GET",
      `/v1/connect/connections/${encodeURIComponent(id)}`,
      undefined,
      signal,
    ),

  createConnection: (input: {
    connector_id: string;
    name: string;
    config?: Record<string, unknown>;
    credentials?: Record<string, string>;
    test?: boolean;
  }) => request<{ object: "connection"; connection: PublicConnection }>("POST", "/v1/connect/connections", input),

  updateConnection: (
    id: string,
    patch: { name?: string; config?: Record<string, unknown>; credentials?: Record<string, string> },
  ) => request<{ object: "connection"; connection: PublicConnection }>(
    "PATCH",
    `/v1/connect/connections/${encodeURIComponent(id)}`,
    patch,
  ),

  testConnection: (id: string) =>
    request<{ object: "test"; ok: boolean; message: string | null; details: unknown }>(
      "POST",
      `/v1/connect/connections/${encodeURIComponent(id)}/test`,
      {},
    ),

  refreshConnection: (id: string) =>
    request<{ object: "connection"; connection: PublicConnection }>(
      "POST",
      `/v1/connect/connections/${encodeURIComponent(id)}/refresh`,
      {},
    ),

  health: (id: string) =>
    request<{ object: "health"; status: ConnectionStatus; checked_at: string; message: string | null; connection: PublicConnection }>(
      "POST",
      `/v1/connect/connections/${encodeURIComponent(id)}/health`,
      {},
    ),

  /** Persisted health evidence plus the derived operational state (no live probe). */
  healthSnapshot: (id: string, signal?: AbortSignal) =>
    request<HealthView>(
      "GET",
      `/v1/connect/connections/${encodeURIComponent(id)}/health`,
      undefined,
      signal,
    ),

  capabilityStates: (id: string, signal?: AbortSignal) =>
    request<{ object: "capabilities"; connection_id: string; connector_id: string; capabilities: ConnectionCapabilityView[] }>(
      "GET",
      `/v1/connect/connections/${encodeURIComponent(id)}/capabilities`,
      undefined,
      signal,
    ),

  /** Phase 3B — live capability catalog across every connection the owner holds. */
  catalog: (query = "", signal?: AbortSignal) =>
    request<{ object: "catalog"; count: number; data: CapabilityOffer[] }>(
      "GET",
      `/v1/connect/catalog${qs({ q: query })}`,
      undefined,
      signal,
    ),

  capabilityHistory: (connectionId: string, capabilityId: string, signal?: AbortSignal) =>
    request<CapabilityHistoryView>(
      "GET",
      `/v1/connect/connections/${encodeURIComponent(connectionId)}/history/${encodeURIComponent(capabilityId)}`,
      undefined,
      signal,
    ),

  executeAction: (input: {
    capability: string;
    connection_id?: string;
    agent_id?: string;
    arguments?: Record<string, unknown>;
    approval?: boolean;
    idempotency_key?: string;
    timeout_ms?: number;
    max_attempts?: number;
  }) => request<ActionExecutionView>("POST", "/v1/connect/actions/execute", input),

  setStatus: (id: string, status: "disabled" | "connected") =>
    request<{ object: "connection"; connection: PublicConnection }>(
      "POST",
      `/v1/connect/connections/${encodeURIComponent(id)}/${status === "disabled" ? "disable" : "enable"}`,
      {},
    ),

  deleteConnection: (id: string) => request<{ object: "connection"; deleted: boolean }>(
    "DELETE",
    `/v1/connect/connections/${encodeURIComponent(id)}`,
  ),

  connectionAudit: (id: string, afterId?: number) =>
    request<{ object: "list"; data: AuditEntry[]; next_after_id: number | null }>(
      "GET",
      `/v1/connect/connections/${encodeURIComponent(id)}/audit${qs({ after_id: afterId })}`,
      undefined,
    ),

  audit: (filters: {
    connector?: string;
    agent?: string;
    outcome?: string;
    capability?: string;
    since?: string;
    until?: string;
    limit?: number;
    after_id?: number;
  }, signal?: AbortSignal) =>
    request<{ object: "list"; data: AuditEntry[]; next_after_id: number | null }>(
      "GET",
      `/v1/connect/audit${qs(filters)}`,
      undefined,
      signal,
    ),

  listGrants: (id: string) =>
    request<{ object: "list"; data: Array<{ agent_id: string; access: string; created_at: string }> }>(
      "GET",
      `/v1/connect/connections/${encodeURIComponent(id)}/grants`,
      undefined,
    ),

  /**
   * Inline connection requests (Phase 5). One request = one chat card; a live
   * request for the same run/connector is returned instead of a duplicate.
   */
  getRequest: (id: string, signal?: AbortSignal) =>
    request<ConnectionRequestView>(
      "GET",
      `/v1/connect/requests/${encodeURIComponent(id)}`,
      undefined,
      signal,
    ),

  listRequests: (
    filters: { run_id?: string; mission_id?: string; status?: ConnectionRequestStatus } = {},
    signal?: AbortSignal,
  ) =>
    request<{ object: "list"; data: ConnectionRequestView[] }>(
      "GET",
      `/v1/connect/requests${qs(filters)}`,
      undefined,
      signal,
    ),

  denyRequest: (id: string, reason?: string) =>
    request<ConnectionRequestView>(
      "POST",
      `/v1/connect/requests/${encodeURIComponent(id)}/deny`,
      reason ? { reason } : {},
    ),

  /** Read-only discovery for a request's connector — refresh/SSE-drop safe. */
  requestDiscovery: (id: string, signal?: AbortSignal) =>
    request<ConnectionDiscovery>(
      "GET",
      `/v1/connect/requests/${encodeURIComponent(id)}/discovery`,
      undefined,
      signal,
    ),

  discover: (input: {
    query?: string;
    connector_id?: string;
    user_goal?: string;
    requested_capabilities?: string[];
    mission_id?: string | null;
    run_id?: string | null;
  }, signal?: AbortSignal) => request<ConnectionDiscovery>("POST", "/v1/connect/discovery", input, signal),

  selectMethod: (input: { service: string; method: ConnectionMethodKind; request_id?: string }) =>
    request<ConnectionMethodSelection>("POST", "/v1/connect/discovery/select", input),
};

export type ConnectionRequestStatus = "pending" | "connected" | "denied" | "expired";

/** Mirror of the server's `ConnectionRequestView`; never carries credentials. */
export interface ConnectionRequestView {
  object: "connection_request";
  id: string;
  connector_id: string;
  connector_label: string;
  agent_id: string;
  run_id: string | null;
  mission_id: string | null;
  task_id: string | null;
  reason: string;
  permissions: string[];
  status: ConnectionRequestStatus;
  connection_id: string | null;
  requested_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  resume_run_id: string | null;
  /** Auth method the user picked, persisted server-side on the request. */
  selected_method?: ConnectionMethodKind | null;
  /** Shared connection protocol (Phase 6): one card renders any connector. */
  request_id: string;
  service: string;
  provider: string;
  required_capabilities: string[];
  authorization: {
    method: "api_token" | "oauth2" | "ssh" | "none" | "generic" | "browser_session";
    authorization_url: string | null;
    fields: string[];
  };
  created_at: string;
}
