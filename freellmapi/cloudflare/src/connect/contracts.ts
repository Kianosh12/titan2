/**
 * Storm Connect — the connector contract (Phase 1).
 *
 * One connector = one external service class (a real provider, an SSH host, an
 * API, …). The contract is fixed here so Phase 2 connectors and the Tool
 * Gateway agree on a single shape:
 *
 *   connect · disconnect · authenticate · refresh · testConnection
 *   getCapabilities · execute · getStatus
 *
 * `connect`, `disconnect`, `refresh` and `getStatus` are optional because many
 * services are stateless (a bearer token needs no session); the Connection
 * Manager supplies honest defaults for them (see connection-manager.ts).
 * `authenticate`, `testConnection`, `getCapabilities` and `execute` are
 * required and are enforced by the Connector Registry.
 *
 * Capabilities declare the access class the gateway enforces:
 *   read       — observe only (list, get, search)
 *   write      — create/update inside the service
 *   restricted — destructive or irreversible (delete, transfer, deploy)
 */

export const CONNECTOR_CONTRACT_VERSION = 1;

export type ConnectorAccess = 'read' | 'write' | 'restricted';

export type CapabilityRiskLevel = 'low' | 'medium' | 'high' | 'critical';

/**
 * How much is actually known about a capability. Static declarations can never
 * exceed `documented`; `tested` and `verified` come only from a real gateway
 * execution (verified additionally requires the output to match its schema).
 */
export type CapabilityVerificationStatus =
  | 'discovered'
  | 'documented'
  | 'configured'
  | 'tested'
  | 'verified'
  | 'unavailable';

export type CapabilitySource = 'declared' | 'documented' | 'openapi' | 'execution' | 'recovery';

export interface ConnectorCapability {
  /** Stable id inside the connector, e.g. `issues.create`. */
  id: string;
  description: string;
  access: ConnectorAccess;
  /** Advisory argument names; the connector validates the real payload. */
  args?: string[];
  /** Phase 3A — all optional so existing connectors and consumers keep working. */
  provider?: string;
  action?: string;
  required_scopes?: string[];
  input_schema?: Record<string, unknown>;
  output_schema?: Record<string, unknown>;
  risk_level?: CapabilityRiskLevel;
  /**
   * Setup capability that may run while the connection is still `pending` —
   * only for establishing a session (MTProto login). Never a data operation.
   */
  bootstrap?: boolean;
  availability?: 'available' | 'unavailable' | 'unknown';
  /** Static maximum is `documented`; `tested`/`verified` are rejected here. */
  verification_status?: CapabilityVerificationStatus;
  source?: CapabilitySource;
}

export type ConnectorAuthMethod = 'api_token' | 'oauth2' | 'ssh' | 'none' | 'generic' | 'browser_session';

export type ConnectionStatus = 'pending' | 'connected' | 'expired' | 'disabled' | 'error';

/**
 * What an agent sees: an opaque reference plus the capabilities it may ask for.
 * It never carries credentials, endpoints with embedded tokens, or ciphertext.
 */
export interface ConnectionRef {
  connection_id: string;
  connector_id: string;
  name: string;
  status: ConnectionStatus;
  capabilities: ConnectorCapability[];
}

export interface ConnectorContext {
  connection_id: string;
  /** Non-secret settings stored with the connection. */
  config: Record<string, unknown>;
  /** Decrypted credentials. They live inside the worker only and never reach a model or a tool result. */
  credentials: Readonly<Record<string, string>>;
  fetchImpl: typeof fetch;
  signal?: AbortSignal;
  /**
   * Bridge-side module runner (Terminal/Browser engines), for sources that must
   * execute outside the Worker (Phase 4C CLI/SDK, Phase 4D browser sessions).
   * Absent when no bridge is configured: those connectors fail loudly, never
   * pretending to run.
   */
  module?: (engine: string, op: string, args: Record<string, unknown>) => Promise<unknown>;
}

export interface AuthResult {
  status: ConnectionStatus;
  message?: string;
  /** New/updated credential fields to re-seal (e.g. a rotated OAuth refresh token). */
  credentials?: Record<string, string>;
  expires_at?: string;
}

export interface TestResult {
  ok: boolean;
  message?: string;
  /** Non-secret diagnostic details (latency, account label, scopes). */
  details?: Record<string, unknown>;
}

export interface StatusResult {
  status: ConnectionStatus;
  message?: string;
  details?: Record<string, unknown>;
}

export interface Connector {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly auth: ConnectorAuthMethod;
  /** Vault field names the connect form collects when they differ from the auth default. */
  readonly credential_fields?: readonly string[];
  getCapabilities(): ConnectorCapability[];
  authenticate(ctx: ConnectorContext): Promise<AuthResult>;
  testConnection(ctx: ConnectorContext): Promise<TestResult>;
  execute(capability: string, args: Record<string, unknown>, ctx: ConnectorContext): Promise<unknown>;
  /** Establish a session; omit for stateless services. */
  connect?(ctx: ConnectorContext): Promise<AuthResult>;
  refresh?(ctx: ConnectorContext): Promise<AuthResult>;
  disconnect?(ctx: ConnectorContext): Promise<void>;
  getStatus?(ctx: ConnectorContext): Promise<StatusResult>;
  /**
   * Phase 3A — opt in to proactive expiry: `'provider'` means `expires_at`
   * comes from the provider and may be trusted for expiry detection.
   */
  readonly expiry_metadata?: 'provider';
}

export const CONNECTOR_CONTRACT_METHODS = [
  'connect',
  'disconnect',
  'authenticate',
  'refresh',
  'testConnection',
  'getCapabilities',
  'execute',
  'getStatus',
] as const;

const REQUIRED_METHODS = ['authenticate', 'testConnection', 'getCapabilities', 'execute'] as const;

/** Returns the contract violations of a candidate connector; empty = conforming. */
export function connectorContractProblems(connector: Connector): string[] {
  const problems: string[] = [];
  const candidate = connector as unknown as Record<string, unknown>;
  for (const method of REQUIRED_METHODS) {
    if (typeof candidate[method] !== 'function') problems.push(`missing required method '${method}'`);
  }
  for (const method of ['connect', 'disconnect', 'refresh', 'getStatus']) {
    const value = candidate[method];
    if (value !== undefined && typeof value !== 'function') problems.push(`'${method}' must be a function when present`);
  }
  if (typeof connector.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(connector.id)) {
    problems.push("'id' must be lowercase [a-z0-9._-] (2-64 characters)");
  }
  if (typeof connector.label !== 'string' || connector.label.trim().length === 0) problems.push("'label' is required");
  return problems;
}

export type ConnectErrorCode =
  | 'invalid_request'
  | 'not_found'
  | 'forbidden'
  | 'needs_approval'
  /** Autonomous mission cycle: a destructive capability is auto-blocked, never parked for a human. */
  | 'POLICY_DESTRUCTIVE_CAPABILITY'
  | 'unknown_capability'
  | 'connector_not_registered'
  | 'unknown_connector'
  | 'connector_contract'
  | 'connector_error'
  | 'refresh_not_supported'
  | 'vault_unavailable'
  | 'vault_decrypt_failed'
  | 'connection_not_ready'
  | 'duplicate_connector'
  | 'invalid_transition'
  | 'method_not_supported';

export class ConnectError extends Error {
  readonly code: ConnectErrorCode;
  readonly status: number;
  constructor(code: ConnectErrorCode, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function connectErrorStatus(code: ConnectErrorCode): number {
  switch (code) {
    case 'not_found':
      return 404;
    case 'forbidden':
    case 'needs_approval':
    case 'POLICY_DESTRUCTIVE_CAPABILITY':
      return 403;
    case 'vault_unavailable':
    case 'vault_decrypt_failed':
      return 503;
    case 'connector_error':
    case 'connector_not_registered':
      return 502;
    default:
      return 400;
  }
}
