/**
 * Storm Connect — capability evidence (Phase 3A).
 *
 * A connector declares its capabilities statically, but a declaration is not
 * proof. This module keeps the honest ladder:
 *
 *   discovered  → the capability id exists (registry lookup)
 *   documented  → the connector declares it (or an OpenAPI/doc source did)
 *   configured  → required scopes/credentials are present for this connection
 *   tested      → a real gateway execution succeeded
 *   verified    → a real execution succeeded AND matched the output schema
 *   unavailable → the provider refused the capability (real negative evidence)
 *
 * Static declarations are capped at `documented`; the registry rejects a
 * connector that tries to claim `tested` or `verified` by declaration alone.
 */

import type {
  CapabilityRiskLevel,
  CapabilitySource,
  CapabilityVerificationStatus,
  ConnectorCapability,
} from './contracts';

export type { CapabilityRiskLevel, CapabilitySource, CapabilityVerificationStatus };

/** Persisted evidence row (`connect_capability_state`). */
export interface CapabilityState {
  capability_id: string;
  verification_status: CapabilityVerificationStatus;
  source: CapabilitySource;
  detail: string | null;
  updated_at?: string;
}

const RANK: Record<CapabilityVerificationStatus, number> = {
  unavailable: -1,
  discovered: 0,
  documented: 1,
  configured: 2,
  tested: 3,
  verified: 4,
};

export const STATIC_VERIFICATION_CAP: CapabilityVerificationStatus = 'documented';

export function rank(status: CapabilityVerificationStatus): number {
  return RANK[status] ?? 0;
}

/**
 * Rejects connectors whose static declaration claims execution evidence.
 * Called by the Connector Registry at registration time.
 */
export function assertStaticClaims(capabilities: readonly ConnectorCapability[]): string[] {
  const problems: string[] = [];
  for (const capability of capabilities) {
    const status = capability.verification_status;
    if (status === 'tested' || status === 'verified') {
      problems.push(
        `capability '${capability.id}' claims verification_status '${status}' statically; only a real execution may set it`,
      );
    }
    if (capability.source === 'execution' || capability.source === 'recovery') {
      problems.push(
        `capability '${capability.id}' claims source '${capability.source}' statically; only real evidence may set it`,
      );
    }
    if (capability.verification_status === 'unavailable' && capability.availability === 'available') {
      problems.push(`capability '${capability.id}' is both 'unavailable' and 'available'`);
    }
  }
  return problems;
}

/** The status a capability may claim before any call has been made. */
export function declaredStatus(capability: ConnectorCapability): CapabilityVerificationStatus {
  if (capability.availability === 'unavailable') return 'unavailable';
  const declared = capability.verification_status;
  if (!declared) return 'documented';
  return rank(declared) > rank(STATIC_VERIFICATION_CAP) ? STATIC_VERIFICATION_CAP : declared;
}

/** Initial evidence rows for a connection, derived from static declarations only. */
export function initialCapabilityStates(capabilities: readonly ConnectorCapability[]): CapabilityState[] {
  return capabilities.map((capability) => ({
    capability_id: capability.id,
    verification_status: declaredStatus(capability),
    source: capability.source ?? 'declared',
    detail: null,
  }));
}

export interface ExecutionEvidence {
  ok: boolean;
  /** Present when the connector declares an output schema and the result matched it. */
  schemaMatched?: boolean;
  failureKind?: string | null;
  /** True only for a real "not offered by this provider" answer (e.g. HTTP 404). */
  unavailable?: boolean;
  detail?: string | null;
}

/**
 * Applies one real execution outcome. Failures never promote a capability;
 * they either mark it unavailable (explicit negative evidence) or leave the
 * previous honest status in place with the failure detail recorded.
 */
export function applyExecutionEvidence(
  previous: CapabilityState | null,
  evidence: ExecutionEvidence,
): CapabilityState {
  const prior = previous?.verification_status ?? 'documented';
  if (evidence.ok) {
    const status: CapabilityVerificationStatus = evidence.schemaMatched ? 'verified' : 'tested';
    return {
      capability_id: previous?.capability_id ?? '',
      verification_status: status,
      source: 'execution',
      detail: evidence.detail ?? null,
    };
  }
  if (evidence.unavailable) {
    return {
      capability_id: previous?.capability_id ?? '',
      verification_status: 'unavailable',
      source: 'execution',
      detail: evidence.detail ?? null,
    };
  }
  return {
    capability_id: previous?.capability_id ?? '',
    verification_status: prior === 'unavailable' ? 'documented' : prior,
    source: previous?.source ?? 'declared',
    detail: evidence.detail ?? null,
  };
}

/**
 * Marks capabilities `configured` when every required scope is granted.
 * Only scopes known to be granted are accepted; absence of evidence is never
 * treated as a grant.
 */
export function configuredStates(
  capabilities: readonly ConnectorCapability[],
  grantedScopes: readonly string[],
): CapabilityState[] {
  const granted = new Set(grantedScopes);
  return capabilities.map((capability) => {
    const required = capability.required_scopes ?? [];
    const satisfied = required.length > 0 && required.every((scope) => granted.has(scope));
    return {
      capability_id: capability.id,
      verification_status: satisfied ? 'configured' : declaredStatus(capability),
      source: satisfied ? 'declared' : capability.source ?? 'declared',
      detail: satisfied ? `scopes: ${required.join(', ')}` : null,
    };
  });
}

type SchemaNode = Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function matchesSchema(value: unknown, schema: SchemaNode): boolean {
  const type = schema.type;
  if (typeof type !== 'string') return true;
  switch (type) {
    case 'object': {
      if (!isRecord(value)) return false;
      const required = Array.isArray(schema.required) ? schema.required : [];
      for (const key of required) {
        if (typeof key === 'string' && !(key in value)) return false;
      }
      const properties = schema.properties;
      if (isRecord(properties)) {
        for (const [key, sub] of Object.entries(properties)) {
          if (key in value && isRecord(sub) && !matchesSchema(value[key], sub)) return false;
        }
      }
      return true;
    }
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number';
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    default:
      return true;
  }
}

/**
 * Structural check against a connector-declared output schema. Supports the
 * subset connectors actually use (type, required, shallow properties); an
 * unsupported keyword is ignored rather than treated as a match.
 */
export function matchesOutputSchema(data: unknown, schema?: Record<string, unknown>): boolean {
  if (!schema) return false;
  return matchesSchema(data, schema);
}

/** One merged capability record for the API: declaration + observed evidence. */
export interface CapabilityView {
  provider: string;
  connection_id: string;
  capability_id: string;
  action: string | null;
  description: string;
  access: ConnectorCapability['access'];
  required_scopes: string[];
  input_schema: Record<string, unknown> | null;
  output_schema: Record<string, unknown> | null;
  risk_level: CapabilityRiskLevel | null;
  availability: 'available' | 'unavailable' | 'unknown';
  verification_status: CapabilityVerificationStatus;
  source: CapabilitySource;
  detail: string | null;
  updated_at: string | null;
}

export function capabilityView(
  capability: ConnectorCapability,
  provider: string,
  connectionId: string,
  state: CapabilityState | null,
): CapabilityView {
  return {
    provider: capability.provider ?? provider,
    connection_id: connectionId,
    capability_id: capability.id,
    action: capability.action ?? null,
    description: capability.description,
    access: capability.access,
    required_scopes: capability.required_scopes ?? [],
    input_schema: capability.input_schema ?? null,
    output_schema: capability.output_schema ?? null,
    risk_level: capability.risk_level ?? null,
    availability: state?.verification_status === 'unavailable' ? 'unavailable' : capability.availability ?? 'unknown',
    verification_status: state?.verification_status ?? declaredStatus(capability),
    source: state?.source ?? capability.source ?? 'declared',
    detail: state?.detail ?? null,
    updated_at: state?.updated_at ?? null,
  };
}
