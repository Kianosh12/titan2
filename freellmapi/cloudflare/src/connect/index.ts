/**
 * Storm Connect — Phase 1 public surface.
 *
 * Connector contract · Connector Registry · Credential Vault · D1 store ·
 * Permission Manager · Audit Log · Connection Manager · Tool Gateway.
 *
 * Phase 2 adds real connectors to `connectorRegistry`; Phase 3 wires the
 * gateway into the Tool Registry. Neither needs a new store or a new gateway.
 */

export {
  CONNECTOR_CONTRACT_VERSION,
  CONNECTOR_CONTRACT_METHODS,
  ConnectError,
  connectErrorStatus,
  connectorContractProblems,
} from './contracts';
export type {
  Connector,
  ConnectorAccess,
  ConnectorAuthMethod,
  ConnectorCapability,
  ConnectorContext,
  ConnectionRef,
  ConnectionStatus,
  AuthResult,
  TestResult,
  StatusResult,
  ConnectErrorCode,
  CapabilityRiskLevel,
  CapabilitySource,
  CapabilityVerificationStatus,
} from './contracts';

export {
  canTransition,
  assertTransition,
  isTerminal,
  deriveOperationalState,
  classifyFailure,
  isRetryable,
  retryDelayMs,
  proactiveExpiry,
  EMPTY_HEALTH,
  MAX_RETRY_ATTEMPTS,
} from './lifecycle';
export type {
  OperationalState,
  FailureKind,
  HealthSnapshot,
  ActivePhase,
  ExpiryClaim,
  FailureEvidence,
} from './lifecycle';

export {
  assertStaticClaims,
  declaredStatus,
  initialCapabilityStates,
  applyExecutionEvidence,
  configuredStates,
  matchesOutputSchema,
  capabilityView,
  STATIC_VERIFICATION_CAP,
} from './capabilities';
export type {
  CapabilityState,
  CapabilityView,
  ExecutionEvidence,
} from './capabilities';

export { ConnectorRegistry, connectorRegistry } from './registry';
export type { ConnectorSummary } from './registry';

export {
  sealCredentials,
  openCredentials,
  scrubSecrets,
  looksLikeSecret,
  assertNoSecretsInConfig,
  SECRET_LOOKALIKE,
} from './vault';
export type { SealedCredentials } from './vault';

export { ConnectionStore } from './store';
export type {
  ConnectionRow,
  GrantRow,
  AuditRow,
  AuditInput,
  AuditOutcome,
  CreateConnectionInput,
  HealthRow,
  HealthInput,
  CapabilityStateRow,
  CapabilityStateInput,
} from './store';

export { evaluateAccess, assertAccess, isGrantPermission } from './permissions';
export type { AccessDecision, AccessQuery, GrantPermission, PrincipalIdentity } from './permissions';

export { recordAudit, AUDIT_ACTIONS } from './audit';
export type { AuditAction, AuditRequest } from './audit';

export { ConnectionManager } from './connection-manager';
export type { PublicConnection, CreateConnectionRequest, ExecuteOutcome, Actor } from './connection-manager';

export { ConnectGateway } from './gateway';
export type { GatewayCall, GatewayResult } from './gateway';

export { handleConnectRoute, resolveOwner } from './api';
